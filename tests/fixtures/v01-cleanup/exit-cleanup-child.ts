import { writeSync } from 'node:fs'
import { harness } from '../../support.ts'

const mode = process.argv[2] ?? 'normal'
const h = await harness()
writeSync(1, `${JSON.stringify({ dir: h.dir, project: h.project })}\n`)

if (mode === 'abrupt') {
  // Simulate abrupt file-child death: no `exit` event runs, so only an outer registry sweep can clean up.
  process.kill(process.pid, 'SIGKILL')
} else {
  // Deliberately skip h.cleanup() to exercise the synchronous process-exit fallback.
  process.exit(0)
}
