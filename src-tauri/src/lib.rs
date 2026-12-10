mod media;

use base64::Engine;
use serde::Serialize;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use tauri::{AppHandle, Emitter, Manager, State};

use media::{command, ffmpeg_bin, ffmpeg_info, ffprobe_bin, ffprobe_info, BinSource};

#[derive(Default)]
struct ExportState {
    child: Arc<Mutex<Option<Child>>>,
    cancelled: Arc<AtomicBool>,
}

#[derive(Clone, Serialize)]
struct ExportProgress {
    progress: f64,
    done: bool,
    error: Option<String>,
    cancelled: bool,
}

/// Cache / proxy folders chosen in Preferences (None = the app's default cache dir).
static DIRS: RwLock<(Option<PathBuf>, Option<PathBuf>)> = RwLock::new((None, None));

fn app_dir(app: &AppHandle, sub: &str) -> Result<PathBuf, String> {
    let (cache, proxy) = DIRS.read().unwrap().clone();
    let dir = match (sub, proxy, cache) {
        ("proxies", Some(p), _) => p,
        (_, _, Some(c)) => c.join(sub),
        _ => app.path().app_cache_dir().map_err(|e| e.to_string())?.join(sub),
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[tauri::command]
fn set_dirs(cache: Option<String>, proxy: Option<String>) {
    let clean = |v: Option<String>| v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).map(PathBuf::from);
    *DIRS.write().unwrap() = (clean(cache), clean(proxy));
}

#[tauri::command]
fn set_binaries(ffmpeg: Option<String>, ffprobe: Option<String>) {
    media::set_bins(ffmpeg, ffprobe);
}

/// Folders whose contents can be rebuilt on demand (thumbnails are not: project cards point at them).
const REGENERABLE: &[&str] = &["proxies", "filmstrips", "peaks", "export"];

fn cache_files(app: &AppHandle) -> Vec<(PathBuf, u64, std::time::SystemTime)> {
    let mut dirs: Vec<PathBuf> = REGENERABLE.iter().filter_map(|s| app_dir(app, s).ok()).collect();
    dirs.dedup();
    let mut out = Vec::new();
    for d in dirs {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if !p.is_file() {
                continue;
            }
            if let Ok(m) = e.metadata() {
                out.push((p, m.len(), m.modified().unwrap_or(std::time::UNIX_EPOCH)));
            }
        }
    }
    out
}

#[derive(Serialize)]
struct CacheInfo {
    bytes: u64,
    files: u64,
    dir: String,
}

#[tauri::command]
fn cache_info(app: AppHandle) -> Result<CacheInfo, String> {
    let files = cache_files(&app);
    Ok(CacheInfo {
        bytes: files.iter().map(|f| f.1).sum(),
        files: files.len() as u64,
        dir: app_dir(&app, "filmstrips")
            .ok()
            .and_then(|p| p.parent().map(|x| x.to_string_lossy().to_string()))
            .unwrap_or_default(),
    })
}

/// Deletes cache files older than `max_days` (0 = keep), then the oldest ones until the cache fits `max_gb` (0 = no limit).
/// With `all` everything goes. Files touched in the last 10 minutes and half-written `.part` files are left alone.
/// Returns the bytes freed.
#[tauri::command]
fn prune_cache(app: AppHandle, max_gb: f64, max_days: u32, all: bool) -> u64 {
    let now = std::time::SystemTime::now();
    let recent = |t: std::time::SystemTime| now.duration_since(t).map(|d| d.as_secs() < 600).unwrap_or(true);
    let mut files = cache_files(&app);
    files.retain(|(p, _, t)| !p.to_string_lossy().contains(".part") && (all || !recent(*t)));
    files.sort_by_key(|f| f.2);
    let mut freed = 0u64;
    let mut kept: Vec<(PathBuf, u64, std::time::SystemTime)> = Vec::new();
    for f in files {
        let old = max_days > 0 && now.duration_since(f.2).map(|d| d.as_secs() > max_days as u64 * 86_400).unwrap_or(false);
        if all || old {
            if std::fs::remove_file(&f.0).is_ok() {
                freed += f.1;
            }
        } else {
            kept.push(f);
        }
    }
    if max_gb > 0.0 {
        let limit = (max_gb * 1_073_741_824.0) as u64;
        let mut total: u64 = kept.iter().map(|f| f.1).sum();
        for f in kept {
            if total <= limit {
                break;
            }
            if std::fs::remove_file(&f.0).is_ok() {
                total = total.saturating_sub(f.1);
                freed += f.1;
            }
        }
    }
    freed
}

/// Writes an autosave backup (`stamp.ezproj`) of a project and keeps only the newest `keep` of them.
#[tauri::command]
fn write_backup(app: AppHandle, name: String, stamp: String, contents: String, keep: u32) -> Result<(), String> {
    let safe = |s: &str| -> String {
        s.chars().map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c == ' ' { c } else { '_' }).collect()
    };
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("backups").join(safe(&name));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(format!("{}.ezproj", safe(&stamp))), contents).map_err(|e| e.to_string())?;
    let mut all: Vec<PathBuf> = std::fs::read_dir(&dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x == "ezproj").unwrap_or(false))
        .collect();
    all.sort();
    let excess = all.len().saturating_sub(keep.max(1) as usize);
    for p in all.into_iter().take(excess) {
        let _ = std::fs::remove_file(p);
    }
    Ok(())
}

#[tauri::command]
fn backups_dir(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("backups");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

/// LUT files (.cube / .3dl) below `dir` (three levels deep) as `[name, fullPath]`.
#[tauri::command]
fn list_extension_files(dir: String) -> Vec<(String, String)> {
    let mut found: Vec<(String, String)> = Vec::new();
    let mut stack: Vec<(PathBuf, u8)> = vec![(PathBuf::from(dir), 0)];
    while let Some((d, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                if depth < 3 {
                    stack.push((p, depth + 1));
                }
            } else if let Some(ext) = p.extension().and_then(|x| x.to_str()) {
                if ext.eq_ignore_ascii_case("cube") || ext.eq_ignore_ascii_case("3dl") {
                    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
                    found.push((name, p.to_string_lossy().to_string()));
                }
            }
        }
    }
    found.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));
    found
}

#[tauri::command]
fn log_dir(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

/// Appends one line to the crash / error log (rotated at 1 MB).
#[tauri::command]
fn append_log(app: AppHandle, line: String) -> Result<(), String> {
    use std::io::Write;
    let dir = PathBuf::from(log_dir(app)?);
    let file = dir.join("ezedit.log");
    if std::fs::metadata(&file).map(|m| m.len() > 1_000_000).unwrap_or(false) {
        let _ = std::fs::rename(&file, dir.join("ezedit.old.log"));
    }
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&file).map_err(|e| e.to_string())?;
    writeln!(f, "{line}").map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PluginEntry {
    /// plugin folder (full path)
    dir: String,
    folder: String,
    /// plugin.json text (parsed by the page)
    manifest: String,
    /// entry script (full path)
    main_path: String,
    /// newest modification time of plugin.json / entry script, ms (change detection for hot reload)
    stamp: u64,
    error: Option<String>,
}

fn mtime_ms(p: &std::path::Path) -> u64 {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Every sub-folder of `dir` that holds a `plugin.json`.
#[tauri::command]
fn list_plugins(dir: String) -> Vec<PluginEntry> {
    let mut out: Vec<PluginEntry> = Vec::new();
    let Ok(rd) = std::fs::read_dir(&dir) else { return out };
    for e in rd.flatten() {
        let p = e.path();
        let manifest_path = p.join("plugin.json");
        if !p.is_dir() || !manifest_path.is_file() {
            continue;
        }
        let folder = p.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
        let mut entry = PluginEntry {
            dir: p.to_string_lossy().to_string(),
            folder,
            manifest: String::new(),
            main_path: String::new(),
            stamp: 0,
            error: None,
        };
        match std::fs::read_to_string(&manifest_path) {
            Err(e) => entry.error = Some(format!("plugin.json을 읽을 수 없습니다: {e}")),
            Ok(text) => {
                let bom = char::from_u32(0xFEFF).unwrap_or(' ');
                let main_rel = serde_json::from_str::<serde_json::Value>(text.trim_start_matches(bom))
                    .ok()
                    .and_then(|v| v.get("main").and_then(|m| m.as_str()).map(String::from))
                    .unwrap_or_else(|| "index.js".to_string());
                let rel = std::path::Path::new(&main_rel);
                let escapes = rel.is_absolute() || rel.components().any(|c| matches!(c, std::path::Component::ParentDir));
                if escapes {
                    entry.error = Some("main 경로는 플러그인 폴더 안이어야 합니다".into());
                } else {
                    let main = p.join(rel);
                    entry.stamp = mtime_ms(&manifest_path).max(mtime_ms(&main));
                    if !main.is_file() {
                        entry.error = Some(format!("{main_rel} 파일이 없습니다"));
                    }
                    entry.main_path = main.to_string_lossy().to_string();
                }
                entry.manifest = text;
            }
        }
        out.push(entry);
    }
    out.sort_by(|a, b| a.folder.to_lowercase().cmp(&b.folder.to_lowercase()));
    out
}

/// Default plugin folder (inside the app data dir).
#[tauri::command]
fn plugins_dir(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("plugins");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

/// Removes a single plugin folder inside `dir` after verifying it is a direct child plugin directory.
#[tauri::command]
fn delete_plugin(dir: String, folder: String) -> Result<(), String> {
    let rel = std::path::Path::new(&folder);
    if folder.is_empty()
        || rel.is_absolute()
        || rel.components().count() != 1
        || !matches!(rel.components().next(), Some(std::path::Component::Normal(_)))
    {
        return Err("올바르지 않은 플러그인 폴더 이름입니다".into());
    }
    let target = PathBuf::from(&dir).join(rel);
    if !target.is_dir() || !target.join("plugin.json").is_file() {
        return Err("플러그인 폴더를 찾을 수 없습니다".into());
    }
    std::fs::remove_dir_all(&target).map_err(|e| e.to_string())
}

#[tauri::command]
fn make_dir(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())
}

/// Opens an existing folder in the file manager, or this project's GitHub page in the browser. Nothing else.
#[tauri::command]
fn open_target(target: String) -> Result<(), String> {
    let is_url = target.starts_with("https://github.com/sacomo1357/EZ-EDIT");
    if !is_url && !std::path::Path::new(&target).is_dir() {
        return Err("열 수 없는 대상입니다".into());
    }
    #[cfg(windows)]
    let mut cmd = if is_url {
        let mut c = command("rundll32");
        c.args(["url.dll,FileProtocolHandler", &target]);
        c
    } else {
        let mut c = command("explorer");
        c.arg(&target);
        c
    };
    #[cfg(target_os = "macos")]
    let mut cmd = {
        let mut c = command("open");
        c.arg(&target);
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = {
        let mut c = command("xdg-open");
        c.arg(&target);
        c
    };
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn check_ffmpeg() -> Result<String, String> {
    let out = command(&ffmpeg_bin())
        .arg("-version")
        .output()
        .map_err(|e| format!("FFmpeg를 찾을 수 없습니다: {e}"))?;
    let text = String::from_utf8_lossy(&out.stdout);
    Ok(text.lines().next().unwrap_or("ffmpeg").to_string())
}

#[tauri::command]
fn probe_media(path: String) -> Result<media::MediaInfo, String> {
    media::probe(&path)
}

/// Extracts a single JPEG frame for the resource panel / timeline thumbnails.
#[tauri::command]
fn make_thumbnail(app: AppHandle, path: String, time: f64) -> Result<String, String> {
    let dir = app_dir(&app, "thumbs")?;
    let mut h = DefaultHasher::new();
    path.hash(&mut h);
    ((time * 1000.0) as i64).hash(&mut h);
    if let Ok(meta) = std::fs::metadata(&path) {
        meta.len().hash(&mut h);
    }
    let out = dir.join(format!("{:016x}.jpg", h.finish()));
    if out.exists() {
        return Ok(out.to_string_lossy().to_string());
    }
    let status = command(&ffmpeg_bin())
        .args(["-y", "-v", "error", "-ss"])
        .arg(format!("{time:.3}"))
        .arg("-i")
        .arg(&path)
        .args(["-frames:v", "1", "-vf", "scale=320:-2", "-q:v", "4"])
        .arg(&out)
        .status()
        .map_err(|e| e.to_string())?;
    if !status.success() || !out.exists() {
        return Err("썸네일 생성 실패".into());
    }
    Ok(out.to_string_lossy().to_string())
}

/// Builds a horizontal sprite of `count` frames spread over the whole video (timeline filmstrip).
/// Only keyframes are decoded, which keeps this fast even for long files. Runs off the main thread.
#[tauri::command]
async fn make_filmstrip(app: AppHandle, path: String, duration: f64, count: u32) -> Result<String, String> {
    let dir = app_dir(&app, "filmstrips")?;
    tauri::async_runtime::spawn_blocking(move || {
        let count = count.clamp(2, 120);
        let mut h = DefaultHasher::new();
        path.hash(&mut h);
        count.hash(&mut h);
        if let Ok(meta) = std::fs::metadata(&path) {
            meta.len().hash(&mut h);
        }
        let out = dir.join(format!("{:016x}.jpg", h.finish()));
        if out.exists() {
            return Ok(out.to_string_lossy().to_string());
        }
        let rate = count as f64 / duration.max(0.1);
        let vf = format!("fps={rate:.6},scale=-2:{FILMSTRIP_H},tile={count}x1");
        let status = command(&ffmpeg_bin())
            .args(["-y", "-v", "error", "-skip_frame", "nokey", "-i"])
            .arg(&path)
            .args(["-an", "-vf", &vf, "-frames:v", "1", "-q:v", "5"])
            .arg(&out)
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() || !out.exists() {
            return Err("필름스트립 생성 실패".to_string());
        }
        Ok(out.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

const FILMSTRIP_H: u32 = 72;

/// Default shorter side of a proxy, in pixels (Preferences can pick another).
const PROXY_SHORT_SIDE: u32 = 540;

/// Low-resolution editing copy of a video (short GOP so scrubbing seeks fast), cached under the app cache dir.
/// Runs off the main thread and can take a while for long 4K files. Returns the proxy's path.
#[tauri::command]
async fn make_proxy(app: AppHandle, path: String, short_side: Option<u32>) -> Result<String, String> {
    let dir = app_dir(&app, "proxies")?;
    let side = short_side.unwrap_or(PROXY_SHORT_SIDE).clamp(240, 2160);
    tauri::async_runtime::spawn_blocking(move || {
        let mut h = DefaultHasher::new();
        path.hash(&mut h);
        side.hash(&mut h);
        if let Ok(meta) = std::fs::metadata(&path) {
            meta.len().hash(&mut h);
            if let Ok(m) = meta.modified() {
                m.hash(&mut h);
            }
        }
        let out = dir.join(format!("{:016x}.mp4", h.finish()));
        if out.exists() {
            return Ok(out.to_string_lossy().to_string());
        }
        // encode to a temp name so an interrupted run never leaves a half-written proxy behind
        let tmp = dir.join(format!("{:016x}.part.mp4", h.finish()));
        let s = side;
        let vf = format!("scale='if(gt(iw,ih),-2,{s})':'if(gt(iw,ih),{s},-2)':flags=bilinear,format=yuv420p");
        let status = command(&ffmpeg_bin())
            .args(["-y", "-v", "error", "-i"])
            .arg(&path)
            .args(["-map", "0:v:0", "-map", "0:a:0?", "-vf", &vf])
            .args(["-c:v", "libx264", "-preset", "veryfast", "-crf", "27", "-g", "12", "-keyint_min", "12"])
            .args(["-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart"])
            .arg(&tmp)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() || !tmp.exists() {
            let _ = std::fs::remove_file(&tmp);
            return Err("프록시 생성 실패".to_string());
        }
        std::fs::rename(&tmp, &out).map_err(|e| e.to_string())?;
        Ok(out.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Scrub copy: every frame is a keyframe, so seeking to any time is instant. The preview steps through it
/// for reverse playback, speeds beyond what a media element can play, and speed ramps.
#[tauri::command]
async fn make_scrub(app: AppHandle, path: String) -> Result<String, String> {
    let dir = app_dir(&app, "proxies")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut h = DefaultHasher::new();
        "scrub-v2".hash(&mut h);
        path.hash(&mut h);
        if let Ok(meta) = std::fs::metadata(&path) {
            meta.len().hash(&mut h);
            if let Ok(m) = meta.modified() {
                m.hash(&mut h);
            }
        }
        let out = dir.join(format!("{:016x}.scrub2.mp4", h.finish()));
        if out.exists() {
            return Ok(out.to_string_lossy().to_string());
        }
        let tmp = dir.join(format!("{:016x}.scrub2.part.mp4", h.finish()));
        let vf = "scale='if(gt(iw,ih),-2,540)':'if(gt(iw,ih),540,-2)':flags=bicubic,format=yuv420p";
        let status = command(&ffmpeg_bin())
            .args(["-y", "-v", "error", "-i"])
            .arg(&path)
            .args(["-map", "0:v:0", "-an", "-vf", vf])
            .args(["-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-g", "1", "-keyint_min", "1"])
            .args(["-movflags", "+faststart"])
            .arg(&tmp)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() || !tmp.exists() {
            let _ = std::fs::remove_file(&tmp);
            return Err("스크럽 파일 생성 실패".to_string());
        }
        std::fs::rename(&tmp, &out).map_err(|e| e.to_string())?;
        Ok(out.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Peaks per second of the waveform summary.
const PEAKS_PER_SEC: usize = 50;
const PEAK_RATE: usize = 4000;

/// Waveform summary of a file's audio: one byte (0–255, loudest sample in the slice) per 1/50 s.
/// Cached under the app cache dir; an empty result means the file has no audio.
#[tauri::command]
async fn make_peaks(app: AppHandle, path: String) -> Result<Vec<u8>, String> {
    let dir = app_dir(&app, "peaks")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut h = DefaultHasher::new();
        path.hash(&mut h);
        if let Ok(meta) = std::fs::metadata(&path) {
            meta.len().hash(&mut h);
            if let Ok(m) = meta.modified() {
                m.hash(&mut h);
            }
        }
        let cache = dir.join(format!("{:016x}.pk", h.finish()));
        if let Ok(bytes) = std::fs::read(&cache) {
            return Ok(bytes);
        }
        let mut child = command(&ffmpeg_bin())
            .args(["-v", "error", "-i"])
            .arg(&path)
            .args(["-vn", "-ac", "1", "-ar", &PEAK_RATE.to_string(), "-f", "s16le", "-"])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut out = child.stdout.take().ok_or("ffmpeg 출력을 열 수 없습니다")?;
        let win = PEAK_RATE / PEAKS_PER_SEC;
        let mut peaks: Vec<u8> = Vec::new();
        let mut buf = vec![0u8; 64 * 1024];
        let mut carry: Vec<u8> = Vec::new();
        let (mut cur, mut n) = (0i32, 0usize);
        loop {
            let got = out.read(&mut buf).map_err(|e| e.to_string())?;
            if got == 0 {
                break;
            }
            carry.extend_from_slice(&buf[..got]);
            let usable = carry.len() / 2 * 2;
            for pair in carry[..usable].chunks_exact(2) {
                let v = (i16::from_le_bytes([pair[0], pair[1]]) as i32).abs();
                cur = cur.max(v);
                n += 1;
                if n == win {
                    peaks.push(((cur as f32 / 32768.0).min(1.0) * 255.0).round() as u8);
                    cur = 0;
                    n = 0;
                }
            }
            carry.drain(..usable);
        }
        if n > 0 {
            peaks.push(((cur as f32 / 32768.0).min(1.0) * 255.0).round() as u8);
        }
        let _ = child.wait();
        let _ = std::fs::write(&cache, &peaks);
        Ok(peaks)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Saves a voice-over take (a WAV file sent as base64) next to the app data and returns its path.
#[tauri::command]
fn save_recording(app: AppHandle, name: String, data_b64: String) -> Result<String, String> {
    let base = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let dir = base.join("recordings");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
        .collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_b64)
        .map_err(|e| e.to_string())?;
    let out = dir.join(safe);
    std::fs::write(&out, bytes).map_err(|e| e.to_string())?;
    Ok(out.to_string_lossy().to_string())
}

/// True when something exists at `path` (used to detect offline media).
#[tauri::command]
fn path_exists(path: String) -> bool {
    std::path::Path::new(&path).exists()
}

/// Looks for files named like `names` inside `dir` (and its sub-folders, two levels deep) and returns
/// those that exist, as `[name, fullPath]` pairs — used to re-link several missing files at once.
#[tauri::command]
fn find_files(dir: String, names: Vec<String>) -> Vec<(String, String)> {
    let mut found: Vec<(String, String)> = Vec::new();
    let mut stack: Vec<(PathBuf, u8)> = vec![(PathBuf::from(dir), 0)];
    while let Some((d, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_dir() {
                if depth < 2 {
                    stack.push((p, depth + 1));
                }
            } else if let Some(fname) = p.file_name().and_then(|s| s.to_str()) {
                if names.iter().any(|n| n.eq_ignore_ascii_case(fname)) && !found.iter().any(|(n, _)| n.eq_ignore_ascii_case(fname)) {
                    found.push((fname.to_string(), p.to_string_lossy().to_string()));
                }
            }
        }
    }
    found
}

/// Hardware encoders that actually work on this machine. Being listed by `ffmpeg -encoders` isn't
/// enough (the build ships NVENC/QSV/AMF regardless of the GPU), so each one encodes a tiny clip.
#[tauri::command]
async fn detect_hw_encoders() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        const CANDIDATES: &[&str] = &[
            "h264_nvenc", "hevc_nvenc", "av1_nvenc",
            "h264_qsv", "hevc_qsv", "av1_qsv",
            "h264_amf", "hevc_amf", "av1_amf",
        ];
        CANDIDATES
            .iter()
            .filter(|enc| {
                command(&ffmpeg_bin())
                    .args(["-hide_banner", "-v", "error", "-f", "lavfi", "-i", "color=s=256x256:d=0.2", "-c:v"])
                    .arg(enc)
                    .args(["-f", "null", "-"])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()
                    .map(|s| s.success())
                    .unwrap_or(false)
            })
            .map(|s| s.to_string())
            .collect()
    })
    .await
    .unwrap_or_default()
}

/// Writes a plain text file (subtitle export).
#[tauri::command]
fn export_text_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_fonts() -> Vec<String> {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();
    let mut names: Vec<String> = db
        .faces()
        .filter_map(|f| f.families.first().map(|(n, _)| n.clone()))
        .collect();
    names.sort_by_key(|a| a.to_lowercase());
    names.dedup();
    names
}

/// Reads a text file, accepting UTF-8 (with/without BOM), UTF-16 and CP949 (EUC-KR) subtitles.
#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    if let Some((enc, bom_len)) = encoding_rs::Encoding::for_bom(&bytes) {
        let (text, _) = enc.decode_without_bom_handling(&bytes[bom_len..]);
        return Ok(text.into_owned());
    }
    match String::from_utf8(bytes.clone()) {
        Ok(s) => Ok(s),
        Err(_) => {
            let (text, _, _) = encoding_rs::EUC_KR.decode(&bytes);
            Ok(text.into_owned())
        }
    }
}

#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    let tmp = format!("{path}.tmp");
    std::fs::write(&tmp, contents).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[tauri::command]
fn autosave_path(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("autosave.ezproj").to_string_lossy().to_string())
}

/// Writes a base64 payload (rendered text overlays) into the export scratch folder.
#[tauri::command]
fn write_export_asset(app: AppHandle, name: String, data_b64: String) -> Result<String, String> {
    let dir = app_dir(&app, "export")?;
    let safe: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-' { c } else { '_' })
        .collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_b64.as_bytes())
        .map_err(|e| e.to_string())?;
    let out = dir.join(safe);
    std::fs::write(&out, bytes).map_err(|e| e.to_string())?;
    Ok(out.to_string_lossy().to_string())
}

/// Runs ffmpeg with the argument list built by the frontend and streams progress events.
#[tauri::command]
fn start_export(
    app: AppHandle,
    state: State<'_, ExportState>,
    args: Vec<String>,
    total_seconds: f64,
) -> Result<(), String> {
    {
        let guard = state.child.lock().unwrap();
        if guard.is_some() {
            return Err("이미 내보내기가 진행 중입니다".into());
        }
    }
    state.cancelled.store(false, Ordering::SeqCst);

    let mut child = command(&ffmpeg_bin())
        .args(["-y", "-hide_banner", "-nostats", "-progress", "pipe:1"])
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null())
        .spawn()
        .map_err(|e| format!("FFmpeg 실행 실패: {e}"))?;

    let stdout = child.stdout.take().ok_or("stdout 없음")?;
    let mut stderr = child.stderr.take().ok_or("stderr 없음")?;
    *state.child.lock().unwrap() = Some(child);

    let stderr_buf = Arc::new(Mutex::new(String::new()));
    {
        let buf = stderr_buf.clone();
        std::thread::spawn(move || {
            let mut s = String::new();
            let _ = stderr.read_to_string(&mut s);
            *buf.lock().unwrap() = s;
        });
    }

    let child_slot = state.child.clone();
    let cancelled = state.cancelled.clone();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        let total = total_seconds.max(0.001);
        for line in reader.lines().map_while(Result::ok) {
            let line = line.trim();
            let us = line
                .strip_prefix("out_time_us=")
                .or_else(|| line.strip_prefix("out_time_ms="));
            if let Some(v) = us.and_then(|v| v.parse::<f64>().ok()) {
                let p = (v / 1_000_000.0 / total).clamp(0.0, 0.999);
                let _ = app.emit(
                    "export-progress",
                    ExportProgress { progress: p, done: false, error: None, cancelled: false },
                );
            }
        }
        let status = child_slot.lock().unwrap().as_mut().map(|c| c.wait());
        *child_slot.lock().unwrap() = None;
        // give the stderr reader a moment to finish
        std::thread::sleep(std::time::Duration::from_millis(100));
        let was_cancelled = cancelled.load(Ordering::SeqCst);
        let ok = matches!(status, Some(Ok(s)) if s.success());
        let error = if ok || was_cancelled {
            None
        } else {
            let log = stderr_buf.lock().unwrap().clone();
            let tail: Vec<&str> = log.lines().rev().take(12).collect();
            Some(tail.into_iter().rev().collect::<Vec<_>>().join("\n"))
        };
        let _ = app.emit(
            "export-progress",
            ExportProgress {
                progress: if ok { 1.0 } else { 0.0 },
                done: true,
                error,
                cancelled: was_cancelled,
            },
        );
    });
    Ok(())
}

#[tauri::command]
fn cancel_export(state: State<'_, ExportState>) {
    state.cancelled.store(true, Ordering::SeqCst);
    if let Some(child) = state.child.lock().unwrap().as_mut() {
        let _ = child.kill();
    }
}

#[tauri::command]
fn ffprobe_available() -> bool {
    command(&ffprobe_bin()).arg("-version").output().is_ok()
}

/// One tool (ffmpeg or ffprobe) as the app will run it.
#[derive(Serialize)]
struct BinStatus {
    /// what gets executed: an absolute path, or a bare name that is looked up on PATH
    path: String,
    /// "bundled" (shipped inside the app) | "custom" (Preferences) | "env" | "path"
    source: String,
    /// first line of `-version`, when it runs
    version: Option<String>,
    /// why it does not run
    error: Option<String>,
}

#[derive(Serialize)]
struct FfmpegStatus {
    ffmpeg: BinStatus,
    ffprobe: BinStatus,
}

fn bin_status((path, source): (String, BinSource)) -> BinStatus {
    let (version, error) = match command(&path).arg("-version").output() {
        Ok(out) if out.status.success() => (
            Some(String::from_utf8_lossy(&out.stdout).lines().next().unwrap_or("").to_string()),
            None,
        ),
        Ok(out) => (None, Some(format!("exit status {}", out.status))),
        Err(e) => (None, Some(e.to_string())),
    };
    BinStatus { path, source: source.as_str().to_string(), version, error }
}

/// Which ffmpeg / ffprobe the app uses, where it came from, and whether it runs.
#[tauri::command]
fn ffmpeg_status() -> FfmpegStatus {
    FfmpegStatus { ffmpeg: bin_status(ffmpeg_info()), ffprobe: bin_status(ffprobe_info()) }
}

/// Close request the page has not acknowledged yet (see `close_ack`).
#[derive(Default)]
struct CloseGuard(Mutex<Option<std::time::Instant>>);

/// Called by the page as soon as it sees a close request, so we know it is alive and handling it
/// (it may be asking about unsaved changes).
#[tauri::command]
fn close_ack(guard: State<CloseGuard>) {
    *guard.0.lock().unwrap() = None;
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(ExportState::default())
        .manage(CloseGuard::default())
        // The page owns closing (unsaved-changes prompt). If it is dead — e.g. the dev server went
        // away and the webview shows an error page — nothing answers and the window could never close.
        // A second close request that the page left unanswered for a moment closes it from here.
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let guard = window.state::<CloseGuard>();
                let mut pending = guard.0.lock().unwrap();
                match *pending {
                    Some(t) if t.elapsed() >= std::time::Duration::from_millis(800) => {
                        *pending = None;
                        drop(pending);
                        let _ = window.destroy();
                    }
                    Some(_) => {}
                    None => *pending = Some(std::time::Instant::now()),
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            check_ffmpeg,
            ffprobe_available,
            ffmpeg_status,
            probe_media,
            make_thumbnail,
            make_filmstrip,
            make_peaks,
            make_proxy,
            make_scrub,
            save_recording,
            path_exists,
            find_files,
            detect_hw_encoders,
            export_text_file,
            list_fonts,
            read_text_file,
            write_text_file,
            autosave_path,
            write_export_asset,
            start_export,
            cancel_export,
            close_ack,
            set_dirs,
            set_binaries,
            cache_info,
            prune_cache,
            write_backup,
            backups_dir,
            list_extension_files,
            log_dir,
            append_log,
            list_plugins,
            plugins_dir,
            delete_plugin,
            make_dir,
            open_target
        ])
        .run(tauri::generate_context!())
        .expect("error while running EZ EDIT");
}
