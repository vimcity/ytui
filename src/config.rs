use anyhow::{Context, Result, ensure};
use ratatui::style::Color;
use serde::Deserialize;
use std::{fs, path::Path};

pub const THEMES: &[&str] = &[
    "catppuccin-frappe",
    "catppuccin-mocha",
    "catppuccin-latte",
    "tokyo-night",
    "gruvbox",
];

#[derive(Clone, Debug, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Config {
    pub theme: String,
    pub videos_per_creator: usize,
    pub timeout_seconds: u64,
    pub refresh_concurrency: usize,
    pub yt_dlp: String,
    pub mpv: String,
    pub curl: String,
    pub format: String,
    pub metadata: String,
    pub thumbnail_mode: String,
    pub image_protocol: String,
    pub transcript_script: Option<String>,
    pub comments_limit: usize,
    pub colors: Colors,
    pub ai: Option<Ai>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ai {
    pub endpoint: String,
    pub model: String,
    #[serde(default)]
    pub allow_remote: bool,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Colors {
    pub background: Option<String>,
    pub panel: Option<String>,
    pub text: Option<String>,
    pub muted: Option<String>,
    pub accent: Option<String>,
    pub green: Option<String>,
    pub warning: Option<String>,
    pub border: Option<String>,
}

#[derive(Clone, Copy)]
pub struct Palette {
    pub background: Color,
    pub panel: Color,
    pub text: Color,
    pub muted: Color,
    pub accent: Color,
    pub green: Color,
    pub warning: Color,
    pub border: Color,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            theme: THEMES[0].into(),
            videos_per_creator: 15,
            timeout_seconds: 90,
            refresh_concurrency: 3,
            yt_dlp: "yt-dlp".into(),
            mpv: "mpv".into(),
            curl: "curl".into(),
            format: "bestvideo[height<=?1080]+bestaudio/best".into(),
            metadata: "rich".into(),
            thumbnail_mode: "off".into(),
            image_protocol: "auto".into(),
            transcript_script: None,
            comments_limit: 100,
            colors: Colors::default(),
            ai: None,
        }
    }
}

impl Config {
    pub fn load(path: &Path) -> Result<Self> {
        let config: Self = match fs::read_to_string(path) {
            Ok(text) => toml::from_str(&text)
                .with_context(|| format!("Invalid config {}", path.display()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Self::default(),
            Err(e) => return Err(e).with_context(|| format!("Read config {}", path.display())),
        };
        config.validate()?;
        Ok(config)
    }

    pub fn validate(&self) -> Result<()> {
        if let Some(ai) = &self.ai {
            ensure!(
                !ai.endpoint.trim().is_empty() && !ai.model.trim().is_empty(),
                "AI endpoint/model must be nonempty"
            );
            let endpoint = url::Url::parse(&ai.endpoint)?;
            ensure!(
                matches!(endpoint.scheme(), "http" | "https"),
                "AI endpoint must be HTTP(S)"
            );
            ensure!(
                ai.allow_remote
                    || matches!(
                        endpoint.host_str(),
                        Some("localhost" | "127.0.0.1" | "[::1]")
                    ),
                "Remote AI requires allow_remote"
            );
        }

        ensure!(
            THEMES.contains(&self.theme.as_str()),
            "Unknown theme '{}'; choose {}",
            self.theme,
            THEMES.join(", ")
        );
        ensure!(
            (1..=50).contains(&self.videos_per_creator),
            "videos_per_creator must be 1–50"
        );
        ensure!(
            (1..=4).contains(&self.refresh_concurrency),
            "refresh_concurrency must be 1–4"
        );
        ensure!(
            (5..=300).contains(&self.timeout_seconds),
            "timeout_seconds must be 5–300"
        );
        ensure!(
            !self.yt_dlp.trim().is_empty()
                && !self.mpv.trim().is_empty()
                && !self.curl.trim().is_empty(),
            "Binary paths cannot be empty"
        );
        ensure!(
            matches!(self.metadata.as_str(), "rich" | "fast"),
            "metadata must be rich or fast"
        );
        ensure!(
            matches!(self.thumbnail_mode.as_str(), "off" | "url" | "dearrow"),
            "thumbnail_mode must be off, url, or dearrow"
        );
        ensure!(
            matches!(
                self.image_protocol.as_str(),
                "auto" | "halfblocks" | "kitty" | "sixel" | "iterm2"
            ),
            "image_protocol must be auto, halfblocks, kitty, sixel, or iterm2"
        );
        if let Some(script) = &self.transcript_script {
            ensure!(
                !script.trim().is_empty(),
                "transcript_script cannot be empty"
            );
        }
        ensure!(
            (1..=500).contains(&self.comments_limit),
            "comments_limit must be 1–500"
        );
        self.palette()?;
        Ok(())
    }

    pub fn palette(&self) -> Result<Palette> {
        let values = match self.theme.as_str() {
            "catppuccin-mocha" => [
                "1e1e2e", "313244", "cdd6f4", "a6adc8", "cba6f7", "a6e3a1", "f9e2af", "45475a",
            ],
            "catppuccin-latte" => [
                "eff1f5", "e6e9ef", "4c4f69", "6c6f85", "8839ef", "40a02b", "df8e1d", "bcc0cc",
            ],
            "tokyo-night" => [
                "1a1b26", "24283b", "c0caf5", "9aa5ce", "7aa2f7", "9ece6a", "e0af68", "414868",
            ],
            "gruvbox" => [
                "282828", "3c3836", "ebdbb2", "a89984", "d3869b", "b8bb26", "fabd2f", "665c54",
            ],
            _ => [
                "303446", "414559", "c6d0f5", "a5adce", "8caaee", "a6d189", "e5c890", "626880",
            ],
        };
        let overrides = [
            &self.colors.background,
            &self.colors.panel,
            &self.colors.text,
            &self.colors.muted,
            &self.colors.accent,
            &self.colors.green,
            &self.colors.warning,
            &self.colors.border,
        ];
        let mut colors = Vec::new();
        for (value, custom) in values.iter().zip(overrides) {
            let hex = custom.as_deref().unwrap_or(value).trim_start_matches('#');
            ensure!(
                hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()),
                "Colors must be six-digit RGB hex values"
            );
            let n = u32::from_str_radix(hex, 16)?;
            colors.push(Color::Rgb((n >> 16) as u8, (n >> 8) as u8, n as u8));
        }
        Ok(Palette {
            background: colors[0],
            panel: colors[1],
            text: colors[2],
            muted: colors[3],
            accent: colors[4],
            green: colors[5],
            warning: colors[6],
            border: colors[7],
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn example_file_is_valid() {
        let config: Config = toml::from_str(include_str!("../config.example.toml")).unwrap();
        config.validate().unwrap();
    }

    #[test]
    fn themes_and_overrides_validate() {
        for theme in THEMES {
            let c = Config {
                theme: (*theme).into(),
                ..Config::default()
            };
            c.validate().unwrap();
        }
        let c: Config = toml::from_str("[colors]\naccent = '#ff0011'").unwrap();
        assert_eq!(c.palette().unwrap().accent, Color::Rgb(255, 0, 17));
        let c: Config = toml::from_str("[colors]\naccent = 'oops'").unwrap();
        assert!(c.validate().is_err());
        assert!(toml::from_str::<Config>("algorithms = true").is_err());
        let config: Config = toml::from_str(
            "metadata = 'fast'\nthumbnail_mode = 'dearrow'\nimage_protocol = 'halfblocks'",
        )
        .unwrap();
        config.validate().unwrap();
    }
}
