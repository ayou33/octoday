import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Dispatch, Run } from '../shared/contracts.ts'
import type { GoalSourceRange } from '../shared/collaboration-sources.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { Store } from '../server/storage/index.ts'
import { Workflow } from '../server/run/workflow.ts'
import { plainInstructionSnapshot, type TaskSource, type TaskSourcePolicy } from '../server/run/task-sources.ts'
import { harness } from './support.ts'

test('Task execution core depends only on public source policy and does not reference collaboration private implementation', () => {
  for (const file of ['server/run/workflow.ts', 'server/run/draft-preview.ts']) {
    const text = readFileSync(join(import.meta.dirname, '..', file), 'utf8')
    assert.doesNotMatch(text, /collaboration\/provenance/, file)
    assert.doesNotMatch(text, /shared\/collaboration-sources/, file)
  }
})

/** Second source fixture: a synthetic external import/CLI source with its own policy rules. */
function importedSourcePolicy() {
  const calls = { snapshot: [] as string[], rewrite: 0, derive: [] as string[], initial: 0, followup: 0 }
  const policy: TaskSourcePolicy = {
    async snapshot(input) {
      calls.snapshot.push(input.source.requestId)
      const text = input.text
      if (!text) return undefined
      // Empty ranges mean the whole imported goal is external; any supplied ranges must be valid.
      for (const range of input.source.goalSources) {
        if (range.start < 0 || range.end < range.start || range.end > text.length) return undefined
      }
      return plainInstructionSnapshot(text)
    },
    rewrite(source, before, after) {
      calls.rewrite++
      // Imported prefix stays external; newly appended owner text becomes owner content.
      let shared = 0
      while (shared < before.length && shared < after.length && before[shared] === after[shared]) shared++
      const ranges: GoalSourceRange[] = []
      if (shared > 0) ranges.push({ start: 0, end: shared, kind: 'external' })
      if (after.length > shared) ranges.push({ start: shared, end: after.length, kind: 'owner' })
      return { ...source, goalSources: ranges, explicitInstructions: [] }
    },
    derive(source, use) {
      calls.derive.push(`${source.requestId}:${use}`)
      return { ...source, goalSources: [], explicitInstructions: [] }
    },
    initial(identity) {
      calls.initial++
      return { requestId: 'import:' + identity.id, version: identity.revision, goalSources: [], explicitInstructions: [] }
    },
    followup(text) {
      calls.followup++
      return plainInstructionSnapshot(text)
    },
  }
  return { policy, calls }
}

function importDispatchLink(policy: TaskSourcePolicy) {
  return Object.assign((_store: Store, input: Dispatch) => {
    if (!input.collaborationSource) return undefined
    const origin: TaskSource = policy.initial(input.collaborationSource)
    return {
      origin,
      persist(_run: Run) {},
      replay(run: Run) { return run },
    }
  }, { sourcePolicy: policy })
}

test('Second source fixture: external imports reuse the same interface for creation, preview, editing, continuation, and follow-up messages', async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const { policy, calls } = importedSourcePolicy()
  const workflow = new Workflow(store, () => defaultPreferences, () => 'http://127.0.0.1:4317', undefined, importDispatchLink(policy))
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const project = store.saveConfig('projects', { name: '来源策略项目', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', {
    name: '导入验证执行器', provider: 'cursor', executable: join(h.dir, 'missing-cursor'), model: '', mode: 'agent',
  })
  store.saveConfig('instructions', {
    name: 'fix', description: '修复流程', body: '按修复流程处理 {{input}}', scope: 'global', enabled: true,
  })
  const input = (goal: string, extra: Partial<Dispatch> = {}): Dispatch => ({
    requestId: randomUUID(), projectId: project.id, engineId: engine.id, brief: '', goal, start: false, ...extra,
  })

  // Ordinary tasks keep the existing implicit instruction expansion.
  const ordinary = await workflow.dispatch(input('/fix 普通任务'))
  assert.equal(ordinary.instructionSnapshot?.instructions.length, 1)
  assert.equal(ordinary.instructionSnapshot?.instructions[0]?.name, 'fix')

  // A new external-import task carries its source identity and never expands the imported slash text.
  const imported = await workflow.dispatch(input('/fix 导入正文', { collaborationSource: { id: 'batch-7', revision: 3 } }))
  assert.equal(imported.collaboration?.requestId, 'import:batch-7')
  assert.equal(imported.collaboration?.version, 3)
  assert.equal(imported.instructionSnapshot?.instructions.length, 0)
  assert.equal(calls.initial, 1)
  assert.ok(calls.snapshot.includes('import:batch-7'))

  // Previews use the same policy, including a task that only carries a source before persistence.
  const preview = await workflow.previewPrompt(imported.id, 0)
  assert.match(preview.text, /\/fix 导入正文/)
  assert.doesNotMatch(preview.text, /按修复流程处理/)
  const draft = await workflow.previewNewTask(input('/fix 预览导入', { collaborationSource: { id: 'batch-8', revision: 1 } }), 0)
  assert.match(draft.text, /\/fix 预览导入/)
  assert.doesNotMatch(draft.text, /按修复流程处理/)

  // Editing the goal delegates provenance remapping to the source policy.
  const storedSnapshot = JSON.stringify(store.getRun(imported.id)?.instructionSnapshot)
  await workflow.previewPrompt(imported.id, 0)
  assert.equal(JSON.stringify(store.getRun(imported.id)?.instructionSnapshot), storedSnapshot)
  const editedGoal = '/fix 导入正文\n负责人补充要求'
  const updated = await workflow.update(imported.id, input(editedGoal, { requestId: imported.id }))
  assert.equal(calls.rewrite, 1)
  assert.equal(updated.collaboration?.requestId, 'import:batch-7')
  assert.equal(updated.collaboration?.version, 3)
  assert.deepEqual(updated.collaboration?.explicitInstructions, [])
  assert.deepEqual(updated.collaboration?.goalSources, [
    { start: 0, end: '/fix 导入正文'.length, kind: 'external' },
    { start: '/fix 导入正文'.length, end: editedGoal.length, kind: 'owner' },
  ])
  assert.equal(updated.instructionSnapshot?.instructions.length, 0)

  // Continuations inherit the source identity with cleared provenance and no automatic expansion.
  store.saveRun({ ...updated, status: 'succeeded', started: true })
  const child = await workflow.dispatch(input('/fix 续改目标', { continuation: { parentId: imported.id, mode: 'handoff' } }))
  assert.equal(child.collaboration?.requestId, 'import:batch-7')
  assert.equal(child.collaboration?.version, 3)
  assert.deepEqual(child.collaboration?.goalSources, [])
  assert.deepEqual(child.collaboration?.explicitInstructions, [])
  assert.ok(calls.derive.includes('import:batch-7:continuation'))
  assert.equal(child.instructionSnapshot?.instructions.length, 0)
  const childPreview = await workflow.previewPrompt(child.id, 0)
  assert.doesNotMatch(childPreview.text, /按修复流程处理/)

  // Follow-up messages on a sourced run also keep plain-text protection through the policy.
  const followup = await (workflow as unknown as {
    followupSnapshot(run: Run, text: string, stage: Run['stages'][number], apiFiles?: boolean): Promise<{ instructions: unknown[] }>
  }).followupSnapshot(child, '/fix 补充消息', child.stages[0]!, child.apiFiles)
  assert.equal(followup.instructions.length, 0)
  assert.equal(calls.followup, 1)
})
