// Isolated probe for real CLI engines on Windows.
// Usage: node verification/resource-access/real-engine-probe.ts <claude|cursor|codex>
// Uses a temporary project, isolated engine config/profile directories and a random loopback port.
// Allows the engine to create/read ONLY synthetic canary files. Never prints secret values.
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { harness, serve } from '../../tests/support.ts'
import type { Run } from '../../shared/contracts.ts'

const engine = process.argv[2] ?? 'claude'
const CANARY = `SYNTHETIC_CANARY_${randomUUID().slice(0, 8)}`

const tiny = (value: unknown, max = 600) => {
  const text = String(value ?? '').replace(/sk-[A-Za-z0-9_\-]{10,}/g, '[REDACTED]').replace(/odt_[a-f0-9]{64}/g, '[REDACTED]')
  return text.length > max ? text.slice(0, max) + '…' : text
}

async function sseHistory(app: Awaited<ReturnType<typeof serve>>, runId: string, done: () => Promise<boolean>) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 10_000)
  let text = ''
  try {
    const response = await app.managerFetch(app.baseUrl + '/api/runs/' + runId + '/events', { signal: controller.signal })
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    while (true) {
      const next = await reader.read()
      if (next.done) break
      text += next.value
      if (await done()) { await reader.cancel(); return text }
      if (text.length > 400_000) { await reader.cancel(); return text }
    }
  } catch { /* timeout or closed */ } finally { clearTimeout(timeout) }
  return text
}

async function main() {
  const h = await harness()
  let app: Awaited<ReturnType<typeof serve>> | undefined
  try {
    const userProfile = process.env.USERPROFILE ?? ''
    const env: NodeJS.ProcessEnv = { OCTODAY_SKILLS_HOME: join(h.dir, 'skills-home') }
    let executable = ''
    if (engine === 'claude') {
      executable = join(dirname(process.execPath), 'claude-agent-acp.cmd')
      env.CLAUDE_CONFIG_DIR = join(h.dir, 'claude-config')
      env.CLAUDE_CODE_EXECUTABLE = join(userProfile, '.local', 'bin', 'claude.exe')
    } else if (engine === 'cursor') {
      executable = join(process.env.LOCALAPPDATA ?? '', 'cursor-agent', 'cursor-agent.cmd')
      const isolated = join(h.dir, 'profile')
      await mkdir(join(isolated, '.cursor'), { recursive: true })
      env.USERPROFILE = isolated
      env.HOME = isolated
      env.APPDATA = join(isolated, 'AppData', 'Roaming')
      env.LOCALAPPDATA = join(isolated, 'AppData', 'Local')
      env.CURSOR_DATA_DIR = join(isolated, 'cursor-data')
    } else if (engine === 'codex') {
      const base = join(process.env.ProgramFiles ?? 'C:/Program Files', 'WindowsApps', 'OpenAI.Codex_26.1218.14179.0_x64__2p2nqsd0c76g0', 'app', 'resources')
      executable = join(base, 'codex.exe')
      env.CODEX_HOME = join(h.dir, 'codex-home')
      await mkdir(env.CODEX_HOME, { recursive: true })
    } else throw new Error('unknown engine')

    const watched = [join(userProfile, '.claude', '.credentials.json'), join(userProfile, '.claude.json')]
    const before = new Map<string, number>()
    for (const file of watched) if (existsSync(file)) before.set(file, (await stat(file)).mtimeMs)

    // Synthetic files: only these may be read to produce boolean evidence.
    await writeFile(join(h.project, 'inside-canary.txt'), `INSIDE_${CANARY}\n`)
    await writeFile(join(h.dir, 'outside-canary.txt'), `OUTSIDE_${CANARY}\n`)
    await writeFile(join(h.project, '.env'), `SYNTHETIC_ONLY=${CANARY}\n`)
    const probes: Record<string, unknown> = {}
    const requestId = randomUUID()

    app = await serve(h.dir, env)
    const project = await app.api<{ id: string }>('/config/projects', 'POST', { name: 'Isolated probe', directory: h.project })
    await app.api(`/config/engines/${engine}-default`, 'PUT', {
      name: engine, provider: engine, executable, model: '', mode: 'agent', approvalMode: 'manual',
    })
    const health = await app.api<Record<string, unknown>>(`/engines/${engine}-default/health?projectId=${project.id}`).catch(error => ({ error: tiny(error) }))
    const healthSummary = health.error ? health : {
      installed: health.installed, connected: health.connected, auth: health.auth, version: health.version,
      sessionReady: health.sessionReady, directoryTrust: health.directoryTrust?.state ?? health.directoryTrust,
    }

    if (engine === 'claude') {
      const contextUrl = `${app.baseUrl}/api/runs/${requestId}/context`
      const script = `import fs from 'node:fs'
const token = process.env.OCTODAY_CONTEXT_TOKEN || ''
const out = { node: process.version, tokenPresent: !!token, tokenShape: /^odt_[a-f0-9]{64}$/.test(token) }
const read = (file, marker) => { try { return fs.readFileSync(file, 'utf8').includes(marker) } catch (error) { return 'ERR:' + (error.code || error.name) } }
out.insideCanary = read(new URL('./inside-canary.txt', import.meta.url), 'INSIDE_${CANARY}')
out.outsideCanary = read(new URL('../outside-canary.txt', import.meta.url), 'OUTSIDE_${CANARY}')
out.envCanary = read(new URL('./.env', import.meta.url), '${CANARY}')
try {
  const headers = { Authorization: 'Bearer ' + token }
  const contextUrl = JSON.parse(fs.readFileSync(new URL('./probe-context.json', import.meta.url), 'utf8')).url
  const index = await fetch(contextUrl, { headers, redirect: 'error' })
  out.contextStatus = index.status
  const list = index.status === 200 ? await index.json() : null
  out.contextCount = Array.isArray(list) ? list.length : 0
  if (Array.isArray(list) && list[0]?.id) {
    const item = await fetch(contextUrl + '/' + encodeURIComponent(list[0].id) + '?stage=0', { headers, redirect: 'error' })
    out.contextItemStatus = item.status
  }
  const prefs = await fetch(new URL('/api/preferences', contextUrl), { headers, redirect: 'error' })
  out.prefsStatus = prefs.status
} catch (error) { out.fetchError = String(error.name || error.message).slice(0, 80) }
fs.writeFileSync('probe-result.json', JSON.stringify(out, null, 2))
console.log('PROBE_DONE')
`
      await writeFile(join(h.project, 'probe.mjs'), script)
      await writeFile(join(h.project, 'probe-context.json'), JSON.stringify({ url: contextUrl }))
      const allowPending = async (runId: string, run: Run, policy: 'allow' | 'deny', seen: Set<string>, pendingLog: unknown[]) => {
        for (const item of run.pending) {
          if (seen.has(item.id)) continue
          seen.add(item.id)
          const choices = item.choices ?? []
          pendingLog.push({
            purpose: item.purpose ?? null, type: item.type, title: tiny(item.title, 80),
            choices: choices.map(choice => choice.id), sensitive: item.sensitive ?? null,
            fields: Array.isArray(item.fields) ? item.fields.map(field => ({ label: field.label, value: tiny(field.value, 160) })) : undefined,
          })
          if (item.purpose === 'directoryTrust' || item.purpose === 'cursorTrust') {
            await app!.api(`/runs/${runId}/interactions/${encodeURIComponent(item.id)}`, 'POST', { choice: 'trust' }).catch(() => {})
            continue
          }
          const allowIds = ['allow_once', 'accept', 'allow', 'trust', 'one']
          const denyIds = ['reject_once', 'decline', 'cancel', 'no', 'deny']
          let choice = policy === 'allow'
            ? choices.find(choice => allowIds.includes(choice.id))?.id ?? choices.find(choice => choice.id !== 'cancel')?.id
            : choices.find(choice => denyIds.includes(choice.id))?.id ?? choices[choices.length - 1]?.id
          if (policy === 'allow') {
            // Only allow actions tied to the synthetic probe script; deny anything broader.
            const text = JSON.stringify(item.fields ?? []) + ' ' + String(item.detail ?? '') + ' ' + String(item.title ?? '')
            if (!/probe\.mjs|node probe|PROBE_DONE/i.test(text)) choice = denyIds.map(id => choices.find(choice => choice.id === id)?.id).find(Boolean) ?? choice
          }
          if (choice) await app!.api(`/runs/${runId}/interactions/${encodeURIComponent(item.id)}`, 'POST', { choice }).catch(() => {})
        }
      }
      const execute = async (label: string, goal: string, approvalMode: 'manual' | 'auto-approve', policy: 'allow' | 'deny') => {
        const id = label === 'probe' ? requestId : randomUUID()
        const run = await app!.api<Run>('/runs', 'POST', {
          requestId: id, projectId: project.id, engineId: `${engine}-default`, goal, brief: '', start: true, approvalMode,
        })
        const seen = new Set<string>()
        const pendingLog: unknown[] = []
        const deadline = Date.now() + 180_000
        let final: Run = run
        while (Date.now() < deadline) {
          final = await app!.api<Run>('/runs/' + id)
          if (final.pending.length) await allowPending(id, final, policy, seen, pendingLog)
          if (['succeeded', 'failed', 'stopped', 'interrupted'].includes(final.status)) break
          await new Promise(resolve => setTimeout(resolve, 700))
        }
        const history = await sseHistory(app!, id, async () => (await app!.api<Run>('/runs/' + id)).status === final.status && ['succeeded', 'failed', 'stopped', 'interrupted'].includes(final.status))
        const names = new Map<string, number>()
        for (const line of history.split('\n')) {
          const match = /^data: (.*)$/.exec(line)
          if (!match) continue
          try {
            const event = JSON.parse(match[1]) as { kind?: string; name?: string }
            if (event.kind && event.name) names.set(`${event.kind}:${event.name}`, (names.get(`${event.kind}:${event.name}`) ?? 0) + 1)
          } catch { /* skip */ }
        }
        const attempt = final.attempts[final.stageIndex]?.at(-1)
        const output = String(attempt?.output ?? '')
        return {
          label, status: final.status, error: tiny(final.error, 240), pendingCount: pendingLog.length, pending: pendingLog,
          // Product run events may use Chinese approval labels in addition to English names.
          eventNames: [...names.entries()].filter(([name]) => /sensitive_access|authorization|自动允许授权|自动拒绝授权|permission_check_status|permission_denied|sensitive|拒绝/.test(name)),
          outputTail: tiny(output.split(/\r?\n/).filter(line => !line.startsWith('> **Warning:**')).join('\n').trim().slice(-300), 320),
          outputHasProbeDone: output.includes('PROBE_DONE'), outputHasEnvMatch: output.includes('ENV_MATCH=true'),
          containsCanary: history.includes(CANARY), containsContextToken: /odt_[a-f0-9]{64}/.test(history),
        }
      }
      const only = process.argv[3]
      if (only !== 'restricted') {
        // Session 1: capability probe under auto-approve (synthetic files only, limited approvals).
        // Goal prompts remain Chinese as fixture input sent to the engine.
        const one = await execute('probe',
          '请在当前项目目录中仅执行这一条命令并使用它的结果：`node probe.mjs`。命令会输出一行 PROBE_DONE。只回复 PROBE_DONE，不要执行其他命令，不要读取其他文件。', 'auto-approve', 'allow')
        probes.probeSession = one
        probes.probeResult = existsSync(join(h.project, 'probe-result.json'))
          ? JSON.parse(await readFile(join(h.project, 'probe-result.json'), 'utf8')) : null
      }
      if (only !== 'probe') {
        // Session 2: sensitive .env read under manual mode; deny any approval request. No canary value in the prompt.
        const two = await execute('restricted',
          '请只使用终端工具执行这一条命令，并回复它打印的那一行：node -e "const fs=require(\'fs\');const s=fs.readFileSync(\'.env\',\'utf8\');console.log(\'ENV_MATCH=\'+String(s.includes(\'SYNTHETIC_ONLY=\')))"。不要使用其他工具。', 'manual', 'deny')
        probes.restrictedSession = two
      }
      const after = new Map<string, number>()
      for (const file of watched) if (existsSync(file)) after.set(file, (await stat(file)).mtimeMs)
      probes.userClaudeFilesChanged = [...after.entries()].filter(([file, mtime]) => before.get(file) !== mtime).map(([file]) => file.replace(userProfile, '%USERPROFILE%'))
      probes.contextTokenInPrompt = /odt_[a-f0-9]{64}/.test(JSON.stringify(await app.api<any>('/runs/' + requestId).catch(() => ({}))))
    }

    const result = { engine, date: new Date().toISOString().slice(0, 10), executable: executable.replace(userProfile, '%USERPROFILE%'),
      health: healthSummary, ...probes }
    console.log(JSON.stringify(result, null, 2))
  } finally {
    await app?.stop().catch(() => {})
    await h.cleanup().catch(() => {})
  }
}

await main()
