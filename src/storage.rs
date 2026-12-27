use crate::model::Library;
use anyhow::{Context, Result, bail};
use fs2::FileExt;
use std::{
    env,
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

pub struct Storage {
    dir: PathBuf,
    _lock: File,
}

impl Storage {
    pub fn open(dir: PathBuf) -> Result<Self> {
        fs::create_dir_all(&dir).with_context(|| format!("Create {}", dir.display()))?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(dir.join("library.lock"))?;
        if lock.try_lock_exclusive().is_err() {
            bail!(
                "Another ytui may be using {}. Close it before opening this library.",
                dir.display()
            );
        }
        Ok(Self { dir, _lock: lock })
    }

    pub fn data_dir(&self) -> &Path {
        &self.dir
    }

    pub fn load(&self) -> Result<Library> {
        let path = self.dir.join("library.json");
        let data = match fs::read(&path) {
            Ok(data) => data,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Library::default()),
            Err(e) => return Err(e).with_context(|| format!("Read {}", path.display())),
        };
        let library: Library = serde_json::from_slice(&data)
            .with_context(|| format!("Invalid {}; left untouched", path.display()))?;
        library.validate()?;
        Ok(library)
    }

    pub fn save(&self, library: &Library) -> Result<()> {
        library.validate()?;
        let mut tmp = tempfile::NamedTempFile::new_in(&self.dir)?;
        serde_json::to_writer_pretty(&mut tmp, library)?;
        tmp.write_all(b"\n")?;
        tmp.as_file().sync_all()?;
        tmp.persist(self.dir.join("library.json"))?;
        File::open(&self.dir)?.sync_all()?;
        Ok(())
    }
}

pub fn xdg_dir(variable: &str, fallback: &str) -> Result<PathBuf> {
    if let Some(value) = env::var_os(variable).filter(|v| !v.is_empty()) {
        let path = PathBuf::from(value);
        if !path.is_absolute() {
            bail!("{variable} must be an absolute path");
        }
        return Ok(path.join("ytui"));
    }
    let home = env::var_os("HOME")
        .context("HOME is not set; use explicit --data-dir and --config paths")?;
    Ok(Path::new(&home).join(fallback).join("ytui"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn roundtrip_lock_and_corruption_safety() {
        let dir = tempfile::tempdir().unwrap();
        let s = Storage::open(dir.path().into()).unwrap();
        assert!(s.load().unwrap().videos.is_empty());
        assert!(Storage::open(dir.path().into()).is_err());
        s.save(&crate::model::demo()).unwrap();
        assert_eq!(s.load().unwrap().videos.len(), 8);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
        fs::write(dir.path().join("library.json"), "not json").unwrap();
        assert!(s.load().is_err());
        assert_eq!(
            fs::read_to_string(dir.path().join("library.json")).unwrap(),
            "not json"
        );
        drop(s);
        assert!(Storage::open(dir.path().into()).is_ok());
    }
}
