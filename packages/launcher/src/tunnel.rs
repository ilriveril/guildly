use crate::config::TunnelConfig;
use crate::job_object::ProcessJobGuard;
use crate::AppEvent;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::thread;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const CLOUDFLARED_VERSION: &str = "2026.10.7";
const CLOUDFLARED_DOWNLOAD_URL: &str =
    "https://github.com/cloudflare/cloudflared/releases/download/2026.10.7/cloudflared-windows-amd64.exe";
const CLOUDFLARED_SHA256: &str =
    "2493dbc168923bb3e59e5e7716f71deced92992eea9acd6e9d74f84ac7751343";

pub struct TunnelManager {
    child: Arc<Mutex<Option<Child>>>,
    generation: Arc<AtomicU64>,
    runtime_dir: PathBuf,
    logs_dir: PathBuf,
}

impl TunnelManager {
    pub fn new(runtime_dir: PathBuf, logs_dir: PathBuf) -> Self {
        Self {
            child: Arc::new(Mutex::new(None)),
            generation: Arc::new(AtomicU64::new(0)),
            runtime_dir,
            logs_dir,
        }
    }

    pub fn stop(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut proc) = guard.take() {
                let _ = proc.kill();
                let _ = proc.wait();
            }
        }
    }

    pub fn start(
        &self,
        cfg: TunnelConfig,
        local_port: u16,
        tx: Sender<AppEvent>,
        job: Arc<Option<ProcessJobGuard>>,
    ) {
        self.stop();

        if !cfg.enabled {
            let _ = tx.send(AppEvent::TunnelDisabled);
            return;
        }

        let gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let gen_ref = Arc::clone(&self.generation);
        let child_slot = Arc::clone(&self.child);
        let runtime_dir = self.runtime_dir.clone();
        let logs_dir = self.logs_dir.clone();

        thread::spawn(move || {
            let bin_path = match ensure_cloudflared_binary(&runtime_dir, &tx) {
                Ok(p) => p,
                Err(err) => {
                    if gen_ref.load(Ordering::SeqCst) == gen {
                        let _ = tx.send(AppEvent::TunnelError(err));
                    }
                    return;
                }
            };

            if gen_ref.load(Ordering::SeqCst) != gen {
                return;
            }

            let is_token_mode = cfg.mode.eq_ignore_ascii_case("token");
            if is_token_mode && cfg.token.trim().is_empty() {
                let _ = tx.send(AppEvent::TunnelError(
                    "Named Tunnel selected, but token is empty. Press [T] to configure.".to_string(),
                ));
                return;
            }

            let start_msg = if is_token_mode {
                "Connecting Cloudflare Named Tunnel...".to_string()
            } else {
                format!("Requesting Quick Tunnel for 127.0.0.1:{}...", local_port)
            };
            let _ = tx.send(AppEvent::TunnelStarting(start_msg));

            let mut cmd = Command::new(&bin_path);
            if is_token_mode {
                // Pass TUNNEL_TOKEN via environment rather than CLI args so it is not exposed in process listings.
                cmd.env("TUNNEL_TOKEN", cfg.token.trim())
                    .args(["tunnel", "--no-autoupdate", "run"]);
            } else {
                cmd.args([
                    "tunnel",
                    "--url",
                    &format!("http://127.0.0.1:{}", local_port),
                    "--no-autoupdate",
                ]);
            }

            cmd.stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());

            #[cfg(windows)]
            cmd.creation_flags(CREATE_NO_WINDOW);

            let mut spawned = match cmd.spawn() {
                Ok(c) => c,
                Err(e) => {
                    let _ = tx.send(AppEvent::TunnelError(format!(
                        "Failed to start cloudflared: {}",
                        e
                    )));
                    return;
                }
            };

            if let Some(ref j) = *job {
                j.assign_child(&spawned);
            }

            let stdout = spawned.stdout.take();
            let stderr = spawned.stderr.take();

            if let Ok(mut guard) = child_slot.lock() {
                *guard = Some(spawned);
            }

            let log_file_path = logs_dir.join("cloudflared.log");
            if let Ok(meta) = fs::metadata(&log_file_path) {
                if meta.len() > 5 * 1024 * 1024 {
                    let old_path = logs_dir.join("cloudflared.old.log");
                    let _ = fs::remove_file(&old_path);
                    let _ = fs::rename(&log_file_path, &old_path);
                }
            }
            let shared_state = Arc::new(Mutex::new(TunnelParseState {
                emitted_ready: false,
                pending_quick_url: None,
                discovered_hostname: None,
                custom_public_url: cfg.custom_public_url.trim().trim_end_matches('/').to_string(),
                is_token_mode,
            }));

            if let Some(out) = stdout {
                spawn_tunnel_reader(
                    out,
                    log_file_path.clone(),
                    tx.clone(),
                    Arc::clone(&gen_ref),
                    gen,
                    Arc::clone(&shared_state),
                );
            }
            if let Some(err) = stderr {
                spawn_tunnel_reader(
                    err,
                    log_file_path,
                    tx,
                    gen_ref,
                    gen,
                    shared_state,
                );
            }
        });
    }
}

struct TunnelParseState {
    emitted_ready: bool,
    pending_quick_url: Option<String>,
    discovered_hostname: Option<String>,
    custom_public_url: String,
    is_token_mode: bool,
}

fn spawn_tunnel_reader<R: std::io::Read + Send + 'static>(
    reader: R,
    log_file: PathBuf,
    tx: Sender<AppEvent>,
    gen_ref: Arc<AtomicU64>,
    my_gen: u64,
    state: Arc<Mutex<TunnelParseState>>,
) {
    thread::spawn(move || {
        let buf = BufReader::new(reader);
        for line_res in buf.lines() {
            if gen_ref.load(Ordering::SeqCst) != my_gen {
                break;
            }
            let line = match line_res {
                Ok(l) => l,
                Err(_) => break,
            };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }

            if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&log_file) {
                let _ = writeln!(f, "{}", trimmed);
            }

            let _ = tx.send(AppEvent::Log {
                source: "tunnel".to_string(),
                level: "info".to_string(),
                line: trimmed.to_string(),
            });

            let mut guard = match state.lock() {
                Ok(g) => g,
                Err(_) => continue,
            };

            if !guard.is_token_mode {
                if let Some(url) = extract_trycloudflare_url(trimmed) {
                    if guard.pending_quick_url.is_none() {
                        guard.pending_quick_url = Some(url.clone());
                        let _ = tx.send(AppEvent::TunnelStarting(format!(
                            "Registering edge route ({})...",
                            url
                        )));
                    }
                }
                if !guard.emitted_ready
                    && (trimmed.contains("Registered tunnel connection")
                        || (trimmed.contains("Connection ") && trimmed.contains(" registered")))
                {
                    if let Some(url) = guard.pending_quick_url.clone() {
                        guard.emitted_ready = true;
                        let _ = tx.send(AppEvent::TunnelReady(url));
                    }
                }
            } else {
                if let Some(host_url) = extract_named_tunnel_hostname(trimmed) {
                    guard.discovered_hostname = Some(host_url.clone());
                    if guard.emitted_ready && guard.custom_public_url.is_empty() {
                        let _ = tx.send(AppEvent::TunnelReady(host_url));
                    }
                }
                if !guard.emitted_ready
                    && (trimmed.contains("Registered tunnel connection")
                        || (trimmed.contains("Connection ") && trimmed.contains(" registered")))
                {
                    guard.emitted_ready = true;
                    let resolved = if !guard.custom_public_url.is_empty() {
                        normalize_public_url(&guard.custom_public_url)
                    } else if let Some(ref discovered) = guard.discovered_hostname {
                        discovered.clone()
                    } else {
                        "Connected (Named Tunnel — set Public URL via [T])".to_string()
                    };
                    let _ = tx.send(AppEvent::TunnelReady(resolved));
                } else if trimmed.contains("Unauthorized: Invalid tunnel secret")
                    || trimmed.contains("failed to parse token")
                {
                    let _ = tx.send(AppEvent::TunnelError(
                        "Invalid Cloudflare Tunnel token. Press [T] to update.".to_string(),
                    ));
                }
            }
        }
    });
}

fn normalize_public_url(raw: &str) -> String {
    let s = raw.trim().trim_end_matches('/');
    if s.starts_with("http://") || s.starts_with("https://") {
        s.to_string()
    } else {
        format!("https://{}", s)
    }
}

pub fn extract_trycloudflare_url(line: &str) -> Option<String> {
    let mut search = line;
    while let Some(idx) = search.find("https://") {
        let after_scheme = &search[idx + "https://".len()..];
        let end = after_scheme
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '.'))
            .unwrap_or(after_scheme.len());
        let host = after_scheme[..end].trim_end_matches('.');
        if host.ends_with(".trycloudflare.com")
            && host != "api.trycloudflare.com"
            && host.len() > ".trycloudflare.com".len()
        {
            return Some(format!("https://{}", host));
        }
        search = after_scheme;
    }
    None
}

fn extract_named_tunnel_hostname(line: &str) -> Option<String> {
    for pattern in ["\\\"hostname\\\":\\\"", "\"hostname\":\""] {
        if let Some(idx) = line.find(pattern) {
            let rest = &line[idx + pattern.len()..];
            let end = rest
                .find(|c: char| c == '"' || c == '\\' || c.is_whitespace())
                .unwrap_or(rest.len());
            let host = rest[..end].trim();
            if host.contains('.') && !host.starts_with('*') {
                return Some(format!("https://{}", host));
            }
        }
    }
    None
}

fn ensure_cloudflared_binary(runtime_dir: &Path, tx: &Sender<AppEvent>) -> Result<PathBuf, String> {
    let bundled = runtime_dir.join("bin").join("cloudflared.exe");
    if bundled.exists() {
        return Ok(bundled);
    }

    // Check repo build cache if running in dev layout
    if let Some(parent) = runtime_dir.parent() {
        let cached = parent.join(".cache").join("launcher").join("cloudflared.exe");
        if cached.exists() {
            return Ok(cached);
        }
    }

    // Check system PATH
    if Command::new("cloudflared")
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
    {
        return Ok(PathBuf::from("cloudflared"));
    }

    // Fallback: download pinned official binary into runtime/bin/cloudflared.exe and verify SHA-256
    let _ = tx.send(AppEvent::TunnelStarting(format!(
        "Downloading cloudflared v{} (first run)...",
        CLOUDFLARED_VERSION
    )));
    let bin_dir = runtime_dir.join("bin");
    fs::create_dir_all(&bin_dir).map_err(|e| format!("Failed to create bin dir: {}", e))?;

    let tmp_path = bin_dir.join("cloudflared.exe.part");
    let resp = ureq::get(CLOUDFLARED_DOWNLOAD_URL)
        .call()
        .map_err(|e| format!("Failed to download cloudflared.exe: {}", e))?;

    let mut reader = resp.into_reader();
    let mut out_file =
        fs::File::create(&tmp_path).map_err(|e| format!("Failed to write cloudflared: {}", e))?;
    std::io::copy(&mut reader, &mut out_file)
        .map_err(|e| format!("Interrupted downloading cloudflared: {}", e))?;
    drop(out_file);

    let actual_sha256 = sha256_file_hex(&tmp_path)?;
    if !actual_sha256.eq_ignore_ascii_case(CLOUDFLARED_SHA256) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!(
            "cloudflared.exe SHA-256 verification failed (expected {}, got {}). Download aborted.",
            CLOUDFLARED_SHA256, actual_sha256
        ));
    }

    fs::rename(&tmp_path, &bundled)
        .map_err(|e| format!("Failed to finalize cloudflared.exe: {}", e))?;

    Ok(bundled)
}

fn sha256_file_hex(path: &Path) -> Result<String, String> {
    let data = fs::read(path).map_err(|e| format!("Failed to read {} for hashing: {}", path.display(), e))?;
    Ok(sha256_hex(&data))
}

fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = data.to_vec();
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for (i, word) in chunk.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    h.iter().map(|word| format!("{:08x}", word)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_quick_tunnel_box_line_and_ignores_api_or_docs() {
        let box_line = "2026-11-07T23:54:38Z INF |  https://techniques-extremely-cancel-sleep.trycloudflare.com                               |";
        assert_eq!(
            extract_trycloudflare_url(box_line),
            Some("https://techniques-extremely-cancel-sleep.trycloudflare.com".to_string())
        );

        let terms_line = "2026-11-07T23:54:36Z INF Terms (https://www.cloudflare.com/website-terms/)";
        assert_eq!(extract_trycloudflare_url(terms_line), None);

        let api_line = "GET https://api.trycloudflare.com/tunnel";
        assert_eq!(extract_trycloudflare_url(api_line), None);
    }

    #[test]
    fn computes_expected_sha256_digests() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn parses_named_tunnel_ingress_hostname() {
        let log_line = r#"2026-11-07T23:54:38Z INF Updated to new configuration config="{\"ingress\":[{\"hostname\":\"guild.example.org\",\"service\":\"http://localhost:3000\"}]}"#;
        assert_eq!(
            extract_named_tunnel_hostname(log_line),
            Some("https://guild.example.org".to_string())
        );
    }
}
