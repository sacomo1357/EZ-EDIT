use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::process::Command;
use std::sync::RwLock;

/// Paths picked in Preferences (ffmpeg, ffprobe). Empty = not set.
static BIN_OVERRIDE: RwLock<(Option<String>, Option<String>)> = RwLock::new((None, None));

pub fn set_bins(ffmpeg: Option<String>, ffprobe: Option<String>) {
    let clean = |v: Option<String>| v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    *BIN_OVERRIDE.write().unwrap() = (clean(ffmpeg), clean(ffprobe));
}

/// Where a resolved binary came from (shown in Preferences so "built in" is only claimed when it is true).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum BinSource {
    /// the path picked in Preferences
    Custom,
    /// EZEDIT_FFMPEG / EZEDIT_FFPROBE
    Env,
    /// the sidecar shipped inside the app
    Bundled,
    /// nothing bundled: the bare name, looked up on PATH
    Path,
}

impl BinSource {
    pub fn as_str(self) -> &'static str {
        match self {
            BinSource::Custom => "custom",
            BinSource::Env => "env",
            BinSource::Bundled => "bundled",
            BinSource::Path => "path",
        }
    }
}

/// Preferences path first, then EZEDIT_FFMPEG / EZEDIT_FFPROBE, then the bundled in-app binary, then PATH.
fn resolve_bin_info_from(
    name: &str,
    override_path: Option<String>,
    env_val: Option<String>,
    exe_dir: Option<&Path>,
) -> (String, BinSource) {
    if let Some(p) = override_path {
        return (p, BinSource::Custom);
    }
    if let Some(p) = env_val {
        let trimmed = p.trim();
        if !trimmed.is_empty() {
            return (trimmed.to_string(), BinSource::Env);
        }
    }
    let ext = std::env::consts::EXE_SUFFIX;
    let bin_name = format!("{name}{ext}");
    if let Some(dir) = exe_dir {
        // Tauri externalBin places the sidecar directly beside the main executable.
        let sidecar = dir.join(&bin_name);
        if sidecar.is_file() {
            return (sidecar.to_string_lossy().into_owned(), BinSource::Bundled);
        }
        let sub = dir.join("binaries").join(&bin_name);
        if sub.is_file() {
            return (sub.to_string_lossy().into_owned(), BinSource::Bundled);
        }
        #[cfg(target_os = "macos")]
        {
            let res = dir.join("../Resources").join(name);
            if res.is_file() {
                return (res.to_string_lossy().into_owned(), BinSource::Bundled);
            }
        }
    }
    (name.to_string(), BinSource::Path)
}

#[cfg(test)]
fn resolve_bin_from(name: &str, override_path: Option<String>, env_val: Option<String>, exe_dir: Option<&Path>) -> String {
    resolve_bin_info_from(name, override_path, env_val, exe_dir).0
}

fn resolve_bin_info(name: &str, override_path: Option<String>, env_key: &str) -> (String, BinSource) {
    let exe = std::env::current_exe().ok();
    let dir = exe.as_deref().and_then(|p| p.parent());
    resolve_bin_info_from(name, override_path, std::env::var(env_key).ok(), dir)
}

pub fn ffmpeg_info() -> (String, BinSource) {
    let ov = BIN_OVERRIDE.read().unwrap().0.clone();
    resolve_bin_info("ffmpeg", ov, "EZEDIT_FFMPEG")
}

pub fn ffprobe_info() -> (String, BinSource) {
    let ov = BIN_OVERRIDE.read().unwrap().1.clone();
    resolve_bin_info("ffprobe", ov, "EZEDIT_FFPROBE")
}

pub fn ffmpeg_bin() -> String {
    ffmpeg_info().0
}

pub fn ffprobe_bin() -> String {
    ffprobe_info().0
}

/// Builds a Command that does not flash a console window on Windows.
pub fn command(bin: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub kind: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub has_audio: bool,
    pub has_video: bool,
}

const IMAGE_EXT: &[&str] = &["png", "jpg", "jpeg", "webp", "bmp", "gif"];
const AUDIO_EXT: &[&str] = &["mp3", "wav", "aac", "m4a", "flac", "ogg", "opus"];

fn parse_rate(s: &str) -> f64 {
    let mut it = s.split('/');
    let n: f64 = it.next().and_then(|v| v.parse().ok()).unwrap_or(0.0);
    let d: f64 = it.next().and_then(|v| v.parse().ok()).unwrap_or(1.0);
    if d == 0.0 { 0.0 } else { n / d }
}

fn rotation_of(stream: &Value) -> i64 {
    if let Some(list) = stream.get("side_data_list").and_then(|v| v.as_array()) {
        for sd in list {
            if let Some(r) = sd.get("rotation").and_then(|v| v.as_f64()) {
                return r.round() as i64;
            }
        }
    }
    stream
        .get("tags")
        .and_then(|t| t.get("rotate"))
        .and_then(|v| v.as_str())
        .and_then(|v| v.parse().ok())
        .unwrap_or(0)
}

pub fn probe(path: &str) -> Result<MediaInfo, String> {
    let ext = Path::new(path)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();

    let out = command(&ffprobe_bin())
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(path)
        .output()
        .map_err(|e| format!("ffprobe 실행 실패: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "지원하지 않는 파일입니다: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    let json: Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    let streams = json.get("streams").and_then(|v| v.as_array()).cloned().unwrap_or_default();

    let video = streams.iter().find(|s| {
        s.get("codec_type").and_then(|v| v.as_str()) == Some("video")
            && s.get("disposition")
                .and_then(|d| d.get("attached_pic"))
                .and_then(|v| v.as_i64())
                .unwrap_or(0)
                == 0
    });
    let has_audio = streams
        .iter()
        .any(|s| s.get("codec_type").and_then(|v| v.as_str()) == Some("audio"));

    let duration = json
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|v| v.as_str())
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(0.0);

    let (mut width, mut height, mut fps) = (0u32, 0u32, 0.0f64);
    if let Some(v) = video {
        width = v.get("width").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
        height = v.get("height").and_then(|x| x.as_u64()).unwrap_or(0) as u32;
        fps = v
            .get("avg_frame_rate")
            .and_then(|x| x.as_str())
            .map(parse_rate)
            .filter(|f| *f > 0.0)
            .or_else(|| v.get("r_frame_rate").and_then(|x| x.as_str()).map(parse_rate))
            .unwrap_or(30.0);
        if rotation_of(v).abs() % 180 == 90 {
            std::mem::swap(&mut width, &mut height);
        }
    }

    let kind = if IMAGE_EXT.contains(&ext.as_str()) {
        "image"
    } else if AUDIO_EXT.contains(&ext.as_str()) || video.is_none() {
        "audio"
    } else {
        "video"
    };
    if kind == "audio" && !has_audio {
        return Err("오디오/비디오 스트림이 없는 파일입니다".into());
    }

    Ok(MediaInfo {
        kind: kind.into(),
        duration,
        width,
        height,
        fps,
        has_audio: kind != "image" && has_audio,
        has_video: kind != "audio",
    })
}

#[cfg(test)]
mod tests {
    use super::resolve_bin_from;

    #[test]
    fn resolve_prefers_override_then_env_then_sidecar_then_path() {
        let tmp = std::env::temp_dir().join(format!("ezedit_media_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("binaries")).unwrap();
        let ext = std::env::consts::EXE_SUFFIX;
        let sub_bin = tmp.join("binaries").join(format!("ffmpeg{ext}"));
        std::fs::write(&sub_bin, b"").unwrap();

        // Fallback to binaries/ subfolder when sidecar isn't at exe root
        assert_eq!(
            resolve_bin_from("ffmpeg", None, None, Some(&tmp)),
            sub_bin.to_string_lossy()
        );

        // Sidecar beside exe wins over binaries/ subfolder
        let sidecar = tmp.join(format!("ffmpeg{ext}"));
        std::fs::write(&sidecar, b"").unwrap();
        assert_eq!(
            resolve_bin_from("ffmpeg", None, None, Some(&tmp)),
            sidecar.to_string_lossy()
        );

        // Env wins over sidecar; empty env falls through
        assert_eq!(
            resolve_bin_from("ffmpeg", None, Some("  ".into()), Some(&tmp)),
            sidecar.to_string_lossy()
        );
        assert_eq!(
            resolve_bin_from("ffmpeg", None, Some("/custom/env/ffmpeg".into()), Some(&tmp)),
            "/custom/env/ffmpeg"
        );

        // Explicit Preferences override wins over everything
        assert_eq!(
            resolve_bin_from("ffmpeg", Some("/prefs/ffmpeg".into()), Some("/custom/env/ffmpeg".into()), Some(&tmp)),
            "/prefs/ffmpeg"
        );

        // Fallback to plain binary name (PATH) when no sidecar exists
        let empty = tmp.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        assert_eq!(resolve_bin_from("ffmpeg", None, None, Some(&empty)), "ffmpeg");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn resolve_reports_where_the_binary_came_from() {
        use super::{resolve_bin_info_from, BinSource};
        let tmp = std::env::temp_dir().join(format!("ezedit_media_src_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let sidecar = tmp.join(format!("ffprobe{}", std::env::consts::EXE_SUFFIX));
        std::fs::write(&sidecar, b"").unwrap();

        assert_eq!(resolve_bin_info_from("ffprobe", None, None, Some(&tmp)).1, BinSource::Bundled);
        assert_eq!(resolve_bin_info_from("ffprobe", None, Some("/e/ffprobe".into()), Some(&tmp)).1, BinSource::Env);
        assert_eq!(resolve_bin_info_from("ffprobe", Some("/p/ffprobe".into()), None, Some(&tmp)).1, BinSource::Custom);
        let empty = tmp.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        assert_eq!(resolve_bin_info_from("ffprobe", None, None, Some(&empty)).1, BinSource::Path);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
