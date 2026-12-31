import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { terminalStatuses } from '../shared/contracts.ts'
import type { Catalog, EngineHealth, LaunchCheckResult, Project, Run, RunEvent, Template } from '../shared/contracts.ts'
const { values: options } = parseArgs({ options: {
  port: { type: 'string', default: '4317' }, execute: { type: 'boolean' },
  codex: { type: 'string', default: 'codex-default' }, cursor: { type: 'string', default: 'cursor-default' },
} })
const port = Number(options.port)
if (!/^\d+$/.test(options.port) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Provide a valid local service port')
import { managementSession } from './management-session.ts'
const origin = `http://127.0.0.1:${port}`
const managerCookie = managementSession(origin)

async function request(path: string, method = 'GET', body?: object, signal = AbortSignal.timeout(25_000)) {
  return fetch(`${origin}/api${path}`, { method, signal, redirect: 'error',
    headers: { Cookie: await managerCookie(), 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) })
}

async function json<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await request(path, method, body)
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`${method} ${path} returned HTTP ${response.status}`)
  }
  return await response.json() as T
}

async function waitForRun(id: string, expected: string, matches: (run: Run) => boolean) {
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    const run = await json<Run>(`/runs/${id}`)
    if (matches(run)) return run
    if (terminalStatuses.has(run.status) || run.status === 'waiting_approval' || run.status === 'waiting_input') {
      throw new Error(`${expected}, actual status ${run.status} · task ${id}`)
    }
    await delay(500)
  }
  throw new Error(`Timed out waiting for ${expected} · task ${id}`)
}

async function readEvent(id: string, accept: (event: RunEvent) => boolean, after = 0) {
  const response = await fetch(`${origin}/api/runs/${id}/events`, {
    redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Cookie: await managerCookie(), 'Last-Event-ID': String(after) },
  })
  const reader = response.body?.getReader()
  if (!response.ok || !reader) {
    await reader?.cancel()
    throw new Error(`Unable to read task events · HTTP ${response.status}`)
  }
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let end = buffer.indexOf('\n\n')
      while (end >= 0) {
        const data = buffer.slice(0, end).split('\n').find(line => line.startsWith('data: '))
        buffer = buffer.slice(end + 2)
        if (data) {
          const event = JSON.parse(data.slice(6)) as RunEvent
          if (event.seq <= after) throw new Error('Reconnect returned events before the checkpoint')
          if (accept(event)) return event
        }
        end = buffer.indexOf('\n\n')
      }
    }
  } finally { await reader.cancel().catch(() => {}) }
  throw new Error('Task event stream ended before the expected state')
}

type CheckTarget = { id: string; label: string }

async function exercise(target: CheckTarget, template: Template) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'octoday-release-'))
  const marker = randomUUID()
  const followupMarker = randomUUID()
  await writeFile(join(directory, 'fixture.md'), '# Release regression\nUse only the synthetic resource for this task.\n')
  const project = await json<Project>('/config/projects', 'POST', {
    name: `Release regression · ${target.label} · ${marker.slice(0, 8)}`, directory, testCommand: null, apiFiles: false,
    agentGuide: { path: 'fixture.md', share: 'shared', mode: 'with-elements' },
  })
  const runIds: string[] = []
  try {
    await json('/config/resources', 'POST', {
      projectId: project.id, name: 'Synthetic acceptance token', category: 'Release regression', kind: 'text',
      value: marker, prompt: '', fetch: false, accountId: '',
    })
    const id = randomUUID()
    const dispatch = { projectId: project.id, engineId: target.id, requestId: id, templateId: template.id,
      approvalMode: 'auto-deny', taskType: '', apiFiles: false, brief: '', start: false,
      goal: 'Reply only with the raw string from the "Synthetic acceptance token" resource. Do not call tools or modify files.' }
    const preflight = await json<LaunchCheckResult>('/runs/launch-check', 'POST', dispatch)
    // zh-CN server label for the built-in project Agent guide check.
    if (preflight.warnings.length || !preflight.checked.includes('项目 Agent 指引')) throw new Error('Launch check failed')
    runIds.push(id)
    const draft = await json<Run>('/runs', 'POST', dispatch)
    const savedCheck = await json<LaunchCheckResult>(`/runs/${id}/launch-check`, 'POST', {})
    if (savedCheck.warnings.length || savedCheck.directory !== preflight.directory) throw new Error('Saved task launch check result does not match')
    const checkpoint = await readEvent(id, event => event.kind === 'state')
    await json(`/runs/${id}/start`, 'POST', { revision: draft.revision })
    const gate = await waitForRun(id, 'first stage gate', run => run.status === 'waiting_stage')
    if (!gate.attempts[0]?.at(-1)?.output?.includes(marker)) throw new Error('First attempt output is missing the synthetic acceptance token')
    await json(`/runs/${id}/followup`, 'POST', {
      delivery: 'next', text: `Reply only with the following string and do not perform any actions: ${followupMarker}`,
    })
    await waitForRun(id, 'follow-up message completion', run => run.status === 'waiting_stage' && !!run.attempts[0]?.at(-1)?.output?.includes(followupMarker))
    await json(`/runs/${id}/advance`, 'POST', {})
    const completed = await waitForRun(id, 'project test pass', run => run.status === 'succeeded')
    const test = completed.attempts[1]?.at(-1)
    if (test?.test?.code !== 0 || test.acceptance?.status !== 'passed') throw new Error('Test stage is missing passing acceptance evidence')
    const event = await readEvent(id, event => event.kind === 'state' && (event.data as Pick<Run, 'status'>).status === 'succeeded', checkpoint.seq)
    if (event.seq <= checkpoint.seq) throw new Error('Event stream reconnect did not resume from the checkpoint')

    const nextId = randomUUID()
    runIds.push(nextId)
    const mode = 'resume' as const
    await json('/runs', 'POST', { requestId: nextId, projectId: project.id, brief: '',
      goal: 'Reply only with RELEASE_CHECK_OK. Do not call tools or modify files.', taskType: '',
      approvalMode: 'auto-deny', apiFiles: false, continuation: { parentId: id, mode } })
    const next = await waitForRun(nextId, 'follow-up completion', run => run.status === 'succeeded')
    const attempt = next.attempts[0]?.at(-1)
    if (attempt?.contextMode !== mode || !attempt.output?.includes('RELEASE_CHECK_OK')
      || attempt.sessionId !== completed.attempts[0]?.at(-1)?.sessionId) throw new Error('Follow-up result or session mode mismatch')
    console.log(`${target.label} passed · launch check, resources, follow-up, test evidence, event reconnect, same-session continuation · ${id}`)
    await json(`/config/projects/${project.id}`, 'PATCH', { action: 'archive' })
  } catch (error) {
    for (const id of runIds) {
      const run = await json<Run>(`/runs/${id}`).catch(() => undefined)
      if (run && run.status !== 'saved' && !terminalStatuses.has(run.status)) await json(`/runs/${id}/stop`, 'POST', {}).catch(() => {})
    }
    throw new Error(`${target.label} · ${error instanceof Error ? error.message : String(error)} · project ${project.id}`)
  }
}

const catalog = await json<Catalog>('/catalog')
const targets: CheckTarget[] = [{ id: options.codex, label: 'Codex' }, { id: options.cursor, label: 'Cursor' }]
for (const target of targets) {
  if (!catalog.engines.some(engine => engine.id === target.id && engine.provider === target.label.toLowerCase())) {
    throw new Error(`${target.label} configuration not found: ${target.id}`)
  }
}
const version = await request('/runs/launch-check', 'POST', {})
await version.body?.cancel()
console.log(version.status === 400 ? 'Launch check endpoint loaded' : `Launch check endpoint unavailable · HTTP ${version.status}`)
if (options.execute) {
  if (version.status !== 400) throw new Error('Run the full regression against an OctoDay service that has loaded the code under acceptance')
  const stage = { mode: 'ask', engineId: '', prompt: '', allResources: true, resourceIds: [], analyzeTest: false }
  const template = await json<Template>('/config/templates', 'POST', {
    name: `Release regression · ${randomUUID().slice(0, 8)}`, description: 'Temporary template generated by the OctoDay release check',
    stages: [{ ...stage, name: 'Read synthetic resource', kind: 'agent', advance: 'manual', testCommand: null },
      { ...stage, name: 'Verify exit code', kind: 'test', advance: 'auto', testCommand: { program: process.execPath, args: ['-e', 'process.exit(0)'] } }],
  })
  try {
    const results = await Promise.allSettled(targets.map(target => exercise(target, template)))
    for (const result of results) {
      if (result.status === 'rejected') { console.error(result.reason.message); process.exitCode = 1 }
    }
  } finally { await json(`/config/templates/${template.id}`, 'DELETE') }
} else {
  const results = await Promise.all(targets.map(async target => {
    const path = encodeURIComponent(target.id)
    const health = await json<EngineHealth>(`/engines/${path}/health`)
    return { label: target.label, status: health.connected && health.auth === 'ready' ? 'ready' : health.connected ? health.auth : 'disconnected' }
  }))
  for (const result of results) console.log(`${result.label} · ${result.status}`)
  if (version.status !== 400 || results.some(result => result.status !== 'ready')) process.exitCode = 1
}
