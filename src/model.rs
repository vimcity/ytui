use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Channel {
    pub id: String,
    pub name: String,
    pub url: String,
    pub refreshed_at: u64,
}

/// The user's deliberate decision about a video. This is local intent, never
/// derived from playback or recommendations. `None` means undecided.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Decision {
    Watch,
    Read,
    Do,
    Skip,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Video {
    pub id: String,
    pub channel_id: String,
    pub channel: String,
    pub title: String,
    pub duration: Option<u64>,
    pub published: Option<i64>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub view_count: Option<u64>,
    #[serde(default)]
    pub like_count: Option<u64>,
    #[serde(default)]
    pub comment_count: Option<u64>,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    #[serde(default)]
    pub dearrow_thumbnail_url: Option<String>,
    #[serde(default)]
    pub details_fetched_at: Option<u64>,
    pub discovered_at: u64,
    pub watched: bool,
    pub later: bool,
    pub dismissed: bool,
    #[serde(default)]
    pub decision: Option<Decision>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Video {
    pub fn url(&self) -> String {
        format!("https://www.youtube.com/watch?v={}", self.id)
    }

    pub fn stats_label(&self) -> String {
        let compact = |value: Option<u64>| -> String {
            let Some(value) = value else {
                return "?".into();
            };
            if value >= 1_000_000_000 {
                format!("{:.1}B", value as f64 / 1_000_000_000.0)
            } else if value >= 1_000_000 {
                format!("{:.1}M", value as f64 / 1_000_000.0)
            } else if value >= 1_000 {
                format!("{:.1}K", value as f64 / 1_000.0)
            } else {
                value.to_string()
            }
        };
        format!(
            "{} views  ·  {} likes  ·  {} comments",
            compact(self.view_count),
            compact(self.like_count),
            compact(self.comment_count)
        )
    }

    pub fn duration_label(&self) -> String {
        match self.duration {
            Some(s) if s >= 3600 => format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60),
            Some(s) => format!("{}:{:02}", s / 60, s % 60),
            None => "--:--".into(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Library {
    pub schema_version: u32,
    pub channels: Vec<Channel>,
    pub videos: Vec<Video>,
    pub playlists: BTreeMap<String, Vec<String>>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

impl Default for Library {
    fn default() -> Self {
        Self {
            schema_version: 1,
            channels: vec![],
            videos: vec![],
            playlists: BTreeMap::new(),
            extra: BTreeMap::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum View {
    Inbox,
    Later,
    Watched,
    All,
    Dismissed,
    Channel(String),
    Playlist(String),
}

impl View {
    pub fn title<'a>(&'a self, library: &'a Library) -> &'a str {
        match self {
            Self::Inbox => "Inbox",
            Self::Later => "Watch Later",
            Self::Watched => "Watched",
            Self::All => "All videos",
            Self::Dismissed => "Dismissed",
            Self::Channel(id) => library
                .channels
                .iter()
                .find(|c| &c.id == id)
                .map_or("Creator", |c| &c.name),
            Self::Playlist(name) => name,
        }
    }
}

impl Library {
    pub fn validate(&self) -> Result<()> {
        ensure!(
            self.schema_version == 1,
            "Unsupported library version {}; refusing to modify it",
            self.schema_version
        );
        let mut ids = HashSet::new();
        for v in &self.videos {
            ensure!(
                valid_video_id(&v.id)
                    && (v.channel_id.is_empty() || valid_channel_id(&v.channel_id)),
                "Invalid stored video identity"
            );
            ensure!(ids.insert(&v.id), "Duplicate stored video ID");
            if let Some(note) = &v.note {
                ensure!(note.chars().count() <= 2000, "Stored note is too long");
                ensure!(
                    clean(note, 2000) == *note,
                    "Stored note contains control or bidi-override characters"
                );
            }
        }
        let mut channels = HashSet::new();
        for c in &self.channels {
            ensure!(valid_channel_id(&c.id), "Invalid stored channel identity");
            ensure!(channels.insert(&c.id), "Duplicate stored channel ID");
        }
        for (name, entries) in &self.playlists {
            ensure!(valid_playlist_name(name), "Invalid playlist name");
            let unique: HashSet<_> = entries.iter().collect();
            ensure!(unique.len() == entries.len(), "Duplicate playlist entry");
            ensure!(
                entries.iter().all(|id| ids.contains(id)),
                "Playlist references a missing video"
            );
        }
        Ok(())
    }

    pub fn merge(&mut self, channel: Channel, videos: Vec<Video>) {
        if let Some(existing) = self.channels.iter_mut().find(|c| c.id == channel.id) {
            *existing = channel;
        } else {
            self.channels.push(channel);
        }
        for video in videos {
            if let Some(existing) = self.videos.iter_mut().find(|v| v.id == video.id) {
                let (watched, later, dismissed, discovered_at, decision, note, extra) = (
                    existing.watched,
                    existing.later,
                    existing.dismissed,
                    existing.discovered_at,
                    existing.decision,
                    existing.note.clone(),
                    existing.extra.clone(),
                );
                *existing = video;
                existing.watched = watched;
                existing.later = later;
                existing.dismissed = dismissed;
                existing.discovered_at = discovered_at;
                existing.decision = decision;
                existing.note = note;
                existing.extra.extend(extra);
            } else {
                self.videos.push(video);
            }
        }
    }

    pub fn visible(&self, view: &View, filter: &str) -> Vec<usize> {
        let query = filter.to_lowercase();
        let mut rows: Vec<_> = self
            .videos
            .iter()
            .enumerate()
            .filter(|(_, v)| {
                let in_view = match view {
                    View::Inbox => {
                        !v.watched
                            && !v.dismissed
                            && self.channels.iter().any(|c| c.id == v.channel_id)
                    }
                    View::Later => v.later,
                    View::Watched => v.watched,
                    View::All => true,
                    View::Dismissed => v.dismissed,
                    View::Channel(id) => &v.channel_id == id,
                    View::Playlist(name) => self
                        .playlists
                        .get(name)
                        .is_some_and(|ids| ids.contains(&v.id)),
                };
                in_view
                    && (query.is_empty()
                        || format!("{} {}", v.title, v.channel)
                            .to_lowercase()
                            .contains(&query))
            })
            .map(|(i, _)| i)
            .collect();
        if let View::Playlist(name) = view {
            if let Some(ids) = self.playlists.get(name) {
                rows.sort_by_key(|&i| ids.iter().position(|id| id == &self.videos[i].id));
            }
        } else {
            rows.sort_by(|&a, &b| {
                let a = &self.videos[a];
                let b = &self.videos[b];
                b.published
                    .cmp(&a.published)
                    .then(b.discovered_at.cmp(&a.discovered_at))
                    .then(a.channel.cmp(&b.channel))
                    .then(a.id.cmp(&b.id))
            });
        }
        rows
    }

    pub fn create_playlist(&mut self, name: &str) -> Result<()> {
        let name = name.trim();
        ensure!(
            valid_playlist_name(name),
            "Use a playlist name of 1–60 characters without control characters"
        );
        ensure!(
            !self.playlists.contains_key(name),
            "Playlist already exists"
        );
        self.playlists.insert(name.into(), vec![]);
        Ok(())
    }

    pub fn rename_playlist(&mut self, old: &str, new: &str) -> Result<()> {
        let new = new.trim();
        ensure!(
            valid_playlist_name(new),
            "Use a playlist name of 1–60 characters without control characters"
        );
        ensure!(self.playlists.contains_key(old), "Playlist not found");
        if old == new {
            return Ok(());
        }
        ensure!(!self.playlists.contains_key(new), "Playlist already exists");
        let ids = self.playlists.remove(old).expect("playlist exists");
        self.playlists.insert(new.into(), ids);
        Ok(())
    }

    pub fn move_playlist_video(
        &mut self,
        name: &str,
        video_id: &str,
        delta: isize,
    ) -> Result<usize> {
        let ids = self
            .playlists
            .get_mut(name)
            .ok_or_else(|| anyhow::anyhow!("Playlist not found"))?;
        let old = ids
            .iter()
            .position(|id| id == video_id)
            .ok_or_else(|| anyhow::anyhow!("Video not in playlist"))?;
        let new = old.saturating_add_signed(delta).min(ids.len() - 1);
        ids.swap(old, new);
        Ok(new)
    }

    pub fn toggle_playlist(&mut self, name: &str, video_id: &str) -> Result<bool> {
        ensure!(
            self.videos.iter().any(|v| v.id == video_id),
            "Video not found"
        );
        let ids = self
            .playlists
            .get_mut(name)
            .ok_or_else(|| anyhow::anyhow!("Playlist not found; create it with n"))?;
        if ids.iter().any(|id| id == video_id) {
            ids.retain(|id| id != video_id);
            Ok(false)
        } else {
            ids.push(video_id.into());
            Ok(true)
        }
    }
}

#[derive(Default, Debug, PartialEq, Eq)]
pub struct LegacyImportSummary {
    pub channels_added: usize,
    pub videos_added: usize,
    pub videos_updated: usize,
    pub skipped_rows: usize,
}

pub fn import_legacy_tsv(
    library: &mut Library,
    subscriptions: &std::path::Path,
    watch_later: &std::path::Path,
) -> Result<LegacyImportSummary> {
    const ORPHAN_CHANNEL: &str = "UC0000000000000000000099";
    let read_source = |path: &std::path::Path| -> Result<Option<String>> {
        match std::fs::read_to_string(path) {
            Ok(text) => Ok(Some(text)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    };
    let subscriptions_text = read_source(subscriptions)?;
    let watch_later_text = read_source(watch_later)?;
    ensure!(
        subscriptions_text.is_some() || watch_later_text.is_some(),
        "No legacy TSV files found; library left unchanged"
    );
    let mut summary = LegacyImportSummary::default();
    let mut names: std::collections::HashMap<String, String> = library
        .channels
        .iter()
        .map(|c| (c.name.trim().to_lowercase(), c.id.clone()))
        .collect();
    if let Some(text) = subscriptions_text {
        for line in text
            .lines()
            .filter(|line| !line.trim().is_empty() && !line.trim_start().starts_with('#'))
        {
            let fields: Vec<_> = line.split('\t').collect();
            if fields.len() < 2 || !valid_channel_id(fields[0].trim()) {
                summary.skipped_rows += 1;
                continue;
            }
            let id = fields[0].trim().to_string();
            let name = clean(fields[1].trim(), 200);
            if name.is_empty() || library.channels.iter().any(|channel| channel.id == id) {
                if let Some(channel) = library.channels.iter().find(|channel| channel.id == id) {
                    names.insert(channel.name.to_lowercase(), id);
                }
                continue;
            }
            let url = format!("https://www.youtube.com/channel/{id}/videos");
            names.insert(name.to_lowercase(), id.clone());
            library.channels.push(Channel {
                id,
                name,
                url,
                refreshed_at: 0,
            });
            summary.channels_added += 1;
        }
    }
    if let Some(text) = watch_later_text {
        for line in text
            .lines()
            .filter(|line| !line.trim().is_empty() && !line.trim_start().starts_with('#'))
        {
            let fields: Vec<_> = line.splitn(8, '\t').collect();
            if fields.len() < 6 || !valid_video_id(fields[0].trim()) {
                summary.skipped_rows += 1;
                continue;
            }
            let id = fields[0].trim();
            if let Some(video) = library.videos.iter_mut().find(|video| video.id == id) {
                video.later = true;
                summary.videos_updated += 1;
                continue;
            }
            let title = clean(fields[1], 500);
            let channel = clean(fields[3].trim(), 200);
            if title.is_empty() {
                summary.skipped_rows += 1;
                continue;
            }
            let channel_id = names
                .get(&channel.to_lowercase())
                .cloned()
                .unwrap_or_else(|| ORPHAN_CHANNEL.into());
            library.videos.push(Video {
                id: id.into(),
                channel_id,
                channel,
                title,
                duration: parse_duration(fields[2]),
                published: fields[5]
                    .parse::<i64>()
                    .ok()
                    .filter(|timestamp| *timestamp > 0),
                description: None,
                view_count: fields[4].parse::<u64>().ok(),
                like_count: None,
                comment_count: None,
                thumbnail_url: Some(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg")),
                dearrow_thumbnail_url: None,
                details_fetched_at: None,
                discovered_at: now(),
                watched: false,
                later: true,
                dismissed: false,
                decision: None,
                note: None,
                extra: BTreeMap::new(),
            });
            summary.videos_added += 1;
        }
    }
    library.validate()?;
    Ok(summary)
}

fn parse_duration(value: &str) -> Option<u64> {
    let parts: Vec<_> = value.trim().split(':').collect();
    if !(1..=3).contains(&parts.len()) {
        return None;
    }
    let mut seconds = 0u64;
    for (index, part) in parts.iter().enumerate() {
        let value = part.parse::<u64>().ok()?;
        if index > 0 && value >= 60 {
            return None;
        }
        seconds = seconds.checked_mul(60)?.checked_add(value)?;
    }
    Some(seconds)
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn valid_video_id(id: &str) -> bool {
    id.len() == 11
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn valid_channel_id(id: &str) -> bool {
    id.len() == 24
        && id.starts_with("UC")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn valid_playlist_name(name: &str) -> bool {
    !name.trim().is_empty() && name.chars().count() <= 60 && !name.chars().any(char::is_control)
}

pub fn clean(text: &str, max: usize) -> String {
    text.chars()
        .filter(|c| {
            !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .take(max)
        .collect()
}

pub fn demo() -> Library {
    let mut library = Library::default();
    let creators = [
        ("The Quiet Workshop", "UC0000000000000000000001"),
        ("Field Notes", "UC0000000000000000000002"),
        ("Small Hours", "UC0000000000000000000003"),
    ];
    let titles = [
        (0, "Making something slowly, and finishing it", 1284),
        (1, "A walk without a destination", 942),
        (2, "Sketchbook tour: the pages I almost threw away", 1731),
        (0, "Building a reading chair from reclaimed wood", 2260),
        (1, "The sound of a city before it wakes up", 518),
        (2, "Learning to notice light again", 1102),
        (0, "Tools are not the work", 684),
        (1, "An afternoon by the river", 1440),
    ];
    for (name, id) in creators {
        library.channels.push(Channel {
            id: id.into(),
            name: name.into(),
            url: format!("https://www.youtube.com/channel/{id}"),
            refreshed_at: 0,
        });
    }
    for (i, (creator, title, duration)) in titles.into_iter().enumerate() {
        library.videos.push(Video {
            id: format!("demo{i:07}"),
            channel_id: creators[creator].1.into(),
            channel: creators[creator].0.into(),
            title: title.into(),
            duration: Some(duration),
            published: Some(1_700_000_000 - i as i64 * 86400),
            description: Some("A fictional description for the offline demo. It is intentionally short so the selected panel stays calm.".into()),
            view_count: Some(12_400 + i as u64 * 2_310), like_count: Some(740 + i as u64 * 91), comment_count: Some(42 + i as u64),
            thumbnail_url: Some(format!("https://i.ytimg.com/vi/demo{i:07}/hqdefault.jpg")), dearrow_thumbnail_url: None,
            details_fetched_at: None,
            discovered_at: 1_700_000_000,
            watched: i == 6,
            later: i == 2 || i == 3,
            dismissed: false,
            decision: None,
            note: None,
                extra: BTreeMap::new(),
        });
    }
    library.playlists.insert(
        "Slow afternoons".into(),
        vec![library.videos[1].id.clone(), library.videos[7].id.clone()],
    );
    library
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refresh_preserves_user_state() {
        let mut l = demo();
        l.validate().unwrap();
        l.videos[0].watched = true;
        l.videos[0].later = true;
        l.videos[0].dismissed = true;
        let mut updated = l.videos[0].clone();
        updated.watched = false;
        updated.later = false;
        updated.dismissed = false;
        updated.title = "Updated".into();
        l.merge(l.channels[0].clone(), vec![updated]);
        assert_eq!(l.videos.len(), 8);
        assert!(l.videos[0].watched && l.videos[0].later && l.videos[0].dismissed);
        assert_eq!(l.videos[0].title, "Updated");
    }
    #[test]
    fn inbox_is_explicit_and_finite() {
        let mut l = demo();
        assert_eq!(l.visible(&View::Inbox, "").len(), 7);
        l.channels.clear();
        assert!(l.visible(&View::Inbox, "").is_empty());
        assert_eq!(l.visible(&View::Later, "").len(), 2);
        assert_eq!(l.visible(&View::All, "SKETCHBOOK").len(), 1);
    }
    #[test]
    fn playlists_are_local_ordered_and_deduplicated() {
        let mut l = demo();
        assert!(l.create_playlist("  ").is_err());
        l.create_playlist("Art").unwrap();
        assert!(l.create_playlist("Art").is_err());
        let id = l.videos[0].id.clone();
        assert!(l.toggle_playlist("Art", &id).unwrap());
        assert!(!l.toggle_playlist("Art", &id).unwrap());
        assert!(l.playlists["Art"].is_empty());
        assert!(l.toggle_playlist("Art", "missing").is_err());
        let id2 = l.videos[1].id.clone();
        l.toggle_playlist("Art", &id).unwrap();
        l.toggle_playlist("Art", &id2).unwrap();
        assert_eq!(l.move_playlist_video("Art", &id2, -1).unwrap(), 0);
        assert_eq!(l.playlists["Art"], vec![id2, id]);
        l.rename_playlist("Art", "Painting").unwrap();
        assert!(!l.playlists.contains_key("Art"));
        assert!(l.rename_playlist("Painting", "Slow afternoons").is_err());
    }
    #[test]
    fn imports_legacy_tsv_without_mutating_source_shape() {
        let dir = tempfile::tempdir().unwrap();
        let subscriptions = dir.path().join("subscriptions.tsv");
        let watch_later = dir.path().join("watch-later.tsv");
        std::fs::write(
            &subscriptions,
            "# comment\nUC0000000000000000000001\tMaker\tMaker\n",
        )
        .unwrap();
        std::fs::write(
            &watch_later,
            "abcdefghijk\tA saved video\t1:02\tMaker\t1234\t1700000000\tignored display\n",
        )
        .unwrap();
        let before = std::fs::read_to_string(&subscriptions).unwrap();
        let mut library = Library::default();
        let summary = import_legacy_tsv(&mut library, &subscriptions, &watch_later).unwrap();
        assert_eq!(summary.channels_added, 1);
        assert_eq!(summary.videos_added, 1);
        assert_eq!(library.videos[0].duration, Some(62));
        assert!(library.videos[0].later);
        assert_eq!(std::fs::read_to_string(&subscriptions).unwrap(), before);
        let summary = import_legacy_tsv(&mut library, &subscriptions, &watch_later).unwrap();
        assert_eq!(summary.videos_updated, 1);
        assert_eq!(library.videos.len(), 1);
        assert_eq!(parse_duration("4491"), Some(4491));
        assert_eq!(parse_duration("1:14:51"), Some(4491));
        assert_eq!(parse_duration("1:99"), None);
        assert_eq!(parse_duration("18446744073709551615:59:59"), None);
        assert!(
            import_legacy_tsv(
                &mut library,
                &dir.path().join("missing1"),
                &dir.path().join("missing2")
            )
            .is_err()
        );
    }

    #[test]
    fn unknown_import_identity_and_extension_fields_roundtrip() {
        let mut l = demo();
        l.videos[0].channel_id.clear();
        l.videos[0]
            .extra
            .insert("liked".into(), serde_json::json!(true));
        l.videos[0].extra.insert(
            "history_events".into(),
            serde_json::json!(["2025-01-01T00:00:00.000Z"]),
        );
        l.extra.insert(
            "future_annotation".into(),
            serde_json::json!({"keep": true}),
        );
        l.validate().unwrap();
        let mut refreshed = l.videos[0].clone();
        refreshed.channel_id = l.channels[0].id.clone();
        refreshed.extra.clear();
        l.merge(l.channels[0].clone(), vec![refreshed]);
        let roundtrip: Library = serde_json::from_str(&serde_json::to_string(&l).unwrap()).unwrap();
        assert_eq!(roundtrip.videos[0].extra["liked"], true);
        assert_eq!(roundtrip.extra["future_annotation"]["keep"], true);
    }

    #[test]
    fn rejects_future_schema_and_terminal_controls() {
        let mut l = demo();
        l.schema_version = 2;
        assert!(l.validate().is_err());
        assert_eq!(clean("hello\x1b\n\u{202e}world", 100), "helloworld");
    }

    #[test]
    fn decisions_and_notes_are_local_and_survive_refresh() {
        let mut l = demo();
        l.videos[0].decision = Some(Decision::Do);
        l.videos[0].note = Some("Do this today".into());
        l.validate().unwrap();
        // A refreshed remote entry must not erase the user's decision or note.
        let mut updated = l.videos[0].clone();
        updated.decision = None;
        updated.note = None;
        updated.title = "Updated".into();
        l.merge(l.channels[0].clone(), vec![updated]);
        assert_eq!(l.videos[0].decision, Some(Decision::Do));
        assert_eq!(l.videos[0].note.as_deref(), Some("Do this today"));
        // Round-trips through serde with the exact JSON keys.
        let json = serde_json::to_string(&l.videos[0]).unwrap();
        assert!(json.contains("\"decision\":\"do\""), "{json}");
        // Control characters in a note are rejected.
        let mut bad = demo();
        bad.videos[1].note = Some("ok\u{202e}bad".into());
        assert!(bad.validate().is_err());
    }
}
