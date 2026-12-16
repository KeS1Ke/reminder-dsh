use std::ffi::c_void;

use windows::core::PCWSTR;
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::UI::Shell::{ITaskbarList3, ITaskbarList4, TaskbarList};
use windows::Win32::UI::WindowsAndMessaging::HICON;

use crate::taskbar::icon::{format_badge_text, render_badge_icon};
use crate::taskbar::window::{is_same_window, TargetWindow};
use crate::win32::to_wide;

#[link(name = "user32")]
extern "system" {
    fn DestroyIcon(h_icon: *mut c_void) -> i32;
}

pub enum TaskbarListHandle {
    V4(ITaskbarList4),
    V3(ITaskbarList3),
}

impl TaskbarListHandle {
    pub fn create_and_init() -> Result<Self, String> {
        unsafe {
            if let Ok(list4) =
                CoCreateInstance::<_, ITaskbarList4>(&TaskbarList, None, CLSCTX_INPROC_SERVER)
            {
                list4
                    .HrInit()
                    .map_err(|e| format!("ITaskbarList4::HrInit failed: {e}"))?;
                return Ok(Self::V4(list4));
            }
            let list3 =
                CoCreateInstance::<_, ITaskbarList3>(&TaskbarList, None, CLSCTX_INPROC_SERVER)
                    .map_err(|e| format!("CoCreateInstance(ITaskbarList3) failed: {e}"))?;
            list3
                .HrInit()
                .map_err(|e| format!("ITaskbarList3::HrInit failed: {e}"))?;
            Ok(Self::V3(list3))
        }
    }

    pub fn set_overlay(&self, hwnd: isize, icon: isize, description: &str) -> Result<(), String> {
        let desc_w = to_wide(description);
        let hwnd_arg = HWND(hwnd as *mut c_void);
        let icon_arg = HICON(icon as *mut c_void);
        let desc_arg = PCWSTR::from_raw(desc_w.as_ptr());
        unsafe {
            match self {
                Self::V4(list4) => list4
                    .SetOverlayIcon(hwnd_arg, icon_arg, desc_arg)
                    .map_err(|e| format!("ITaskbarList4::SetOverlayIcon failed: {e}")),
                Self::V3(list3) => list3
                    .SetOverlayIcon(hwnd_arg, icon_arg, desc_arg)
                    .map_err(|e| format!("ITaskbarList3::SetOverlayIcon failed: {e}")),
            }
        }
    }
}

pub fn destroy_hicon(icon: isize) {
    if icon != 0 {
        unsafe {
            let _ = DestroyIcon(icon as *mut c_void);
        }
    }
}

pub struct BadgeOverlayState {
    list: TaskbarListHandle,
    pub targets: Vec<TargetWindow>,
    badge_icon: isize,
    badge_desc: String,
    /// Icons some window may still reference after a partially-failed
    /// update/rollback. Kept alive until a fully successful update (or
    /// Drop, after overlays are cleared) instead of being destroyed while
    /// the shell might still draw them.
    retired_icons: Vec<isize>,
}

impl BadgeOverlayState {
    pub fn new(list: TaskbarListHandle) -> Self {
        Self {
            list,
            targets: Vec::new(),
            badge_icon: 0,
            badge_desc: String::new(),
            retired_icons: Vec::new(),
        }
    }

    /// Clear the overlay on one target (e.g. it came to the foreground)
    /// and stop tracking it; other targets keep their badge.
    pub fn clear_target(&mut self, target: TargetWindow) {
        if is_same_window(target) {
            let _ = self.list.set_overlay(target.hwnd, 0, "");
        }
        self.targets.retain(|t| *t != target);
    }

    pub fn show_badge(&mut self, value: i32) -> Result<(), String> {
        let icon = render_badge_icon(value)?;
        let desc = format!("{} 个会话已完成", format_badge_text(value));
        let mut applied: Vec<TargetWindow> = Vec::new();
        let mut failed: Vec<TargetWindow> = Vec::new();
        let mut first_error: Option<String> = None;
        for &target in &self.targets {
            if !is_same_window(target) {
                failed.push(target);
                continue;
            }
            match self.list.set_overlay(target.hwnd, icon, &desc) {
                Ok(()) => applied.push(target),
                Err(err) => {
                    first_error.get_or_insert(err);
                    failed.push(target);
                }
            }
        }
        if applied.is_empty() {
            // Nothing updated: keep targets for a later retry and report.
            destroy_hicon(icon);
            return Err(first_error.unwrap_or_else(|| "No live taskbar target windows".to_string()));
        }
        // Partial success (e.g. one window closed mid-update): prune the
        // dead/failed targets and keep the healthy windows' badge instead
        // of erroring out and clearing every overlay on process exit.
        // Windows that failed keep the previous icon handle alive via
        // retired_icons until the next fully successful update.
        if !failed.is_empty() && self.badge_icon != 0 {
            self.retired_icons.push(self.badge_icon);
        } else if self.badge_icon != 0 {
            destroy_hicon(self.badge_icon);
        }
        if failed.is_empty() {
            for retired in self.retired_icons.drain(..) {
                destroy_hicon(retired);
            }
        }
        self.targets = applied;
        self.badge_icon = icon;
        self.badge_desc = desc;
        Ok(())
    }
}

impl Drop for BadgeOverlayState {
    fn drop(&mut self) {
        for &target in &self.targets {
            // Validate pid as well as HWND: a recycled handle belonging
            // to another process must not have its overlay cleared by us.
            if is_same_window(target) {
                let _ = self.list.set_overlay(target.hwnd, 0, "");
            }
        }
        if self.badge_icon != 0 {
            destroy_hicon(self.badge_icon);
            self.badge_icon = 0;
        }
        for retired in self.retired_icons.drain(..) {
            destroy_hicon(retired);
        }
    }
}
