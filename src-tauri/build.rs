use std::path::{Path, PathBuf};

fn find_in_path(exe_name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    std::env::split_paths(&path_var)
        .map(|dir| dir.join(exe_name))
        .find(|p| p.is_file())
}

fn find_winget_bin(exe_name: &str) -> Option<PathBuf> {
    let local_app = std::env::var_os("LOCALAPPDATA")?;
    let packages = PathBuf::from(local_app).join("Microsoft\\WinGet\\Packages");
    let entries = std::fs::read_dir(packages).ok()?;
    for pkg in entries.flatten() {
        let name = pkg.file_name();
        if !name.to_string_lossy().starts_with("Gyan.FFmpeg") {
            continue;
        }
        if let Ok(sub) = std::fs::read_dir(pkg.path()) {
            for build in sub.flatten() {
                let candidate = build.path().join("bin").join(exe_name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn find_sibling_bin(bin_dir: &Path, name: &str, ext: &str) -> Option<PathBuf> {
    let plain = bin_dir.join(format!("{name}{ext}"));
    if plain.is_file() {
        return Some(plain);
    }
    let prefix = format!("{name}-");
    let entries = std::fs::read_dir(bin_dir).ok()?;
    entries
        .flatten()
        .map(|e| e.path())
        .find(|p| {
            p.is_file()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|s| s.starts_with(&prefix) && (ext.is_empty() || s.ends_with(ext)))
                    .unwrap_or(false)
        })
}

fn ensure_sidecars() {
    let Ok(target) = std::env::var("TARGET") else {
        return;
    };
    let ext = if target.contains("windows") { ".exe" } else { "" };
    let bin_dir = Path::new("binaries");
    let _ = std::fs::create_dir_all(bin_dir);

    for (name, env_key) in [("ffmpeg", "EZEDIT_FFMPEG"), ("ffprobe", "EZEDIT_FFPROBE")] {
        let dest = bin_dir.join(format!("{name}-{target}{ext}"));
        if dest.is_file() {
            continue;
        }
        let exe_name = format!("{name}{ext}");
        let src = std::env::var_os(env_key)
            .map(PathBuf::from)
            .filter(|p| p.is_file())
            .or_else(|| find_sibling_bin(bin_dir, name, ext))
            .or_else(|| find_in_path(&exe_name))
            .or_else(|| if target.contains("windows") { find_winget_bin(&exe_name) } else { None });

        if let Some(src_path) = src {
            if std::fs::hard_link(&src_path, &dest).is_err() {
                let _ = std::fs::copy(&src_path, &dest);
            }
        } else {
            println!(
                "cargo:warning=Missing bundled {name} binary at {}. Install FFmpeg or place the binary manually.",
                dest.display()
            );
        }
    }
}

fn main() {
    // Re-embed the Windows exe icon whenever the icon files change.
    println!("cargo:rerun-if-changed=icons");
    ensure_sidecars();
    tauri_build::build()
}
