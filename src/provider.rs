use crate::{
    config::Config,
    model::{Channel, Video, clean, now, valid_channel_id, valid_video_id},
};
use anyhow::{Context, Result, bail, ensure};
use image::DynamicImage;
use serde_json::Value;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use url::Url;

const OUTPUT_LIMIT: u64 = 16 * 1024 * 1024;
const THUMBNAIL_LIMIT: u64 = 8 * 1024 * 1024;

pub fn creator_url(input: &str) -> Result<String> {
    let input = input.trim();
    if valid_channel_id(input) {
        return Ok(format!("https://www.youtube.com/channel/{input}/videos"));
    }
    if let Some(handle) = input.strip_prefix('@') {
        ensure!(valid_slug(handle), "Invalid creator handle");
        let mut url = Url::parse("https://www.youtube.com")?;
        url.set_path(&format!("/@{handle}/videos"));
        return Ok(url.into());
    }
    let url = Url::parse(input)
        .context("Enter @handle, a UC channel ID, or an https://www.youtube.com channel URL")?;
    ensure!(
        url.scheme() == "https"
            && matches!(
                url.host_str(),
                Some("youtube.com" | "www.youtube.com" | "m.youtube.com")
            ),
        "Only HTTPS YouTube creator URLs are accepted"
    );
    ensure!(
        url.username().is_empty() && url.password().is_none() && url.port().is_none(),
        "Credentials and custom ports are not allowed"
    );
    let mut parts: Vec<_> = url.path().trim_matches('/').split('/').collect();
    if parts.last() == Some(&"videos") {
        parts.pop();
    }
    let path = match parts.as_slice() {
        [handle] if handle.starts_with('@') && valid_slug(&handle[1..]) => format!("/{handle}"),
        ["channel", id] if valid_channel_id(id) => format!("/channel/{id}"),
        [kind @ ("c" | "user"), slug] if valid_slug(slug) => format!("/{kind}/{slug}"),
        _ => bail!("Use a creator URL, not a video, playlist, search, or feed URL"),
    };
    Ok(format!("https://www.youtube.com{path}/videos"))
}

fn valid_slug(value: &str) -> bool {
    !value.is_empty()
        && value.chars().count() <= 100
        && value
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

pub fn fetch(
    config: &Config,
    input: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<(Channel, Vec<Video>)> {
    let url = creator_url(input)?;
    let mut command = Command::new(&config.yt_dlp);
    if config.metadata == "fast" {
        command.arg("--flat-playlist");
    }
    command.args([
        "--ignore-config",
        "--no-warnings",
        "--skip-download",
        "--dump-single-json",
        "--socket-timeout",
        "15",
        "--retries",
        "1",
        "--extractor-retries",
        "1",
        "--playlist-end",
        &config.videos_per_creator.to_string(),
        "--extractor-args",
        "youtubetab:approximate_date",
        "--",
        &url,
    ]);
    let bytes = run_bounded(&mut command, config.timeout_seconds, cancel)?;
    parse(&bytes)
}

pub fn parse(bytes: &[u8]) -> Result<(Channel, Vec<Video>)> {
    let root: Value = serde_json::from_slice(bytes).context("yt-dlp returned invalid JSON")?;
    let id = root["channel_id"]
        .as_str()
        .or_else(|| root["id"].as_str())
        .context("No channel ID returned")?;
    ensure!(
        valid_channel_id(id),
        "yt-dlp returned an invalid channel identity"
    );
    let name = clean(
        root["channel"]
            .as_str()
            .or_else(|| root["uploader"].as_str())
            .unwrap_or(id),
        200,
    );
    let time = now();
    let channel = Channel {
        id: id.into(),
        name: name.clone(),
        url: format!("https://www.youtube.com/channel/{id}"),
        refreshed_at: time,
    };
    let entries = root["entries"]
        .as_array()
        .context("No creator upload list returned")?;
    let mut videos = Vec::new();
    for entry in entries {
        let Some(video_id) = entry["id"].as_str().filter(|id| valid_video_id(id)) else {
            continue;
        };
        if videos.iter().any(|v: &Video| v.id == video_id) {
            continue;
        }
        let duration = entry["duration"]
            .as_f64()
            .filter(|n| n.is_finite() && *n >= 0.0 && *n <= u32::MAX as f64)
            .map(|n| n as u64);
        videos.push(Video {
            id: video_id.into(),
            channel_id: id.into(),
            channel: name.clone(),
            title: clean(entry["title"].as_str().unwrap_or("Untitled video"), 500),
            duration,
            published: entry["timestamp"].as_i64().filter(|n| *n > 0),
            description: entry["description"].as_str().map(|s| clean(s, 10_000)),
            view_count: entry["view_count"].as_u64(),
            like_count: entry["like_count"].as_u64(),
            comment_count: entry["comment_count"].as_u64(),
            thumbnail_url: entry["thumbnail"].as_str().map(|s| clean(s, 2_000)),
            dearrow_thumbnail_url: None,
            details_fetched_at: None,
            discovered_at: time,
            watched: false,
            later: false,
            dismissed: false,
            decision: None,
            note: None,
            extra: Default::default(),
        });
    }
    Ok((channel, videos))
}

pub fn load_thumbnail(
    video: &Video,
    mode: &str,
    cache_dir: &Path,
    curl_path: &str,
    cancel: &Arc<AtomicBool>,
) -> Result<(DynamicImage, String)> {
    ensure!(
        matches!(mode, "url" | "dearrow"),
        "Thumbnail mode is disabled"
    );
    let thumbnails = cache_dir.join("thumbnails");
    std::fs::create_dir_all(&thumbnails)?;
    let cache = thumbnails.join(format!("{}-{mode}.img", video.id));
    if let Ok(bytes) = std::fs::read(&cache) {
        if let Ok(image) = image::load_from_memory(&bytes) {
            return Ok((image, "cache".into()));
        }
        let _ = std::fs::remove_file(&cache);
    }
    let mut urls = Vec::new();
    if mode == "dearrow" {
        urls.push(format!(
            "https://dearrow.ajay.app/api/thumbnail/{}",
            video.id
        ));
    }
    urls.push(
        video
            .thumbnail_url
            .clone()
            .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", video.id)),
    );
    let mut last_error = String::from("no thumbnail URL");
    for url in urls {
        let parsed = Url::parse(&url);
        if parsed
            .as_ref()
            .ok()
            .and_then(Url::host_str)
            .is_none_or(|host| {
                !matches!(
                    host,
                    "dearrow.ajay.app" | "i.ytimg.com" | "img.youtube.com" | "ytimg.com"
                )
            })
        {
            last_error = "thumbnail host rejected".into();
            continue;
        }
        let tmp = tempfile::NamedTempFile::new_in(&thumbnails)?;
        let mut command = Command::new(curl_path);
        command.args([
            "--fail",
            "--location",
            "--silent",
            "--show-error",
            "--connect-timeout",
            "10",
            "--max-time",
            "15",
            "--proto",
            "=https",
            "--max-filesize",
            &THUMBNAIL_LIMIT.to_string(),
            "--output",
            tmp.path().to_string_lossy().as_ref(),
            "--",
            &url,
        ]);
        if let Err(error) = run_bounded(&mut command, 20, cancel) {
            last_error = error.to_string();
            continue;
        }
        let bytes = std::fs::read(tmp.path())?;
        if bytes.len() as u64 > THUMBNAIL_LIMIT {
            last_error = "thumbnail exceeds 8 MiB".into();
            continue;
        }
        match image::load_from_memory(&bytes) {
            Ok(image) => {
                tmp.persist(&cache)
                    .map_err(|error| anyhow::anyhow!("cache thumbnail: {error}"))?;
                return Ok((image, url));
            }
            Err(error) => last_error = format!("invalid thumbnail image: {error}"),
        }
    }
    bail!("thumbnail unavailable: {last_error}")
}

pub fn export_transcript(
    config: &Config,
    video: &Video,
    output_dir: &Path,
    cancel: &Arc<AtomicBool>,
) -> Result<PathBuf> {
    std::fs::create_dir_all(output_dir)?;
    let prefix = output_dir.join(&video.id);
    let template = format!("{}.%(ext)s", prefix.display());
    let mut command = Command::new(&config.yt_dlp);
    command.args([
        "--ignore-config",
        "--no-warnings",
        "--skip-download",
        "--write-subs",
        "--write-auto-subs",
        "--sub-langs",
        "en.*,en",
        "--sub-format",
        "vtt",
        "--output",
        &template,
        "--",
        &video.url(),
    ]);
    run_bounded(&mut command, config.timeout_seconds, cancel)?;
    let mut candidates = std::fs::read_dir(output_dir)?
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| {
            let path = entry.path();
            let name = path.file_name()?.to_str()?;
            (name.starts_with(&format!("{}.", video.id)) && name.ends_with(".vtt")).then_some(path)
        })
        .collect::<Vec<_>>();
    candidates.sort();
    let source = candidates
        .into_iter()
        .next()
        .context("yt-dlp returned no English captions for this video")?;
    let text = vtt_to_text(&std::fs::read_to_string(&source)?);
    ensure!(!text.trim().is_empty(), "Caption file was empty");
    let output = output_dir.join(format!("{}.txt", video.id));
    std::fs::write(
        &output,
        format!(
            "Title: {}\nChannel: {}\nURL: {}\n\n{}\n",
            video.title,
            video.channel,
            video.url(),
            text
        ),
    )?;
    Ok(output)
}

fn vtt_to_text(input: &str) -> String {
    let mut lines = Vec::new();
    for raw in input.lines() {
        let line = raw.trim();
        if line.is_empty()
            || line == "WEBVTT"
            || line.starts_with("NOTE")
            || line.contains("-->")
            || line.chars().all(|c| c.is_ascii_digit())
        {
            continue;
        }
        let clean = line
            .replace("<i>", "")
            .replace("</i>", "")
            .replace("<b>", "")
            .replace("</b>", "");
        if lines.last() != Some(&clean) {
            lines.push(clean);
        }
    }
    lines.join("\n")
}

pub fn export_comments(
    config: &Config,
    video: &Video,
    output_dir: &Path,
    cancel: &Arc<AtomicBool>,
) -> Result<PathBuf> {
    std::fs::create_dir_all(output_dir)?;
    let mut command = Command::new(&config.yt_dlp);
    command.args([
        "--ignore-config",
        "--no-warnings",
        "--skip-download",
        "--write-comments",
        "--dump-single-json",
        "--no-playlist",
        "--socket-timeout",
        "15",
        "--retries",
        "1",
        "--",
        &video.url(),
    ]);
    let bytes = run_bounded(&mut command, config.timeout_seconds, cancel)?;
    let root: Value =
        serde_json::from_slice(&bytes).context("yt-dlp returned invalid comment JSON")?;
    let comments = root["comments"]
        .as_array()
        .context("No comments were returned")?;
    let output = output_dir.join(format!("{}-comments.txt", video.id));
    let mut text = format!("Title: {}\nURL: {}\n\n", video.title, video.url());
    for comment in comments.iter().take(config.comments_limit) {
        let author = clean(comment["author"].as_str().unwrap_or("Unknown author"), 200);
        let body = clean(comment["text"].as_str().unwrap_or(""), 2_000);
        if !body.is_empty() {
            text.push_str(&format!(
                "{author}  ·  {} likes\n{body}\n\n",
                comment["like_count"].as_u64().unwrap_or(0)
            ));
        }
    }
    ensure!(
        text.lines().count() > 3,
        "Comments were unavailable or empty"
    );
    std::fs::write(&output, text)?;
    Ok(output)
}

pub fn run_script(
    config: &Config,
    script: &str,
    transcript: &Path,
    video: &Video,
    cancel: &Arc<AtomicBool>,
) -> Result<()> {
    let mut command = Command::new(script);
    command.args([transcript.to_string_lossy().as_ref(), video.url().as_str()]);
    run_bounded(&mut command, config.timeout_seconds, cancel)?;
    Ok(())
}

pub fn run_bounded(
    command: &mut Command,
    timeout: u64,
    cancel: &Arc<AtomicBool>,
) -> Result<Vec<u8>> {
    let mut stdout = tempfile::tempfile()?;
    let mut stderr = tempfile::tempfile()?;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(stdout.try_clone()?)
        .stderr(stderr.try_clone()?)
        .spawn()
        .context("Could not start yt-dlp; check the configured binary path")?;
    let start = Instant::now();
    loop {
        let cancelled = cancel.load(Ordering::Relaxed);
        let timed_out = start.elapsed() >= Duration::from_secs(timeout);
        let too_large =
            stdout.metadata()?.len() > OUTPUT_LIMIT || stderr.metadata()?.len() > OUTPUT_LIMIT;
        if cancelled || timed_out || too_large {
            let _ = child.kill();
            let _ = child.wait();
            if cancelled {
                bail!("Refresh cancelled");
            }
            if timed_out {
                bail!("yt-dlp exceeded the {timeout}s timeout; cached videos are unchanged");
            }
            bail!("yt-dlp output exceeded the 16 MiB limit");
        }
        if let Some(status) = child.try_wait()? {
            if !status.success() {
                bail!(
                    "yt-dlp exited with {status}: {}",
                    read_tail(&mut stderr, 1600)?
                );
            }
            stdout.seek(SeekFrom::Start(0))?;
            let mut data = Vec::new();
            stdout.take(OUTPUT_LIMIT).read_to_end(&mut data)?;
            return Ok(data);
        }
        thread::sleep(Duration::from_millis(40));
    }
}

pub fn read_tail(file: &mut File, limit: u64) -> Result<String> {
    let len = file.metadata()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(limit)))?;
    let mut data = Vec::new();
    file.take(limit).read_to_end(&mut data)?;
    Ok(clean(&String::from_utf8_lossy(&data), limit as usize))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restricts_network_targets() {
        assert_eq!(
            creator_url(" @maker ").unwrap(),
            "https://www.youtube.com/@maker/videos"
        );
        assert_eq!(
            creator_url("https://youtube.com/@maker/videos?view=0").unwrap(),
            "https://www.youtube.com/@maker/videos"
        );
        for input in [
            "https://youtube.com.evil.test/@x",
            "http://youtube.com/@x",
            "https://user@youtube.com/@x",
            "https://youtube.com:444/@x",
            "https://youtube.com/watch?v=abcdefghijk",
            "ytsearch:cats",
            "--exec=bad",
            "https://127.0.0.1/@x",
            "https://youtube.com/@x%2f..",
            "@x/../../feed",
        ] {
            assert!(creator_url(input).is_err(), "{input}");
        }
    }
    #[test]
    fn handles_nulls_duplicates_and_untrusted_titles() {
        let (c, v) = parse(br#"{"channel_id":"UC0000000000000000000001","channel":"Maker","entries":[null,{"id":"abcdefghijk","title":"A\u001b title","duration":62.5,"description":"A description","view_count":1200,"like_count":42,"comment_count":7,"thumbnail":"https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"},{"id":"abcdefghijk"},{"id":"--exec=bad"}]}"#).unwrap();
        assert_eq!(c.name, "Maker");
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].title, "A title");
        assert_eq!(v[0].duration_label(), "1:02");
        assert_eq!(v[0].published, None);
        assert_eq!(v[0].view_count, Some(1200));
        assert_eq!(v[0].like_count, Some(42));
        assert_eq!(v[0].comment_count, Some(7));
        assert_eq!(v[0].description.as_deref(), Some("A description"));
        assert!(
            v[0].thumbnail_url
                .as_deref()
                .unwrap()
                .starts_with("https://")
        );
        assert_eq!(
            vtt_to_text("WEBVTT\n\n00:00 --> 00:01\n<i>Hello</i>\n\n00:01 --> 00:02\nHello"),
            "Hello"
        );
        assert!(parse(b"{}").is_err());
    }
    #[cfg(unix)]
    #[test]
    fn thumbnails_are_downloaded_decoded_cached_and_reused() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let fixture = dir.path().join("fixture.png");
        image::DynamicImage::new_rgb8(2, 2).save(&fixture).unwrap();
        let curl = dir.path().join("fake-curl");
        std::fs::write(&curl, format!("#!/bin/sh\nout=''\nwhile [ \"$#\" -gt 0 ]; do if [ \"$1\" = \"--output\" ]; then shift; out=\"$1\"; fi; shift; done\ncp '{}' \"$out\"\n", fixture.display())).unwrap();
        std::fs::set_permissions(&curl, std::fs::Permissions::from_mode(0o700)).unwrap();
        let video = crate::model::demo().videos[0].clone();
        let cancel = Arc::new(AtomicBool::new(false));
        let (_, source) =
            load_thumbnail(&video, "url", dir.path(), curl.to_str().unwrap(), &cancel).unwrap();
        assert!(source.starts_with("https://"));
        assert!(dir.path().join("thumbnails/demo0000000-url.img").exists());
        let (_, source) =
            load_thumbnail(&video, "url", dir.path(), "/missing/curl", &cancel).unwrap();
        assert_eq!(source, "cache");
    }

    #[cfg(unix)]
    #[test]
    fn process_failure_timeout_and_cancel_are_bounded() {
        let cancel = Arc::new(AtomicBool::new(false));
        let mut success = Command::new("/bin/sh");
        success.args(["-c", "printf hello"]);
        assert_eq!(run_bounded(&mut success, 2, &cancel).unwrap(), b"hello");
        let mut failure = Command::new("/bin/sh");
        failure.args(["-c", "printf denied >&2; exit 3"]);
        assert!(
            run_bounded(&mut failure, 2, &cancel)
                .unwrap_err()
                .to_string()
                .contains("denied")
        );
        let mut slow = Command::new("/bin/sleep");
        slow.arg("5");
        assert!(
            run_bounded(&mut slow, 0, &cancel)
                .unwrap_err()
                .to_string()
                .contains("timeout")
        );
        cancel.store(true, Ordering::Relaxed);
        let mut slow = Command::new("/bin/sleep");
        slow.arg("5");
        assert!(
            run_bounded(&mut slow, 5, &cancel)
                .unwrap_err()
                .to_string()
                .contains("cancelled")
        );
    }
}
