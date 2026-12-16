use std::ffi::c_void;
use std::path::Path;
use std::ptr;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::win32::to_wide;

static SOUND_SEQ: AtomicU64 = AtomicU64::new(1);

#[link(name = "winmm")]
extern "system" {
    fn mciSendStringW(
        lpsz_command: *const u16,
        lpsz_return_string: *mut u16,
        cch_return: u32,
        hwnd_callback: *mut c_void,
    ) -> u32;
}

fn send_mci(cmd: &str) -> u32 {
    let w = to_wide(cmd);
    unsafe { mciSendStringW(w.as_ptr(), ptr::null_mut(), 0, ptr::null_mut()) }
}

fn play_blocking(path: &str) -> bool {
    if path.contains(['\r', '\n', '"']) || !Path::new(path).is_file() {
        return false;
    }
    let seq = SOUND_SEQ.fetch_add(1, Ordering::Relaxed);
    let alias = format!("dsh{}_{seq}", std::process::id());
    let kind = if path.to_ascii_lowercase().ends_with(".mp3") {
        "mpegvideo"
    } else {
        "waveaudio"
    };
    if send_mci(&format!(r#"open "{path}" type {kind} alias {alias}"#)) != 0 {
        return false;
    }
    let played = send_mci(&format!("play {alias} wait")) == 0;
    let _ = send_mci(&format!("close {alias}"));
    played
}

/// Play `path`, falling back to `fallback` in-process when playback fails.
/// (The JS host cannot observe MCI failures, so a JS-side retry never fired.)
pub fn play_sound(path: &str, fallback: Option<&str>, async_play: bool) {
    let path = path.to_string();
    let fallback = fallback.map(ToString::to_string);
    let run = move || {
        if !play_blocking(&path) {
            if let Some(fallback) = fallback.as_deref().filter(|f| *f != path) {
                let _ = play_blocking(fallback);
            }
        }
    };
    if async_play {
        std::thread::spawn(run);
    } else {
        run();
    }
}
