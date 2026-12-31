import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileBreakdown, fileEvidence, latestAttempts, runEvidence, testEvidence } from '../src/run/log/run-summary.ts'
import type { Attempt, Run, StageSnapshot } from '../shared/contracts.ts'

function attempt(overrides: Partial<Attempt> = {}): Attempt {
  return { number: 1, status: 'succeeded', startedAt: '2026-11-27T00:00:00.000Z', ...overrides }
}

function stage(overrides: Partial<StageSnapshot> = {}): StageSnapshot {
  return {
    name: 'Develop', kind: 'agent', prompt: '', engineId: 'engine', mode: '', resourceIds: [], allResources: false,
    advance: 'auto', testCommand: null, analyzeTest: false, engine: null, ...overrides,
  } as StageSnapshot
}

function run(overrides: Partial<Run> = {}): Run {
  return {
    id: 'run-1', title: 'Task', brief: '', project: { id: 'project-1', name: 'Project' } as unknown as Run['project'],
    templateName: '', stages: [stage()], resources: [], accounts: [], status: 'succeeded', stageIndex: 0,
    attempts: [[attempt()]], pending: [], createdAt: '2026-11-27T00:00:00.000Z', updatedAt: '2026-11-27T00:00:00.000Z',
    ...overrides,
  }
}

test('file changes distinguish no changes, unrecorded, and unavailable', () => {
  assert.deepEqual(fileEvidence(attempt({ fileChanges: { coverage: 'workspace', total: 0, files: [] } })),
    { state: 'empty', coverage: 'workspace' })
  assert.deepEqual(fileEvidence(attempt({ fileChanges: { coverage: 'unavailable', total: 0, files: [] } })),
    { state: 'unavailable' })
  assert.deepEqual(fileEvidence(attempt()), { state: 'unrecorded' })

  const changed = fileEvidence(attempt({
    fileChanges: { coverage: 'api', total: 2, files: [{ path: 'a.ts', kind: 'added' }, { path: 'b.ts', kind: 'modified' }] },
  }))
  assert.equal(changed.state, 'changed')
  assert.equal(changed.state === 'changed' && changed.total, 2)
  assert.deepEqual(changed.state === 'changed' && fileBreakdown(changed.files), { added: 1, modified: 1, deleted: 0, unknown: 0 })
})

test('legacy stage verification files remain as unknown kinds instead of showing zero files', () => {
  const legacy = fileEvidence(attempt({ acceptance: { status: 'blocked', message: 'Needs confirmation', files: ['src/a.ts', 'src/b.ts'] } }))
  assert.equal(legacy.state, 'changed')
  assert.equal(legacy.state === 'changed' && legacy.total, 2)
  assert.equal(legacy.state === 'changed' && legacy.coverage, 'legacy')
  assert.deepEqual(legacy.state === 'changed' && legacy.files, [
    { path: 'src/a.ts', kind: 'unknown' }, { path: 'src/b.ts', kind: 'unknown' },
  ])
})

test('test results distinguish passed, failed, running, missing, and not configured', () => {
  assert.equal(testEvidence(stage(), attempt({ test: { code: 0, signal: null, ms: 1200 } })).state, 'passed')
  assert.equal(testEvidence(stage(), attempt({ test: { code: 1, signal: null, ms: 1200 } })).state, 'failed')
  assert.equal(testEvidence(stage({ kind: 'test' }), attempt({ status: 'running' })).state, 'running')
  assert.equal(testEvidence(stage({ kind: 'test' }), attempt()).state, 'missing')
  assert.equal(testEvidence(stage(), attempt()).state, 'not-configured')
  assert.equal(testEvidence(stage({ acceptance: 'test' }), attempt()).state, 'missing')
})

test('the overview takes only each stage\'s latest attempt and combines evidence states', () => {
  const evidence = runEvidence(run({
    templateName: 'Frontend delivery',
    stages: [stage({ name: 'Develop' }), stage({ name: 'Test', kind: 'test' })],
    attempts: [
      [attempt({ number: 1 }), attempt({ number: 2, output: 'Done', fileChanges: { coverage: 'workspace', total: 1, files: [{ path: 'a.ts', kind: 'modified' }] } })],
      [attempt({ number: 1, test: { code: 0, signal: null, ms: 3100 } })],
    ],
  }))
  assert.deepEqual(evidence.map(row => row.attempt.number), [2, 1])
  assert.equal(evidence[0].files.state, 'changed')
  assert.equal(evidence[1].test.state, 'passed')
  assert.equal(evidence[1].stage.name, 'Test')
})

test('stages without attempts do not appear in the evidence', () => {
  assert.deepEqual(latestAttempts(run({ stages: [stage(), stage({ name: 'Test', kind: 'test' })], attempts: [[attempt()], []] })).map(row => row.index), [0])
})
