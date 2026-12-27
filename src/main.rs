mod app;
mod config;
mod model;
mod provider;
mod storage;
mod ui;

use anyhow::{Context, Result, ensure};
use clap::Parser;
use std::path::PathBuf;

#[derive(Parser)]
#[command(
    version,
    about = "Your creators. Your pace. A local-first video inbox without algorithms."
)]
struct Args {
    /// Fictional offline library. No network or persistent state.
    #[arg(long)]
    demo: bool,
    /// Library directory (default: $XDG_DATA_HOME/ytui or ~/.local/share/ytui).
    #[arg(long)]
    data_dir: Option<PathBuf>,
    /// TOML config (default: $XDG_CONFIG_HOME/ytui/config.toml).
    #[arg(long)]
    config: Option<PathBuf>,
    /// Override the configured theme for this session.
    #[arg(long)]
    theme: Option<String>,
    /// Render a plain-text, noninteractive preview, e.g. 110x30.
    #[arg(long, value_parser = dimensions)]
    snapshot: Option<(u16, u16)>,
    /// Import legacy ~/.config/ytui/subscriptions.tsv and watch-later.tsv into library.json.
    #[arg(long)]
    import_legacy: bool,
    /// Directory containing legacy subscriptions.tsv and watch-later.tsv.
    #[arg(long)]
    legacy_dir: Option<PathBuf>,
    /// Import a Google Takeout YouTube export directory (one-way; never writes back).
    #[arg(long, value_name = "DIR")]
    import_takeout: Option<PathBuf>,
}

fn dimensions(value: &str) -> std::result::Result<(u16, u16), String> {
    let (width, height) = value
        .split_once('x')
        .ok_or("Use WIDTHxHEIGHT, e.g. 110x30")?;
    let width = width.parse::<u16>().map_err(|_| "Invalid width")?;
    let height = height.parse::<u16>().map_err(|_| "Invalid height")?;
    if !(1..=400).contains(&width) || !(1..=150).contains(&height) {
        return Err("Preview dimensions must be 1–400 columns and 1–150 rows".into());
    }
    Ok((width, height))
}

fn main() -> Result<()> {
    let args = Args::parse();
    ensure!(
        !args.demo || (args.data_dir.is_none() && args.config.is_none() && !args.import_legacy),
        "--demo does not read data or config; omit --data-dir, --config, and --import-legacy"
    );
    ensure!(
        !args.legacy_dir.is_some() || args.import_legacy,
        "--legacy-dir requires --import-legacy"
    );
    ensure!(
        !args.import_takeout.is_some() || (args.data_dir.is_some() && !args.demo),
        "--import-takeout requires --data-dir and is not compatible with --demo"
    );
    let mut config = if args.demo {
        config::Config::default()
    } else {
        let path = match args.config {
            Some(path) => path,
            None => storage::xdg_dir("XDG_CONFIG_HOME", ".config")?.join("config.toml"),
        };
        config::Config::load(&path)?
    };
    if let Some(theme) = args.theme {
        config.theme = theme;
    }
    config.validate()?;
    let (library, storage) = if args.demo {
        (model::demo(), None)
    } else {
        let dir = match args.data_dir {
            Some(path) => path,
            None => storage::xdg_dir("XDG_DATA_HOME", ".local/share")?,
        };
        let storage = storage::Storage::open(dir)?;
        let library = storage.load()?;
        (library, Some(storage))
    };
    if args.import_legacy {
        let storage = storage
            .as_ref()
            .context("Legacy import needs a writable library")?;
        let legacy_dir = match args.legacy_dir {
            Some(path) => path,
            None => storage::xdg_dir("XDG_CONFIG_HOME", ".config")?,
        };
        let mut library = library;
        let summary = model::import_legacy_tsv(
            &mut library,
            &legacy_dir.join("subscriptions.tsv"),
            &legacy_dir.join("watch-later.tsv"),
        )?;
        storage.save(&library)?;
        println!(
            "Imported {} creator(s), {} Watch Later video(s), updated {} existing video(s); skipped {} row(s).",
            summary.channels_added,
            summary.videos_added,
            summary.videos_updated,
            summary.skipped_rows
        );
        return Ok(());
    }
    if args.import_takeout.is_some() {
        anyhow::bail!(
            "Use the primary OpenTUI binary: ytui --import-takeout DIR (preview), then --apply"
        );
    }
    let mut app = app::App::new(library, config, storage, args.demo);
    if let Some((width, height)) = args.snapshot {
        print!(
            "{}",
            ui::snapshot(&mut app, width, height).context("Render preview")?
        );
        return Ok(());
    }
    app::run(app)
}
