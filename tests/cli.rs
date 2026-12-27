use std::process::Command;

fn binary() -> Command {
    Command::new(env!("CARGO_BIN_EXE_ytui-legacy-import"))
}

#[test]
fn imports_legacy_tables_into_the_requested_library() {
    let dir = tempfile::tempdir().unwrap();
    let legacy = dir.path().join("legacy");
    let data = dir.path().join("data");
    std::fs::create_dir(&legacy).unwrap();
    std::fs::write(
        legacy.join("subscriptions.tsv"),
        "UC0000000000000000000001\tAlpha\n",
    )
    .unwrap();
    std::fs::write(
        legacy.join("watch-later.tsv"),
        "abcdefghijk\tA video\t1:02\tAlpha\t0\t1700000000\n",
    )
    .unwrap();

    let output = binary()
        .arg("--legacy-dir")
        .arg(legacy)
        .arg("--data-dir")
        .arg(&data)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        String::from_utf8_lossy(&output.stdout).contains("1 creator(s), 1 Watch Later video(s)")
    );
    let library: serde_json::Value =
        serde_json::from_slice(&std::fs::read(data.join("library.json")).unwrap()).unwrap();
    assert_eq!(library["channels"][0]["name"], "Alpha");
    assert_eq!(library["videos"][0]["id"], "abcdefghijk");
}

#[test]
fn refuses_to_start_the_removed_tui_or_overwrite_corrupt_library() {
    let output = binary().arg("--demo").output().unwrap();
    assert!(!output.status.success());

    let dir = tempfile::tempdir().unwrap();
    let legacy = dir.path().join("legacy");
    std::fs::create_dir(&legacy).unwrap();
    std::fs::write(legacy.join("subscriptions.tsv"), "").unwrap();
    std::fs::write(legacy.join("watch-later.tsv"), "").unwrap();
    let library_path = dir.path().join("library.json");
    std::fs::write(&library_path, "broken").unwrap();
    let output = binary()
        .arg("--legacy-dir")
        .arg(legacy)
        .arg("--data-dir")
        .arg(dir.path())
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert_eq!(std::fs::read_to_string(library_path).unwrap(), "broken");
}
