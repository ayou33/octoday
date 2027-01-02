import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { test } from 'node:test'
import { hashSelectionFileList } from '../scripts/browser-test-report-shared.ts'
import {
  cloneRun, createFixture, defaultSpec, readManifest, reportRecords, runRunner, runVerify,
} from './browser-test-v02-fixture.ts'

const ALPHA = 'tests/browser/alpha.spec.ts'
const BETA = 'tests/browser/beta.spec.ts'
const GAMMA = 'tests/browser/gamma.spec.ts'
const DELTA = 'tests/browser/delta.spec.ts'
const DISCOVERED = [ALPHA, BETA, DELTA, GAMMA]

test('V02 full serial run records selection source=full and stays qualified', async t => {
  const fixture = await createFixture(t)
  const out = join(fixture, 'full-run')
  const result = runRunner(fixture, ['--mode', 'serial', '--out', out])
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const manifest = readManifest(out)
  assert.equal(manifest.complete, true)
  assert.equal(manifest.status, 'passed')
  assert.equal(manifest.acceptance.qualified, true)
  assert.equal(manifest.acceptance.formalEquivalence, true)
  assert.equal(manifest.acceptance.qualification, 'formal')
  assert.equal(manifest.acceptance.strict, true)
  const selection = manifest.selection
  assert.equal(selection.source, 'full')
  assert.equal(selection.fullSuite, true)
  assert.deepEqual(selection.discoveredFiles, DISCOVERED)
  assert.deepEqual(selection.selectedFiles, DISCOVERED)
  assert.deepEqual(selection.excludedFiles, [])
  assert.deepEqual(selection.requestedFiles, [])
  assert.equal(selection.sourceRunId, null)
  assert.deepEqual(selection.counts, { discovered: 4, selected: 4, excluded: 0, requested: 0 })
  assert.deepEqual(selection.digests, {
    discovered: hashSelectionFileList(DISCOVERED),
    selected: hashSelectionFileList(DISCOVERED),
    excluded: hashSelectionFileList([]),
  })
  const records = reportRecords(out)
  const fileStarts = records.filter(record => record.type === 'file_start').map(record => record.file)
  assert.deepEqual(fileStarts, DISCOVERED)

  const verified = runVerify(fixture, ['--run', out, '--json'])
  assert.equal(verified.status, 0, `${verified.stdout}\n${verified.stderr}`)
  assert.equal(verified.json?.ok, true)
  assert.equal(verified.json?.errors.length, 0)
  assert.equal(verified.json?.runQualification, 'formal')
  assert.equal(verified.json?.runStrict, true)

  const dryRun = runRunner(fixture, ['--mode', 'serial', '--dry-run'])
  assert.equal(dryRun.status, 0, `${dryRun.stdout}\n${dryRun.stderr}`)
  const plan = JSON.parse(dryRun.stdout) as Record<string, any>
  assert.equal(plan.selection.source, 'full')
  assert.equal(plan.selection.fullSuite, true)
  assert.equal(plan.acceptanceMode, 'formal')
  assert.equal(plan.acceptanceQualification, 'formal')
  assert.equal(plan.acceptanceStrict, true)
  assert.equal(plan.acceptanceFormal, true)
  assert.deepEqual(plan.selection.selectedFiles, DISCOVERED)
  assert.deepEqual(plan.selection.requestedFiles, [])
})

test('V02 explicit selection executes selected files exactly once, stays non-formal, and preserves earlier artifacts', async t => {
  const fixture = await createFixture(t)
  const baselineDir = join(fixture, 'full-baseline')
  const baseline = runRunner(fixture, ['--mode', 'serial', '--out', baselineDir])
  assert.equal(baseline.status, 0, `${baseline.stdout}\n${baseline.stderr}`)
  const baselineManifest = readManifest(baselineDir)
  const baselineManifestBytes = readFileSync(join(baselineDir, 'manifest.json'))
  const baselineReportBytes = readFileSync(baselineManifest.shards[0].reportFile as string)

  const out = join(fixture, 'selected-run')
  const result = runRunner(fixture, [
    '--mode', 'serial', '--file', BETA, '--file', ALPHA, '--out', out,
  ])
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, /Selected run/)
  assert.match(result.stdout, /Acceptance: selected run passed/)
  assert.doesNotMatch(result.stdout, /Acceptance: failed/)
  const manifest = readManifest(out)
  assert.equal(manifest.complete, true)
  assert.equal(manifest.status, 'passed')
  assert.equal(manifest.exitCode, 0)
  assert.equal(manifest.acceptance.mode, 'formal')
  assert.equal(manifest.acceptance.qualification, 'selected-strict')
  assert.equal(manifest.acceptance.strict, true)
  assert.equal(manifest.acceptance.formalEquivalence, false)
  assert.equal(manifest.acceptance.qualified, false)
  assert.match(manifest.acceptance.note, /Selected run/)
  assert.match(manifest.acceptance.note, /strict selected semantics/)
  assert.match(manifest.acceptance.note, /non-formal/)
  assert.match(result.stdout, /qualification=selected-strict/)
  assert.match(result.stdout, /strict=true/)
  assert.match(result.stdout, /strict selected semantics/)
  assert.match(result.stdout, /verify: passed \(strict selected check; non-formal, not a formal equivalence conclusion\)/)
  const selection = manifest.selection
  assert.equal(selection.source, 'explicit')
  assert.equal(selection.fullSuite, false)
  assert.deepEqual(selection.discoveredFiles, DISCOVERED)
  assert.deepEqual(selection.selectedFiles, [ALPHA, BETA])
  assert.deepEqual(selection.excludedFiles, [DELTA, GAMMA])
  assert.deepEqual(selection.requestedFiles, [BETA, ALPHA])
  assert.equal(selection.sourceRunId, null)
  assert.deepEqual(selection.counts, { discovered: 4, selected: 2, excluded: 2, requested: 2 })
  assert.deepEqual(selection.digests, {
    discovered: hashSelectionFileList(DISCOVERED),
    selected: hashSelectionFileList([ALPHA, BETA]),
    excluded: hashSelectionFileList([DELTA, GAMMA]),
  })
  assert.deepEqual(manifest.files, [ALPHA, BETA])
  assert.deepEqual(manifest.shards[0].files, [ALPHA, BETA])
  const records = reportRecords(out)
  const fileStarts = records.filter(record => record.type === 'file_start').map(record => record.file)
  const fileCompletes = records.filter(record => record.type === 'file_complete').map(record => record.file)
  assert.deepEqual(fileStarts, [ALPHA, BETA])
  assert.deepEqual(fileCompletes, [ALPHA, BETA])
  const caseFiles = records.filter(record => record.type === 'case').map(record => record.file)
  assert.deepEqual([...new Set(caseFiles)], [ALPHA, BETA])
  assert.equal(records.filter(record => record.type === 'case').length, 2)
  assert.equal(manifest.verify.passed, true)

  const verified = runVerify(fixture, ['--run', out, '--json'])
  assert.equal(verified.status, 0, `${verified.stdout}\n${verified.stderr}`)
  assert.equal(verified.json?.ok, true)
  assert.equal(verified.json?.equivalent, false)
  assert.equal(verified.json?.comparison, 'diagnostic')
  assert.equal(verified.json?.runFormalEligible, false)
  assert.equal(verified.json?.runQualification, 'selected-strict')
  assert.equal(verified.json?.runStrict, true)
  assert.ok((verified.json?.runNotFormalReasons as string[]).some(reason => reason.includes('selection.source=explicit')))
  assert.ok((verified.json?.runNotFormalReasons as string[]).some(reason => reason.includes('selection.fullSuite=false')))
  assert.ok((verified.json?.runNotFormalReasons as string[]).some(reason => reason.includes('acceptance.qualification=selected-strict')))

  const textVerify = runVerify(fixture, ['--run', out])
  assert.equal(textVerify.status, 0, `${textVerify.stdout}\n${textVerify.stderr}`)
  assert.match(textVerify.stdout, /Selected strict check complete/)
  assert.match(textVerify.stdout, /Acceptance qualification: selected-strict \(strict selected semantics: failures\/skips\/todos fail; non-formal/)
  assert.match(textVerify.stdout, /strict selected semantics/)
  assert.doesNotMatch(textVerify.stdout, /Diagnostic check complete/)

  const formalAttempt = runVerify(fixture, ['--run', out, '--baseline', baselineDir, '--formal', '--json'])
  assert.equal(formalAttempt.status, 1, `${formalAttempt.stdout}\n${formalAttempt.stderr}`)
  assert.equal(formalAttempt.json?.ok, false)
  assert.equal(formalAttempt.json?.equivalent, false)
  assert.equal(formalAttempt.json?.verdict, 'failed')
  assert.ok((formalAttempt.json?.errors as Array<{ code: string }>).some(error => error.code === 'run_not_formal'))

  // The selected pass never modifies the earlier baseline artifacts.
  assert.deepEqual(readFileSync(join(baselineDir, 'manifest.json')), baselineManifestBytes)
  assert.deepEqual(readFileSync(baselineManifest.shards[0].reportFile as string), baselineReportBytes)
  const rereadBaseline = readManifest(baselineDir)
  assert.equal(rereadBaseline.status, 'passed')
  assert.equal(rereadBaseline.acceptance.qualified, true)
})

test('V02 explicit all-files selection is fullSuite but non-formal and can never be a baseline', async t => {
  const fixture = await createFixture(t)
  const fullBaseline = join(fixture, 'full-baseline')
  const baselineResult = runRunner(fixture, ['--mode', 'serial', '--out', fullBaseline])
  assert.equal(baselineResult.status, 0, `${baselineResult.stdout}\n${baselineResult.stderr}`)

  const out = join(fixture, 'explicit-all')
  const args = ['--mode', 'serial', '--out', out]
  for (const file of DISCOVERED) args.push('--file', file)
  const result = runRunner(fixture, args)
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const manifest = readManifest(out)
  assert.equal(manifest.status, 'passed')
  assert.equal(manifest.exitCode, 0)
  assert.equal(manifest.acceptance.formalEquivalence, false)
  assert.equal(manifest.acceptance.qualified, false)
  assert.equal(manifest.acceptance.qualification, 'selected-strict')
  assert.equal(manifest.acceptance.strict, true)
  assert.equal(manifest.selection.source, 'explicit')
  assert.equal(manifest.selection.fullSuite, true)
  assert.deepEqual(manifest.selection.selectedFiles, DISCOVERED)
  assert.deepEqual(manifest.selection.excludedFiles, [])

  // Rejected as a formal baseline by runner preflight.
  const shardOut = join(fixture, 'shard-from-explicit')
  const shard = runRunner(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--baseline', out, '--out', shardOut,
  ])
  assert.equal(shard.status, 2, `${shard.stdout}\n${shard.stderr}`)
  assert.match(shard.stderr, /baseline_selected/)
  assert.equal(existsSync(shardOut), false)

  // Verifier rejects the selected pass as baseline and under explicit --formal.
  const verifyFormal = runVerify(fixture, ['--run', out, '--baseline', fullBaseline, '--formal', '--json'])
  assert.equal(verifyFormal.status, 1, `${verifyFormal.stdout}\n${verifyFormal.stderr}`)
  assert.equal(verifyFormal.json?.equivalent, false)
  assert.equal(verifyFormal.json?.comparison, 'diagnostic')
  assert.ok((verifyFormal.json?.errors as Array<{ code: string }>).some(error => error.code === 'run_not_formal'))

  const diagnosticCompare = runVerify(fixture, ['--run', out, '--baseline', fullBaseline, '--json'])
  assert.equal(diagnosticCompare.status, 0, `${diagnosticCompare.stdout}\n${diagnosticCompare.stderr}`)
  assert.equal(diagnosticCompare.json?.ok, true)
  assert.equal(diagnosticCompare.json?.equivalent, false)
  assert.equal(diagnosticCompare.json?.comparison, 'diagnostic')
  assert.equal(diagnosticCompare.json?.verdict, 'diagnostic')
  assert.equal(diagnosticCompare.json?.runQualification, 'selected-strict')
  assert.equal(diagnosticCompare.json?.runStrict, true)
  const textCompare = runVerify(fixture, ['--run', out, '--baseline', fullBaseline])
  assert.equal(textCompare.status, 0, `${textCompare.stdout}\n${textCompare.stderr}`)
  assert.match(textCompare.stdout, /Selected strict comparison complete: no differences found \(strict selected semantics; non-formal/)

  const asBaseline = runVerify(fixture, ['--run', fullBaseline, '--baseline', out, '--json'])
  assert.equal(asBaseline.status, 1, `${asBaseline.stdout}\n${asBaseline.stderr}`)
  assert.equal(asBaseline.json?.equivalent, false)
  assert.equal(asBaseline.json?.baselineFormalEligible, false)
  assert.ok((asBaseline.json?.errors as Array<{ code: string }>).some(error => error.code === 'baseline_selected'))

  // Even a forged acceptance record on a selected run cannot grant eligibility.
  const forgedDir = join(fixture, 'explicit-forged')
  await cloneRun(out, forgedDir, manifest => {
    manifest.acceptance = {
      mode: 'formal',
      formalEquivalence: true,
      qualified: true,
      baselineComparison: false,
      note: 'forged fixture',
      baseline: null,
      warnings: [],
    }
  })
  const forgedShardOut = join(fixture, 'shard-from-forged')
  const forgedShard = runRunner(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--baseline', forgedDir, '--out', forgedShardOut,
  ])
  assert.equal(forgedShard.status, 2, `${forgedShard.stdout}\n${forgedShard.stderr}`)
  assert.match(forgedShard.stderr, /baseline_selected/)
  const forgedVerify = runVerify(fixture, ['--run', forgedDir, '--baseline', fullBaseline, '--formal', '--json'])
  assert.equal(forgedVerify.status, 1, `${forgedVerify.stdout}\n${forgedVerify.stderr}`)
  assert.equal(forgedVerify.json?.equivalent, false)
  assert.ok((forgedVerify.json?.errors as Array<{ code: string }>).some(error => error.code === 'run_not_formal'))
  const forgedBaselineVerify = runVerify(fixture, ['--run', fullBaseline, '--baseline', forgedDir, '--json'])
  assert.equal(forgedBaselineVerify.status, 1, `${forgedBaselineVerify.stdout}\n${forgedBaselineVerify.stderr}`)
  assert.ok((forgedBaselineVerify.json?.errors as Array<{ code: string }>).some(error => error.code === 'baseline_selected'))
})

test('V02 selection CLI rejects empty, unknown, duplicate, escaping, non-serial, baseline conflicts, and invalid origins', async t => {
  const fixture = await createFixture(t)
  const baselineDir = join(fixture, 'baseline')
  const baseline = runRunner(fixture, ['--mode', 'serial', '--out', baselineDir])
  assert.equal(baseline.status, 0, `${baseline.stdout}\n${baseline.stderr}`)
  const script = join(fixture, 'scripts', 'browser-tests.ts')
  const expectUsage = (args: string[], pattern: RegExp, out?: string) => {
    const result = runRunner(fixture, args)
    assert.equal(result.status, 2, `${args.join(' ')}\nstdout=${result.stdout}\nstderr=${result.stderr}`)
    assert.match(result.stderr, pattern, `${args.join(' ')} => ${result.stderr}`)
    assert.match(result.stderr, /Run with --help for usage/)
    if (out) assert.equal(existsSync(out), false)
  }
  expectUsage(['--mode', 'serial', '--file'], /requires a value/, join(fixture, 'empty-flag-out'))
  expectUsage(['--mode', 'serial', '--file', '', '--out', join(fixture, 'empty-value-out')], /cannot be empty/, join(fixture, 'empty-value-out'))
  expectUsage(['--mode', 'serial', '--file', 'tests/browser/unknown.spec.ts', '--out', join(fixture, 'unknown-out')], /must name a discovered/, join(fixture, 'unknown-out'))
  expectUsage(['--mode', 'serial', '--file', ALPHA, '--file', ALPHA, '--out', join(fixture, 'duplicate-out')], /duplicate file/, join(fixture, 'duplicate-out'))
  expectUsage(['--mode', 'serial', '--file', `./${ALPHA}`, '--file', ALPHA.replace(/\//g, sep), '--out', join(fixture, 'duplicate-normalized-out')], /duplicate file/)
  expectUsage(['--mode', 'serial', '--file', '../outside.spec.ts', '--out', join(fixture, 'escape-relative-out')], /outside the workspace/, join(fixture, 'escape-relative-out'))
  expectUsage(['--mode', 'serial', '--file', join(fixture, '..', 'outside.spec.ts'), '--out', join(fixture, 'escape-absolute-out')], /outside the workspace/)
  expectUsage(['--mode', 'serial', '--file', 'tests/browser/alpha.test.ts'], /must name a discovered/)
  expectUsage(['--mode', 'serial', '--file', 'tests/browser/notes.md'], /must name a discovered/)
  expectUsage(['--mode', 'shard', '--shards', '2', '--diagnostic', '--file', ALPHA], /only valid with --mode serial/)
  expectUsage(['--mode', 'concurrency', '--concurrency', '2', '--diagnostic', '--file', ALPHA], /only valid with --mode serial/)
  expectUsage(['--mode', 'serial', '--file', ALPHA, '--baseline', baselineDir, '--out', join(fixture, 'baseline-conflict-out')], /cannot be combined with --baseline/, join(fixture, 'baseline-conflict-out'))
  expectUsage(['--mode', 'serial', '--selection-origin', 'rerun', '--source-run', 'run-1'], /requires at least one --file selection/)
  expectUsage(['--mode', 'serial', '--source-run', 'run-1'], /requires at least one --file selection/)
  expectUsage(['--mode', 'serial', '--file', ALPHA, '--selection-origin', 'rerun'], /requires --source-run/)
  expectUsage(['--mode', 'serial', '--file', ALPHA, '--selection-origin', 'rerun', '--source-run', 'bad/id'], /run-id/)
  expectUsage(['--mode', 'serial', '--file', ALPHA, '--source-run', 'run-1'], /only valid with --selection-origin rerun/)
  expectUsage(['--mode', 'serial', '--file', ALPHA, '--selection-origin', 'full'], /accepts only/)
  // The help path stays side-effect free for rejected selections.
  const help = runRunner(fixture, ['--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /--file/)
  assert.match(help.stdout, /--selection-origin/)
  void script
})

test('V02 explicit selection normalizes Windows paths, spaces, and Unicode, and records internal origin/sourceRunId', async t => {
  const specs = {
    'alpha.spec.ts': defaultSpec('alpha'),
    'spaced name.spec.ts': defaultSpec('spaced'),
    '测试-é.spec.ts': defaultSpec('unicode'),
  }
  const fixture = await createFixture(t, specs)
  const discovered = ['tests/browser/alpha.spec.ts', 'tests/browser/spaced name.spec.ts', 'tests/browser/测试-é.spec.ts']
  const absoluteUnicode = join(fixture, 'tests', 'browser', '测试-é.spec.ts')
  const absoluteUnicodeWindows = process.platform === 'win32' ? absoluteUnicode.replace(/\//g, '\\') : absoluteUnicode
  const out = join(fixture, 'normalized-run')
  const result = runRunner(fixture, [
    '--mode', 'serial',
    '--file', 'tests\\browser\\spaced name.spec.ts',
    '--file', `./tests/browser/alpha.spec.ts`,
    '--file', absoluteUnicodeWindows,
    '--out', out,
  ])
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  const manifest = readManifest(out)
  assert.deepEqual(manifest.selection.discoveredFiles, discovered)
  assert.deepEqual(manifest.selection.selectedFiles, discovered)
  assert.deepEqual(manifest.selection.requestedFiles, [
    'tests/browser/spaced name.spec.ts', 'tests/browser/alpha.spec.ts', 'tests/browser/测试-é.spec.ts',
  ])
  assert.equal(manifest.selection.source, 'explicit')
  assert.equal(manifest.selection.fullSuite, true)
  assert.equal(manifest.acceptance.formalEquivalence, false)
  assert.equal(manifest.acceptance.qualified, false)
  assert.equal(manifest.acceptance.qualification, 'selected-strict')
  assert.equal(manifest.acceptance.strict, true)
  assert.deepEqual(manifest.files, discovered)

  // Dry-run records the same selection metadata and writes no run directory.
  const dryOut = join(fixture, 'dry-run-out')
  const dryRun = runRunner(fixture, [
    '--mode', 'serial', '--file', 'tests\\browser\\spaced name.spec.ts',
    '--file', absoluteUnicode, '--dry-run', '--out', dryOut,
  ])
  assert.equal(dryRun.status, 0, `${dryRun.stdout}\n${dryRun.stderr}`)
  assert.equal(existsSync(dryOut), false)
  const plan = JSON.parse(dryRun.stdout) as Record<string, any>
  assert.deepEqual(plan.files, ['tests/browser/spaced name.spec.ts', 'tests/browser/测试-é.spec.ts'])
  assert.equal(plan.selection.source, 'explicit')
  assert.equal(plan.selection.fullSuite, false)
  assert.equal(plan.acceptanceMode, 'selected-strict')
  assert.equal(plan.acceptanceQualification, 'selected-strict')
  assert.equal(plan.acceptanceStrict, true)
  assert.equal(plan.acceptanceFormal, false)
  assert.deepEqual(plan.selection.selectedFiles, plan.files)
  assert.deepEqual(plan.selection.excludedFiles, ['tests/browser/alpha.spec.ts'])
  assert.deepEqual(plan.selection.requestedFiles, ['tests/browser/spaced name.spec.ts', 'tests/browser/测试-é.spec.ts'])

  // Internal rerun origin with a validated source run ID.
  const rerunOut = join(fixture, 'rerun-run')
  const rerun = runRunner(fixture, [
    '--mode', 'serial', '--file', './tests/browser/alpha.spec.ts',
    '--selection-origin', 'rerun', '--source-run', '20261231T000000Z-abcd1234', '--out', rerunOut,
  ])
  assert.equal(rerun.status, 0, `${rerun.stdout}\n${rerun.stderr}`)
  const rerunManifest = readManifest(rerunOut)
  assert.equal(rerunManifest.selection.source, 'rerun')
  assert.equal(rerunManifest.selection.sourceRunId, '20261231T000000Z-abcd1234')
  assert.equal(rerunManifest.selection.fullSuite, false)
  assert.equal(rerunManifest.acceptance.formalEquivalence, false)
  assert.equal(rerunManifest.acceptance.qualified, false)
  assert.equal(rerunManifest.acceptance.qualification, 'selected-strict')
  assert.equal(rerunManifest.acceptance.strict, true)

  for (const origin of ['affected', 'smoke'] as const) {
    const originDry = runRunner(fixture, [
      '--mode', 'serial', '--file', 'tests/browser/alpha.spec.ts', '--selection-origin', origin, '--dry-run',
    ])
    assert.equal(originDry.status, 0, `${originDry.stdout}\n${originDry.stderr}`)
    const originPlan = JSON.parse(originDry.stdout) as Record<string, any>
    assert.equal(originPlan.selection.source, origin)
    assert.equal(originPlan.selection.fullSuite, false)
    assert.equal(originPlan.selection.sourceRunId, null)
    assert.equal(originPlan.acceptanceMode, 'selected-strict')
    assert.equal(originPlan.acceptanceQualification, 'selected-strict')
    assert.equal(originPlan.acceptanceStrict, true)
    assert.equal(originPlan.acceptanceFormal, false)
    assert.match(originPlan.acceptanceNote, /strict=true/)
    assert.match(originPlan.acceptanceNote, /non-formal/)
  }
})

test('V02 malformed selection is rejected by verifier and baseline preflight while legacy manifests stay compatible', async t => {
  const fixture = await createFixture(t, {
    'alpha.spec.ts': defaultSpec('alpha'),
    'beta.spec.ts': defaultSpec('beta'),
  })
  const files = ['tests/browser/alpha.spec.ts', 'tests/browser/beta.spec.ts']
  const fullBaseline = join(fixture, 'full-baseline')
  const full = runRunner(fixture, ['--mode', 'serial', '--out', fullBaseline])
  assert.equal(full.status, 0, `${full.stdout}\n${full.stderr}`)

  // Legacy baseline without the selection field remains accepted by preflight and verifier.
  const legacyDir = join(fixture, 'legacy-baseline')
  await cloneRun(fullBaseline, legacyDir, manifest => { manifest.schemaVersion = 1; delete manifest.selection })
  const legacyShardOut = join(fixture, 'legacy-shard')
  const legacyShard = runRunner(fixture, [
    '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
    '--baseline', legacyDir, '--out', legacyShardOut,
  ])
  assert.equal(legacyShard.status, 0, `${legacyShard.stdout}\n${legacyShard.stderr}`)
  const legacyShardManifest = readManifest(legacyShardOut)
  assert.equal(legacyShardManifest.acceptance.formalEquivalence, true)
  assert.equal(legacyShardManifest.acceptance.qualified, true)
  const legacyVerify = runVerify(fixture, ['--run', legacyShardOut, '--baseline', legacyDir, '--formal', '--json'])
  assert.equal(legacyVerify.status, 0, `${legacyVerify.stdout}\n${legacyVerify.stderr}`)
  assert.equal(legacyVerify.json?.equivalent, true)

  // Malformed or inconsistent selection records are rejected everywhere.
  const malformedCases: Array<{ name: string; mutate: (manifest: Record<string, any>) => void }> = [
    {
      name: 'missing-selection',
      mutate: manifest => { delete manifest.selection },
    },
    {
      name: 'null-selection',
      mutate: manifest => { manifest.selection = null },
    },
    {
      name: 'digest-mismatch',
      mutate: manifest => { manifest.selection.digests.selected = '0'.repeat(64) },
    },
    {
      name: 'fullsuite-inconsistent',
      mutate: manifest => { manifest.selection.fullSuite = false },
    },
    {
      name: 'missing-field',
      mutate: manifest => { delete manifest.selection.selectedFiles },
    },
    {
      name: 'not-object',
      mutate: manifest => { manifest.selection = 'explicit' },
    },
    {
      name: 'manifest-files-mismatch',
      mutate: manifest => {
        manifest.files = [files[0]]
        manifest.selection.selectedFiles = [files[0]]
        manifest.selection.excludedFiles = [files[1]]
        manifest.selection.digests = {
          discovered: hashSelectionFileList(files),
          selected: hashSelectionFileList([files[0]]),
          excluded: hashSelectionFileList([files[1]]),
        }
        manifest.selection.counts = { discovered: 2, selected: 1, excluded: 1, requested: 0 }
      },
    },
  ]
  for (const entry of malformedCases) {
    const dir = join(fixture, `malformed-${entry.name}`)
    await cloneRun(fullBaseline, dir, entry.mutate)
    const verified = runVerify(fixture, ['--run', dir, '--json'])
    assert.equal(verified.status, 1, `${entry.name}: ${verified.stdout}\n${verified.stderr}`)
    assert.equal(verified.json?.ok, false)
    assert.ok(
      (verified.json?.errors as Array<{ code: string }>).some(error => error.code === 'selection_invalid'),
      `${entry.name} errors: ${JSON.stringify(verified.json?.errors)}`,
    )
    const shardOut = join(fixture, `malformed-${entry.name}-shard`)
    const shard = runRunner(fixture, [
      '--mode', 'shard', '--shards', '2', '--strategy', 'duration', '--max-parallel', '2',
      '--baseline', dir, '--out', shardOut,
    ])
    assert.equal(shard.status, 2, `${entry.name}: ${shard.stdout}\n${shard.stderr}`)
    assert.match(shard.stderr, /selection_invalid/)
    assert.equal(existsSync(shardOut), false)
  }
})
