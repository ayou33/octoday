// V03 experiment helper: run one Node command, capture its combined output,
// wall time, exit status and lightweight system resource samples. It is an
// evidence tool, not a product or test entry point.
import { spawn, execFile } from 'node:child_process'
import { appendFileSync, createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const args = process.argv.slice(2)
const separator = args.indexOf('--')
if (separator < 0) {
  console.error('Usage: node verification/v03/tools/run-and-sample.mjs --label <id> --out <dir> [--interval <ms>] -- <script.ts> <args...>')
  process.exit(2)
}
const option = (name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const label = option('--label')
const outDir = resolve(option('--out') ?? '.')
const intervalMs = Number(option('--interval') ?? 5000)
const command = args.slice(separator + 1)
if (!label || command.length < 1) {
  console.error('Missing --label or command after --')
  process.exit(2)
}
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true })
const logPath = join(outDir, `${label}.log`)
const samplesPath = join(outDir, `${label}.resources.jsonl`)
const metaPath = join(outDir, `${label}.meta.json`)
const log = createWriteStream(logPath)
writeFileSync(samplesPath, '')

const ps = `$p = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -in @('node.exe','chrome.exe','msedge.exe','powershell.exe') }; $p | ForEach-Object { [pscustomobject]@{ name=$_.Name; ws=[int64]$_.WorkingSetSize; cpu=[int64]$_.KernelModeTime + [int64]$_.UserModeTime } } | ConvertTo-Json -Compress`
let sampling = null
let stopped = false
async function sample() {
  if (sampling || stopped) return
  sampling = (async () => {
    try {
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 })
      const parsed = JSON.parse(stdout.trim() || '[]')
      const rows = Array.isArray(parsed) ? parsed : [parsed]
      const by = { node: { count: 0, ws: 0, cpu: 0 }, chrome: { count: 0, ws: 0, cpu: 0 }, msedge: { count: 0, ws: 0, cpu: 0 }, powershell: { count: 0, ws: 0, cpu: 0 } }
      for (const row of rows) {
        const key = String(row.name).toLowerCase().replace('.exe', '')
        if (!by[key]) continue
        by[key].count++
        by[key].ws += Number(row.ws) || 0
        by[key].cpu += Number(row.cpu) || 0
      }
      const relevant = { ...by.node, ...by.chrome }
      const total = Object.values(by).reduce((sum, value) => ({ count: sum.count + value.count, ws: sum.ws + value.ws, cpu: sum.cpu + value.cpu }), { count: 0, ws: 0, cpu: 0 })
      const line = {
        atMs: Math.round(performance.now() - started),
        node: by.node,
        chrome: by.chrome,
        msedge: by.msedge,
        powershell: by.powershell,
        total,
      }
      appendFileSync(samplesPath, JSON.stringify(line) + '\n')
    } catch (error) {
      appendFileSync(samplesPath, JSON.stringify({ error: String(error.message ?? error) }) + '\n')
    } finally {
      sampling = null
    }
  })()
}
const started = performance.now()
const startedAt = new Date().toISOString()
const child = spawn(process.execPath, command, { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
child.stdout.on('data', chunk => log.write(chunk))
child.stderr.on('data', chunk => log.write(chunk))
const sampler = setInterval(() => { void sample() }, intervalMs)
const first = setTimeout(() => { void sample() }, 1000)
const result = await new Promise(resolve => {
  let settled = false
  const finish = (code, signal, error) => {
    if (settled) return
    settled = true
    resolve({ code, signal, error: error ? String(error.message ?? error) : null })
  }
  child.once('error', error => finish(null, null, error))
  child.once('close', (code, signal) => finish(code, signal, null))
})
clearInterval(sampler)
clearTimeout(first)
stopped = true
await new Promise(resolve => log.end(resolve))
const wallMs = Math.round(performance.now() - started)
const meta = {
  label,
  command: [process.execPath, ...command],
  cwd: process.cwd(),
  startedAt,
  finishedAt: new Date().toISOString(),
  wallMs,
  ...result,
  log: logPath,
  samples: samplesPath,
  intervalMs,
}
writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n')
console.log(JSON.stringify(meta, null, 2))
process.exitCode = result.code === 0 && result.signal === null ? 0 : (result.code ?? 1)
