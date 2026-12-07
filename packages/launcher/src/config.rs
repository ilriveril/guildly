use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_tunnel_mode")]
    pub mode: String, // "quick" | "token"
    #[serde(default)]
    pub token: String,
    #[serde(default)]
    pub custom_public_url: String,
}

impl Default for TunnelConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            mode: default_tunnel_mode(),
            token: String::new(),
            custom_public_url: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LauncherConfig {
    #[serde(default = "default_guild_name")]
    pub guild_name: String,
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default = "default_bind_host")]
    pub bind_host: String,
    #[serde(default = "default_registration")]
    pub registration: String,
    #[serde(default = "generate_secret")]
    pub guildly_secret: String,
    #[serde(default = "default_true")]
    pub auto_copy_link: bool,
    #[serde(default)]
    pub tunnel: TunnelConfig,
}

fn default_true() -> bool {
    true
}
fn default_tunnel_mode() -> String {
    "quick".to_string()
}
fn default_guild_name() -> String {
    "Guildly".to_string()
}
fn default_port() -> u16 {
    3000
}
fn default_bind_host() -> String {
    "0.0.0.0".to_string()
}
fn default_registration() -> String {
    "invite".to_string()
}

pub fn generate_secret() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

impl Default for LauncherConfig {
    fn default() -> Self {
        Self {
            guild_name: default_guild_name(),
            port: default_port(),
            bind_host: default_bind_host(),
            registration: default_registration(),
            guildly_secret: generate_secret(),
            auto_copy_link: true,
            tunnel: TunnelConfig::default(),
        }
    }
}

impl LauncherConfig {
    pub fn load_or_create(config_path: &Path) -> Self {
        if config_path.exists() {
            if let Ok(raw) = fs::read_to_string(config_path) {
                if let Ok(mut parsed) = serde_json::from_str::<LauncherConfig>(&raw) {
                    if parsed.guildly_secret.trim().len() < 32 {
                        parsed.guildly_secret = generate_secret();
                        let _ = parsed.save(config_path);
                    }
                    return parsed;
                }
            }
        }
        let cfg = LauncherConfig::default();
        let _ = cfg.save(config_path);
        cfg
    }

    pub fn save(&self, config_path: &Path) -> Result<(), String> {
        let json = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        fs::write(config_path, format!("{}\n", json)).map_err(|e| e.to_string())
    }
}

#[derive(Debug, Default, Clone)]
pub struct CliOverrides {
    pub port: Option<u16>,
    pub guild_name: Option<String>,
    pub tunnel_token: Option<String>,
    pub public_url: Option<String>,
    pub no_tunnel: bool,
    pub verbose: bool,
    pub non_interactive: bool,
}

impl CliOverrides {
    pub fn parse() -> Self {
        let mut out = CliOverrides::default();
        let args: Vec<String> = std::env::args().skip(1).collect();
        let mut i = 0;
        while i < args.len() {
            match args[i].as_str() {
                "--port" if i + 1 < args.len() => {
                    if let Ok(p) = args[i + 1].parse::<u16>() {
                        out.port = Some(p);
                    }
                    i += 2;
                }
                "--guild-name" if i + 1 < args.len() => {
                    out.guild_name = Some(args[i + 1].clone());
                    i += 2;
                }
                "--tunnel-token" if i + 1 < args.len() => {
                    out.tunnel_token = Some(args[i + 1].clone());
                    i += 2;
                }
                "--public-url" if i + 1 < args.len() => {
                    out.public_url = Some(args[i + 1].clone());
                    i += 2;
                }
                "--no-tunnel" => {
                    out.no_tunnel = true;
                    i += 1;
                }
                "--verbose" | "-v" => {
                    out.verbose = true;
                    i += 1;
                }
                "--non-interactive" => {
                    out.non_interactive = true;
                    i += 1;
                }
                _ => {
                    i += 1;
                }
            }
        }
        out
    }

    pub fn apply(&self, cfg: &mut LauncherConfig) {
        if let Some(p) = self.port {
            cfg.port = p;
        }
        if let Some(ref name) = self.guild_name {
            cfg.guild_name = name.clone();
        }
        if let Some(ref tok) = self.tunnel_token {
            cfg.tunnel.enabled = true;
            cfg.tunnel.mode = "token".to_string();
            cfg.tunnel.token = tok.clone();
        }
        if let Some(ref url) = self.public_url {
            cfg.tunnel.custom_public_url = url.trim().trim_end_matches('/').to_string();
        }
        if self.no_tunnel {
            cfg.tunnel.enabled = false;
        }
    }
}
