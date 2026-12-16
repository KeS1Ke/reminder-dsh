use std::collections::HashSet;
use std::ffi::c_void;
use std::fs;
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use windows::core::{Interface, GUID, PCWSTR};
use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};

use crate::instance::{
    activator_clsid_str, activator_clsid_u128, current_instance, is_owned_app_id_name,
    owned_app_ids, shortcut_suffix,
};
use crate::popup::xml::strip_extended_prefix;
use crate::win32::{
    from_wide_buf, get_programs_folder, reg_create_hkcu, reg_delete_tree_hkcu,
    reg_list_subkeys_hkcu, reg_query_sz, reg_read_sz, reg_set_sz, to_wide, GetLastError,
    MoveFileExW, SHChangeNotify, HKEY_CURRENT_USER, MOVEFILE_REPLACE_EXISTING,
};
const PKEY_AUMID_FMTID: GUID = GUID::from_u128(0x9F4C2855_9F79_4B39_A8D0_E1D42DE1D5F3);

const VT_LPWSTR: u16 = 31;
const VT_CLSID: u16 = 72;
const SHCNE_CREATE: i32 = 0x0000_0002;
const SHCNE_UPDATEITEM: i32 = 0x0000_2000;
const SHCNE_DELETE: i32 = 0x0000_0004;
const SHCNF_PATHW: u32 = 0x0005;

#[repr(C)]
struct RawPropertyKey {
    fmtid: GUID,
    pid: u32,
}

#[allow(dead_code)]
#[repr(C)]
struct RawPropVariant {
    vt: u16,
    reserved1: u16,
    reserved2: u16,
    reserved3: u16,
    data: *mut c_void,
    padding: usize,
}

#[allow(dead_code)]
#[repr(C)]
struct IPropertyStoreVtblRaw {
    query_interface: unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> i32,
    add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    release: unsafe extern "system" fn(*mut c_void) -> u32,
    get_count: unsafe extern "system" fn(*mut c_void, *mut u32) -> i32,
    get_at: unsafe extern "system" fn(*mut c_void, u32, *mut RawPropertyKey) -> i32,
    get_value:
        unsafe extern "system" fn(*mut c_void, *const RawPropertyKey, *mut RawPropVariant) -> i32,
    set_value:
        unsafe extern "system" fn(*mut c_void, *const RawPropertyKey, *const RawPropVariant) -> i32,
    commit: unsafe extern "system" fn(*mut c_void) -> i32,
}

/// (app_id, desktop exe, assets dir) triples already registered by this
/// process. The assets dir is part of the key so an icon-path change
/// re-registers (updating IconUri / shortcut icon) instead of hitting a
/// stale cache entry.
static REGISTERED: OnceLock<Mutex<HashSet<(String, Option<String>, String)>>> = OnceLock::new();
static STAGED_SEQ: AtomicU64 = AtomicU64::new(1);

fn read_shortcut_icon_location(link_path: &Path) -> Option<String> {
    let path_w = to_wide(&link_path.to_string_lossy());
    unsafe {
        let shell_link: IShellLinkW =
            CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let file: IPersistFile = shell_link.cast().ok()?;
        file.Load(PCWSTR::from_raw(path_w.as_ptr()), STGM(0)).ok()?;
        let mut buf = vec![0u16; 1024];
        let mut icon_index: i32 = 0;
        shell_link.GetIconLocation(&mut buf, &mut icon_index).ok()?;
        let icon_path = from_wide_buf(&buf);
        if icon_path.is_empty() {
            None
        } else {
            Some(format!("{icon_path},{icon_index}"))
        }
    }
}

fn write_and_swap_shortcut(
    staged: &Path,
    destination: &Path,
    target_exe: &str,
    icon_source: &str,
    app_id: &str,
    activator_clsid: u128,
) -> Result<(), String> {
    let staged_w = to_wide(&staged.to_string_lossy());
    let dest_w = to_wide(&destination.to_string_lossy());
    let target_w = to_wide(target_exe);
    let icon_w = to_wide(icon_source);
    let app_id_w = to_wide(app_id);

    unsafe {
        let shell_link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)
            .map_err(|e| format!("CoCreateInstance(ShellLink) failed: {e}"))?;
        shell_link
            .SetPath(PCWSTR::from_raw(target_w.as_ptr()))
            .map_err(|e| format!("IShellLinkW::SetPath failed: {e}"))?;
        shell_link
            .SetIconLocation(PCWSTR::from_raw(icon_w.as_ptr()), 0)
            .map_err(|e| format!("IShellLinkW::SetIconLocation failed: {e}"))?;

        let store: IPropertyStore = shell_link
            .cast()
            .map_err(|e| format!("QueryInterface(IPropertyStore) failed: {e}"))?;
        let store_raw = store.as_raw();
        let store_vtbl = &*(*(store_raw as *const *const IPropertyStoreVtblRaw));

        let key_id = RawPropertyKey {
            fmtid: PKEY_AUMID_FMTID,
            pid: 5,
        };
        let pv_id = RawPropVariant {
            vt: VT_LPWSTR,
            reserved1: 0,
            reserved2: 0,
            reserved3: 0,
            data: app_id_w.as_ptr() as *mut c_void,
            padding: 0,
        };
        let hr_id = (store_vtbl.set_value)(store_raw, &key_id, &pv_id);
        if hr_id < 0 {
            return Err(format!(
                "IPropertyStore::SetValue(AUMID) failed: 0x{:08X}",
                hr_id as u32
            ));
        }

        let mut activator_guid = GUID::from_u128(activator_clsid);
        let key_clsid = RawPropertyKey {
            fmtid: PKEY_AUMID_FMTID,
            pid: 26,
        };
        let pv_clsid = RawPropVariant {
            vt: VT_CLSID,
            reserved1: 0,
            reserved2: 0,
            reserved3: 0,
            data: (&mut activator_guid as *mut GUID) as *mut c_void,
            padding: 0,
        };
        let hr_clsid = (store_vtbl.set_value)(store_raw, &key_clsid, &pv_clsid);
        if hr_clsid < 0 {
            return Err(format!(
                "IPropertyStore::SetValue(ToastActivatorCLSID) failed: 0x{:08X}",
                hr_clsid as u32
            ));
        }

        store
            .Commit()
            .map_err(|e| format!("IPropertyStore::Commit failed: {e}"))?;

        let file: IPersistFile = shell_link
            .cast()
            .map_err(|e| format!("QueryInterface(IPersistFile) failed: {e}"))?;
        file.Save(PCWSTR::from_raw(staged_w.as_ptr()), true)
            .map_err(|e| format!("IPersistFile::Save failed: {e}"))?;
    }

    let replaced = destination.exists();
    let moved = unsafe {
        MoveFileExW(
            staged_w.as_ptr(),
            dest_w.as_ptr(),
            MOVEFILE_REPLACE_EXISTING,
        )
    };
    if moved == 0 {
        let err = unsafe { GetLastError() };
        return Err(format!("MoveFileExW failed with Win32 error {err}"));
    }
    unsafe {
        SHChangeNotify(
            if replaced {
                SHCNE_UPDATEITEM
            } else {
                SHCNE_CREATE
            },
            SHCNF_PATHW,
            dest_w.as_ptr() as *const c_void,
            ptr::null(),
        );
    }
    Ok(())
}

pub fn register_toast_identity(
    app_id: &str,
    assets_dir: &Path,
    desktop: Option<&str>,
) -> Result<(), String> {
    let instance = current_instance();
    let clsid_str = activator_clsid_str(instance);
    let clsid_u128 = activator_clsid_u128(instance);
    let icon_png = assets_dir.join("deepseek-harness.png");
    let icon_png_str = strip_extended_prefix(&icon_png.to_string_lossy());
    let icon_ico = assets_dir.join("deepseek-harness.ico");
    let icon_ico_str = if icon_ico.is_file() {
        Some(strip_extended_prefix(&icon_ico.to_string_lossy()))
    } else {
        None
    };
    let reg_path = format!("Software\\Classes\\AppUserModelId\\{app_id}");

    // Hold the lock for the whole registration: concurrent show/failure
    // toasts must not race the registry + shortcut writes, and a second
    // caller then observes the completed cache entry (double-checked by
    // construction). Toasts are infrequent, so serializing is cheap.
    let cache = REGISTERED.get_or_init(|| Mutex::new(HashSet::new()));
    let mut guard = cache
        .lock()
        .map_err(|_| "Toast identity registry lock poisoned".to_string())?;
    let marker = (
        app_id.to_string(),
        desktop.map(ToString::to_string),
        assets_dir.to_string_lossy().into_owned(),
    );
    if guard.contains(&marker) {
        // Another process/instance may have rewritten our registry values
        // (e.g. a legacy host sharing the base AUMID with different assets);
        // only trust the cache when the registry still matches.
        let icon_ok = reg_read_sz(HKEY_CURRENT_USER, &reg_path, Some("IconUri")).as_deref()
            == Some(icon_png_str.as_str());
        let activator_ok = reg_read_sz(HKEY_CURRENT_USER, &reg_path, Some("CustomActivator"))
            .as_deref()
            == Some(clsid_str);
        // A shortcut deleted behind our back must be recreated, not
        // papered over by the cache.
        let link_ok = match desktop {
            Some(_) => get_programs_folder().is_some_and(|programs| {
                PathBuf::from(programs)
                    .join("DeepSeek Harness Notifications")
                    .join(format!(
                        "DeepSeek Harness{}.lnk",
                        shortcut_suffix(app_id, instance)
                    ))
                    .is_file()
            }),
            None => true,
        };
        if icon_ok && activator_ok && link_ok {
            return Ok(());
        }
    }

    let key = reg_create_hkcu(&reg_path)?;
    let display_name = match instance {
        Some(instance) => format!("DeepSeek Harness ({})", instance.short_suffix),
        None => "DeepSeek Harness".to_string(),
    };
    reg_set_sz(key.0, "DisplayName", &display_name)?;
    reg_set_sz(key.0, "IconUri", &icon_png_str)?;
    reg_set_sz(key.0, "CustomActivator", clsid_str)?;

    if let Some(desktop_exe) = desktop {
        if let Some(programs) = get_programs_folder() {
            let directory = PathBuf::from(programs).join("DeepSeek Harness Notifications");
            let suffix = shortcut_suffix(app_id, instance);
            let link = directory.join(format!("DeepSeek Harness{suffix}.lnk"));
            let icon_source = icon_ico_str.as_deref().unwrap_or(desktop_exe);
            let expected_icon = format!("{icon_source},0");
            let current_icon = if link.is_file() {
                read_shortcut_icon_location(&link)
            } else {
                None
            };
            let same_icon = current_icon
                .as_deref()
                .is_some_and(|c| c.to_lowercase() == expected_icon.to_lowercase());
            let same_target =
                reg_query_sz(key.0, Some("DesktopShortcutTarget")).as_deref() == Some(desktop_exe);
            // The shortcut also embeds the AUMID + activator CLSID; if the
            // registry activator changed (instance switch), rewrite it even
            // when icon/target look unchanged.
            let same_activator =
                reg_query_sz(key.0, Some("DesktopShortcutActivator")).as_deref() == Some(clsid_str);

            if !link.is_file() || !same_target || !same_icon || !same_activator {
                fs::create_dir_all(&directory)
                    .map_err(|e| format!("Failed to create Start Menu folder: {e}"))?;
                let seq = STAGED_SEQ.fetch_add(1, Ordering::Relaxed);
                let staged = directory.join(format!(".register-{}-{seq}.lnk", std::process::id()));
                let res = write_and_swap_shortcut(
                    &staged,
                    &link,
                    desktop_exe,
                    icon_source,
                    app_id,
                    clsid_u128,
                );
                let _ = fs::remove_file(&staged);
                res?;
                reg_set_sz(key.0, "DesktopShortcutTarget", desktop_exe)?;
                reg_set_sz(key.0, "DesktopShortcutActivator", clsid_str)?;
            }
        }
    }

    guard.insert(marker);
    Ok(())
}

/// Remove toast identity registrations. Default: this instance's entries
/// (legacy entries without an instance id; a custom
/// `REMINDER_DSH_INSTANCE_ID` is normalized exactly like the JS host).
/// With `all`, enumerate and remove every per-instance identity
/// (`KeS1Ke.DSH[.2-.5][.I<16hex>]`) plus all notification shortcuts — the
/// JS host always injects a derived instance id the user cannot know, so
/// `--cleanup --all` is the documented uninstall path. Best-effort per
/// entry; failures are collected and reported.
pub fn cleanup_toast_identity(all: bool) -> Result<(), String> {
    let instance = current_instance();
    let mut errors = Vec::new();
    let app_ids: Vec<String> = if all {
        reg_list_subkeys_hkcu(r"Software\Classes\AppUserModelId")
            .into_iter()
            .filter(|name| is_owned_app_id_name(name))
            .collect()
    } else {
        owned_app_ids(instance)
    };
    for app_id in &app_ids {
        let reg_path = format!(r"Software\Classes\AppUserModelId\{app_id}");
        if let Err(err) = reg_delete_tree_hkcu(&reg_path) {
            errors.push(err);
        }
    }
    if let Some(programs) = get_programs_folder() {
        let directory = PathBuf::from(programs).join("DeepSeek Harness Notifications");
        let links: Vec<PathBuf> = if all {
            fs::read_dir(&directory)
                .map(|entries| {
                    entries
                        .flatten()
                        .map(|entry| entry.path())
                        .filter(|path| {
                            path.extension().is_some_and(|ext| ext == "lnk")
                                && path.file_name().is_some_and(|name| {
                                    name.to_string_lossy().starts_with("DeepSeek Harness")
                                })
                        })
                        .collect()
                })
                .unwrap_or_default()
        } else {
            owned_app_ids(instance)
                .iter()
                .map(|app_id| {
                    directory.join(format!(
                        "DeepSeek Harness{}.lnk",
                        shortcut_suffix(app_id, instance)
                    ))
                })
                .collect()
        };
        for link in links {
            match fs::remove_file(&link) {
                Ok(()) => {
                    let link_w = to_wide(&link.to_string_lossy());
                    unsafe {
                        SHChangeNotify(
                            SHCNE_DELETE,
                            SHCNF_PATHW,
                            link_w.as_ptr() as *const c_void,
                            ptr::null(),
                        );
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                Err(err) => errors.push(format!("Failed to remove {}: {err}", link.display())),
            }
        }
        // Remove the folder only if it is now empty (other instances may
        // still have shortcuts in it).
        let _ = fs::remove_dir(&directory);
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}
