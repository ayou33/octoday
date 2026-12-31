import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { test } from 'node:test'
import type { Project } from '../shared/contracts.ts'
import { harness, serve } from './support.ts'

test('Open-project-directory API rejects missing projects and stale local directories', async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const project = await app.api<Project>('/config/projects', 'POST', { name: '目录校验项目', directory: h.project })
  await rm(h.project, { recursive: true, force: true })
  await assert.rejects(app.api(`/config/projects/${project.id}/open-directory`, 'POST'), /无法访问项目目录/)
  await assert.rejects(app.api('/config/projects/missing/open-directory', 'POST'), /找不到项目/)
})
