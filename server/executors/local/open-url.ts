import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { childEnvironment } from '../../security.ts'

// Keep authorization URLs out of API responses, diagnostics and snapshots.
export async function openUrl(url: URL) {
  const windows = process.platform === 'win32'
  const program = windows ? join(process.env.SystemRoot!, 'System32', 'rundll32.exe')
    : process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open'
  const args = windows ? ['url.dll,FileProtocolHandler', url.href] : [url.href]
  await new Promise<void>((ok, fail) => {
    const child = spawn(program, args, { env: childEnvironment(), stdio: 'ignore', windowsHide: true })
    child.once('error', fail)
    child.once('spawn', () => { child.unref(); ok() })
  })
}
