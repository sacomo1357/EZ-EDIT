mod media;

use base64::Engine;
use serde::Serialize;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

use media::{command, ffmpeg_bin, ffprobe_bin};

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

fn app_dir(app: &AppHandle, sub: &str) -> Result<PathBuf, String> {
    let base = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    let dir = base.join(sub);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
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

/// Hardware encoders that actually work on this machine. Being listed by `ffmpeg -encoders` isn't
/// enough (the build ships NVENC/QSV/AMF regardless of the GPU), so each one encodes a tiny clip.
#[tauri::command]
async fn detect_hw_encoders() -> Vec<String> {
    tauri::async_runtime::spawn_blocking(|| {
        const CANDIDATES: &[&str] = &[
            "h264_nvenc", "hevc_nvenc", "h264_qsv", "hevc_qsv", "h264_amf", "hevc_amf",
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(ExportState::default())
        .invoke_handler(tauri::generate_handler![
            check_ffmpeg,
            ffprobe_available,
            probe_media,
            make_thumbnail,
            make_filmstrip,
            detect_hw_encoders,
            export_text_file,
            list_fonts,
            read_text_file,
            write_text_file,
            autosave_path,
            write_export_asset,
            start_export,
            cancel_export
        ])
        .run(tauri::generate_context!())
        .expect("error while running EZ EDIT");
}
