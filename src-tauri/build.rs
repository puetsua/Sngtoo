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
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build()
}
