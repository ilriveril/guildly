use std::io::{self, Read, Write};
use std::process;
use std::thread;
use std::time::Duration;

#[cfg(windows)]
#[link(name = "user32")]
extern "system" {
    fn GetAsyncKeyState(v_key: i32) -> i16;
}

#[cfg(windows)]
fn is_vk_down(vk: i32) -> bool {
    unsafe { ((GetAsyncKeyState(vk) as u16) & 0x8000) != 0 }
}

#[cfg(not(windows))]
fn is_vk_down(_vk: i32) -> bool {
    false
}

fn main() {
    let vks: Vec<i32> = std::env::args()
        .skip(1)
        .filter_map(|arg| arg.parse::<i32>().ok())
        .filter(|&vk| vk > 0 && vk < 256)
        .collect();

    if vks.is_empty() {
        eprintln!("Usage: guildly-input-helper <vk1> [vk2 ...]");
        process::exit(2);
    }

    // Exit automatically if the parent Electron process closes stdin or terminates.
    thread::spawn(|| {
        let mut stdin = io::stdin();
        let mut buf = [0u8; 64];
        loop {
            match stdin.read(&mut buf) {
                Ok(0) | Err(_) => process::exit(0),
                Ok(_) => {}
            }
        }
    });

    let mut was_down = false;
    let mut stdout = io::stdout();

    loop {
        let all_down = vks.iter().all(|&vk| is_vk_down(vk));
        if all_down != was_down {
            was_down = all_down;
            let msg = if all_down { "PTT_DOWN\n" } else { "PTT_UP\n" };
            if stdout.write_all(msg.as_bytes()).is_err() || stdout.flush().is_err() {
                process::exit(0);
            }
        }
        thread::sleep(Duration::from_millis(20));
    }
}
