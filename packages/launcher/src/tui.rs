use crate::config::LauncherConfig;
use crossterm::{
    cursor::{Hide, MoveTo, Show},
    execute,
    style::{Color, Print, ResetColor, SetForegroundColor},
    terminal::{disable_raw_mode, enable_raw_mode, Clear, ClearType, SetTitle},
};
use std::collections::VecDeque;
use std::io::{self, Write};
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StepState {
    Pending,
    Starting(String),
    Ready(String),
    Disabled,
    Error(String),
}

pub struct DashboardState {
    pub guild_name: String,
    pub local_port: u16,
    pub is_admin_elevated: bool,
    pub db: StepState,
    pub prisma: StepState,
    pub api: StepState,
    pub client: StepState,
    pub proxy: StepState,
    pub tunnel: StepState,
    pub public_url: Option<String>,
    pub verbose_logs: bool,
    pub recent_logs: VecDeque<String>,
    pub status_toast: Option<String>,
    pub shutting_down: bool,
}

impl DashboardState {
    pub fn new(cfg: &LauncherConfig, verbose: bool, is_admin_elevated: bool) -> Self {
        Self {
            guild_name: cfg.guild_name.clone(),
            local_port: cfg.port,
            is_admin_elevated,
            db: StepState::Pending,
            prisma: StepState::Pending,
            api: StepState::Pending,
            client: StepState::Pending,
            proxy: StepState::Pending,
            tunnel: if cfg.tunnel.enabled {
                StepState::Pending
            } else {
                StepState::Disabled
            },
            public_url: None,
            verbose_logs: verbose,
            recent_logs: VecDeque::with_capacity(14),
            status_toast: None,
            shutting_down: false,
        }
    }

    pub fn push_log(&mut self, source: &str, line: &str) {
        if self.recent_logs.len() >= 12 {
            self.recent_logs.pop_front();
        }
        let truncated: String = line.chars().take(105).collect();
        self.recent_logs
            .push_back(format!("[{:>6}] {}", source, truncated));
    }
}

pub fn init_terminal() -> bool {
    let mut out = io::stdout();
    let _ = execute!(out, SetTitle("Guildly Server Launcher"));
    if enable_raw_mode().is_ok() {
        let _ = execute!(out, Hide, Clear(ClearType::All), MoveTo(0, 0));
        true
    } else {
        false
    }
}

pub fn restore_terminal(interactive: bool) {
    if interactive {
        let mut out = io::stdout();
        let _ = execute!(out, Show, ResetColor);
        let _ = disable_raw_mode();
        println!();
    }
}

fn render_step(out: &mut impl Write, label: &str, state: &StepState) -> io::Result<()> {
    write!(out, "  ")?;
    match state {
        StepState::Pending => {
            execute!(out, SetForegroundColor(Color::DarkGrey), Print("[ ] "))?;
            execute!(out, SetForegroundColor(Color::Grey), Print(format!("{:<26}", label)))?;
            execute!(out, SetForegroundColor(Color::DarkGrey), Print("Waiting...\r\n"))?;
        }
        StepState::Starting(msg) => {
            execute!(out, SetForegroundColor(Color::Yellow), Print("[●] "))?;
            execute!(out, SetForegroundColor(Color::White), Print(format!("{:<26}", label)))?;
            execute!(out, SetForegroundColor(Color::Yellow), Print(format!("{}\r\n", msg)))?;
        }
        StepState::Ready(detail) => {
            execute!(out, SetForegroundColor(Color::Green), Print("[✔] "))?;
            execute!(out, SetForegroundColor(Color::White), Print(format!("{:<26}", label)))?;
            execute!(out, SetForegroundColor(Color::Green), Print(format!("{}\r\n", detail)))?;
        }
        StepState::Disabled => {
            execute!(out, SetForegroundColor(Color::DarkGrey), Print("[-] "))?;
            execute!(out, SetForegroundColor(Color::Grey), Print(format!("{:<26}", label)))?;
            execute!(out, SetForegroundColor(Color::DarkGrey), Print("Disabled (--no-tunnel)\r\n"))?;
        }
        StepState::Error(err) => {
            execute!(out, SetForegroundColor(Color::Red), Print("[✖] "))?;
            execute!(out, SetForegroundColor(Color::White), Print(format!("{:<26}", label)))?;
            execute!(out, SetForegroundColor(Color::Red), Print(format!("{}\r\n", err)))?;
        }
    }
    execute!(out, ResetColor)
}

pub fn render_dashboard(state: &DashboardState) {
    let mut out = io::stdout();
    let _ = execute!(out, MoveTo(0, 0), Clear(ClearType::FromCursorDown));

    let _ = execute!(
        out,
        SetForegroundColor(Color::Cyan),
        Print("╔══════════════════════════════════════════════════════════════════════════╗\r\n"),
        Print(format!(
            "║  ⚡ Guildly Sovereign Server Launcher          Community: {:<14} ║\r\n",
            truncate_pad(&state.guild_name, 14)
        )),
        Print("╚══════════════════════════════════════════════════════════════════════════╝\r\n"),
        ResetColor
    );

    if state.is_admin_elevated {
        let _ = execute!(
            out,
            SetForegroundColor(Color::Yellow),
            Print("  ⚠ Running elevated as Administrator. Standard user launch is recommended.\r\n"),
            ResetColor
        );
    }
    let _ = write!(out, "\r\n");

    let _ = render_step(&mut out, "Embedded PostgreSQL", &state.db);
    let _ = render_step(&mut out, "Prisma Schema Sync", &state.prisma);
    let _ = render_step(&mut out, "Fastify API & Gateway", &state.api);
    let _ = render_step(&mut out, "Next.js Web Client", &state.client);
    let _ = render_step(&mut out, "Unified Front-Door Proxy", &state.proxy);
    let _ = render_step(&mut out, "Cloudflare Tunnel", &state.tunnel);

    let _ = write!(out, "\r\n");

    let local_url = format!("http://localhost:{}", state.local_port);
    let public_display = state
        .public_url
        .as_deref()
        .unwrap_or(match state.tunnel {
            StepState::Disabled => "Tunnel disabled (LAN / Localhost only)",
            StepState::Error(_) => "Tunnel unavailable — press [T] to configure or [R] to retry",
            _ => "Establishing Cloudflare Tunnel...",
        });

    let box_color = if state.public_url.is_some() {
        Color::Green
    } else {
        Color::DarkCyan
    };

    let _ = execute!(
        out,
        SetForegroundColor(box_color),
        Print("┌──────────────────────────────────────────────────────────────────────────┐\r\n"),
        Print("│  🌐 EXTERNAL SHARE LINK (Send this link to friends / members):           │\r\n"),
        Print("│     "),
        SetForegroundColor(if state.public_url.is_some() {
            Color::Cyan
        } else {
            Color::Yellow
        }),
        Print(format!("{:<69}", truncate_pad(public_display, 69))),
        SetForegroundColor(box_color),
        Print("│\r\n"),
        Print("│                                                                          │\r\n"),
        Print("│  🏠 LOCAL HOST ADMIN LINK:                                               │\r\n"),
        Print("│     "),
        SetForegroundColor(Color::White),
        Print(format!("{:<69}", local_url)),
        SetForegroundColor(box_color),
        Print("│\r\n"),
        Print("└──────────────────────────────────────────────────────────────────────────┘\r\n"),
        ResetColor
    );

    if let Some(ref toast) = state.status_toast {
        let _ = execute!(
            out,
            Print("\r\n  "),
            SetForegroundColor(Color::Yellow),
            Print(toast),
            Print("\r\n"),
            ResetColor
        );
    } else {
        let _ = write!(out, "\r\n");
    }

    if state.shutting_down {
        let _ = execute!(
            out,
            Print("\r\n  "),
            SetForegroundColor(Color::Yellow),
            Print("Shutting down services and flushing PostgreSQL cleanly... Please wait.\r\n"),
            ResetColor
        );
    } else {
        let _ = execute!(
            out,
            Print("\r\n  "),
            SetForegroundColor(Color::DarkGrey),
            Print("Hotkeys: "),
            SetForegroundColor(Color::Cyan),
            Print("[C]"),
            SetForegroundColor(Color::Grey),
            Print(" Copy Link  "),
            SetForegroundColor(Color::Cyan),
            Print("[O]"),
            SetForegroundColor(Color::Grey),
            Print(" Open Public  "),
            SetForegroundColor(Color::Cyan),
            Print("[L]"),
            SetForegroundColor(Color::Grey),
            Print(" Open Local  "),
            SetForegroundColor(Color::Cyan),
            Print("[T]"),
            SetForegroundColor(Color::Grey),
            Print(" Tunnel Setup\r\n           "),
            SetForegroundColor(Color::Cyan),
            Print("[R]"),
            SetForegroundColor(Color::Grey),
            Print(" Restart Tunnel  "),
            SetForegroundColor(Color::Cyan),
            Print("[V]"),
            SetForegroundColor(Color::Grey),
            Print(if state.verbose_logs {
                " Hide Logs  "
            } else {
                " Show Logs  "
            }),
            SetForegroundColor(Color::Red),
            Print("[Q]"),
            SetForegroundColor(Color::Grey),
            Print(" Quit Server\r\n"),
            ResetColor
        );
    }

    if state.verbose_logs {
        let _ = execute!(
            out,
            Print("\r\n  "),
            SetForegroundColor(Color::DarkGrey),
            Print("── Live Service Logs (also saved to data/logs/) ─────────────────────────\r\n"),
            ResetColor
        );
        for line in &state.recent_logs {
            let _ = execute!(
                out,
                SetForegroundColor(Color::DarkGrey),
                Print(format!("  {}\r\n", line)),
                ResetColor
            );
        }
    }

    let _ = out.flush();
}

/// Temporarily exits raw mode to walk the host through configuring Quick Tunnel vs Named Tunnel.
pub fn run_tunnel_setup_wizard(cfg: &mut LauncherConfig, config_path: &Path) -> Option<String> {
    let mut out = io::stdout();
    let _ = disable_raw_mode();
    let _ = execute!(out, Show, Clear(ClearType::All), MoveTo(0, 0), ResetColor);

    println!("==========================================================================");
    println!("  Cloudflare Tunnel Configuration");
    println!("==========================================================================");
    println!("  Current mode: {}", cfg.tunnel.mode);
    println!();
    println!("  [1] Quick Tunnel (*.trycloudflare.com) — Free, zero account setup");
    println!("  [2] Named Tunnel Token — Persistent custom domain via Cloudflare Zero Trust");
    println!("  [3] Disable Tunnel — Localhost / LAN only");
    println!("  [Enter] Cancel and return to dashboard");
    println!();
    print!("Select option (1/2/3): ");
    let _ = out.flush();

    let mut choice = String::new();
    let _ = io::stdin().read_line(&mut choice);
    let choice = choice.trim();

    let result_msg = match choice {
        "1" => {
            cfg.tunnel.enabled = true;
            cfg.tunnel.mode = "quick".to_string();
            let _ = cfg.save(config_path);
            Some("Switched to Quick Tunnel (*.trycloudflare.com). Restarting tunnel...".to_string())
        }
        "2" => {
            println!();
            println!("  Note: In Cloudflare Zero Trust -> Networks -> Tunnels -> Public Hostname,");
            println!("  point your hostname's Service URL to: http://localhost:{}", cfg.port);
            println!();
            print!("Paste Cloudflare Tunnel Token (leave blank to keep current): ");
            let _ = out.flush();
            let mut tok = String::new();
            let _ = io::stdin().read_line(&mut tok);
            let tok = tok.trim();
            if !tok.is_empty() {
                // Users sometimes paste `cloudflared.exe service install <TOKEN>`; extract last token
                let extracted = tok.split_whitespace().last().unwrap_or(tok);
                cfg.tunnel.token = extracted.to_string();
            }

            print!(
                "Custom Public URL (e.g. https://guild.yourdomain.com, blank to auto-detect): "
            );
            let _ = out.flush();
            let mut url = String::new();
            let _ = io::stdin().read_line(&mut url);
            let url = url.trim().trim_end_matches('/');
            if !url.is_empty() {
                cfg.tunnel.custom_public_url = if url.starts_with("http://") || url.starts_with("https://") {
                    url.to_string()
                } else {
                    format!("https://{}", url)
                };
            }

            cfg.tunnel.enabled = true;
            cfg.tunnel.mode = "token".to_string();
            let _ = cfg.save(config_path);
            Some("Saved Named Tunnel configuration. Restarting tunnel...".to_string())
        }
        "3" => {
            cfg.tunnel.enabled = false;
            let _ = cfg.save(config_path);
            Some("Cloudflare Tunnel disabled (LAN / Localhost only).".to_string())
        }
        _ => None,
    };

    let _ = enable_raw_mode();
    let _ = execute!(out, Hide, Clear(ClearType::All), MoveTo(0, 0));
    result_msg
}

fn truncate_pad(s: &str, max_chars: usize) -> String {
    let count = s.chars().count();
    if count <= max_chars {
        s.to_string()
    } else if max_chars > 3 {
        let mut t: String = s.chars().take(max_chars - 3).collect();
        t.push_str("...");
        t
    } else {
        s.chars().take(max_chars).collect()
    }
}
