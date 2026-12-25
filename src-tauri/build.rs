use std::path::PathBuf;
use std::process::Command;

fn git(args: &[&str]) -> Option<String> {
    let out = Command::new("git").args(args).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!s.is_empty()).then_some(s)
}

fn watch_git_path(path: &str) {
    let p = PathBuf::from(path);
    let resolved = std::fs::canonicalize(&p).unwrap_or_else(|_| {
        std::env::current_dir().map(|cwd| cwd.join(&p)).unwrap_or(p)
    });
    // Watching a nonexistent path makes cargo rerun this script (and
    // recompile the crate) on every build, so only watch existing files.
    if resolved.exists() {
        println!("cargo:rerun-if-changed={}", resolved.display());
    }
}

fn main() {
    let hash = git(&["rev-parse", "--short=7", "HEAD"]).unwrap_or_else(|| "unknown".to_string());
    println!("cargo:rustc-env=SNGTOO_GIT_HASH={hash}");

    let dev_build = matches!(
        std::env::var("SNGTOO_DEV_BUILD")
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .as_str(),
        "1" | "true" | "yes"
    );
    println!("cargo:rustc-env=SNGTOO_DEV_BUILD={}", if dev_build { "1" } else { "0" });
    println!("cargo:rerun-if-env-changed=SNGTOO_DEV_BUILD");

    let dev_version = git(&["describe", "--tags", "--abbrev=0", "--match", "[0-9]*.[0-9]*.[0-9]*"])
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| env!("CARGO_PKG_VERSION").to_string());
    println!("cargo:rustc-env=SNGTOO_DEV_VERSION={dev_version}");

    if let Some(head) = git(&["rev-parse", "--git-path", "HEAD"]) {
        watch_git_path(&head);
    }
    if let Some(ref_name) = git(&["symbolic-ref", "-q", "HEAD"]) {
        if let Some(ref_path) = git(&["rev-parse", "--git-path", &ref_name]) {
            watch_git_path(&ref_path);
        }
    }
    if let Some(packed_refs) = git(&["rev-parse", "--git-path", "packed-refs"]) {
        watch_git_path(&packed_refs);
    }
    if let Some(common_dir) = git(&["rev-parse", "--git-common-dir"]) {
        watch_git_path(&format!("{common_dir}/packed-refs"));
    }
    if let Some(tags_dir) = git(&["rev-parse", "--git-path", "refs/tags"]) {
        watch_git_path(&tags_dir);
    }
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build()
}
