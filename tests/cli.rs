use std::process::Command;

fn binary() -> Command {
    Command::new(env!("CARGO_BIN_EXE_ytui"))
}

#[test]
fn demo_is_offline_even_with_invalid_environment() {
    let output = binary()
        .args(["--demo", "--snapshot", "110x30"])
        .env_remove("HOME")
        .env("XDG_CONFIG_HOME", "relative-invalid-path")
        .env("XDG_DATA_HOME", "relative-invalid-path")
        .env("PATH", "/nonexistent")
        .output()
        .unwrap();
    assert!(output.status.success());
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(text.contains("[DEMO]"));
    assert!(text.contains("Making something slowly"));
    assert!(text.contains("Watch Later"));
}

#[test]
fn rejects_invalid_cli_and_themes() {
    for args in [
        vec!["--demo", "--snapshot", "0x10"],
        vec!["--demo", "--snapshot", "500x30"],
        vec!["--demo", "--theme", "invalid", "--snapshot", "80x24"],
        vec!["--demo", "--data-dir", "/tmp/not-used"],
    ] {
        assert!(!binary().args(args).output().unwrap().status.success());
    }
}

#[test]
fn corrupted_library_is_never_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("library.json");
    std::fs::write(&path, "broken").unwrap();
    let output = binary()
        .arg("--data-dir")
        .arg(dir.path())
        .arg("--config")
        .arg(dir.path().join("absent.toml"))
        .args(["--snapshot", "100x30"])
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("left untouched"));
    assert_eq!(std::fs::read_to_string(path).unwrap(), "broken");
}

#[test]
fn normal_startup_is_empty_and_never_needs_a_downloader() {
    let dir = tempfile::tempdir().unwrap();
    let output = binary()
        .arg("--data-dir")
        .arg(dir.path())
        .arg("--config")
        .arg(dir.path().join("absent.toml"))
        .args(["--snapshot", "110x30"])
        .env("PATH", "/nonexistent")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).contains("Start with someone"));
    assert!(!dir.path().join("library.json").exists());
}

#[test]
fn noninteractive_launch_does_not_leave_terminal_codes() {
    let output = binary().arg("--demo").output().unwrap();
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
    assert!(String::from_utf8_lossy(&output.stderr).contains("TUI needs a terminal"));
}
