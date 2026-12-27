use crate::{
    config::{Config, THEMES},
    model::{Channel, Library, Video, View, clean},
    provider,
    storage::Storage,
};
use anyhow::{Context, Result};
use crossterm::event::{self, Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use image::DynamicImage;
use ratatui::widgets::{ListState, TableState};
use ratatui_image::{
    picker::{Picker, ProtocolType},
    protocol::StatefulProtocol,
};
use std::{
    io::IsTerminal,
    process::{Child, Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Focus {
    Sidebar,
    Videos,
}

#[derive(Clone)]
pub enum InputKind {
    Creator,
    Filter,
    Playlist,
    AddToPlaylist(String),
    Unsubscribe(String),
    RenamePlaylist(String),
    DeletePlaylist(String),
}

pub enum Modal {
    Input(InputKind, String),
    Help(u16),
}

pub struct App {
    pub library: Library,
    pub config: Config,
    pub view: View,
    pub filter: String,
    pub focus: Focus,
    pub sidebar: ListState,
    pub table: TableState,
    pub modal: Option<Modal>,
    pub status: String,
    pub error: bool,
    pub busy: bool,
    pub demo: bool,
    pub quit: bool,
    storage: Option<Storage>,
    receiver: Receiver<WorkerEvent>,
    sender: Sender<WorkerEvent>,
    worker: Option<JoinHandle<()>>,
    cancel: Arc<AtomicBool>,
    player: Option<Player>,
    image_picker: Option<Picker>,
    pub(crate) thumbnail: Option<StatefulProtocol>,
    thumbnail_video_id: Option<String>,
    thumbnail_source: Option<String>,
    thumb_receiver: Receiver<ThumbnailEvent>,
    thumb_sender: Sender<ThumbnailEvent>,
    thumb_worker: Option<JoinHandle<()>>,
    thumb_cancel: Arc<AtomicBool>,
}

struct Player {
    child: Child,
    log: std::fs::File,
}

enum WorkerEvent {
    Progress(String),
    Fetched(Channel, Vec<Video>),
    Failed(String),
    Finished,
    TranscriptFinished(String),
    CommentsFinished(String),
}

enum ThumbnailEvent {
    Loaded {
        video_id: String,
        image: DynamicImage,
        source: String,
    },
    Failed {
        video_id: String,
        error: String,
    },
}

impl App {
    pub fn new(library: Library, config: Config, storage: Option<Storage>, demo: bool) -> Self {
        let (sender, receiver) = mpsc::channel();
        let (thumb_sender, thumb_receiver) = mpsc::channel();
        let mut sidebar = ListState::default();
        sidebar.select(Some(0));
        let mut table = TableState::default();
        table.select(Some(0));
        Self {
            library,
            config,
            view: View::Inbox,
            filter: String::new(),
            focus: Focus::Videos,
            sidebar,
            table,
            modal: None,
            status: if demo {
                "Demo · fictional creators · no network or files touched".into()
            } else {
                "Your creators. Your pace. Press a to add one; ? for help.".into()
            },
            error: false,
            busy: false,
            demo,
            quit: false,
            storage,
            receiver,
            sender,
            worker: None,
            cancel: Arc::new(AtomicBool::new(false)),
            player: None,
            image_picker: None,
            thumbnail: None,
            thumbnail_video_id: None,
            thumbnail_source: None,
            thumb_receiver,
            thumb_sender,
            thumb_worker: None,
            thumb_cancel: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn views(&self) -> Vec<View> {
        let mut views = vec![
            View::Inbox,
            View::Later,
            View::Watched,
            View::All,
            View::Dismissed,
        ];
        views.extend(
            self.library
                .channels
                .iter()
                .map(|c| View::Channel(c.id.clone())),
        );
        views.extend(self.library.playlists.keys().cloned().map(View::Playlist));
        views
    }

    pub fn rows(&self) -> Vec<usize> {
        self.library.visible(&self.view, &self.filter)
    }
    pub fn selected(&self) -> Option<usize> {
        self.table
            .selected()
            .and_then(|i| self.rows().get(i).copied())
    }

    pub fn set_image_picker(&mut self, mut picker: Picker) {
        let protocol = match self.config.image_protocol.as_str() {
            "halfblocks" => ProtocolType::Halfblocks,
            "kitty" => ProtocolType::Kitty,
            "sixel" => ProtocolType::Sixel,
            "iterm2" => ProtocolType::Iterm2,
            _ => {
                let term = std::env::var("TERM").unwrap_or_default();
                let program = std::env::var("TERM_PROGRAM")
                    .unwrap_or_default()
                    .to_lowercase();
                if std::env::var_os("KITTY_WINDOW_ID").is_some()
                    || term.contains("kitty")
                    || program.contains("ghostty")
                {
                    ProtocolType::Kitty
                } else if program.contains("iterm") || program.contains("apple_terminal") {
                    ProtocolType::Iterm2
                } else {
                    ProtocolType::Halfblocks
                }
            }
        };
        picker.set_protocol_type(protocol);
        self.image_picker = Some(picker);
    }

    pub fn message(&mut self, text: impl Into<String>, error: bool) {
        self.status = text.into();
        self.error = error;
    }

    fn save(&self) -> Result<()> {
        if let Some(storage) = &self.storage {
            storage.save(&self.library)?;
        }
        Ok(())
    }

    fn set_view(&mut self, view: View) {
        self.view = view;
        self.table = TableState::default();
        self.table.select(Some(0));
        self.sidebar
            .select(self.views().iter().position(|v| v == &self.view));
    }

    fn clamp_selection(&mut self) {
        let count = self.rows().len();
        self.table.select(if count == 0 {
            None
        } else {
            Some(self.table.selected().unwrap_or(0).min(count - 1))
        });
    }

    pub fn handle(&mut self, key: KeyEvent) -> Result<()> {
        if key.kind == KeyEventKind::Release {
            return Ok(());
        }
        if key.modifiers.contains(KeyModifiers::CONTROL) && key.code == KeyCode::Char('c') {
            self.quit = true;
            return Ok(());
        }
        if self.modal.is_some() {
            return self.handle_modal(key);
        }
        match key.code {
            KeyCode::Char('q') => self.quit = true,
            KeyCode::Char('?') => self.modal = Some(Modal::Help(0)),
            KeyCode::Tab | KeyCode::BackTab => {
                self.focus = if self.focus == Focus::Sidebar {
                    Focus::Videos
                } else {
                    Focus::Sidebar
                }
            }
            KeyCode::Char('h') | KeyCode::Left => self.focus = Focus::Sidebar,
            KeyCode::Char('l') | KeyCode::Right => self.focus = Focus::Videos,
            KeyCode::Char('j') | KeyCode::Down => self.move_selection(1),
            KeyCode::Char('k') | KeyCode::Up => self.move_selection(-1),
            KeyCode::Char('g') | KeyCode::Home => self.edge(false),
            KeyCode::Char('G') | KeyCode::End => self.edge(true),
            KeyCode::Char('1') => self.set_view(View::Inbox),
            KeyCode::Char('2') => self.set_view(View::Later),
            KeyCode::Char('3') => self.set_view(View::Watched),
            KeyCode::Char('4') => self.set_view(View::All),
            KeyCode::Esc => {
                self.filter.clear();
                self.clamp_selection();
            }
            KeyCode::Char('/') => {
                self.modal = Some(Modal::Input(InputKind::Filter, self.filter.clone()))
            }
            KeyCode::Char('a') => {
                self.modal = Some(Modal::Input(InputKind::Creator, String::new()))
            }
            KeyCode::Char('n') => {
                self.modal = Some(Modal::Input(InputKind::Playlist, String::new()))
            }
            KeyCode::Char('p') => {
                if let Some(i) = self.selected() {
                    self.modal = Some(Modal::Input(
                        InputKind::AddToPlaylist(self.library.videos[i].id.clone()),
                        String::new(),
                    ));
                }
            }
            KeyCode::Char('R') => {
                if let View::Playlist(name) = &self.view {
                    self.modal = Some(Modal::Input(
                        InputKind::RenamePlaylist(name.clone()),
                        name.clone(),
                    ));
                }
            }
            KeyCode::Char('D') => {
                if let View::Playlist(name) = &self.view {
                    self.modal = Some(Modal::Input(
                        InputKind::DeletePlaylist(name.clone()),
                        String::new(),
                    ));
                }
            }
            KeyCode::Char('x') => {
                if let View::Playlist(name) = self.view.clone()
                    && let Some(i) = self.selected()
                {
                    self.library
                        .toggle_playlist(&name, &self.library.videos[i].id.clone())?;
                    self.save()?;
                    self.clamp_selection();
                    self.message("Removed from playlist; video kept", false);
                }
            }
            KeyCode::Char('J' | 'K') => {
                if let View::Playlist(name) = self.view.clone() {
                    if !self.filter.is_empty() {
                        self.message("Clear the filter with Esc before reordering", false);
                    } else if let Some(i) = self.selected() {
                        let next = self.library.move_playlist_video(
                            &name,
                            &self.library.videos[i].id.clone(),
                            if key.code == KeyCode::Char('J') {
                                1
                            } else {
                                -1
                            },
                        )?;
                        self.table.select(Some(next));
                        self.save()?;
                    }
                }
            }
            KeyCode::Char('u') if !self.busy => {
                if let View::Channel(id) = &self.view {
                    self.modal = Some(Modal::Input(
                        InputKind::Unsubscribe(id.clone()),
                        String::new(),
                    ));
                } else {
                    self.message("Select a creator in the sidebar first", false);
                }
            }
            KeyCode::Char('r') => {
                let targets = if let View::Channel(id) = &self.view {
                    self.library
                        .channels
                        .iter()
                        .filter(|c| &c.id == id)
                        .map(|c| c.url.clone())
                        .collect()
                } else {
                    self.library
                        .channels
                        .iter()
                        .map(|c| c.url.clone())
                        .collect()
                };
                self.refresh(targets)?;
            }
            KeyCode::Char('c') if self.busy => {
                self.cancel.store(true, Ordering::Relaxed);
                self.message("Cancelling refresh…", false);
            }
            KeyCode::Char('t') => {
                let index = THEMES
                    .iter()
                    .position(|t| *t == self.config.theme)
                    .unwrap_or(0);
                self.config.theme = THEMES[(index + 1) % THEMES.len()].into();
                self.message(
                    format!("Theme: {} (session only)", self.config.theme),
                    false,
                );
            }
            KeyCode::Char('T') => self.export_transcript()?,
            KeyCode::Char('C') => self.export_comments()?,
            KeyCode::Enter if self.focus == Focus::Sidebar => self.focus = Focus::Videos,
            KeyCode::Enter => self.play(false)?,
            KeyCode::Char('A') => self.play(true)?,
            KeyCode::Char('X') => {
                if let Some(player) = &mut self.player {
                    if player.child.try_wait()?.is_none() {
                        player.child.kill()?;
                    }
                    player.child.wait()?;
                    self.player = None;
                    self.message("Player stopped · watched state kept", false);
                }
            }
            KeyCode::Char('s' | 'w' | 'd') => {
                if let Some(i) = self.selected() {
                    let video = &mut self.library.videos[i];
                    let message = match key.code {
                        KeyCode::Char('s') => {
                            video.later = !video.later;
                            if video.later {
                                "Saved to Watch Later"
                            } else {
                                "Removed from Watch Later"
                            }
                        }
                        KeyCode::Char('w') => {
                            video.watched = !video.watched;
                            if video.watched {
                                "Marked watched"
                            } else {
                                "Marked unwatched"
                            }
                        }
                        _ => {
                            video.dismissed = !video.dismissed;
                            if video.dismissed {
                                "Dismissed · restore from Dismissed or All videos"
                            } else {
                                "Restored to inbox if unwatched and subscribed"
                            }
                        }
                    };
                    self.save()?;
                    self.clamp_selection();
                    self.message(message, false);
                }
            }
            _ => {}
        }
        if self.modal.is_some() {
            self.error = false;
        }
        Ok(())
    }

    fn move_selection(&mut self, delta: isize) {
        if self.focus == Focus::Sidebar {
            let views = self.views();
            let next = self
                .sidebar
                .selected()
                .unwrap_or(0)
                .saturating_add_signed(delta)
                .min(views.len().saturating_sub(1));
            self.set_view(views[next].clone());
        } else {
            let count = self.rows().len();
            self.table.select(if count == 0 {
                None
            } else {
                Some(
                    self.table
                        .selected()
                        .unwrap_or(0)
                        .saturating_add_signed(delta)
                        .min(count - 1),
                )
            });
        }
    }

    fn edge(&mut self, end: bool) {
        if self.focus == Focus::Sidebar {
            let views = self.views();
            self.set_view(views[if end { views.len() - 1 } else { 0 }].clone());
        } else {
            let count = self.rows().len();
            self.table.select(if count == 0 {
                None
            } else {
                Some(if end { count - 1 } else { 0 })
            });
        }
    }

    fn handle_modal(&mut self, key: KeyEvent) -> Result<()> {
        let modal = self.modal.take().expect("modal exists");
        let Modal::Input(kind, mut text) = modal else {
            let Modal::Help(mut scroll) = modal else {
                unreachable!()
            };
            match key.code {
                KeyCode::Esc | KeyCode::Enter | KeyCode::Char('q' | '?') => return Ok(()),
                KeyCode::Down | KeyCode::Char('j') => scroll = scroll.saturating_add(1).min(200),
                KeyCode::Up | KeyCode::Char('k') => scroll = scroll.saturating_sub(1),
                KeyCode::PageDown => scroll = scroll.saturating_add(10).min(200),
                KeyCode::PageUp => scroll = scroll.saturating_sub(10),
                KeyCode::Home | KeyCode::Char('g') => scroll = 0,
                _ => {}
            }
            self.modal = Some(Modal::Help(scroll));
            return Ok(());
        };
        match key.code {
            KeyCode::Esc => return Ok(()),
            KeyCode::Enter => {
                let result = match &kind {
                    InputKind::Creator => provider::creator_url(&text).map(Some),
                    InputKind::Filter => {
                        self.filter = text.clone();
                        self.table.select(Some(0));
                        self.clamp_selection();
                        Ok(None)
                    }
                    InputKind::Playlist => self.library.create_playlist(&text).map(|()| {
                        self.set_view(View::Playlist(text.trim().into()));
                        self.message("Playlist created · p adds a selected video", false);
                        None
                    }),
                    InputKind::RenamePlaylist(old) => {
                        self.library.rename_playlist(old, &text).map(|()| {
                            self.set_view(View::Playlist(text.trim().into()));
                            self.message("Playlist renamed", false);
                            None
                        })
                    }
                    InputKind::DeletePlaylist(name) => {
                        if text == "delete" {
                            self.library.playlists.remove(name);
                            self.set_view(View::Inbox);
                            self.message("Playlist deleted; videos kept", false);
                            Ok(None)
                        } else {
                            Err(anyhow::anyhow!("Type delete to confirm, or Esc to cancel"))
                        }
                    }
                    InputKind::AddToPlaylist(id) => {
                        self.library.toggle_playlist(text.trim(), id).map(|added| {
                            self.message(
                                if added {
                                    "Added to playlist"
                                } else {
                                    "Removed from playlist"
                                },
                                false,
                            );
                            None
                        })
                    }
                    InputKind::Unsubscribe(id) => {
                        if text == "remove" {
                            self.library.channels.retain(|c| &c.id != id);
                            self.set_view(View::Inbox);
                            self.message("Creator removed; local videos and playlists kept", false);
                            Ok(None)
                        } else {
                            Err(anyhow::anyhow!("Type remove to confirm, or Esc to cancel"))
                        }
                    }
                };
                match result {
                    Ok(Some(url)) => self.refresh(vec![url])?,
                    Ok(None) => self.save()?,
                    Err(e) => {
                        self.message(format!("{e:#}"), true);
                        self.modal = Some(Modal::Input(kind, text));
                    }
                }
                return Ok(());
            }
            KeyCode::Backspace => {
                text.pop();
            }
            KeyCode::Char('u') if key.modifiers.contains(KeyModifiers::CONTROL) => text.clear(),
            KeyCode::Char(c)
                if !c.is_control()
                    && !key
                        .modifiers
                        .intersects(KeyModifiers::CONTROL | KeyModifiers::ALT)
                    && text.chars().count() < 500 =>
            {
                text.push(c)
            }
            _ => {}
        }
        self.modal = Some(Modal::Input(kind, text));
        Ok(())
    }

    fn export_comments(&mut self) -> Result<()> {
        if self.demo {
            self.message(
                "Comment export is disabled in the fictional offline demo",
                false,
            );
            return Ok(());
        }
        if self.busy {
            self.message("Another background job is running · c to cancel", false);
            return Ok(());
        }
        let Some(index) = self.selected() else {
            self.message("Select a video first", false);
            return Ok(());
        };
        let Some(storage) = &self.storage else {
            return Ok(());
        };
        let video = self.library.videos[index].clone();
        let output_dir = storage.data_dir().join("comments");
        let config = self.config.clone();
        let sender = self.sender.clone();
        let cancel = self.cancel.clone();
        self.cancel.store(false, Ordering::Relaxed);
        self.busy = true;
        self.message(
            "Fetching comments explicitly · capped by comments_limit",
            false,
        );
        self.worker = Some(thread::spawn(move || {
            match provider::export_comments(&config, &video, &output_dir, &cancel) {
                Ok(path) => {
                    let _ = sender.send(WorkerEvent::CommentsFinished(path.display().to_string()));
                }
                Err(error) => {
                    let _ = sender.send(WorkerEvent::Failed(format!(
                        "Comment export failed: {error:#}"
                    )));
                }
            }
        }));
        Ok(())
    }

    fn export_transcript(&mut self) -> Result<()> {
        if self.demo {
            self.message(
                "Transcript export is disabled in the fictional offline demo",
                false,
            );
            return Ok(());
        }
        if self.busy {
            self.message("Another background job is running · c to cancel", false);
            return Ok(());
        }
        let Some(index) = self.selected() else {
            self.message("Select a video first", false);
            return Ok(());
        };
        let Some(storage) = &self.storage else {
            return Ok(());
        };
        let video = self.library.videos[index].clone();
        let output_dir = storage.data_dir().join("transcripts");
        let config = self.config.clone();
        let sender = self.sender.clone();
        let cancel = self.cancel.clone();
        self.cancel.store(false, Ordering::Relaxed);
        self.busy = true;
        self.message(
            "Fetching captions explicitly · no summary will run unless configured",
            false,
        );
        self.worker = Some(thread::spawn(move || {
            let result = provider::export_transcript(&config, &video, &output_dir, &cancel)
                .and_then(|path| {
                    if let Some(script) = &config.transcript_script {
                        provider::run_script(&config, script, &path, &video, &cancel)?;
                    }
                    Ok(path)
                });
            match result {
                Ok(path) => {
                    let _ =
                        sender.send(WorkerEvent::TranscriptFinished(path.display().to_string()));
                }
                Err(error) => {
                    let _ = sender.send(WorkerEvent::Failed(format!(
                        "Transcript export failed: {error:#}"
                    )));
                }
            }
        }));
        Ok(())
    }

    fn prepare_thumbnail(&mut self) {
        if self.config.thumbnail_mode == "off" || self.image_picker.is_none() {
            self.thumbnail = None;
            self.thumbnail_source = None;
            return;
        }
        let Some(index) = self.selected() else {
            self.thumbnail = None;
            self.thumbnail_source = None;
            return;
        };
        let video = self.library.videos[index].clone();
        let key = format!("{}:{}", self.config.thumbnail_mode, video.id);
        if self.thumbnail_video_id.as_deref() == Some(&key) {
            return;
        }
        self.thumbnail_video_id = Some(key);
        self.thumbnail = None;
        self.thumbnail_source = None;
        self.thumb_cancel.store(true, Ordering::Relaxed);
        if let Some(worker) = self.thumb_worker.take() {
            let _ = worker.join();
        }
        self.thumb_cancel.store(false, Ordering::Relaxed);
        let sender = self.thumb_sender.clone();
        let mode = self.config.thumbnail_mode.clone();
        let curl_path = self.config.curl.clone();
        let thumb_cancel = self.thumb_cancel.clone();
        let cache_dir = self
            .storage
            .as_ref()
            .map(|storage| storage.data_dir().to_path_buf())
            .unwrap_or_default();
        self.thumb_worker = Some(thread::spawn(move || {
            match provider::load_thumbnail(&video, &mode, &cache_dir, &curl_path, &thumb_cancel) {
                Ok((image, source)) => {
                    let _ = sender.send(ThumbnailEvent::Loaded {
                        video_id: video.id,
                        image,
                        source,
                    });
                }
                Err(error) => {
                    let _ = sender.send(ThumbnailEvent::Failed {
                        video_id: video.id,
                        error: error.to_string(),
                    });
                }
            }
        }));
    }

    fn refresh(&mut self, targets: Vec<String>) -> Result<()> {
        if self.demo {
            self.message(
                "Demo is offline. Start without --demo to add your own creators.",
                false,
            );
            return Ok(());
        }
        if self.busy {
            self.message("Refresh already running · c to cancel", false);
            return Ok(());
        }
        if targets.is_empty() {
            self.message("No creators yet · a to add one", false);
            return Ok(());
        }
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
        self.cancel.store(false, Ordering::Relaxed);
        self.busy = true;
        self.message("Starting explicit refresh…", false);
        let config = self.config.clone();
        let sender = self.sender.clone();
        let cancel = self.cancel.clone();
        self.worker = Some(thread::spawn(move || {
            let count = targets.len();
            for (i, url) in targets.iter().enumerate() {
                if cancel.load(Ordering::Relaxed) {
                    let _ = sender.send(WorkerEvent::Failed("Refresh cancelled".into()));
                    return;
                }
                let _ = sender.send(WorkerEvent::Progress(format!(
                    "Refreshing {}/{} · {}",
                    i + 1,
                    count,
                    url
                )));
                match provider::fetch(&config, url, &cancel) {
                    Ok((channel, videos)) => {
                        if sender.send(WorkerEvent::Fetched(channel, videos)).is_err() {
                            return;
                        }
                    }
                    Err(e) => {
                        let _ = sender.send(WorkerEvent::Failed(format!("Refresh stopped: {e:#}")));
                        return;
                    }
                }
            }
            let _ = sender.send(WorkerEvent::Finished);
        }));
        Ok(())
    }

    pub fn poll(&mut self) -> Result<()> {
        while let Ok(message) = self.thumb_receiver.try_recv() {
            match message {
                ThumbnailEvent::Loaded {
                    video_id,
                    image,
                    source,
                } => {
                    if self
                        .thumbnail_video_id
                        .as_deref()
                        .is_some_and(|key| key.ends_with(&format!(":{video_id}")))
                        && let Some(picker) = &self.image_picker
                    {
                        self.thumbnail = Some(picker.new_resize_protocol(image));
                        self.thumbnail_source = Some(source);
                    }
                }
                ThumbnailEvent::Failed { video_id, error } => {
                    if self
                        .thumbnail_video_id
                        .as_deref()
                        .is_some_and(|key| key.ends_with(&format!(":{video_id}")))
                    {
                        self.thumbnail_source = Some(error);
                    }
                }
            }
        }
        while let Ok(message) = self.receiver.try_recv() {
            match message {
                WorkerEvent::Progress(text) => self.message(text, false),
                WorkerEvent::Fetched(channel, videos) => {
                    self.library.merge(channel, videos);
                    self.save()?;
                    self.clamp_selection();
                }
                WorkerEvent::Failed(text) => {
                    self.busy = false;
                    self.message(text, true);
                }
                WorkerEvent::Finished => {
                    self.busy = false;
                    self.message(
                        "Refresh complete · finite recent uploads only · no recommendations",
                        false,
                    );
                }
                WorkerEvent::TranscriptFinished(path) => {
                    self.busy = false;
                    self.message(format!("Transcript saved: {path}"), false);
                }
                WorkerEvent::CommentsFinished(path) => {
                    self.busy = false;
                    self.message(format!("Comments saved: {path}"), false);
                }
            }
        }
        if let Some(player) = &mut self.player {
            if player.log.metadata()?.len() > 16 * 1024 * 1024 {
                let _ = player.child.kill();
                let _ = player.child.wait();
                self.player = None;
                self.message("Player stopped: diagnostic output exceeded 16 MiB", true);
            } else if let Some(status) = player.child.try_wait()? {
                let text = if status.success() {
                    "Player closed · watched state changes only when you press w".into()
                } else {
                    format!(
                        "mpv exited with {status}: {}",
                        provider::read_tail(&mut player.log, 1600)?
                    )
                };
                self.player = None;
                self.message(text, !status.success());
            }
        }
        self.prepare_thumbnail();
        Ok(())
    }

    fn play(&mut self, audio: bool) -> Result<()> {
        if self.demo {
            self.message("Playback is disabled in the fictional offline demo", false);
            return Ok(());
        }
        if self.player.is_some() {
            self.message(
                "A player is already open · close it before starting another video",
                false,
            );
            return Ok(());
        }
        let Some(index) = self.selected() else {
            return Ok(());
        };
        let video = &self.library.videos[index];
        let log = tempfile::tempfile()?;
        let mut command = Command::new(&self.config.mpv);
        command.args([
            "--no-config",
            "--no-terminal",
            "--ytdl=yes",
            "--ytdl-raw-options=ignore-config=",
            "--keep-open=no",
            "--cache=yes",
            "--network-timeout=15",
        ]);
        command.arg(format!(
            "--ytdl-format={}",
            if audio {
                "bestaudio/best"
            } else {
                &self.config.format
            }
        ));
        command.arg(format!(
            "--script-opts-append=ytdl_hook-ytdl_path={}",
            self.config.yt_dlp
        ));
        if audio {
            command.arg("--no-video");
        }
        command
            .arg("--")
            .arg(video.url())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log.try_clone()?);
        match command.spawn() {
            Ok(child) => {
                self.player = Some(Player { child, log });
                self.message(
                    "Player starting · press w yourself when you've watched it",
                    false,
                );
            }
            Err(e) => self.message(
                format!("Could not start mpv: {e}. Check the configured binary path."),
                true,
            ),
        }
        Ok(())
    }
}

impl Drop for App {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
        if let Some(player) = &mut self.player {
            let _ = player.child.kill();
            let _ = player.child.wait();
        }
        self.thumb_cancel.store(true, Ordering::Relaxed);
        if let Some(worker) = self.thumb_worker.take() {
            let _ = worker.join();
        }
    }
}

pub fn run(mut app: App) -> Result<()> {
    anyhow::ensure!(
        std::io::stdin().is_terminal() && std::io::stdout().is_terminal(),
        "TUI needs a terminal; use --demo --snapshot 110x30 for a plain-text preview"
    );
    let mut terminal = ratatui::try_init().context("Initialize terminal")?;
    if app.config.thumbnail_mode != "off" {
        // Avoid terminal capability queries: some terminals consume user keystrokes while answering them.
        // `auto` selects a safe protocol from environment; image_protocol can force one explicitly.
        app.set_image_picker(Picker::halfblocks());
    }
    struct Restore;
    impl Drop for Restore {
        fn drop(&mut self) {
            let _ = crossterm::execute!(std::io::stdout(), event::DisableBracketedPaste);
            ratatui::restore();
        }
    }
    let _restore = Restore;
    crossterm::execute!(std::io::stdout(), event::EnableBracketedPaste)?;
    while !app.quit {
        app.poll()?;
        terminal.draw(|frame| crate::ui::draw(frame, &mut app))?;
        if event::poll(Duration::from_millis(80))? {
            match event::read()? {
                Event::Key(key) => app.handle(key)?,
                Event::Paste(text) => {
                    if let Some(Modal::Input(_, input)) = &mut app.modal {
                        let remaining = 500usize.saturating_sub(input.chars().count());
                        input.push_str(&clean(&text, remaining));
                    }
                }
                _ => {}
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn key(code: KeyCode) -> KeyEvent {
        KeyEvent::new(code, KeyModifiers::NONE)
    }
    #[test]
    fn actions_do_not_mark_playback_watched_and_input_can_cancel() {
        let mut a = App::new(crate::model::demo(), Config::default(), None, true);
        a.handle(key(KeyCode::Enter)).unwrap();
        assert!(!a.library.videos[0].watched);
        a.handle(key(KeyCode::Char('s'))).unwrap();
        assert!(a.library.videos[0].later);
        a.handle(key(KeyCode::Char('w'))).unwrap();
        assert!(a.library.videos[0].watched);
        a.handle(key(KeyCode::Char('a'))).unwrap();
        a.handle(key(KeyCode::Char('猫'))).unwrap();
        a.handle(key(KeyCode::Esc)).unwrap();
        assert!(a.modal.is_none());
        assert!(!a.busy);
    }
    #[test]
    fn dismissed_is_reversible_and_filter_local() {
        let mut a = App::new(crate::model::demo(), Config::default(), None, true);
        a.handle(key(KeyCode::Char('d'))).unwrap();
        assert_eq!(a.rows().len(), 6);
        a.set_view(View::Dismissed);
        assert_eq!(a.rows().len(), 1);
        a.handle(key(KeyCode::Char('d'))).unwrap();
        assert!(a.rows().is_empty());
        a.set_view(View::All);
        a.handle(key(KeyCode::Char('/'))).unwrap();
        for c in "river".chars() {
            a.handle(key(KeyCode::Char(c))).unwrap();
        }
        a.handle(key(KeyCode::Enter)).unwrap();
        assert_eq!(a.rows().len(), 1);
        assert!(!a.busy);
    }
}
