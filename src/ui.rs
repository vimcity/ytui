use crate::{
    app::{App, Focus, InputKind, Modal},
    config::Palette,
    model::{View, clean},
};
use ratatui::{
    Frame,
    layout::{Constraint, Layout, Rect},
    style::{Modifier, Style},
    text::{Line, Span, Text},
    widgets::{
        Block, BorderType, Borders, Cell, Clear, List, ListItem, Paragraph, Row, Table, Wrap,
    },
};
use ratatui_image::{Resize, StatefulImage};

pub fn draw(frame: &mut Frame, app: &mut App) {
    let area = frame.area();
    let p = app
        .config
        .palette()
        .expect("config validated before drawing");
    frame.render_widget(
        Block::default().style(Style::default().bg(p.background).fg(p.text)),
        area,
    );
    if area.width < 36 || area.height < 10 {
        frame.render_widget(
            Paragraph::new(
                "ytui\nA little more room, please.\nMinimum: 36 columns × 10 rows\nq to quit",
            )
            .style(Style::default().fg(p.text))
            .wrap(Wrap { trim: false }),
            area,
        );
        return;
    }
    let sections = Layout::vertical([
        Constraint::Length(3),
        Constraint::Min(3),
        Constraint::Length(3),
        Constraint::Length(2),
    ])
    .split(area);
    let heading = Line::from(vec![
        Span::styled("  ytui ", Style::default().fg(p.accent).bold()),
        Span::styled(" /  a little less noise", Style::default().fg(p.muted)),
        Span::styled(
            if app.demo { "    [DEMO]" } else { "" },
            Style::default().fg(p.warning),
        ),
    ]);
    frame.render_widget(
        Paragraph::new(vec![
            heading,
            Line::from(Span::styled(
                "  Only the people you chose. Nothing trying to keep you here.",
                Style::default().fg(p.muted),
            )),
        ]),
        sections[0],
    );
    let body = if area.width >= 76 {
        let columns =
            Layout::horizontal([Constraint::Length(26), Constraint::Min(35)]).split(sections[1]);
        sidebar(frame, app, columns[0], p);
        columns[1]
    } else {
        sections[1]
    };
    let content = if body.height >= 17 {
        let parts = Layout::vertical([Constraint::Min(8), Constraint::Length(8)]).split(body);
        details(frame, app, parts[1], p);
        parts[0]
    } else {
        body
    };
    videos(frame, app, content, p);
    let status = format!(
        "  {}{}",
        if app.busy {
            "[working] "
        } else if app.error {
            "[error] "
        } else {
            ""
        },
        clean(&app.status, 2000)
    );
    frame.render_widget(
        Paragraph::new(status)
            .style(Style::default().fg(if app.error { p.warning } else { p.muted }))
            .wrap(Wrap { trim: true }),
        sections[2],
    );
    frame.render_widget(Paragraph::new(if area.width >= 90 { "  a add creator   r refresh   / filter   enter play   s later   w watched   d dismiss   ? help   q quit" } else { "  a add  / filter  tab views  ? help  q quit" }).style(Style::default().bg(p.panel).fg(p.text)), sections[3]);
    if let Some(modal) = &app.modal {
        match modal {
            Modal::Help(scroll) => help(frame, app, area, p, *scroll),
            Modal::Input(kind, text) => input(frame, app, kind, text, area, p),
        }
    }
}

fn panel(title: impl Into<Line<'static>>, p: Palette, focused: bool) -> Block<'static> {
    Block::default()
        .title(title)
        .borders(Borders::ALL)
        .border_type(BorderType::Rounded)
        .border_style(Style::default().fg(if focused { p.accent } else { p.border }))
        .style(Style::default().bg(p.background).fg(p.text))
}

fn sidebar(frame: &mut Frame, app: &mut App, area: Rect, p: Palette) {
    let items: Vec<_> = app
        .views()
        .iter()
        .map(|view| {
            let (prefix, label) = match view {
                View::Inbox => ("1", "Inbox".into()),
                View::Later => ("2", "Watch Later".into()),
                View::Watched => ("3", "Watched".into()),
                View::All => ("4", "All videos".into()),
                View::Dismissed => (" ", "Dismissed".into()),
                View::Channel(_) => ("·", clean(view.title(&app.library), 50)),
                View::Playlist(name) => ("#", clean(name, 60)),
            };
            ListItem::new(Line::from(vec![
                Span::styled(format!(" {prefix} "), Style::default().fg(p.muted)),
                Span::raw(label),
            ]))
        })
        .collect();
    let widget = List::new(items)
        .block(panel(" Your library ", p, app.focus == Focus::Sidebar))
        .highlight_style(
            Style::default()
                .bg(p.panel)
                .fg(p.accent)
                .add_modifier(Modifier::BOLD),
        );
    frame.render_stateful_widget(widget, area, &mut app.sidebar);
}

fn videos(frame: &mut Frame, app: &mut App, area: Rect, p: Palette) {
    let indices = app.rows();
    let name = clean(app.view.title(&app.library), 100);
    let title = format!(
        " {name} · {} {}",
        indices.len(),
        if app.filter.is_empty() {
            String::new()
        } else {
            format!(" / {} ", clean(&app.filter, 60))
        }
    );
    let block = panel(title, p, app.focus == Focus::Videos);
    if indices.is_empty() {
        let message = if !app.filter.is_empty() {
            "No matches in your library.\n\nEsc clears the local filter. This never searches YouTube."
        } else if app.library.channels.is_empty() && app.view == View::Inbox {
            "Start with someone you actually want to watch.\n\nPress a and enter a creator's @handle or channel URL.\nWe'll fetch a small, finite set of their recent uploads.\n\nNo recommendations. No autoplay. No account needed."
        } else {
            "You're all caught up here.\n\nThere's no next page waiting for you.\nGo make something, or choose another view.\n\na adds a creator · r explicitly checks for uploads"
        };
        frame.render_widget(
            Paragraph::new(message)
                .block(block)
                .style(Style::default().fg(p.muted))
                .wrap(Wrap { trim: true }),
            area,
        );
        return;
    }
    let rows: Vec<_> = indices
        .iter()
        .map(|&i| {
            let v = &app.library.videos[i];
            let marker = if v.watched {
                "✓"
            } else if v.dismissed {
                "–"
            } else {
                "·"
            };
            let metadata = format!(
                "{}  ·  {}{}",
                clean(&v.channel, 100),
                age_label(
                    v.published,
                    if app.demo {
                        1_700_000_000
                    } else {
                        crate::model::now()
                    }
                ),
                if v.later { "  ·  saved for later" } else { "" }
            );
            Row::new(vec![
                Cell::from(marker).style(Style::default().fg(if v.watched {
                    p.green
                } else {
                    p.muted
                })),
                Cell::from(Text::from(vec![
                    Line::from(clean(&v.title, 500)),
                    Line::from(Span::styled(metadata, Style::default().fg(p.muted))),
                ])),
                Cell::from(v.duration_label()).style(Style::default().fg(p.muted)),
            ])
            .height(3)
        })
        .collect();
    let table = Table::new(
        rows,
        [
            Constraint::Length(2),
            Constraint::Min(15),
            Constraint::Length(9),
        ],
    )
    .block(block)
    .column_spacing(1)
    .row_highlight_style(Style::default().bg(p.panel).fg(p.text))
    .highlight_symbol("▎");
    frame.render_stateful_widget(table, area, &mut app.table);
}

fn age_label(published: Option<i64>, current: u64) -> String {
    let Some(timestamp) = published.and_then(|t| u64::try_from(t).ok()) else {
        return "date unknown".into();
    };
    if timestamp > current {
        return "scheduled".into();
    }
    let days = current.saturating_sub(timestamp) / 86400;
    match days {
        0 => "~today".into(),
        1..=29 => format!("~{days}d ago"),
        30..=364 => format!("~{}mo ago", days / 30),
        _ => format!("~{}y ago", days / 365),
    }
}

fn details(frame: &mut Frame, app: &mut App, area: Rect, p: Palette) {
    let text = if let Some(index) = app.selected() {
        let v = &app.library.videos[index];
        let published = if v.published.is_some() {
            "Release date approximate"
        } else {
            "Release date unknown"
        };
        let mut lines = vec![
            Line::from(Span::styled(
                clean(&v.title, 500),
                Style::default().fg(p.accent),
            )),
            Line::from(format!(
                "{}  ·  {}  ·  {}",
                clean(&v.channel, 100),
                v.duration_label(),
                if v.watched { "watched" } else { "unwatched" }
            )),
            Line::from(Span::styled(
                format!("{}  ·  {}", v.stats_label(), published),
                Style::default().fg(p.muted),
            )),
            Line::from(Span::styled(v.url(), Style::default().fg(p.muted))),
        ];
        if let Some(description) = &v.description {
            lines.push(Line::from(Span::styled(
                clean(description, 260),
                Style::default().fg(p.text),
            )));
        }
        if app.config.thumbnail_mode != "off" {
            let thumbnail = if app.config.thumbnail_mode == "dearrow" {
                v.dearrow_thumbnail_url
                    .as_ref()
                    .or(v.thumbnail_url.as_ref())
            } else {
                v.thumbnail_url.as_ref()
            };
            lines.push(Line::from(Span::styled(
                format!(
                    "thumbnail: {}",
                    thumbnail.map_or("unavailable", String::as_str)
                ),
                Style::default().fg(p.muted),
            )));
        }
        lines
    } else {
        vec![Line::from("A quiet place for things worth your attention.")]
    };
    let block = panel(" Selected ", p, false);
    let inner = block.inner(area);
    frame.render_widget(block, area);
    let (text_area, image_area) = if app.thumbnail.is_some() && inner.width >= 55 {
        let columns =
            Layout::horizontal([Constraint::Min(25), Constraint::Length(32)]).split(inner);
        (columns[0], Some(columns[1]))
    } else {
        (inner, None)
    };
    frame.render_widget(Paragraph::new(text).wrap(Wrap { trim: true }), text_area);
    if let (Some(image_area), Some(thumbnail)) = (image_area, app.thumbnail.as_mut()) {
        frame.render_stateful_widget(
            StatefulImage::default().resize(Resize::Fit(None)),
            image_area,
            thumbnail,
        );
    }
}

fn centered(area: Rect, width: u16, height: u16) -> Rect {
    let width = width.min(area.width.saturating_sub(2));
    let height = height.min(area.height.saturating_sub(2));
    Rect::new(
        area.x + (area.width - width) / 2,
        area.y + (area.height - height) / 2,
        width,
        height,
    )
}

fn help(frame: &mut Frame, app: &App, area: Rect, p: Palette, scroll: u16) {
    let rect = centered(area, 90, 30);
    frame.render_widget(Clear, rect);
    let lines = vec![
        Line::from(Span::styled(
            "Intentional by design. No algorithms, autoplay, or remote search.",
            Style::default().fg(p.accent),
        )),
        Line::from(""),
        Line::from("j/k or arrows   Move           tab / h / l   Switch focus"),
        Line::from("g / G           First / last   1 / 2 / 3 / 4 Inbox / Later / Watched / All"),
        Line::from(
            "a               Add creator    r             Explicit refresh (creator or all)",
        ),
        Line::from("/               Local filter   Esc           Clear filter / close dialog"),
        Line::from("enter           Play video     A             Play audio only"),
        Line::from("X               Stop this app's player (including audio-only playback)"),
        Line::from("s               Toggle Later   w             Toggle watched (manual)"),
        Line::from("d               Dismiss / restore; restore from Dismissed or All"),
        Line::from("n               New playlist   p             Toggle video in named playlist"),
        Line::from("R / D           Rename / delete current playlist (delete needs confirmation)"),
        Line::from("J / K           Reorder playlist item        x removes it (keeps video)"),
        Line::from("u               Unsubscribe in creator view (type remove to confirm)"),
        Line::from("t               Cycle theme    c             Cancel running refresh"),
        Line::from("q / Ctrl-c      Quit           Ctrl-u        Clear dialog input"),
        Line::from(
            "T               Export English captions; optional script receives .txt path + URL",
        ),
        Line::from("C               Export up to comments_limit comments to a local .txt file"),
        Line::from(""),
        Line::from("Playlists are local, ordered by you. Google sign-in, downloads,"),
        Line::from("transcripts/comments export works; built-in local-AI summaries are planned."),
        Line::from("No network on startup. Refresh/playback still expose your IP to providers."),
        Line::from("Quitting stops this app's refresh and player. Nothing autoplays."),
        Line::from(""),
        Line::from(Span::styled(
            "Last status / error",
            Style::default().fg(p.accent),
        )),
        Line::from(clean(&app.status, 2000)),
        Line::from(""),
        Line::from("Esc / enter / ? closes this help."),
    ];
    frame.render_widget(
        Paragraph::new(lines)
            .block(panel(" Help · j/k to scroll · Esc closes ", p, true))
            .scroll((scroll, 0))
            .wrap(Wrap { trim: true }),
        rect,
    );
}

fn input(frame: &mut Frame, app: &App, kind: &InputKind, text: &str, area: Rect, p: Palette) {
    let (title, hint) = match kind {
        InputKind::Creator => (
            " Add a creator ",
            "@handle or HTTPS YouTube channel URL · never a search",
        ),
        InputKind::Filter => (
            " Filter your library ",
            "Title or creator · local only · empty clears the filter",
        ),
        InputKind::Playlist => (" New playlist ", "A local collection · 1–60 characters"),
        InputKind::AddToPlaylist(_) => (
            " Toggle playlist membership ",
            "Type an existing playlist name · n creates a playlist",
        ),
        InputKind::Unsubscribe(_) => (
            " Remove creator ",
            "Type remove · cached videos and playlists will be kept",
        ),
        InputKind::RenamePlaylist(_) => (
            " Rename playlist ",
            "Enter the new name · Ctrl-u clears the old name",
        ),
        InputKind::DeletePlaylist(_) => (
            " Delete playlist ",
            "Type delete · videos themselves will be kept",
        ),
    };
    let rect = centered(area, 78, if app.error { 10 } else { 8 });
    frame.render_widget(Clear, rect);
    let max = rect.width.saturating_sub(5) as usize;
    let mut start = text.len();
    for (index, _) in text.char_indices().rev() {
        if Line::from(&text[index..]).width() > max {
            break;
        }
        start = index;
    }
    let text = &text[start..];
    let mut lines = vec![
        Line::from(Span::styled(hint, Style::default().fg(p.muted))),
        Line::from(""),
        Line::from(Span::styled(
            format!("> {text}▏"),
            Style::default().fg(p.accent),
        )),
        Line::from(""),
        Line::from("Enter confirms · Esc cancels · Ctrl-u clears"),
    ];
    if app.error {
        lines.push(Line::from(Span::styled(
            clean(&app.status, 300),
            Style::default().fg(p.warning),
        )));
    }
    frame.render_widget(
        Paragraph::new(lines)
            .block(panel(title, p, true))
            .wrap(Wrap { trim: true }),
        rect,
    );
}

pub fn snapshot(app: &mut App, width: u16, height: u16) -> anyhow::Result<String> {
    let backend = ratatui::backend::TestBackend::new(width, height);
    let mut terminal = ratatui::Terminal::new(backend)?;
    terminal.draw(|frame| draw(frame, app))?;
    let buffer = terminal.backend().buffer();
    let mut text = String::new();
    for y in 0..height {
        let mut line = String::new();
        for x in 0..width {
            line.push_str(buffer[(x, y)].symbol());
        }
        text.push_str(line.trim_end());
        text.push('\n');
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{config::Config, model::Library};
    #[test]
    fn renders_normal_narrow_tiny_and_empty() {
        for (width, height) in [(120, 36), (80, 24), (50, 16), (36, 10), (20, 5), (1, 1)] {
            let mut app = App::new(crate::model::demo(), Config::default(), None, true);
            let text = snapshot(&mut app, width, height).unwrap();
            assert!(!text.is_empty());
            if width >= 76 && height >= 24 {
                assert!(text.contains("Inbox"));
                assert!(text.contains("Making something slowly"));
            }
            app.modal = Some(Modal::Help(0));
            snapshot(&mut app, width, height).unwrap();
            app.modal = Some(Modal::Input(InputKind::Creator, "猫".repeat(500)));
            snapshot(&mut app, width, height).unwrap();
        }
        let mut app = App::new(Library::default(), Config::default(), None, false);
        assert!(
            snapshot(&mut app, 110, 30)
                .unwrap()
                .contains("Start with someone")
        );
        let mut image_app = App::new(
            crate::model::demo(),
            Config {
                thumbnail_mode: "url".into(),
                ..Config::default()
            },
            None,
            true,
        );
        image_app.thumbnail = Some(
            ratatui_image::picker::Picker::halfblocks()
                .new_resize_protocol(image::DynamicImage::new_rgb8(8, 8)),
        );
        let image_snapshot = snapshot(&mut image_app, 120, 36).unwrap();
        assert!(!image_snapshot.is_empty());
    }
}
