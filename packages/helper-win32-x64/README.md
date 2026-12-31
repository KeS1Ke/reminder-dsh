# @kesike/reminder-dsh-win32-x64

**English** | [Simplified Chinese guide](https://github.com/KeS1Ke/reminder-dsh/blob/main/README.zh-CN.md)

Prebuilt Windows x64 (`x86_64-pc-windows-gnullvm`) native helper binary (`bin/dsh-reminder-helper.exe`) for [`@kesike/reminder-dsh`](https://www.npmjs.com/package/@kesike/reminder-dsh). The helper shows the Windows completion and approval toasts and the taskbar badge for the main plugin.

This package is not meant to be installed directly. The main package declares this helper at the same version under `optionalDependencies`. npm installs it automatically only on Windows x64 because this package declares `os: ["win32"]` and `cpu: ["x64"]`, so it is skipped on other platforms. If optional dependencies are disabled at install time (for example `--omit=optional`), the main package falls back to downloading the same helper from the matching GitHub Release in its `postinstall` script, verifying the published SHA-256 checksum before use. Set `REMINDER_DSH_SKIP_HELPER_DOWNLOAD=1` to disable that download, or point `DSH_REMINDER_HELPER_PATH` at a helper you built yourself from `native/Cargo.toml` in the [source repository](https://github.com/KeS1Ke/reminder-dsh).

The binary in this package is **not Authenticode code-signed**: Windows cannot show a verified publisher for it, and SmartScreen or antivirus software may warn about it. See the main package README for the full supply-chain notes, the multi-instance limitations, and the manual cleanup steps for the per-user registry keys, Start menu shortcuts, and cache folders the plugin creates.

MITNC-1.0 (MIT + NO CLAUDE License — MIT-style permissive terms for everyone except Anthropic, PBC). See `LICENSE`.
