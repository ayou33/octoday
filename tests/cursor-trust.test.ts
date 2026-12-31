import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project, Run } from '../shared/contracts.ts'
import { harness, serve, waitForRun } from './support.ts'

test('Cursor directory trust confirms per request, supports deny, stop, and retry, and blocks wrong directories and duplicate authorization', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const { api } = app
  const project = await api<Project>('/config/projects', 'POST', { name: 'Cursor', directory: h.project })
  await api('/config/engines/cursor-default', 'PUT', {
    name: 'Cursor', provider: 'cursor', executable: h.wrappers.cursor, model: '', mode: 'agent', approvalMode: 'auto-approve',
  })
  const start = (goal = '检查当前目录') => api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: project.id,
    engineId: 'cursor-default', goal })
  const prompt = async (id: string) => {
    const run = await waitForRun(api, id, 'waiting_approval')
    assert.equal(run.pending.length, 1)
    assert.equal(run.pending[0].purpose, 'directoryTrust')
    assert.equal(run.pending[0].trustProvider, 'cursor')
    assert.equal(run.pending[0].detail, h.project)
    const path = '/runs/' + id + '/interactions/' + run.pending[0].id
    return (choice: string) => api(path, 'POST', { choice })
  }
  await writeFile(join(h.project, 'cursor-untrusted.flag'), '')
  const { id } = await start()
  const respond = await prompt(id)
  await assert.rejects(respond('accepted'), /409/)
  await respond('deny')
  assert.deepEqual((await waitForRun(api, id, 'stopped')).pending, [])
  await api('/runs/' + id + '/retry', 'POST', {})
  const approve = await prompt(id)
  await assert.rejects(respond('trust'), /409/)
  await approve('trust')
  const success = await waitForRun(api, id, 'succeeded')
  assert.equal(success.attempts[0].length, 2)
  assert.deepEqual(success.pending, [])
  const changed = await start('REQUEST_INPUT')
  const trust = await prompt(changed.id)
  await api('/runs/' + changed.id + '/approval', 'POST', { mode: 'auto-deny' })
  assert.equal((await api<Run>('/runs/' + changed.id)).pending[0]?.purpose, 'directoryTrust')
  await trust('trust')
  assert.match((await waitForRun(api, changed.id, 'failed')).error ?? '', /cancelled/)
  const next = await start()
  const expired = await prompt(next.id)
  await api('/runs/' + next.id + '/stop', 'POST', {})
  await waitForRun(api, next.id, 'stopped')
  await assert.rejects(expired('trust'), /409/)
  await writeFile(join(h.project, 'cursor-repeat.flag'), '')
  const repeated = await start()
  await (await prompt(repeated.id))('trust')
  assert.match((await waitForRun(api, repeated.id, 'failed')).error ?? '', /Workspace Trust Required/)
  await writeFile(join(h.project, 'cursor-other.flag'), '')
  const mismatch = await start()
  assert.match((await waitForRun(api, mismatch.id, 'failed')).error ?? '', /other is not trusted/)

  const directory = join(h.dir, 'replaceable')
  await mkdir(directory)
  await writeFile(join(directory, 'cursor-untrusted.flag'), '')
  const other = await api<Project>('/config/projects', 'POST', { name: '替换目录', directory })
  const swapped = await api<Run>('/runs', 'POST', { requestId: randomUUID(), projectId: other.id,
    engineId: 'cursor-default', goal: '核对实际工作目录' })
  const pending = await waitForRun(api, swapped.id, 'waiting_approval')
  assert.equal(pending.pending[0].detail, directory)
  await rename(directory, join(h.dir, 'original'))
  await mkdir(directory)
  await api('/runs/' + swapped.id + '/interactions/' + pending.pending[0].id, 'POST', { choice: 'trust' })
  assert.match((await waitForRun(api, swapped.id, 'failed')).error ?? '', /Workspace Trust Required/)
})
