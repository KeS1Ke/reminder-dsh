import {
  downloadHelperBinary,
  getLocalPackageHelperPath,
  isHelperDownloadSkipped,
  resolveHelperBinary,
} from '../src/native-helper.js'

async function main() {
  // Opt out with REMINDER_DSH_SKIP_HELPER_DOWNLOAD=1 (legacy
  // DSH_REMINDER_SKIP_POSTINSTALL=1 still works). The runtime honours the
  // same switch, so opting out here never triggers a later silent download.
  if (isHelperDownloadSkipped()) return
  if (process.platform !== 'win32' || process.arch !== 'x64') return
  // An existing helper is re-verified against its .sha256 sidecar; a mismatch
  // resolves to undefined here and falls through to a fresh download.
  try {
    if (resolveHelperBinary()) return
  } catch (error) {
    console.warn(`[reminder-dsh] ${error?.message ?? error}`)
    return
  }

  try {
    await downloadHelperBinary({ targetPath: getLocalPackageHelperPath() })
  } catch (error) {
    console.warn(
      `[reminder-dsh] 未能自动下载 Windows 原生辅助程序，首次发送提醒时将重试或请设置 DSH_REMINDER_HELPER_PATH：${error?.message ?? error}`,
    )
  }
}

await main()
