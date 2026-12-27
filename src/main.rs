#[allow(dead_code)]
mod model;
mod storage;

use anyhow::{Context, Result, ensure};
use clap::Parser;
use std::path::PathBuf;

#[derive(Parser)]
#[command(
    version,
    about = "One-time migration of legacy ytui TSV files into the OpenTUI library."
)]
struct Args {
    /// Directory containing subscriptions.tsv and watch-later.tsv.
    #[arg(long)]
    legacy_dir: PathBuf,
    /// OpenTUI library directory (default: $XDG_DATA_HOME/ytui or ~/.local/share/ytui).
    #[arg(long)]
    data_dir: Option<PathBuf>,
}

fn main() -> Result<()> {
    let args = Args::parse();
    ensure!(
        args.legacy_dir.is_dir(),
        "Legacy directory does not exist: {}",
        args.legacy_dir.display()
    );
    let data_dir = match args.data_dir {
        Some(path) => path,
        None => storage::xdg_dir("XDG_DATA_HOME", ".local/share")?,
    };
    let store = storage::Storage::open(data_dir)?;
    let mut library = store.load()?;
    let summary = model::import_legacy_tsv(
        &mut library,
        &args.legacy_dir.join("subscriptions.tsv"),
        &args.legacy_dir.join("watch-later.tsv"),
    )
    .context("Import legacy TSV files")?;
    store.save(&library)?;
    println!(
        "Imported {} creator(s), {} Watch Later video(s), updated {} existing video(s); skipped {} row(s).",
        summary.channels_added, summary.videos_added, summary.videos_updated, summary.skipped_rows
    );
    Ok(())
}
