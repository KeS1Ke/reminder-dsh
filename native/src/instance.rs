//! Per-instance toast identity derivation.
//!
//! Multiple DSH instances (e.g. several desktop installs / profiles) must not
//! share one COM activator CLSID or one AppUserModelId: Windows routes a
//! toast activation to whichever process registered the CLSID last, and one
//! AUMID shows only one banner stack. The JS host therefore passes a stable
//! per-instance identifier in `REMINDER_DSH_INSTANCE_ID`; both the
//! registration side (`popup::identity`) and the activation side
//! (`popup::activator`) derive the same CLSID/AUMID from it here, so the two
//! ends always agree within a process and across restarts of that instance.
//!
//! Without the variable (or with an empty/whitespace value) everything keeps
//! the historical fixed CLSID and `KeS1Ke.DSH[.2-.5]` AUMIDs, so older JS
//! hosts keep working unchanged.

use std::sync::OnceLock;

pub const INSTANCE_ENV_VAR: &str = "REMINDER_DSH_INSTANCE_ID";

/// Historical fixed activator CLSID, used when no instance id is provided.
pub const LEGACY_CLSID_U128: u128 = 0xBD86_FD58_A2BF_430E_A8D9_8D20_238E_D61A;
pub const LEGACY_CLSID_STR: &str = "{BD86FD58-A2BF-430E-A8D9-8D20238ED61A}";

const BASE_APP_IDS: [&str; 5] = [
    "KeS1Ke.DSH",
    "KeS1Ke.DSH.2",
    "KeS1Ke.DSH.3",
    "KeS1Ke.DSH.4",
    "KeS1Ke.DSH.5",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstanceIdentity {
    /// 16 lowercase hex chars (64-bit hash of the instance id). Used as the
    /// AUMID suffix; collisions across distinct ids are negligible and, in
    /// the worst case, degrade to the old shared-identity behaviour.
    pub suffix: String,
    /// First 8 hex chars of `suffix`, for human-visible names (shortcut /
    /// display name) where the full suffix would be unwieldy.
    pub short_suffix: String,
    pub clsid_u128: u128,
    pub clsid_str: String,
}

/// FNV-1a 64-bit with a domain-separation prefix, expanded with splitmix64
/// steps. Deterministic across runs/platforms (no SipHash random keys).
fn hash64(domain: &str, input: &str, seed: u64) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325 ^ seed;
    for byte in domain.bytes().chain([0u8]).chain(input.bytes()) {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    // splitmix64 finalizer for avalanche.
    let mut z = hash.wrapping_add(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

pub fn format_guid(u: u128) -> String {
    format!(
        "{{{:08X}-{:04X}-{:04X}-{:02X}{:02X}-{:02X}{:02X}{:02X}{:02X}{:02X}{:02X}}}",
        (u >> 96) as u32,
        (u >> 80) as u16,
        (u >> 64) as u16,
        (u >> 56) as u8,
        (u >> 48) as u8,
        (u >> 40) as u8,
        (u >> 32) as u8,
        (u >> 24) as u8,
        (u >> 16) as u8,
        (u >> 8) as u8,
        u as u8,
    )
}

/// Minimal SHA-256 (FIPS 180-4) for instance-id normalization; avoids a
/// crypto dependency for one short hash. Verified against known vectors
/// in tests.
fn sha256_hex(input: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (input.len() as u64).wrapping_mul(8);
    let mut msg = input.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for block in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[4 * i],
                block[4 * i + 1],
                block[4 * i + 2],
                block[4 * i + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) =
            (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (slot, value) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *slot = slot.wrapping_add(value);
        }
    }
    h.iter().map(|v| format!("{v:08x}")).collect()
}

/// Canonical instance id, matching the JS host (`getInstanceId`): a 32-hex
/// value passes through lowercased, anything else is SHA-256 hashed and
/// truncated to 32 hex chars. Without this, `--cleanup` with a custom
/// `REMINDER_DSH_INSTANCE_ID=work` derived a different identity than the
/// JS host that created the registry keys.
pub fn normalize_instance_id(raw: &str) -> String {
    let id = raw.trim();
    if id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()) {
        id.to_ascii_lowercase()
    } else {
        sha256_hex(id.as_bytes())[..32].to_string()
    }
}

/// Derive the identity for a raw instance id. `None`/empty/whitespace means
/// "no instance" and yields `None` (legacy fixed identity).
pub fn derive_instance(raw: Option<&str>) -> Option<InstanceIdentity> {
    let id = raw?.trim();
    if id.is_empty() {
        return None;
    }
    // Cap the hashed input so a pathological env value stays cheap; the cap
    // is on a char boundary and identical on both derivation ends.
    let normalized = normalize_instance_id(id);
    let id: &str = &normalized;
    let id: &str = if id.len() > 512 {
        let mut end = 512;
        while !id.is_char_boundary(end) {
            end -= 1;
        }
        &id[..end]
    } else {
        id
    };
    let suffix_hash = hash64("reminder-dsh/aumid", id, 0);
    let suffix = format!("{suffix_hash:016x}");
    let short_suffix = suffix[..8].to_string();

    let hi = hash64("reminder-dsh/clsid", id, 0x243f_6a88_85a3_08d3);
    let lo = hash64("reminder-dsh/clsid", id, 0x1319_8a2e_0370_7344);
    let mut clsid = (u128::from(hi) << 64) | u128::from(lo);
    // Stamp RFC 4122 version 4 / variant 10xx so the derived CLSID is a
    // well-formed GUID like the legacy one.
    clsid = (clsid & !(0xfu128 << 76)) | (0x4u128 << 76);
    clsid = (clsid & !(0x3u128 << 62)) | (0x2u128 << 62);
    if clsid == LEGACY_CLSID_U128 {
        clsid ^= 1;
    }
    Some(InstanceIdentity {
        suffix,
        short_suffix,
        clsid_u128: clsid,
        clsid_str: format_guid(clsid),
    })
}

/// The current process's instance identity, read once from the environment.
pub fn current_instance() -> Option<&'static InstanceIdentity> {
    static CURRENT: OnceLock<Option<InstanceIdentity>> = OnceLock::new();
    CURRENT
        .get_or_init(|| derive_instance(std::env::var(INSTANCE_ENV_VAR).ok().as_deref()))
        .as_ref()
}

pub fn activator_clsid_u128(instance: Option<&InstanceIdentity>) -> u128 {
    instance.map_or(LEGACY_CLSID_U128, |i| i.clsid_u128)
}

pub fn activator_clsid_str(instance: Option<&InstanceIdentity>) -> &str {
    instance.map_or(LEGACY_CLSID_STR, |i| i.clsid_str.as_str())
}

pub fn is_base_app_id(app_id: &str) -> bool {
    BASE_APP_IDS.contains(&app_id)
}

/// Map a JS-supplied base AUMID (`KeS1Ke.DSH[.2-.5]`) to the effective AUMID
/// for this instance. Idempotent: an already-effective id is returned as-is.
/// Without an instance the base id is returned unchanged (legacy behaviour).
pub fn effective_app_id(base_app_id: &str, instance: Option<&InstanceIdentity>) -> String {
    let Some(instance) = instance else {
        return base_app_id.to_string();
    };
    let suffix = format!(".I{}", instance.suffix);
    if base_app_id.ends_with(&suffix) {
        base_app_id.to_string()
    } else {
        format!("{base_app_id}{suffix}")
    }
}

/// Whether `app_id` is one this process may show/activate: a base id when
/// running without an instance, or this instance's effective id otherwise.
/// When an instance is set, another instance's effective id (and the bare
/// legacy id, which belongs to the no-instance host) is rejected so
/// activations cannot cross between instances.
pub fn is_known_app_id_for(app_id: &str, instance: Option<&InstanceIdentity>) -> bool {
    match instance {
        None => is_base_app_id(app_id),
        Some(instance) => BASE_APP_IDS
            .iter()
            .any(|base| effective_app_id(base, Some(instance)) == app_id),
    }
}

/// Human-visible shortcut/display suffix for an effective app id, e.g.
/// `""`, `" 2"`, `" (1a2b3c4d)"` or `" 2 (1a2b3c4d)"`.
pub fn shortcut_suffix(app_id: &str, instance: Option<&InstanceIdentity>) -> String {
    let base = match instance {
        Some(instance) => app_id
            .strip_suffix(&format!(".I{}", instance.suffix))
            .unwrap_or(app_id),
        None => app_id,
    };
    let stack = base
        .strip_prefix("KeS1Ke.DSH.")
        .map(|rest| format!(" {rest}"))
        .unwrap_or_default();
    match instance {
        Some(instance) => format!("{stack} ({})", instance.short_suffix),
        None => stack,
    }
}

/// Whether a registry subkey name under AppUserModelId is one of ours:
/// a base id, or a base id with a per-instance `.I<16hex>` suffix.
/// Used by `--cleanup --all` enumeration; strict so foreign keys that
/// merely share a prefix are never deleted.
pub fn is_owned_app_id_name(name: &str) -> bool {
    if is_base_app_id(name) {
        return true;
    }
    BASE_APP_IDS.iter().any(|base| {
        name.strip_prefix(base)
            .and_then(|rest| rest.strip_prefix(".I"))
            .is_some_and(|suffix| {
                suffix.len() == 16 && suffix.bytes().all(|b| b.is_ascii_hexdigit())
            })
    })
}

/// All app ids this process owns (for `--cleanup`): the five base ids, or
/// their effective forms when an instance is set.
pub fn owned_app_ids(instance: Option<&InstanceIdentity>) -> Vec<String> {
    BASE_APP_IDS
        .iter()
        .map(|base| effective_app_id(base, instance))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_instance_keeps_legacy_identity() {
        assert_eq!(derive_instance(None), None);
        assert_eq!(derive_instance(Some("")), None);
        assert_eq!(derive_instance(Some("  \t ")), None);
        assert_eq!(activator_clsid_u128(None), LEGACY_CLSID_U128);
        assert_eq!(activator_clsid_str(None), LEGACY_CLSID_STR);
        assert_eq!(format_guid(LEGACY_CLSID_U128), LEGACY_CLSID_STR);
        assert_eq!(effective_app_id("KeS1Ke.DSH.2", None), "KeS1Ke.DSH.2");
        assert!(is_known_app_id_for("KeS1Ke.DSH.5", None));
        assert!(!is_known_app_id_for("KeS1Ke.DSH.6", None));
        assert_eq!(shortcut_suffix("KeS1Ke.DSH", None), "");
        assert_eq!(shortcut_suffix("KeS1Ke.DSH.3", None), " 3");
    }

    #[test]
    fn derivation_is_deterministic_and_distinct() {
        let a = derive_instance(Some("instance-a")).unwrap();
        let a2 = derive_instance(Some(" instance-a ")).unwrap();
        let b = derive_instance(Some("instance-b")).unwrap();
        assert_eq!(a, a2);
        assert_ne!(a.clsid_u128, b.clsid_u128);
        assert_ne!(a.suffix, b.suffix);
        assert_ne!(a.clsid_u128, LEGACY_CLSID_U128);
        assert_eq!(a.suffix.len(), 16);
        assert_eq!(a.short_suffix, &a.suffix[..8]);
        // Version 4 / variant bits are stamped.
        assert_eq!((a.clsid_u128 >> 76) & 0xf, 4);
        assert_eq!((a.clsid_u128 >> 62) & 0x3, 2);
        assert_eq!(a.clsid_str, format_guid(a.clsid_u128));
        assert!(a.clsid_str.starts_with('{') && a.clsid_str.ends_with('}'));
    }

    #[test]
    fn normalization_matches_js_host() {
        // SHA-256("work") truncated, as computed by Node createHash.
        assert_eq!(
            normalize_instance_id("work"),
            "00e13ed7af55b27622f1d6eab5bec014"
        );
        assert_eq!(
            normalize_instance_id("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"),
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        // Direct --cleanup with a custom id derives the JS host's identity.
        assert_eq!(
            derive_instance(Some("work")),
            derive_instance(Some("00e13ed7af55b27622f1d6eab5bec014"))
        );
    }

    #[test]
    fn owned_app_id_names_are_strict() {
        assert!(is_owned_app_id_name("KeS1Ke.DSH"));
        assert!(is_owned_app_id_name("KeS1Ke.DSH.5.I0123456789abcdef"));
        assert!(!is_owned_app_id_name("KeS1Ke.DSH.6"));
        assert!(!is_owned_app_id_name("KeS1Ke.DSH.Ixyz"));
        assert!(!is_owned_app_id_name("KeS1Ke.DSHX.I0123456789abcdef"));
        assert!(!is_owned_app_id_name("Other.App"));
    }

    #[test]
    fn effective_app_ids_are_instance_scoped() {
        let a = derive_instance(Some("instance-a")).unwrap();
        let b = derive_instance(Some("instance-b")).unwrap();
        let eff = effective_app_id("KeS1Ke.DSH.2", Some(&a));
        assert_eq!(eff, format!("KeS1Ke.DSH.2.I{}", a.suffix));
        // Idempotent.
        assert_eq!(effective_app_id(&eff, Some(&a)), eff);
        assert!(is_known_app_id_for(&eff, Some(&a)));
        assert!(!is_known_app_id_for(&eff, Some(&b)));
        // Bare legacy id does not belong to an instanced host.
        assert!(!is_known_app_id_for("KeS1Ke.DSH.2", Some(&a)));
        assert_eq!(
            shortcut_suffix(&eff, Some(&a)),
            format!(" 2 ({})", a.short_suffix)
        );
        assert_eq!(
            shortcut_suffix(&effective_app_id("KeS1Ke.DSH", Some(&a)), Some(&a)),
            format!(" ({})", a.short_suffix)
        );
        assert_eq!(owned_app_ids(Some(&a)).len(), 5);
        assert!(owned_app_ids(Some(&a))
            .iter()
            .all(|id| is_known_app_id_for(id, Some(&a))));
    }
}
