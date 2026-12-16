use std::cell::RefCell;
use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::popup::reply_keys_logic::{
    arm_deadline_ms, armed_expired, is_shell_experience_host_exe, pass_enter_to_ime, should_send,
    ReplyTextState,
};
use crate::win32::{
    from_wide_buf, CloseHandle, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW,
    PROCESS_QUERY_LIMITED_INFORMATION,
};

const VK_RETURN: u32 = 0x0D;
const VK_SHIFT: i32 = 0x10;
const VK_CONTROL: i32 = 0x11;
const VK_MENU: i32 = 0x12;

const WH_KEYBOARD_LL: i32 = 13;
const EVENT_SYSTEM_FOREGROUND: u32 = 0x0003;
const WM_KEYDOWN: usize = 0x0100;
const WM_QUIT: u32 = 0x0012;
const SEND_MESSAGE_ID: u32 = 0x8001;
const REEVALUATE_ID: u32 = 0x8002;
const LLKHF_INJECTED: u32 = 0x10;
const KEYEVENTF_KEYUP: u32 = 2;
const GCS_COMPSTR: u32 = 8;
const WM_TIMER: u32 = 0x0113;
const REEVALUATE_TIMER_ID: usize = 1;
/// Periodic re-evaluation so an expired arm uninstalls the keyboard hook
/// even when neither foreground nor keys change.
const REEVALUATE_INTERVAL_MS: u32 = 15_000;

#[repr(C)]
struct KbdLlHookStruct {
    vk_code: u32,
    scan_code: u32,
    flags: u32,
    time: u32,
    dw_extra_info: usize,
}

#[repr(C)]
struct Point {
    x: i32,
    y: i32,
}

#[repr(C)]
struct Msg {
    hwnd: *mut c_void,
    message: u32,
    w_param: usize,
    l_param: isize,
    time: u32,
    pt: Point,
}

type HookProc = unsafe extern "system" fn(i32, usize, isize) -> isize;
type WinEventProc = unsafe extern "system" fn(*mut c_void, u32, *mut c_void, i32, i32, u32, u32);

#[link(name = "user32")]
extern "system" {
    fn SetWindowsHookExW(
        id_hook: i32,
        lpfn: HookProc,
        hmod: *mut c_void,
        dw_thread_id: u32,
    ) -> *mut c_void;
    fn UnhookWindowsHookEx(hhk: *mut c_void) -> i32;
    fn SetWinEventHook(
        event_min: u32,
        event_max: u32,
        hmod_win_event_proc: *mut c_void,
        pfn_win_event_proc: WinEventProc,
        id_process: u32,
        id_thread: u32,
        dw_flags: u32,
    ) -> *mut c_void;
    fn UnhookWinEvent(h_win_event_hook: *mut c_void) -> i32;
    fn CallNextHookEx(hhk: *mut c_void, n_code: i32, w_param: usize, l_param: isize) -> isize;
    fn GetForegroundWindow() -> *mut c_void;
    fn GetAsyncKeyState(v_key: i32) -> i16;
    fn GetWindowThreadProcessId(hwnd: *mut c_void, lpdw_process_id: *mut u32) -> u32;
    fn GetClassNameW(hwnd: *mut c_void, lp_class_name: *mut u16, n_max_count: i32) -> i32;
    fn PeekMessageW(
        lp_msg: *mut Msg,
        hwnd: *mut c_void,
        w_msg_filter_min: u32,
        w_msg_filter_max: u32,
        w_remove_msg: u32,
    ) -> i32;
    fn GetMessageW(
        lp_msg: *mut Msg,
        hwnd: *mut c_void,
        w_msg_filter_min: u32,
        w_msg_filter_max: u32,
    ) -> i32;
    fn TranslateMessage(lp_msg: *const Msg) -> i32;
    fn DispatchMessageW(lp_msg: *const Msg) -> isize;
    fn PostThreadMessageW(id_thread: u32, msg: u32, w_param: usize, l_param: isize) -> i32;
    fn SetTimer(
        hwnd: *mut c_void,
        n_id_event: usize,
        u_elapse: u32,
        lp_timer_func: *const c_void,
    ) -> usize;
    fn KillTimer(hwnd: *mut c_void, u_id_event: usize) -> i32;
    fn keybd_event(b_vk: u8, b_scan: u8, dw_flags: u32, dw_extra_info: usize);
}

#[link(name = "imm32")]
extern "system" {
    fn ImmGetContext(hwnd: *mut c_void) -> *mut c_void;
    fn ImmReleaseContext(hwnd: *mut c_void, h_imc: *mut c_void) -> i32;
    fn ImmGetCompositionStringW(
        h_imc: *mut c_void,
        dw_index: u32,
        lp_buf: *mut c_void,
        dw_buf_len: u32,
    ) -> i32;
    fn ImmGetDefaultIMEWnd(hwnd: *mut c_void) -> *mut c_void;
}

/// (arm count, monotonic-millis deadline; 0 = no deadline). One mutex so
/// expiry reset and a concurrent arm() cannot tear each other.
static ARM_STATE: Mutex<(i32, u64)> = Mutex::new((0, 0));
static THREAD_ID: AtomicU32 = AtomicU32::new(0);
/// (generation, handle). The generation lets an exiting hook thread clear
/// only its own slot, never a successor's.
static WORKER: Mutex<Option<(u64, JoinHandle<()>)>> = Mutex::new(None);
static WORKER_GEN: AtomicU64 = AtomicU64::new(0);

/// Monotonic millis since first use: immune to wall-clock adjustments
/// and sleep/wake jumps that SystemTime would suffer.
fn now_ms() -> u64 {
    static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64
}

/// Whether the hook is currently armed, enforcing the TTL: an expired arm
/// resets the count so a forgotten arm cannot keep the hook alive.
fn armed_now() -> bool {
    let Ok(mut state) = ARM_STATE.lock() else {
        return false;
    };
    if state.0 <= 0 {
        return false;
    }
    if armed_expired(now_ms(), state.1) {
        *state = (0, 0);
        return false;
    }
    true
}

struct HookState {
    text: ReplyTextState,
    hook: *mut c_void,
    foreground_hook: *mut c_void,
    seen_hwnd: *mut c_void,
    seen_pid: u32,
    seen_notification: bool,
    /// pid -> is ShellExperienceHost, so the keyboard callback does not
    /// OpenProcess on every key. Bounded; cleared when full (pids are
    /// re-checked against the window's current pid + class each time, so
    /// HWND/pid reuse cannot silently inherit a stale verdict for a
    /// different window).
    pid_cache: Vec<(u32, bool, Instant)>,
}

impl Default for HookState {
    fn default() -> Self {
        Self {
            text: ReplyTextState::default(),
            hook: ptr::null_mut(),
            foreground_hook: ptr::null_mut(),
            seen_hwnd: ptr::null_mut(),
            seen_pid: 0,
            seen_notification: false,
            pid_cache: Vec::new(),
        }
    }
}

thread_local! {
    static HOOK_STATE: RefCell<HookState> = RefCell::new(HookState::default());
}

pub fn arm() {
    if let Ok(mut state) = ARM_STATE.lock() {
        state.1 = arm_deadline_ms(now_ms());
        state.0 = state.0.saturating_add(1);
    }
    // Self-heal entry point: if the hook thread died, restart it here
    // instead of nudging a dead thread forever.
    start();
    nudge();
}

pub fn disarm() {
    if let Ok(mut state) = ARM_STATE.lock() {
        state.0 = state.0.saturating_sub(1).max(0);
        if state.0 == 0 {
            state.1 = 0;
        }
    }
    nudge();
}

fn nudge() {
    let tid = THREAD_ID.load(Ordering::Acquire);
    if tid != 0 {
        unsafe {
            PostThreadMessageW(tid, REEVALUATE_ID, 0, 0);
        }
    }
}

pub fn start() {
    let ready = Arc::new((Mutex::new(false), Condvar::new()));
    {
        let Ok(mut slot) = WORKER.lock() else {
            return;
        };
        if let Some((_, handle)) = slot.as_ref() {
            if !handle.is_finished() {
                return;
            }
            // Previous hook thread died on its own; reap it so the hook
            // can restart instead of being wedged for the process lifetime.
            if let Some((_, finished)) = slot.take() {
                let _ = finished.join();
            }
        }
        let generation = WORKER_GEN.fetch_add(1, Ordering::AcqRel) + 1;
        let ready_tx = Arc::clone(&ready);
        let handle = std::thread::spawn(move || {
            hook_loop(generation, ready_tx);
        });
        *slot = Some((generation, handle));
    }
    // Wait for readiness without holding WORKER, so stop()/the exiting
    // thread can take the slot meanwhile.
    let deadline = Instant::now() + Duration::from_secs(5);
    if let Ok(mut guard) = ready.0.lock() {
        while !*guard {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            let (next_g, timeout_res) = ready
                .1
                .wait_timeout(guard, deadline - now)
                .unwrap_or_else(|e| e.into_inner());
            guard = next_g;
            if timeout_res.timed_out() {
                break;
            }
        }
    };
}

pub fn stop() {
    let tid = THREAD_ID.load(Ordering::Acquire);
    if tid != 0 {
        unsafe {
            PostThreadMessageW(tid, WM_QUIT, 0, 0);
        }
    }
    // Take the handle, then join without holding the lock: the exiting
    // thread clears its own slot and would deadlock against a held lock.
    let handle = WORKER.lock().ok().and_then(|mut slot| slot.take());
    if let Some((generation, handle)) = handle {
        // Bounded join: a wedged hook thread must not hang shutdown. If it
        // outlives the grace period, put it back so a later start() can
        // reap/restart once it finally exits.
        let deadline = Instant::now() + Duration::from_secs(2);
        while !handle.is_finished() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        if handle.is_finished() {
            let _ = handle.join();
        } else if let Ok(mut slot) = WORKER.lock() {
            if slot.is_none() {
                *slot = Some((generation, handle));
            }
        }
    }
}

fn signal_ready(ready: &Arc<(Mutex<bool>, Condvar)>) {
    if let Ok(mut guard) = ready.0.lock() {
        *guard = true;
        ready.1.notify_all();
    }
}

fn down(vk: i32) -> bool {
    unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
}

fn is_notification_window(st: &mut HookState, hwnd: *mut c_void) -> bool {
    if hwnd.is_null() {
        return false;
    }
    // Fast path for the keyboard callback: same foreground window as last
    // time. Foreground changes arrive via the WinEvent hook, which
    // re-evaluates with the full check below.
    if hwnd == st.seen_hwnd && st.seen_pid != 0 {
        return st.seen_notification;
    }

    let mut pid: u32 = 0;
    unsafe {
        GetWindowThreadProcessId(hwnd, &mut pid);
    }
    st.seen_hwnd = hwnd;
    st.seen_pid = pid;
    st.seen_notification = false;
    if pid == 0 {
        return false;
    }

    let mut cls_buf = [0u16; 64];
    let len = unsafe { GetClassNameW(hwnd, cls_buf.as_mut_ptr(), cls_buf.len() as i32) };
    if len <= 0 || from_wide_buf(&cls_buf[..len as usize]) != "Windows.UI.Core.CoreWindow" {
        return false;
    }

    // Cache entries expire: a reused pid must not inherit the old verdict.
    st.pid_cache
        .retain(|(_, _, at)| at.elapsed() < Duration::from_secs(60));
    if let Some(&(_, cached, _)) = st.pid_cache.iter().find(|(p, _, _)| *p == pid) {
        st.seen_notification = cached;
        return cached;
    }

    // Slow path (once per pid): resolve the owning process image.
    let proc_handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if proc_handle.is_null() {
        return false;
    }
    let mut name_buf = [0u16; 512];
    let mut size = name_buf.len() as u32;
    let ok =
        unsafe { QueryFullProcessImageNameW(proc_handle, 0, name_buf.as_mut_ptr(), &mut size) };
    unsafe {
        CloseHandle(proc_handle);
    }
    if ok != 0 && size > 0 {
        let exe_path = from_wide_buf(&name_buf[..size as usize]);
        st.seen_notification = is_shell_experience_host_exe(&exe_path);
        if st.pid_cache.len() >= 32 {
            st.pid_cache.clear();
        }
        st.pid_cache
            .push((pid, st.seen_notification, Instant::now()));
    }
    st.seen_notification
}

fn context_composing(hwnd: *mut c_void) -> bool {
    let ctx = unsafe { ImmGetContext(hwnd) };
    if ctx.is_null() {
        return false;
    }
    let len = unsafe { ImmGetCompositionStringW(ctx, GCS_COMPSTR, ptr::null_mut(), 0) };
    unsafe {
        ImmReleaseContext(hwnd, ctx);
    }
    len > 0
}

fn composing(hwnd: *mut c_void) -> bool {
    if context_composing(hwnd) {
        return true;
    }
    let ime = unsafe { ImmGetDefaultIMEWnd(hwnd) };
    !ime.is_null() && ime != hwnd && context_composing(ime)
}

fn tap_ctrl_enter() {
    unsafe {
        keybd_event(VK_CONTROL as u8, 0, 0, 0);
        keybd_event(VK_RETURN as u8, 0, 0, 0);
        keybd_event(VK_RETURN as u8, 0, KEYEVENTF_KEYUP, 0);
        keybd_event(VK_CONTROL as u8, 0, KEYEVENTF_KEYUP, 0);
    }
}

fn install_if_needed() {
    install_if_needed_inner(false);
}

/// `force_recheck` bypasses the seen-window fast path (foreground changed,
/// periodic timer, arm/disarm), so an HWND reused by another process is
/// re-identified instead of inheriting the old verdict.
fn install_if_needed_inner(force_recheck: bool) {
    HOOK_STATE.with(|cell| {
        // try_borrow: a re-entrant callback (external Win32 call below
        // pumping messages) must skip, never panic across the FFI boundary.
        let Ok(mut st) = cell.try_borrow_mut() else {
            return;
        };
        if force_recheck {
            st.seen_hwnd = ptr::null_mut();
            st.seen_pid = 0;
        }
        let fg = unsafe { GetForegroundWindow() };
        let want = armed_now() && is_notification_window(&mut st, fg);
        if !want {
            st.text.reset();
        }
        if want {
            if st.hook.is_null() {
                st.hook = unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, on_key, ptr::null_mut(), 0) };
            }
        } else if !st.hook.is_null() {
            unsafe {
                UnhookWindowsHookEx(st.hook);
            }
            st.hook = ptr::null_mut();
        }
    });
}

fn swallow_enter(w_param: usize, l_param: isize) -> bool {
    if w_param != WM_KEYDOWN || l_param == 0 {
        return false;
    }
    let key = unsafe { &*(l_param as *const KbdLlHookStruct) };
    let injected = (key.flags & LLKHF_INJECTED) != 0;

    HOOK_STATE.with(|cell| {
        let Ok(mut st) = cell.try_borrow_mut() else {
            return false;
        };
        if !armed_now() {
            st.text.reset();
            return false;
        }
        let fg = unsafe { GetForegroundWindow() };
        let notification = is_notification_window(&mut st, fg);
        let ctrl = down(VK_CONTROL);
        let alt = down(VK_MENU);
        let shift = down(VK_SHIFT);
        if !notification {
            st.text.reset();
            return false;
        }
        if key.vk_code != VK_RETURN {
            // Injected keys count too (e.g. IME-committed text), matching
            // the previous behaviour.
            let _ = injected;
            st.text.note_input(key.vk_code, ctrl, shift);
            return false;
        }
        if injected {
            return false;
        }
        if !should_send(shift, ctrl, alt, st.text.has_text()) {
            return false;
        }
        if pass_enter_to_ime(composing(fg)) {
            return false;
        }
        st.text.reset();
        true
    })
}

unsafe extern "system" fn on_foreground(
    _event_hook: *mut c_void,
    _event_type: u32,
    _hwnd: *mut c_void,
    id_object: i32,
    _id_child: i32,
    _event_thread: u32,
    _time: u32,
) {
    if id_object == 0 {
        let _ = std::panic::catch_unwind(|| install_if_needed_inner(true));
    }
}

unsafe extern "system" fn on_key(code: i32, w_param: usize, l_param: isize) -> isize {
    // Never let a panic unwind across the hook boundary.
    let swallow =
        code >= 0 && std::panic::catch_unwind(|| swallow_enter(w_param, l_param)).unwrap_or(false);
    if swallow {
        let tid = THREAD_ID.load(Ordering::Acquire);
        if tid != 0 {
            PostThreadMessageW(tid, SEND_MESSAGE_ID, 0, 0);
        }
        return 1;
    }
    // hhk is ignored by Windows; passing null avoids reading HOOK_STATE
    // (possibly borrowed by a re-entrant caller) outside catch_unwind.
    CallNextHookEx(ptr::null_mut(), code, w_param, l_param)
}

fn hook_loop(generation: u64, ready: Arc<(Mutex<bool>, Condvar)>) {
    unsafe {
        let mut msg = Msg {
            hwnd: ptr::null_mut(),
            message: 0,
            w_param: 0,
            l_param: 0,
            time: 0,
            pt: Point { x: 0, y: 0 },
        };
        PeekMessageW(&mut msg, ptr::null_mut(), 0, 0, 0);
        let tid = GetCurrentThreadId();
        THREAD_ID.store(tid, Ordering::Release);

        let fg_hook = SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            ptr::null_mut(),
            on_foreground,
            0,
            0,
            0,
        );
        HOOK_STATE.with(|cell| {
            cell.borrow_mut().foreground_hook = fg_hook;
        });
        install_if_needed();
        signal_ready(&ready);
        // With a NULL hwnd the system assigns the timer id; save the
        // returned value for WM_TIMER matching and KillTimer.
        let timer_id = SetTimer(
            ptr::null_mut(),
            REEVALUATE_TIMER_ID,
            REEVALUATE_INTERVAL_MS,
            ptr::null(),
        );

        while GetMessageW(&mut msg, ptr::null_mut(), 0, 0) > 0 {
            if msg.message == REEVALUATE_ID || (msg.message == WM_TIMER && msg.w_param == timer_id)
            {
                // Also enforces the arm TTL when nothing else changes.
                let _ = std::panic::catch_unwind(|| install_if_needed_inner(true));
            } else if msg.message == SEND_MESSAGE_ID {
                tap_ctrl_enter();
            } else {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }

        if timer_id != 0 {
            KillTimer(ptr::null_mut(), timer_id);
        }
        HOOK_STATE.with(|cell| {
            let mut st = cell.borrow_mut();
            if !st.hook.is_null() {
                UnhookWindowsHookEx(st.hook);
                st.hook = ptr::null_mut();
            }
            if !st.foreground_hook.is_null() {
                UnhookWinEvent(st.foreground_hook);
                st.foreground_hook = ptr::null_mut();
            }
        });
        // Clear our own registrations so a later start() can restart the
        // hook, without clobbering a successor thread's slot/id.
        if THREAD_ID.load(Ordering::Acquire) == tid {
            THREAD_ID.store(0, Ordering::Release);
        }
        if let Ok(mut slot) = WORKER.lock() {
            if matches!(slot.as_ref(), Some((gen, _)) if *gen == generation) {
                // Dropping our own JoinHandle detaches; do not join self.
                let _ = slot.take();
            }
        }
    }
}
