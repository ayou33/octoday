import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test, { type TestContext } from 'node:test'

// Structural guard for the engine compatibility workflow.
//
// YAML is parsed with a small indentation-aware subset parser so no new
// dependency is required. Supported subset: block mappings with plain keys
// ([A-Za-z0-9_.-]+), block sequences, scalar flow sequences ([a, b]),
// single/double-quoted scalars, literal/folded block scalars (|, |-, >, >-)
// and inline comments. Unsupported: anchors, aliases, tags, inline mappings,
// multi-line quoted scalars, complex keys and merge keys. This is a structural
// check of our own workflow file, not full YAML or GitHub Actions schema
// validation.

type YamlValue = string | null | YamlValue[] | YamlMap

interface YamlMap {
  [key: string]: YamlValue
}

function isMap(value: YamlValue | undefined): value is YamlMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseWorkflowYaml(source: string): YamlMap {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  let index = 0

  const isIgnorable = (line: string) => {
    const trimmed = line.trim()
    return trimmed === '' || trimmed.startsWith('#')
  }

  const skipIgnorable = () => {
    while (index < lines.length && isIgnorable(lines[index])) index++
  }

  const indentOf = (line: string) => {
    const leading = line.match(/^[ \t]*/)![0]
    if (leading.includes('\t')) throw new Error(`Tab indentation is not supported at line ${index + 1}`)
    return leading.length
  }

  const peek = () => {
    skipIgnorable()
    if (index >= lines.length) return null
    const line = lines[index]
    const indent = indentOf(line)
    return { indent, text: line.slice(indent), lineNumber: index + 1 }
  }

  const stripInlineComment = (text: string) => {
    let single = false
    let double = false
    for (let i = 0; i < text.length; i++) {
      const char = text[i]
      if (char === "'" && !double) single = !single
      else if (char === '"' && !single && text[i - 1] !== '\\') double = !double
      else if (char === '#' && !single && !double && (i === 0 || /\s/.test(text[i - 1]))) {
        return text.slice(0, i)
      }
    }
    return text
  }

  const splitFlowItems = (text: string) => {
    const items: string[] = []
    let current = ''
    let single = false
    let double = false
    let depth = 0
    for (let i = 0; i < text.length; i++) {
      const char = text[i]
      if (char === "'" && !double) single = !single
      else if (char === '"' && !single && text[i - 1] !== '\\') double = !double
      if (!single && !double) {
        if (char === '[' || char === '{') depth++
        else if (char === ']' || char === '}') depth--
        else if (char === ',' && depth === 0) {
          items.push(current.trim())
          current = ''
          continue
        }
      }
      current += char
    }
    if (current.trim() !== '') items.push(current.trim())
    return items
  }

  const parseInlineValue = (input: string): YamlValue => {
    const value = stripInlineComment(input).trim()
    if (value === '') return ''
    if (value.startsWith('[')) {
      if (!value.endsWith(']')) throw new Error(`Unterminated flow sequence: ${value}`)
      const inner = value.slice(1, -1).trim()
      if (inner === '') return []
      return splitFlowItems(inner).map(item => {
        const parsed = parseInlineValue(item)
        if (parsed !== null && typeof parsed === 'object') throw new Error('Nested flow collections are not supported')
        return parsed
      })
    }
    if (value.startsWith('{')) throw new Error('Inline mappings are not supported')
    if (value.startsWith("'")) {
      if (value.length < 2 || !value.endsWith("'")) throw new Error(`Unterminated single-quoted scalar: ${value}`)
      return value.slice(1, -1).replace(/''/g, "'")
    }
    if (value.startsWith('"')) {
      if (value.length < 2 || !value.endsWith('"')) throw new Error(`Unterminated double-quoted scalar: ${value}`)
      return value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    }
    return value
  }

  const parseBlockScalar = (marker: string, parentIndent: number): string => {
    const collected: { indent: number; text: string }[] = []
    while (index < lines.length) {
      const line = lines[index]
      if (line.trim() === '') {
        collected.push({ indent: -1, text: '' })
        index++
        continue
      }
      const indent = indentOf(line)
      if (indent <= parentIndent) break
      collected.push({ indent, text: line.slice(indent) })
      index++
    }
    const nonEmpty = collected.filter(entry => entry.indent >= 0)
    if (nonEmpty.length === 0) return ''
    const baseIndent = Math.min(...nonEmpty.map(entry => entry.indent))
    const contentLines = collected.map(entry =>
      entry.indent < 0 ? '' : ' '.repeat(entry.indent - baseIndent) + entry.text,
    )
    let text = ''
    if (marker.startsWith('>')) {
      let previousBlank = true
      for (const line of contentLines) {
        if (line === '') {
          text += '\n'
          previousBlank = true
          continue
        }
        if (!previousBlank) text += ' '
        text += line
        previousBlank = false
      }
    } else {
      text = contentLines.join('\n')
    }
    if (marker.endsWith('-')) return text.replace(/\n+$/, '')
    if (marker.endsWith('+')) return `${text}\n`
    return `${text.replace(/\n*$/, '')}\n`
  }

  const isMappingEntry = (text: string) => /^[A-Za-z0-9_.-]+:(?:[ \t]|$)/.test(text)

  const parseMapping = (indent: number): YamlMap => {
    const map: YamlMap = {}
    while (true) {
      const next = peek()
      if (!next || next.indent < indent) break
      if (next.indent > indent) {
        throw new Error(`Unexpected indentation at line ${next.lineNumber}: ${next.text}`)
      }
      if (next.text === '-' || next.text.startsWith('- ')) break
      const entry = next.text.match(/^([A-Za-z0-9_.-]+):(?:[ \t]+(.*))?$/)
      if (!entry) throw new Error(`Unsupported mapping entry at line ${next.lineNumber}: ${next.text}`)
      const key = entry[1]
      const rest = (entry[2] ?? '').trim()
      if (Object.prototype.hasOwnProperty.call(map, key)) {
        throw new Error(`Duplicate mapping key "${key}" at line ${next.lineNumber}`)
      }
      index++
      if (rest === '') {
        const child = peek()
        map[key] = child && child.indent > indent ? parseBlock(child.indent) : null
      } else if (/^[|>][+-]?$/.test(rest)) {
        map[key] = parseBlockScalar(rest, indent)
      } else {
        map[key] = parseInlineValue(rest)
      }
    }
    return map
  }

  const parseSequence = (indent: number): YamlValue[] => {
    const items: YamlValue[] = []
    while (true) {
      const next = peek()
      if (!next || next.indent < indent) break
      if (next.indent > indent) throw new Error(`Unexpected sequence indentation at line ${next.lineNumber}`)
      if (!(next.text === '-' || next.text.startsWith('- '))) break
      const afterDash = next.text === '-' ? '' : next.text.slice(1).trimStart()
      if (afterDash === '') {
        index++
        const child = peek()
        items.push(child && child.indent > indent ? parseBlock(child.indent) : null)
        continue
      }
      if (isMappingEntry(afterDash)) {
        const column = indent + (next.text.length - afterDash.length)
        lines[index] = ' '.repeat(column) + afterDash
        items.push(parseMapping(column))
        continue
      }
      index++
      items.push(parseInlineValue(afterDash))
    }
    return items
  }

  const parseBlock = (indent: number): YamlValue => {
    const next = peek()
    if (!next) throw new Error('Unexpected end of document')
    if (next.indent !== indent) {
      throw new Error(`Expected indentation ${indent} at line ${next.lineNumber}, found ${next.indent}`)
    }
    if (next.text === '-' || next.text.startsWith('- ')) return parseSequence(indent)
    return parseMapping(indent)
  }

  skipIgnorable()
  if (index >= lines.length) throw new Error('Empty YAML document')
  const document = parseBlock(indentOf(lines[index]))
  skipIgnorable()
  if (index < lines.length) {
    throw new Error(`Unexpected trailing content at line ${index + 1}: ${lines[index].trim()}`)
  }
  if (!isMap(document)) throw new Error('Workflow document must be a mapping')
  return document
}

const root = resolve(import.meta.dirname, '..')
const workflowPath = resolve(root, '.github/workflows/engine-matrix.yml')
const packagePath = resolve(root, 'package.json')
const rawWorkflow = readFileSync(workflowPath, 'utf8').replace(/\r\n?/g, '\n')
const workflow = parseWorkflowYaml(rawWorkflow)

function getJob(id: string): YamlMap {
  const jobs = workflow.jobs
  assert.ok(isMap(jobs), 'workflow.jobs must be a mapping')
  const job = jobs[id]
  assert.ok(isMap(job), `workflow.jobs.${id} must be a mapping`)
  return job
}

function getSteps(job: YamlMap, label: string): YamlMap[] {
  assert.ok(Array.isArray(job.steps), `${label} must have a steps sequence`)
  return job.steps.map((step, i) => {
    assert.ok(isMap(step), `${label}.steps[${i}] must be a mapping`)
    return step
  })
}

function runCommand(step: YamlMap): string {
  return typeof step.run === 'string' ? step.run : ''
}

function stepIndex(steps: YamlMap[], predicate: (step: YamlMap, command: string) => boolean, label: string): number {
  const index = steps.findIndex(step => predicate(step, runCommand(step)))
  assert.ok(index >= 0, `Missing step: ${label}`)
  return index
}

function collectStrings(value: YamlValue | undefined, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out)
  } else if (isMap(value)) {
    for (const key of Object.keys(value)) collectStrings(value[key], out)
  }
  return out
}

// Structural expression checks only: balanced delimiters and step-output
// references that point at an earlier step id in the same job. Full GitHub
// Actions expression type checking is delegated to actionlint when available.
function assertExpressionBraces(label: string, strings: string[]) {
  for (const text of strings) {
    const opens = (text.match(/\$\{\{/g) ?? []).length
    const closes = (text.match(/\}\}/g) ?? []).length
    assert.equal(opens, closes, `${label}: unbalanced \${{ }} delimiters: ${text}`)
  }
}

function assertStepOutputReferences(job: YamlMap, label: string) {
  const steps = getSteps(job, label)
  const ids = new Map<string, number>()
  steps.forEach((step, index) => {
    if (step.id === undefined) return
    assert.equal(typeof step.id, 'string', `${label}.steps[${index}].id must be a string`)
    const id = step.id as string
    assert.match(id, /^[A-Za-z_][A-Za-z0-9_-]*$/, `${label}: invalid step id ${id}`)
    assert.ok(!ids.has(id), `${label}: duplicate step id ${id}`)
    ids.set(id, index)
  })
  steps.forEach((step, index) => {
    for (const text of collectStrings(step)) {
      for (const match of text.matchAll(/\bsteps\.([A-Za-z_][A-Za-z0-9_-]*)(?:\.outputs\.([A-Za-z_][A-Za-z0-9_-]*))?/g)) {
        const targetId = match[1]
        const targetIndex = ids.get(targetId)
        assert.ok(targetIndex !== undefined, `${label}.steps[${index}] references undefined step id in ${match[0]}`)
        assert.ok(targetIndex < index, `${label}.steps[${index}] references later step ${targetId} in ${match[0]}`)
      }
    }
  })
}

function checkMinimalStepPrefix(steps: YamlMap[], label: string) {
  assert.equal(steps[0].uses, 'actions/checkout@v6', `${label}: checkout action`)
  assert.ok(isMap(steps[0].with), `${label}: checkout with block`)
  assert.equal(steps[0].with['persist-credentials'], 'false', `${label}: checkout must not persist credentials`)
  assert.equal(steps[1].uses, 'actions/setup-node@v6', `${label}: setup-node action`)
  assert.ok(isMap(steps[1].with), `${label}: setup-node with block`)
  assert.equal(steps[1].with['node-version'], '24', `${label}: Node.js 24`)
  assert.equal(runCommand(steps[2]), 'npm install --global pnpm@12.5.1', `${label}: pinned pnpm`)
  assert.equal(runCommand(steps[3]), 'pnpm install --frozen-lockfile', `${label}: frozen install`)
}

test('workflow preserves triggers, read-only permissions, and the three-platform regression job', () => {
  assert.deepEqual(Object.keys(workflow), ['name', 'on', 'permissions', 'jobs'])
  assert.equal(workflow.name, 'Local engine compatibility')

  const triggers = workflow.on
  assert.ok(isMap(triggers), 'on must be a mapping')
  assert.deepEqual(Object.keys(triggers).sort(), ['pull_request', 'push', 'workflow_dispatch'])
  for (const [name, filter] of Object.entries(triggers)) {
    assert.equal(filter, null, `trigger ${name} must keep its unfiltered default`)
  }
  assert.ok(!rawWorkflow.includes('pull_request_target'), 'pull_request_target must not be used')

  assert.ok(isMap(workflow.permissions), 'permissions must be a mapping')
  assert.deepEqual(workflow.permissions, { contents: 'read' })

  const regression = getJob('regression')
  assert.equal(regression.name, 'Regression (${{ matrix.os }})')
  assert.equal(regression['runs-on'], '${{ matrix.os }}')
  assert.equal(regression['timeout-minutes'], '15')
  assert.equal(regression.needs, undefined)
  assert.equal(regression['continue-on-error'], undefined)

  const strategy = regression.strategy
  assert.ok(isMap(strategy), 'regression.strategy must be a mapping')
  assert.equal(strategy['fail-fast'], 'false')
  assert.ok(isMap(strategy.matrix), 'regression.strategy.matrix must be a mapping')
  assert.deepEqual(strategy.matrix.os, ['windows-latest', 'macos-latest', 'ubuntu-latest'])

  const steps = getSteps(regression, 'regression')
  assert.equal(steps.length, 6)
  checkMinimalStepPrefix(steps, 'regression')
  assert.equal(runCommand(steps[4]), 'pnpm build')
  assert.equal(runCommand(steps[5]), 'pnpm test')
  for (const step of steps) {
    assert.equal(step['continue-on-error'], undefined, 'regression steps must not swallow failures')
  }
})

test('style job runs the real style check on all three platforms as observation-only until a real baseline is recorded', () => {
  const style = getJob('style')
  assert.equal(style.name, 'Style (${{ matrix.os }})')
  assert.equal(style['runs-on'], '${{ matrix.os }}')
  assert.equal(style['timeout-minutes'], '10')
  assert.equal(style.needs, undefined, 'style must not gate or depend on regression')
  assert.equal(
    style['continue-on-error'],
    'true',
    'style is observation-only at job level until a real three-platform baseline is recorded and promotion is separately decided',
  )
  assert.match(rawWorkflow, /Observation-only until a real three-platform style baseline is recorded/)
  assert.match(rawWorkflow, /promotion to a required gate is separately decided/)

  const strategy = style.strategy
  assert.ok(isMap(strategy), 'style.strategy must be a mapping')
  assert.equal(strategy['fail-fast'], 'false')
  assert.ok(isMap(strategy.matrix), 'style.strategy.matrix must be a mapping')
  assert.deepEqual(strategy.matrix.os, ['windows-latest', 'macos-latest', 'ubuntu-latest'])

  const steps = getSteps(style, 'style')
  assert.equal(steps.length, 5)
  checkMinimalStepPrefix(steps, 'style')
  assert.equal(runCommand(steps[4]), 'pnpm style:check', 'the real style command must stay unchanged')
  assert.ok(!runCommand(steps[4]).includes('||'), 'style:check must not swallow failures inside the step')
  for (const step of steps) {
    assert.equal(step['continue-on-error'], undefined, 'style steps must show real failures; only the job is observational')
    assert.equal(step.if, undefined, 'style steps run in the normal job flow')
  }

  const regression = getJob('regression')
  assert.equal(regression.needs, undefined, 'regression must not wait for style results')
  assert.equal(regression['continue-on-error'], undefined, 'regression stays a blocking three-platform gate')
})

test('browser smoke job is Linux-only, serial, builds before testing, and is observational at job level', () => {
  const smoke = getJob('browser-smoke')
  assert.equal(smoke.name, 'Browser smoke (ubuntu-latest)')
  assert.equal(smoke['runs-on'], 'ubuntu-latest')
  assert.equal(smoke['timeout-minutes'], '15')
  assert.equal(smoke['continue-on-error'], 'true')
  assert.equal(smoke.needs, undefined)

  const env = smoke.env
  assert.ok(isMap(env), 'browser-smoke.env must be a mapping')
  assert.equal(
    env.SMOKE_RUN_DIR,
    'verification/v05/raw/ci-smoke/run-${{ github.run_id }}-${{ github.run_attempt }}',
  )

  const steps = getSteps(smoke, 'browser-smoke')
  assert.equal(steps.length, 11, 'browser-smoke step sequence must stay explicit')
  checkMinimalStepPrefix(steps, 'browser-smoke')

  const artifactDirIndex = stepIndex(steps, step => step.id === 'smoke_artifact_dir', 'unique smoke artifact directory')
  const buildIndex = stepIndex(steps, (_step, command) => command === 'pnpm build', 'pnpm build')
  const preflightIndex = stepIndex(
    steps,
    (_step, command) => command.startsWith('node scripts/ci-browser-preflight.ts '),
    'browser preflight step',
  )
  const smokeIndex = stepIndex(
    steps,
    (_step, command) => command.startsWith('pnpm test:browser:smoke '),
    'browser smoke test command',
  )
  assert.ok(artifactDirIndex < buildIndex, 'the unique artifact directory must be created early, before build failures can skip it')
  assert.ok(buildIndex < preflightIndex, 'build once before browser preflight')
  assert.ok(preflightIndex < smokeIndex, 'browser preflight must run before the smoke test')
  assert.equal(
    steps.filter(step => runCommand(step) === 'pnpm build').length,
    1,
    'build must run exactly once before the smoke test',
  )
  assert.equal(
    runCommand(steps[smokeIndex]),
    'pnpm test:browser:smoke --out "verification/v05/raw/ci-smoke/run-${{ github.run_id }}-${{ github.run_attempt }}"',
  )

  const artifactDirStep = steps[artifactDirIndex]
  assert.equal(artifactDirStep.if, undefined, 'artifact directory creation runs in the normal job flow')
  assert.equal(artifactDirStep['continue-on-error'], undefined)
  const artifactDirCommand = runCommand(artifactDirStep)
  assert.match(artifactDirCommand, /RUNNER_TEMP/, 'artifact staging must live under runner temp, not the workspace')
  assert.match(artifactDirCommand, /GITHUB_RUN_ID/, 'artifact staging must be unique per run id')
  assert.match(artifactDirCommand, /GITHUB_RUN_ATTEMPT/, 'artifact staging must be unique per run attempt')
  assert.match(artifactDirCommand, /mkdir -p/, 'artifact base directory must be created')
  assert.match(artifactDirCommand, /mktemp -d/, 'artifact directory must use a unique mktemp suffix')
  assert.match(artifactDirCommand, /echo "dir=\$dir" >> "\$GITHUB_OUTPUT"/, 'artifact directory must be exported as a step output')
  assert.ok(!artifactDirCommand.includes('GITHUB_WORKSPACE'), 'artifact staging must not resolve inside the workspace')
  assert.ok(
    artifactDirCommand.includes('${RUNNER_TEMP}/octoday-smoke-artifact/${GITHUB_RUN_ID}/${GITHUB_RUN_ATTEMPT}'),
    'artifact staging base must live under runner temp keyed by run and attempt',
  )
  assert.ok(
    !/(?:^|[\s"'])(?:\.\/)?smoke-artifact(?:\/|["'\s]|$)/m.test(artifactDirCommand.replace(/octoday-smoke-artifact/g, 'runner-temp-prefix')),
    'artifact staging must not reference a workspace smoke-artifact directory',
  )

  const smokeStep = steps[smokeIndex]
  assert.equal(smokeStep['continue-on-error'], undefined, 'the smoke test step must keep its real exit code')
  assert.equal(smokeStep.if, undefined, 'the smoke test step runs in the normal job flow')
  const smokeCommand = runCommand(smokeStep)
  assert.ok(!/--(?:mode\s+(?:shard|concurrency)|shards|max-parallel)\b/.test(smokeCommand))
  assert.ok(!/\bparallel\b/i.test(smokeCommand), 'smoke command must start serial')

  for (const step of steps) {
    if (step['continue-on-error'] !== undefined) {
      assert.equal(step['continue-on-error'], 'true')
      assert.ok(
        step.id === 'prepare_smoke_artifact' || step.id === 'verify_smoke_artifact',
        `only the always-running artifact prepare and verification steps may be continue-on-error, got ${String(step.id)}`,
      )
    }
  }
})

test('smoke artifact uses a unique runner-temp directory, upload gate verification, and always-run prepare/verify steps', () => {
  const smoke = getJob('browser-smoke')
  const steps = getSteps(smoke, 'browser-smoke')

  const smokeIndex = stepIndex(
    steps,
    (_step, command) => command.startsWith('pnpm test:browser:smoke '),
    'browser smoke test command',
  )
  const prepareIndex = stepIndex(
    steps,
    (_step, command) => command.startsWith('node scripts/prepare-smoke-artifact.ts '),
    'smoke artifact preparation step',
  )
  const verifyIndex = stepIndex(
    steps,
    (_step, command) => command.startsWith('node scripts/smoke-artifact-upload-gate.ts '),
    'smoke artifact upload gate step',
  )
  const uploadIndex = stepIndex(
    steps,
    step => step.uses === 'actions/upload-artifact@v4',
    'smoke artifact upload step',
  )
  assert.ok(smokeIndex < prepareIndex && prepareIndex < verifyIndex && verifyIndex < uploadIndex, 'smoke test -> prepare -> verify -> upload order')

  const prepare = steps[prepareIndex]
  assert.equal(prepare.id, 'prepare_smoke_artifact')
  assert.equal(prepare.if, 'always()')
  assert.equal(prepare['continue-on-error'], 'true', 'prepare failure must not prevent attempting gate verification')
  assert.equal(
    runCommand(prepare),
    'node scripts/prepare-smoke-artifact.ts --run "$SMOKE_RUN_DIR" --artifact "${{ steps.smoke_artifact_dir.outputs.dir }}" --github-run-id "${{ github.run_id }}" --github-run-attempt "${{ github.run_attempt }}" --commit "${{ github.sha }}" --event "${{ github.event_name }}" --runner "${{ runner.os }}-${{ runner.arch }}" --github-summary "$GITHUB_STEP_SUMMARY" --github-output "$GITHUB_OUTPUT"',
  )

  const verify = steps[verifyIndex]
  assert.equal(verify.id, 'verify_smoke_artifact')
  assert.equal(verify.if, 'always()')
  assert.equal(verify['continue-on-error'], 'true', 'gate failure must not prevent the guarded upload decision from being recorded')
  assert.equal(
    runCommand(verify),
    'node scripts/smoke-artifact-upload-gate.ts --artifact "${{ steps.prepare_smoke_artifact.outputs.artifact_path }}" --github-output "$GITHUB_OUTPUT"',
  )

  const upload = steps[uploadIndex]
  assert.equal(
    upload.if,
    "always() && steps.verify_smoke_artifact.outputs.upload_ready == 'true'",
    'upload must require both always() and the verification gate output upload_ready == true',
  )
  assert.equal(upload['continue-on-error'], undefined)
  const withMap = upload.with
  assert.ok(isMap(withMap), 'upload step must have a with block')
  assert.equal(withMap.name, 'browser-smoke-${{ github.run_id }}-${{ github.run_attempt }}')
  assert.equal(withMap.path, '${{ steps.verify_smoke_artifact.outputs.upload_path }}')
  assert.equal(withMap['retention-days'], '7')
  assert.equal(withMap['if-no-files-found'], 'error')
  assert.equal(
    withMap['include-hidden-files'],
    'true',
    'upload-artifact@v4 defaults to excluding hidden files; include the ready marker in the bundle',
  )
  assert.match(String(withMap.name), /github\.run_id/)
  assert.match(String(withMap.name), /github\.run_attempt/)

  // The upload path must be the gate-approved output, never a workspace
  // directory, shell expression, or unverified value. Hidden files stay
  // opt-in so the ready marker is not dropped by the action's default filter.
  assert.equal(upload.if, "always() && steps.verify_smoke_artifact.outputs.upload_ready == 'true'")
  assert.equal(withMap.path, '${{ steps.verify_smoke_artifact.outputs.upload_path }}')
  assert.ok(upload.if.includes('upload_ready'))
  assert.ok(!upload.if.includes('success()'), 'upload must not depend on prior step success')
  assert.ok(!upload.if.includes('failure()'), 'upload must not be decided by failure() alone')
  assert.ok(!upload.if.includes('cancel'), 'upload must not run on cancellation')
  assert.ok(!rawWorkflow.includes('--artifact smoke-artifact'), 'never pass the workspace smoke-artifact path to prepare')
  assert.ok(!/path:\s*smoke-artifact\b/m.test(rawWorkflow), 'never upload a workspace smoke-artifact directory directly')
  assert.ok(!/steps\.smoke_artifact_dir\.outputs\.dir[^\n]*path:/m.test(rawWorkflow))

  assert.equal(smoke['continue-on-error'], 'true')
  assert.equal(steps[smokeIndex]['continue-on-error'], undefined)
  assert.ok(!/\bif:\s*success\(\)/.test(rawWorkflow), 'no step may be limited to success()')
  assert.ok(
    !/prepare-smoke-artifact\.ts[\s\S]*--status\s+success\b/.test(runCommand(prepare)),
    'prepare must not be told a hard-coded success status',
  )

  const allowedIf = new Set([
    'always()',
    "always() && steps.verify_smoke_artifact.outputs.upload_ready == 'true'",
  ])
  for (const step of steps) {
    if (step.if !== undefined) assert.ok(allowedIf.has(String(step.if)), `unexpected if expression in browser-smoke: ${String(step.if)}`)
  }
})

test('workflow contains no secrets, no write permissions, no extra actions, or swallowed failures', () => {
  assert.ok(!/secrets\s*[.:]/.test(rawWorkflow), 'workflow must not reference secrets')
  assert.ok(!/\bGITHUB_TOKEN\b/.test(rawWorkflow), 'workflow must not reference GITHUB_TOKEN')
  assert.ok(!/permissions\s*:\s*(?:write|write-all)\b/.test(rawWorkflow), 'workflow must not request write permissions')
  assert.ok(!/:\s*write(?:-all)?\b/.test(rawWorkflow), 'workflow must not grant write scope')

  const jobs = workflow.jobs
  assert.ok(isMap(jobs))
  const allowedActions = new Set([
    'actions/checkout@v6',
    'actions/setup-node@v6',
    'actions/upload-artifact@v4',
  ])
  const actionCounts = new Map<string, number>()
  const runCommands: string[] = []

  for (const [id, job] of Object.entries(jobs)) {
    assert.ok(isMap(job), `${id} must be a mapping`)
    assert.equal(job.permissions, undefined, `${id} must inherit workflow permissions only`)
    assert.ok(!('env' in job) || id === 'browser-smoke', `${id} must not define an unrelated job environment`)
    const steps = getSteps(job, id)
    for (const step of steps) {
      if (step.uses !== undefined) {
        assert.equal(typeof step.uses, 'string', `${id} step uses must be a string`)
        if (typeof step.uses !== 'string') continue
        assert.ok(allowedActions.has(step.uses), `${id} uses an unexpected action: ${step.uses}`)
        assert.match(step.uses, /@v\d+$/, `${id} action must be pinned to a major version tag: ${step.uses}`)
        actionCounts.set(step.uses, (actionCounts.get(step.uses) ?? 0) + 1)
        if (step.uses === 'actions/checkout@v6') {
          assert.ok(isMap(step.with))
          assert.equal(step.with['persist-credentials'], 'false', `${id} checkout must not persist credentials`)
        }
      }
      if (step.run !== undefined) {
        assert.equal(typeof step.run, 'string', `${id} run must be a string`)
        const command = runCommand(step)
        runCommands.push(command)
        assert.ok(!/\|\|\s*(?:true|:|exit\s+0)\b/.test(command), `${id} swallows failures: ${command}`)
        assert.ok(!/\bset\s+\+e\b/.test(command), `${id} disables fail-fast shell handling: ${command}`)
        assert.ok(!/\b(?:printenv|env)\s*$/.test(command), `${id} dumps the environment: ${command}`)
        assert.ok(!/secrets\s*[.:]/.test(command), `${id} must not read secrets`)
        assert.ok(!/(?:^|\s)(?:~|\/home|\/Users)\//.test(command), `${id} must not reference user files`)
      }
    }
  }

  assert.equal(actionCounts.get('actions/checkout@v6'), 3)
  assert.equal(actionCounts.get('actions/setup-node@v6'), 3)
  assert.equal(actionCounts.get('actions/upload-artifact@v4'), 1)

  // Observation-only boundary: regression stays blocking; only style and
  // browser-smoke are job-level continue-on-error. Step-level
  // continue-on-error is limited to the always-running artifact prepare and
  // verification steps so no real test or check can hide a failure.
  const observationalJobs = new Set(['style', 'browser-smoke'])
  for (const [id, job] of Object.entries(jobs)) {
    assert.ok(isMap(job))
    if (observationalJobs.has(id)) {
      assert.equal(job['continue-on-error'], 'true', `${id} is observation-only at job level`)
    } else {
      assert.equal(job['continue-on-error'], undefined, `${id} must stay a blocking job`)
    }
    for (const step of getSteps(job, id)) {
      if (step['continue-on-error'] !== undefined) {
        assert.equal(id, 'browser-smoke', 'only browser-smoke steps may be continue-on-error')
        assert.equal(step['continue-on-error'], 'true')
        assert.ok(
          step.id === 'prepare_smoke_artifact' || step.id === 'verify_smoke_artifact',
          `only prepare_smoke_artifact and verify_smoke_artifact may be continue-on-error, got ${String(step.id)}`,
        )
        assert.equal(step.if, 'always()', 'continue-on-error artifact steps must still run under always()')
      }
    }
  }

  // The only artifact uploaded is the gate-approved smoke bundle, never a
  // broad, user-supplied, or workspace path.
  const upload = getSteps(getJob('browser-smoke'), 'browser-smoke').find(step => step.uses === 'actions/upload-artifact@v4')
  assert.ok(upload && isMap(upload.with))
  assert.equal(upload.with.path, '${{ steps.verify_smoke_artifact.outputs.upload_path }}')
  const prepare = getSteps(getJob('browser-smoke'), 'browser-smoke').find(step =>
    runCommand(step).startsWith('node scripts/prepare-smoke-artifact.ts '),
  )
  assert.ok(prepare)
  assert.ok(!runCommands.some(command => /\bcat\s+|\bprintenv\b/.test(command)))
})

function packageScripts(): Record<string, unknown> {
  const packageJson = JSON.parse(readFileSync(packagePath, 'utf8')) as { scripts?: Record<string, unknown> }
  return packageJson.scripts ?? {}
}

function referencedNodeScripts(commands: string[]): string[] {
  const paths = new Set<string>()
  for (const command of commands) {
    for (const match of command.matchAll(/\bnode\s+(scripts\/[A-Za-z0-9._-]+)/g)) paths.add(match[1])
  }
  return [...paths].sort()
}

function commandFromScripts(scripts: Record<string, unknown>, names: string[]): string[] {
  return names.flatMap(name => (typeof scripts[name] === 'string' ? [scripts[name] as string] : []))
}

test('style and regression package entries resolve to existing repository scripts', () => {
  const scripts = packageScripts()
  assert.equal(typeof scripts['style:check'], 'string', 'package.json must keep the style:check script')
  assert.equal(typeof scripts.test, 'string', 'package.json must keep the test script')
  const commands = commandFromScripts(scripts, ['style:check', 'test'])
  const referenced = referencedNodeScripts(commands)
  assert.ok(referenced.includes('scripts/check-styles.ts'), `style:check must reference scripts/check-styles.ts: ${commands.join(' | ')}`)
  for (const relativePath of referenced) {
    assert.ok(existsSync(resolve(root, relativePath)), `referenced script exists: ${relativePath}`)
  }
})

test('smoke workflow commands resolve to the integrated smoke script and package entry', (t: TestContext) => {
  const scripts = packageScripts()
  const smoke = getJob('browser-smoke')
  const commands = getSteps(smoke, 'browser-smoke').map(runCommand)
  const referenced = referencedNodeScripts(commands)
  assert.ok(
    referenced.includes('scripts/prepare-smoke-artifact.ts'),
    'the prepare step must reference scripts/prepare-smoke-artifact.ts',
  )
  assert.ok(
    referenced.includes('scripts/ci-browser-preflight.ts'),
    'the preflight step must reference scripts/ci-browser-preflight.ts',
  )
  assert.ok(
    referenced.includes('scripts/smoke-artifact-upload-gate.ts'),
    'the verification step must reference scripts/smoke-artifact-upload-gate.ts',
  )

  const missing: string[] = []
  if (typeof scripts['test:browser:smoke'] !== 'string') missing.push('package.json scripts["test:browser:smoke"]')
  for (const relativePath of referenced) {
    if (!existsSync(resolve(root, relativePath))) missing.push(relativePath)
  }
  const smokeScript = typeof scripts['test:browser:smoke'] === 'string' ? (scripts['test:browser:smoke'] as string) : ''
  const smokeEntryScripts = referencedNodeScripts([smokeScript])
  for (const relativePath of smokeEntryScripts) {
    if (!existsSync(resolve(root, relativePath))) missing.push(relativePath)
  }
  if (missing.length > 0) {
    t.skip(`Pending integration of smoke entry points: ${missing.join(', ')}`)
    return
  }

  // The package entry may invoke the shared serial runner directly or through a
  // dedicated smoke wrapper; inspect both so the serial guarantee is checked
  // where it lives without matching the shared runner's unrelated parallel modes.
  const wrapperPaths = smokeEntryScripts.filter(path => !path.startsWith('scripts/browser-tests'))
  const smokeImplementation = [
    smokeScript,
    ...wrapperPaths.map(path => readFileSync(resolve(root, path), 'utf8')),
  ].join('\n')
  assert.match(
    smokeImplementation,
    /--mode(?:=|\s+)['"]?serial\b|['"]--mode['"]\s*,\s*['"]serial['"]|\btest:browser:serial\b/,
    `test:browser:smoke must run serially: ${smokeScript}`,
  )
  assert.doesNotMatch(
    smokeImplementation,
    /--mode(?:=|\s+)['"]?(?:shard|concurrency)\b|['"]--mode['"]\s*,\s*['"](?:shard|concurrency)['"]|--shards\b|--max-parallel\b|--parallel\b/,
    `test:browser:smoke must not enable parallel browser modes: ${smokeScript}`,
  )
  const sharedRunnerSupportsOut = smokeEntryScripts.includes('scripts/browser-tests.ts') &&
    existsSync(resolve(root, 'scripts/browser-tests-core.ts')) &&
    readFileSync(resolve(root, 'scripts/browser-tests-core.ts'), 'utf8').includes('--out')
  assert.ok(
    smokeImplementation.includes('--out') || sharedRunnerSupportsOut,
    'smoke runner must accept a structured output directory',
  )
})

test('workflow expressions are balanced and step output references point to earlier steps in the same job', () => {
  const jobs = workflow.jobs
  assert.ok(isMap(jobs), 'workflow.jobs must be a mapping')
  for (const [id, job] of Object.entries(jobs)) {
    assert.ok(isMap(job), `${id} must be a mapping`)
    assertExpressionBraces(`jobs.${id}`, collectStrings(job))
    assertStepOutputReferences(job, id)
  }

  const smokeSteps = getSteps(getJob('browser-smoke'), 'browser-smoke')
  assert.deepEqual(
    smokeSteps.map(step => step.id).filter(id => id !== undefined),
    ['smoke_artifact_dir', 'prepare_smoke_artifact', 'verify_smoke_artifact'],
    'step ids must stay unique and explicit for output wiring',
  )
})

test('Linux browser preflight runs before smoke, exports the verified path for the runner, and installs nothing', () => {
  const smoke = getJob('browser-smoke')
  const steps = getSteps(smoke, 'browser-smoke')
  const preflightIndex = stepIndex(
    steps,
    (_step, command) => command.startsWith('node scripts/ci-browser-preflight.ts'),
    'browser preflight step',
  )
  const smokeIndex = stepIndex(
    steps,
    (_step, command) => command.startsWith('pnpm test:browser:smoke '),
    'browser smoke test command',
  )
  assert.ok(preflightIndex < smokeIndex, 'preflight must be an explicit step before Run browser smoke')

  const preflight = steps[preflightIndex]
  assert.equal(preflight.name, 'Browser preflight')
  assert.equal(preflight.if, undefined, 'preflight runs in the normal smoke job flow')
  assert.equal(preflight['continue-on-error'], undefined, 'preflight failure must be visible as a failed step')
  assert.equal(
    runCommand(preflight),
    'node scripts/ci-browser-preflight.ts --platform linux --github-env "$GITHUB_ENV" --github-summary "$GITHUB_STEP_SUMMARY" --github-output "$GITHUB_OUTPUT"',
  )

  for (const jobId of ['regression', 'style']) {
    assert.ok(
      !getSteps(getJob(jobId), jobId).some(step => runCommand(step).includes('ci-browser-preflight')),
      `${jobId} must not run the Linux browser preflight`,
    )
  }

  const preflightSource = readFileSync(resolve(root, 'scripts/ci-browser-preflight.ts'), 'utf8')
  assert.match(preflightSource, /BROWSER_ENV_VAR = 'OCTODAY_BROWSER'/, 'preflight must export OCTODAY_BROWSER')
  assert.match(preflightSource, /githubEnv/, 'preflight must consume the GITHUB_ENV file mechanism')
  assert.match(preflightSource, /--version/, 'preflight must record the browser version')
  assert.match(preflightSource, /\/usr\/bin\/google-chrome/, 'preflight must probe explicit candidate executables')
  assert.match(preflightSource, /\/usr\/bin\/chromium\b/, 'preflight must probe explicit candidate executables')
  for (const code of ['missing', 'not_executable', 'platform_mismatch', 'launch_failed', 'version_failed', 'path_mismatch']) {
    assert.ok(preflightSource.includes(`'${code}'`), `preflight must classify ${code} failures`)
  }

  // The harness and runner both honor OCTODAY_BROWSER before fallback
  // candidates, so the exported preflight path is the path they resolve.
  const supportSource = readFileSync(resolve(root, 'tests/support.ts'), 'utf8')
  const supportStart = supportSource.indexOf('export function browserPath(')
  assert.ok(supportStart >= 0, 'tests/support.ts must keep browserPath()')
  const supportBlock = supportSource.slice(supportStart, supportStart + 500)
  assert.match(
    supportBlock,
    /process\.env\.OCTODAY_BROWSER\s*\|\|\s*process\.env\.FRONT_DAY_BROWSER/,
    'browser harness must resolve OCTODAY_BROWSER before fallback candidates',
  )
  const runnerSource = readFileSync(resolve(root, 'scripts/browser-tests.ts'), 'utf8')
  assert.match(
    runnerSource,
    /process\.env\.OCTODAY_BROWSER\s*\|\|\s*process\.env\.FRONT_DAY_BROWSER/,
    'structured browser runner must resolve OCTODAY_BROWSER before fallback candidates',
  )

  // No browser installation or package-manager guessing is allowed in the workflow.
  assert.doesNotMatch(rawWorkflow, /\b(?:playwright|puppeteer)\s+install\b/i, 'workflow must not install browsers')
  assert.doesNotMatch(rawWorkflow, /\bnpx\b/i, 'workflow must not fetch ad-hoc tools')
  assert.doesNotMatch(rawWorkflow, /\b(?:apt-get|apt|yum|dnf|brew|choco|winget)\b/i, 'workflow must not install OS packages')
  const allJobs = workflow.jobs
  assert.ok(isMap(allJobs))
  for (const [jobId, job] of Object.entries(allJobs)) {
    assert.ok(isMap(job), `${jobId} must be a mapping`)
    for (const command of getSteps(job, jobId).map(runCommand)) {
      if (!/\binstall\b/i.test(command)) continue
      assert.ok(
        command === 'npm install --global pnpm@12.5.1' || command === 'pnpm install --frozen-lockfile',
        `${jobId} has an unexpected install command: ${command}`,
      )
    }
  }
})

test('workflow commands reference existing repository scripts and pinned official actions', () => {
  const jobs = workflow.jobs
  assert.ok(isMap(jobs), 'workflow.jobs must be a mapping')
  const commands: string[] = []
  const uses: string[] = []
  for (const [jobId, job] of Object.entries(jobs)) {
    assert.ok(isMap(job), `${jobId} must be a mapping`)
    for (const step of getSteps(job, jobId)) {
      if (typeof step.run === 'string') commands.push(step.run)
      if (typeof step.uses === 'string') uses.push(step.uses)
    }
  }
  const referenced = referencedNodeScripts(commands)
  assert.deepEqual(referenced, [
    'scripts/ci-browser-preflight.ts',
    'scripts/prepare-smoke-artifact.ts',
    'scripts/smoke-artifact-upload-gate.ts',
  ])
  for (const relativePath of referenced) {
    assert.ok(existsSync(resolve(root, relativePath)), `workflow references missing script: ${relativePath}`)
  }
  assert.deepEqual(uses.sort(), [
    'actions/checkout@v6',
    'actions/checkout@v6',
    'actions/checkout@v6',
    'actions/setup-node@v6',
    'actions/setup-node@v6',
    'actions/setup-node@v6',
    'actions/upload-artifact@v4',
  ])
})

// Optional official validation. The repository tests do not download tools or
// require network access; when ACTIONLINT_BIN is provided, actionlint (with
// shellcheck via SHELLCHECK_BIN when set) validates the workflow in addition
// to the structural checks above.
const actionlintBin = process.env.ACTIONLINT_BIN
if (actionlintBin) {
  test('actionlint validates .github/workflows/engine-matrix.yml', () => {
    const args = ['-no-color']
    if (process.env.SHELLCHECK_BIN) args.push('-shellcheck', process.env.SHELLCHECK_BIN)
    args.push(workflowPath)
    const result = spawnSync(actionlintBin, args, { encoding: 'utf8', timeout: 60_000 })
    assert.equal(result.error, undefined, `actionlint could not run: ${result.error?.message ?? 'unknown error'}`)
    assert.equal(result.status, 0, `actionlint reported errors:\n${result.stdout}\n${result.stderr}`)
  })
}
