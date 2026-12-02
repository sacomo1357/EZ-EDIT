use serde::Serialize;
use serde_json::Value;
use std::path::Path;
use std::process::Command;

/// Allows overriding binaries with EZEDIT_FFMPEG / EZEDIT_FFPROBE; defaults to PATH lookup.
pub fn ffmpeg_bin() -> String {
    std::env::var("EZEDIT_FFMPEG").unwrap_or_else(|_| "ffmpeg".into())
}

pub fn ffprobe_bin() -> String {
    std::env::var("EZEDIT_FFPROBE").unwrap_or_else(|_| "ffprobe".into())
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
