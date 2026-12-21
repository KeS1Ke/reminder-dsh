# @kesike/reminder-dsh-win32-x64

Prebuilt Windows x64 (`x86_64-pc-windows-msvc`) native helper binary (`bin/dsh-reminder-helper.exe`) for [`@kesike/reminder-dsh`](https://www.npmjs.com/package/@kesike/reminder-dsh). The helper shows the Windows completion and approval toasts and the taskbar badge for the main plugin.

This package is not meant to be installed directly. The main package declares this helper at the same version under `optionalDependencies`. npm installs it automatically only on Windows x64 because this package declares `os: ["win32"]` and `cpu: ["x64"]`, so it is skipped on other platforms. If optional dependencies are disabled at install time (for example `--omit=optional`), the main package falls back to downloading the same helper from the matching GitHub Release in its `postinstall` script, verifying the published SHA-256 checksum before use. Set `REMINDER_DSH_SKIP_HELPER_DOWNLOAD=1` to disable that download, or point `DSH_REMINDER_HELPER_PATH` at a helper you built yourself from `native/Cargo.toml` in the [source repository](https://github.com/KeS1Ke/reminder-dsh).

The binary in this package is **not Authenticode code-signed**: Windows cannot show a verified publisher for it, and SmartScreen or antivirus software may warn about it. See the main package README for the full supply-chain notes, the multi-instance limitations, and the manual cleanup steps for the per-user registry keys, Start menu shortcuts, and cache folders the plugin creates.

这是 [`@kesike/reminder-dsh`](https://www.npmjs.com/package/@kesike/reminder-dsh) 的 Windows x64 预编译原生 helper 子包（`bin/dsh-reminder-helper.exe`，版本与主包一致，为 0.2.7），无需单独安装：本包发布到 npm 后，主包将在 `optionalDependencies` 中以相同版本声明它（在此之前主包尚未声明，如已手动安装则会使用手动安装的副本），届时 npm 只在 Windows x64 上自动安装，其他平台会跳过。若安装时禁用了可选依赖，主包会改由 `postinstall` 从对应版本的 GitHub Release 下载同一 helper 并校验 SHA-256；设置 `REMINDER_DSH_SKIP_HELPER_DOWNLOAD=1` 可禁用该下载，也可用 `DSH_REMINDER_HELPER_PATH` 指定自行编译的 helper。本包中的二进制没有 Authenticode 代码签名，SmartScreen 或杀毒软件可能会发出警告。供应链说明、多实例限制与卸载残留清理见主包 README。

MIT-NC (strict). Commercial use, including internal business use by for-profit organizations, requires prior written permission. See `LICENSE`.
