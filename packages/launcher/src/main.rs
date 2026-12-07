mod config;
mod job_object;
mod tui;
mod tunnel;

use config::{CliOverrides, LauncherConfig};
use crossterm::event::{self, Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use job_object::{is_elevated_admin, ProcessJobGuard};
use serde::Deserialize;
use std::fs;
use std::io::{BufRead, BufReader, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;
use tui::{
    init_terminal, render_dashboard, restore_terminal, run_tunnel_setup_wizard, DashboardState,
    StepState,
};
use tunnel::TunnelManager;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;
#[cfg(windows)]
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x01000000;

const EVENT_PREFIX: &str = "@@GUILDLY_EVENT@@";

#[derive(Debug)]
pub enum AppEvent {
    OrchestratorStage {
        stage: String,
        status: String,
        message: Option<String>,
        port: Option<u16>,
    },
    OrchestratorExited(Option<i32>),
    Log {
        source: String,
        level: String,
        line: String,
    },
    TunnelStarting(String),
    TunnelReady(String),
    TunnelDisabled,
    TunnelError(String),
    Key(KeyEvent),
    SignalShutdown,
}

#[derive(Debug, Deserialize)]
struct RawOrchestratorEvent {
    #[serde(rename = "type")]
    kind: String,
    stage: Option<String>,
    status: Option<String>,
    message: Option<String>,
    port: Option<u16>,
    source: Option<String>,
    level: Option<String>,
    line: Option<String>,
}

static CTRL_TX: OnceLock<Sender<AppEvent>> = OnceLock::new();

#[cfg(windows)]
unsafe extern "system" fn console_ctrl_handler(_ctrl_type: u32) -> i32 {
    if let Some(tx) = CTRL_TX.get() {
        let _ = tx.send(AppEvent::SignalShutdown);
    }
    1
}

fn install_ctrl_handler(tx: Sender<AppEvent>) {
    let _ = CTRL_TX.set(tx);
    #[cfg(windows)]
    unsafe {
        let _ = windows_sys::Win32::System::Console::SetConsoleCtrlHandler(
            Some(console_ctrl_handler),
            1,
        );
    }
}

fn resolve_paths() -> Result<(PathBuf, PathBuf, PathBuf, PathBuf), String> {
    let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_dir = exe_path
        .parent()
        .ok_or_else(|| "Cannot resolve launcher directory".to_string())?
        .to_path_buf();

    // Case 1: Portable release layout (`GuildlyServer/GuildlyServer.exe` + `GuildlyServer/runtime/`)
    let portable_runtime = exe_dir.join("runtime");
    if portable_runtime.join("orchestrator.mjs").exists() {
        let data_dir = exe_dir.join("data");
        return Ok((
            exe_dir.clone(),
            portable_runtime,
            data_dir,
            portable_node_or_system(&exe_dir.join("runtime")),
        ));
    }

    // Case 2: Running directly from cargo target (`packages/launcher/target/{debug,release}/GuildlyServer.exe`)
    let mut cursor = exe_dir.as_path();
    while let Some(parent) = cursor.parent() {
        if parent.join("scripts").join("launcher-orchestrator.mjs").exists() {
            let repo_root = parent.to_path_buf();
            let runtime_dir = repo_root.join("scripts");
            let data_dir = repo_root.join(".data").join("launcher-dev");
            return Ok((repo_root, runtime_dir, data_dir, PathBuf::from("node")));
        }
        cursor = parent;
    }

    Err(format!(
        "Could not locate Guildly runtime/orchestrator.mjs next to {}",
        exe_dir.display()
    ))
}

fn portable_node_or_system(runtime_dir: &Path) -> PathBuf {
    let bundled = runtime_dir.join("bin").join("node.exe");
    if bundled.exists() {
        bundled
    } else {
        PathBuf::from("node")
    }
}

fn send_orchestrator_cmd(stdin_slot: &Arc<Mutex<Option<ChildStdin>>>, payload: serde_json::Value) {
    if let Ok(mut guard) = stdin_slot.lock() {
        if let Some(ref mut stdin) = *guard {
            let _ = writeln!(stdin, "{}", payload);
            let _ = stdin.flush();
        }
    }
}

fn copy_to_clipboard(text: &str) -> bool {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("clip");
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW);
        if let Ok(mut child) = cmd.spawn() {
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(text.as_bytes());
            }
            return child.wait().map(|s| s.success()).unwrap_or(false);
        }
        false
    }
    #[cfg(not(windows))]
    {
        let _ = text;
        false
    }
}

fn open_in_browser(url: &str) {
    #[cfg(windows)]
    {
        let _ = Command::new("cmd")
            .args(["/C", "start", "", url])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB)
            .spawn();
    }
}

fn spawn_orchestrator(
    node_bin: &Path,
    launcher_root: &Path,
    runtime_dir: &Path,
    data_dir: &Path,
    cfg: &LauncherConfig,
    tx: Sender<AppEvent>,
    job: &Arc<Option<ProcessJobGuard>>,
) -> Result<(Child, Arc<Mutex<Option<ChildStdin>>>), String> {
    let orchestrator_script = if runtime_dir.join("orchestrator.mjs").exists() {
        runtime_dir.join("orchestrator.mjs")
    } else {
        runtime_dir.join("launcher-orchestrator.mjs")
    };

    let mut cmd = Command::new(node_bin);
    cmd.arg(&orchestrator_script)
        .current_dir(launcher_root)
        .env("GUILDLY_LAUNCHER_ROOT", launcher_root)
        .env("GUILDLY_RUNTIME_DIR", runtime_dir)
        .env("GUILDLY_DATA_DIR", data_dir)
        .env("GUILD_NAME", &cfg.guild_name)
        .env("PORT", cfg.port.to_string())
        .env("BIND_HOST", &cfg.bind_host)
        .env("REGISTRATION", &cfg.registration)
        .env("GUILDLY_SECRET", &cfg.guildly_secret)
        .env(
            "ALLOW_PORT_FALLBACK",
            if cfg.tunnel.enabled && cfg.tunnel.mode == "token" {
                "0"
            } else {
                "1"
            },
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    if cfg.tunnel.enabled && cfg.tunnel.mode == "token" && !cfg.tunnel.custom_public_url.is_empty()
    {
        cmd.env("INITIAL_TUNNEL_URL", &cfg.tunnel.custom_public_url);
    }

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start bundled Node runtime ({}): {}", node_bin.display(), e))?;

    if let Some(ref j) = **job {
        j.assign_child(&child);
    }

    let stdin_slot = Arc::new(Mutex::new(child.stdin.take()));

    if let Some(stdout) = child.stdout.take() {
        let tx_out = tx.clone();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line_res in reader.lines() {
                let line = match line_res {
                    Ok(l) => l,
                    Err(_) => break,
                };
                if let Some(json_str) = line.strip_prefix(EVENT_PREFIX) {
                    if let Ok(ev) = serde_json::from_str::<RawOrchestratorEvent>(json_str) {
                        if ev.kind == "stage" {
                            let _ = tx_out.send(AppEvent::OrchestratorStage {
                                stage: ev.stage.unwrap_or_default(),
                                status: ev.status.unwrap_or_default(),
                                message: ev.message,
                                port: ev.port,
                            });
                        } else if ev.kind == "log" {
                            let _ = tx_out.send(AppEvent::Log {
                                source: ev.source.unwrap_or_else(|| "app".to_string()),
                                level: ev.level.unwrap_or_else(|| "info".to_string()),
                                line: ev.line.unwrap_or_default(),
                            });
                        }
                    }
                } else if !line.trim().is_empty() {
                    let _ = tx_out.send(AppEvent::Log {
                        source: "orch".to_string(),
                        level: "info".to_string(),
                        line,
                    });
                }
            }
        });
    }

    if let Some(stderr) = child.stderr.take() {
        let tx_err = tx;
        thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line_res in reader.lines() {
                if let Ok(line) = line_res {
                    if !line.trim().is_empty() {
                        let _ = tx_err.send(AppEvent::Log {
                            source: "orch".to_string(),
                            level: "error".to_string(),
                            line,
                        });
                    }
                } else {
                    break;
                }
            }
        });
    }

    Ok((child, stdin_slot))
}

fn main() {
    let job = Arc::new(ProcessJobGuard::new());
    let overrides = CliOverrides::parse();

    let (launcher_root, runtime_dir, data_dir, node_bin) = match resolve_paths() {
        Ok(p) => p,
        Err(err) => {
            eprintln!("✖ {}", err);
            std::process::exit(1);
        }
    };

    let logs_dir = data_dir.join("logs");
    let _ = fs::create_dir_all(&logs_dir);

    let config_path = launcher_root.join("launcher.config.json");
    let mut cfg = LauncherConfig::load_or_create(&config_path);
    overrides.apply(&mut cfg);

    let is_tty = std::io::stdin().is_terminal() && std::io::stdout().is_terminal();
    let interactive = is_tty && !overrides.non_interactive && init_terminal();

    let mut state = DashboardState::new(&cfg, overrides.verbose, is_elevated_admin());
    if interactive {
        render_dashboard(&state);
    } else {
        println!("=== Guildly Sovereign Server Launcher ===");
    }

    let (tx, rx) = mpsc::channel::<AppEvent>();
    install_ctrl_handler(tx.clone());

    let (mut orch_child, orch_stdin) =
        match spawn_orchestrator(&node_bin, &launcher_root, &runtime_dir, &data_dir, &cfg, tx.clone(), &job) {
            Ok(res) => res,
            Err(err) => {
                restore_terminal(interactive);
                eprintln!("✖ {}", err);
                std::process::exit(1);
            }
        };

    // Monitor orchestrator exit in background
    let orch_wait_tx = tx.clone();
    let mut orch_pid_check = Some(&mut orch_child);

    // Input listener (interactive raw keys OR piped stdin commands for non-interactive mode)
    let input_paused = Arc::new(AtomicBool::new(false));
    if interactive {
        let tx_keys = tx.clone();
        let paused_flag = Arc::clone(&input_paused);
        thread::spawn(move || loop {
            if paused_flag.load(Ordering::SeqCst) {
                thread::sleep(Duration::from_millis(60));
                continue;
            }
            if event::poll(Duration::from_millis(80)).unwrap_or(false) {
                if let Ok(Event::Key(key)) = event::read() {
                    if key.kind == KeyEventKind::Press {
                        let _ = tx_keys.send(AppEvent::Key(key));
                    }
                }
            }
        });
    } else {
        let tx_stdin = tx.clone();
        thread::spawn(move || {
            let stdin = std::io::stdin();
            for line in stdin.lock().lines().map_while(Result::ok) {
                let cmd = line.trim().to_ascii_lowercase();
                if cmd == "q" || cmd == "quit" || cmd == "shutdown" || cmd == "stop" {
                    let _ = tx_stdin.send(AppEvent::SignalShutdown);
                    break;
                }
            }
        });
    }

    let tunnel_mgr = TunnelManager::new(runtime_dir.clone(), logs_dir);
    let mut proxy_ready = false;

    loop {
        // Non-blocking check if orchestrator exited unexpectedly
        if let Some(ref mut child_ref) = orch_pid_check {
            if let Ok(Some(status)) = child_ref.try_wait() {
                let _ = orch_wait_tx.send(AppEvent::OrchestratorExited(status.code()));
                orch_pid_check = None;
            }
        }

        let ev = match rx.recv_timeout(Duration::from_millis(250)) {
            Ok(e) => e,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };

        match ev {
            AppEvent::OrchestratorStage {
                stage,
                status,
                message,
                port,
            } => {
                let step = match status.as_str() {
                    "starting" => StepState::Starting(message.clone().unwrap_or_else(|| "Starting...".into())),
                    "ready" => StepState::Ready(message.clone().unwrap_or_else(|| "Ready".into())),
                    "error" => StepState::Error(message.clone().unwrap_or_else(|| "Failed".into())),
                    _ => StepState::Starting(status.clone()),
                };

                match stage.as_str() {
                    "db" => state.db = step,
                    "prisma" => state.prisma = step,
                    "api" => state.api = step,
                    "client" => state.client = step,
                    "proxy" => {
                        if let Some(p) = port {
                            state.local_port = p;
                        }
                        state.proxy = step;
                        if status == "ready" && !proxy_ready {
                            proxy_ready = true;
                            tunnel_mgr.start(
                                cfg.tunnel.clone(),
                                state.local_port,
                                tx.clone(),
                                Arc::clone(&job),
                            );
                        }
                    }
                    "fatal" => {
                        state.verbose_logs = true;
                        state.status_toast = Some(format!(
                            "✖ Startup failed: {} (Press [Q] to exit)",
                            message.clone().unwrap_or_default()
                        ));
                    }
                    "shutdown" if status == "ready" => {
                        if state.shutting_down || !interactive {
                            break;
                        }
                    }
                    _ => {}
                }

                if !interactive {
                    println!(
                        "[{:>8}] {:<8} {}",
                        stage,
                        status,
                        message.unwrap_or_default()
                    );
                    if stage == "proxy" && status == "ready" {
                        println!("LOCAL_URL=http://localhost:{}", state.local_port);
                    }
                }
            }
            AppEvent::Log {
                source,
                level,
                line,
            } => {
                state.push_log(&source, &line);
                if !interactive && (overrides.verbose || level == "error") {
                    println!("[{}] {}", source, line);
                }
                if !state.verbose_logs {
                    continue;
                }
            }
            AppEvent::TunnelStarting(msg) => {
                state.public_url = None;
                state.tunnel = StepState::Starting(msg.clone());
                if !interactive {
                    println!("[  tunnel] starting {}", msg);
                }
            }
            AppEvent::TunnelReady(url) => {
                let is_shareable_url = url.starts_with("http://") || url.starts_with("https://");
                state.tunnel = StepState::Ready(if cfg.tunnel.mode == "token" {
                    "Connected (Named Tunnel)".to_string()
                } else {
                    "Connected (Quick Tunnel)".to_string()
                });
                state.public_url = Some(url.clone());

                if is_shareable_url {
                    send_orchestrator_cmd(
                        &orch_stdin,
                        serde_json::json!({ "cmd": "set_tunnel_url", "url": url }),
                    );
                    if cfg.auto_copy_link && copy_to_clipboard(&url) {
                        state.status_toast = Some("✔ Public link copied to clipboard!".to_string());
                    }
                }

                if !interactive {
                    println!("PUBLIC_URL={}", url);
                    println!("LOCAL_URL=http://localhost:{}", state.local_port);
                }
            }
            AppEvent::TunnelDisabled => {
                state.public_url = None;
                state.tunnel = StepState::Disabled;
                send_orchestrator_cmd(
                    &orch_stdin,
                    serde_json::json!({ "cmd": "set_tunnel_url", "url": "" }),
                );
            }
            AppEvent::TunnelError(err) => {
                state.public_url = None;
                state.tunnel = StepState::Error(err.clone());
                if !interactive {
                    eprintln!("[  tunnel] error: {}", err);
                }
            }
            AppEvent::Key(key) => {
                if key.modifiers.contains(KeyModifiers::CONTROL)
                    && matches!(key.code, KeyCode::Char('c') | KeyCode::Char('C'))
                {
                    let _ = tx.send(AppEvent::SignalShutdown);
                    continue;
                }

                match key.code {
                    KeyCode::Char('q') | KeyCode::Char('Q') => {
                        let _ = tx.send(AppEvent::SignalShutdown);
                        continue;
                    }
                    KeyCode::Char('c') | KeyCode::Char('C') => {
                        let target = state
                            .public_url
                            .clone()
                            .filter(|u| u.starts_with("http"))
                            .unwrap_or_else(|| format!("http://localhost:{}", state.local_port));
                        if copy_to_clipboard(&target) {
                            state.status_toast = Some(format!("✔ Copied {} to clipboard!", target));
                        } else {
                            state.status_toast = Some("⚠ Could not access Windows clipboard.".to_string());
                        }
                    }
                    KeyCode::Char('o') | KeyCode::Char('O') => {
                        if let Some(ref url) = state.public_url {
                            if url.starts_with("http") {
                                open_in_browser(url);
                                state.status_toast = Some(format!("↗ Opened {} in browser", url));
                            } else {
                                state.status_toast = Some(
                                    "⚠ Public URL not known — set Custom Public URL via [T].".to_string(),
                                );
                            }
                        } else {
                            state.status_toast =
                                Some("⚠ Public tunnel link is not ready yet.".to_string());
                        }
                    }
                    KeyCode::Char('l') | KeyCode::Char('L') => {
                        let local = format!("http://localhost:{}", state.local_port);
                        open_in_browser(&local);
                        state.status_toast = Some(format!("↗ Opened {} in browser", local));
                    }
                    KeyCode::Char('v') | KeyCode::Char('V') => {
                        state.verbose_logs = !state.verbose_logs;
                        state.status_toast = Some(if state.verbose_logs {
                            "ℹ Showing live service logs".to_string()
                        } else {
                            "ℹ Hid live service logs (still saved to data/logs/)".to_string()
                        });
                    }
                    KeyCode::Char('r') | KeyCode::Char('R') => {
                        if proxy_ready {
                            state.status_toast = Some("↻ Restarting Cloudflare Tunnel...".to_string());
                            tunnel_mgr.start(
                                cfg.tunnel.clone(),
                                state.local_port,
                                tx.clone(),
                                Arc::clone(&job),
                            );
                        }
                    }
                    KeyCode::Char('t') | KeyCode::Char('T') => {
                        input_paused.store(true, Ordering::SeqCst);
                        thread::sleep(Duration::from_millis(100));
                        if let Some(msg) = run_tunnel_setup_wizard(&mut cfg, &config_path) {
                            state.status_toast = Some(format!("✔ {}", msg));
                            if proxy_ready {
                                tunnel_mgr.start(
                                    cfg.tunnel.clone(),
                                    state.local_port,
                                    tx.clone(),
                                    Arc::clone(&job),
                                );
                            }
                        }
                        input_paused.store(false, Ordering::SeqCst);
                    }
                    _ => {}
                }
            }
            AppEvent::OrchestratorExited(_code) => {
                if state.shutting_down || !interactive {
                    break;
                }
                if state.status_toast.is_none() {
                    state.status_toast = Some(
                        "✖ Backend orchestrator exited. Check data/logs/orchestrator.log or press [Q] to exit."
                            .to_string(),
                    );
                }
            }
            AppEvent::SignalShutdown => {
                if !state.shutting_down {
                    state.shutting_down = true;
                    if interactive {
                        render_dashboard(&state);
                    } else {
                        println!("Shutting down Guildly services cleanly...");
                    }
                    tunnel_mgr.stop();
                    send_orchestrator_cmd(
                        &orch_stdin,
                        serde_json::json!({ "cmd": "shutdown" }),
                    );

                    // Wait up to 8 seconds for orchestrator to flush Postgres cleanly
                    let deadline = std::time::Instant::now() + Duration::from_secs(8);
                    while std::time::Instant::now() < deadline {
                        if orch_child.try_wait().ok().flatten().is_some() {
                            break;
                        }
                        thread::sleep(Duration::from_millis(100));
                    }
                    let _ = orch_child.kill();
                    let _ = orch_child.wait();
                    break;
                }
            }
        }

        if interactive {
            render_dashboard(&state);
        }
    }

    tunnel_mgr.stop();
    restore_terminal(interactive);
}
