import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const helper = fileURLToPath(new URL('../bin/dsh-reminder-helper.exe', import.meta.url))
if (!existsSync(helper)) {
  console.error('Missing bin/dsh-reminder-helper.exe. Build native/Cargo.toml and copy the release binary into bin/ before publishing.')
  process.exit(1)
}
