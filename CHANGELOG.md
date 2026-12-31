# Changelog

[Project home](README.md) · [Simplified Chinese](CHANGELOG.zh-CN.md) · [User guide](GUIDE.md)

## What's new in 0.2.10

- Long fallback previews can use both title lines. Questions and approvals still appear immediately.
- AI notification titles now have a 2,048-token generation budget and a 15-second timeout. The displayed title stays short.

## What's new in 0.2.9

- Windows notifications allow two title lines and collapse line breaks. Short AI titles keep the action and product name visible when DSH provides a truncated fallback.

## What's new in 0.2.8

- Aligned `@kesike/reminder-dsh`, `@kesike/reminder-dsh-win32-x64`, and the native helper at version `0.2.8` so the published npm packages match the repository's `MITNC-1.0` license update.

## What's new in 0.2.7

- Pending DSH questions now trigger an immediate Windows notification with the first question and a count for batches. Click to answer in the original session. Question text may appear on the lock screen.
- Use the native Send button to reply. The plugin no longer intercepts keyboard input. Fixes cover Unicode paths, burst badge updates, helper version selection and retrying failed session opens.
- Only the latest waiting completion per session is kept. The queue holds up to 64 waiting completions, drops the oldest on overflow and expires entries after ten minutes. Questions and approvals bypass this queue. Turning off summaries hides prepared text on unsent completions.
- The Windows x64 helper is installed automatically at version 0.2.7.

## What's new in 0.2.6

- The main package, the `@kesike/reminder-dsh-win32-x64` helper subpackage, and the native helper are version-aligned at 0.2.6.
- Helper delivery uses the `@kesike/reminder-dsh-win32-x64` optional subpackage on Windows x64, with a SHA-256-verified download from the matching GitHub Release as fallback (see [How the native helper is obtained](GUIDE.md#how-the-native-helper-is-obtained)).
- Toast activation routes (reply, approval decision, open-session) carry an instance identifier, so a click is only honoured by the backend instance that sent the toast. Running several enabled backends/profiles for the same Windows user is still not fully supported; see [Multiple backends or profiles](GUIDE.md#multiple-backends-or-profiles).
- Uninstall leftovers (per-user registry keys, Start menu shortcuts, cache and custom-sound folders) and how to remove them manually are documented under [Profile configuration and removal](GUIDE.md#profile-configuration-and-removal).
