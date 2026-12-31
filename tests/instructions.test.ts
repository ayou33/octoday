import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import type { Instruction, Project } from '../shared/contracts.ts'
import { instructionPromptText } from '../server/run/instructions.ts'
import { instructionMessage, resolveInstructionCommands, expandInstructionBody, expandInstructions, instructionError, parseInstructionCommands, presetAssessInstruction, presetFixInstruction, presetReadyInstruction, resolveInstruction, effectiveInstructions, snapshotInstructions, unknownInstructionCommands } from '../shared/instructions.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { Store } from '../server/storage/index.ts'
import { initializeStorage } from '../server/storage/migrations.ts'
import { Workflow } from '../server/run/workflow.ts'
import { harness, serve, stage } from './support.ts'

// Chinese text, full-width spaces, Chinese punctuation and quote pairs, and
// localized product errors remain in this suite because they exercise
// instruction parsing, prompt snapshots, and Chinese validation output.

test('Validate instruction name, length, and the single {{input}} placeholder', () => {
  assert.equal(instructionError(presetFixInstruction), undefined)
  assert.equal(instructionError(presetAssessInstruction), undefined)
  assert.equal(instructionError(presetReadyInstruction), undefined)
  assert.match(instructionError({ ...presetFixInstruction, name: 'Fix' })!, /小写字母/)
  assert.match(instructionError({ ...presetFixInstruction, name: '-fix' })!, /小写字母/)
  assert.match(instructionError({ ...presetFixInstruction, name: 'a'.repeat(41) })!, /最多 40/)
  assert.match(instructionError({ ...presetFixInstruction, description: 'a'.repeat(201) })!, /最多 200/)
  assert.match(instructionError({ ...presetFixInstruction, body: ' ' })!, /正文/)
  assert.match(instructionError({ ...presetFixInstruction, body: '{{other}}' })!, /占位符/)
  assert.match(instructionError({ ...presetFixInstruction, body: '{{input}} {{input}}' })!, /只能使用一次/)
  assert.match(instructionError({ ...presetFixInstruction, scope: 'project', projectId: undefined })!, /所属项目/)
  assert.match(instructionError({ ...presetFixInstruction, scope: 'global', projectId: 'p1' })!, /不能指定/)
  assert.equal(instructionError({ ...presetFixInstruction, body: '处理 {{ input }} 即可' }), undefined)
})

test('Whitespace is allowed inside the placeholder, and replacement tokens and placeholders in arguments are not reinterpreted', () => {
  const input = "$& $$ $' $` $1 {{input}}"
  for (const token of ['{{input}}', '{{ input }}', '{{\tinput　}}']) {
    const body = '前缀 ' + token + ' 后缀'
    assert.equal(instructionError({ ...presetFixInstruction, body }), undefined)
    assert.equal(expandInstructionBody(body, input), '前缀 ' + input + ' 后缀')
    assert.equal(expandInstructionBody(body), '前缀  后缀')
  }
  assert.match(instructionError({ ...presetFixInstruction, body: '{{ input }} {{input}}' })!, /只能使用一次/)
})

const commands = [presetFixInstruction, presetAssessInstruction, presetReadyInstruction]

test('Protect commands inside quotes, preserve original quotes and offsets, and resume parsing after closing', () => {
  for (const pair of ['""', "''", '“”', '‘’', '「」', '『』']) {
    const args = pair[0] + '比较 /deploy 和 /unknown 内容' + pair[1]
    const text = '😃　/assess　' + args + '　/fix\t下一项'
    const result = resolveInstructionCommands(text, commands)
    assert.deepEqual(result.map(item => [item.name, item.args]), [['assess', args], ['fix', '下一项']])
    assert.equal(text.slice(result[0].argsStart, result[0].argsEnd), args)
    assert.deepEqual(unknownInstructionCommands(text, commands), [])
  }
  assert.deepEqual(resolveInstructionCommands('don\'t /fix "未闭合 /deploy\n/assess 另起', commands).map(x => x.name), ['fix', 'assess'])
  assert.equal(resolveInstructionCommands('/fix "a \\" /deploy b" /assess c', commands).length, 2)
})

test('Escaping affects only standalone command markers; original text, image positions, and the actual message are stored separately', () => {
  const text = '解释 \\/deploy 和 /assess　对比 \\/fix 与 https://example.com/fix'
  const snapshot = snapshotInstructions(text, commands)
  assert.equal(snapshot.original, text)
  assert.equal(snapshot.instructions.length, 1)
  assert.equal(snapshot.instructions[0].args, '对比 /fix 与 https://example.com/fix')
  assert.ok(snapshot.injected.endsWith(text.replaceAll('\\/', '/')))
  assert.equal(instructionPromptText('\\/deploy', snapshotInstructions('\\/deploy', commands)), '/deploy')
  const imageText = '图\\/fix /assess'
  const split = snapshotInstructions(imageText, commands, undefined, [1])
  assert.equal(instructionMessage(imageText.slice(1), split, 1), '/fix /assess')
  assert.deepEqual(split.instructions.map(x => x.name), ['assess'])
})

test('Do not parse commands or unknown markers inside inline code, fences, or unclosed code blocks', () => {
  assert.deepEqual(parseInstructionCommands('``` /deploy 示例 ```\n/fix').map(item => item.name), ['fix'])
  for (const fence of ['```', '~~~', '````']) {
    const code = ['`示例 /deploy 和 /unknown `', fence + 'sh', '/fix /unknown \\/deploy', fence].join('\r\n')
    const snapshot = snapshotInstructions(code + '\r\n/assess 说明', commands)
    assert.deepEqual(snapshot.instructions.map(x => x.name), ['assess'])
    assert.ok(snapshot.injected.includes(code))
    assert.deepEqual(unknownInstructionCommands(code, commands), [])
    assert.deepEqual(parseInstructionCommands(fence + '\n/fix'), [])
  }
})

test('Recognize only registered / commands at line start or after whitespace to avoid path and URL false positives', () => {
  const text = '查看 https://example.com/fix 和 src/plan\n/fix 登录页重复提交\n请先 /plan，再继续\n/fix登录'
  assert.deepEqual(parseInstructionCommands(text).map(item => ({ name: item.name, args: item.args })), [
    { name: 'fix', args: '登录页重复提交' },
  ])
  const inline = parseInstructionCommands('请先 /fix 登录页重复提交\n然后继续')
  assert.equal(inline.length, 1)
  assert.equal(inline[0].args, '登录页重复提交')
  assert.equal(inline[0].raw, '/fix 登录页重复提交')
  const expanded = expandInstructions(text, [{ ...presetFixInstruction, id: 'fix' }])
  assert.equal(expanded.instructions.length, 1)
  assert.equal(expanded.instructions[0]?.name, 'fix')
  assert.match(expandInstructions('处理 /unknown 即可', [{ ...presetFixInstruction, id: 'fix' }]).remainingText, /\/unknown/)
  assert.doesNotMatch(expanded.remainingText, /登录页重复提交/)
  assert.match(expanded.remainingText, /请先 \/plan，再继续/)
  assert.match(expanded.remainingText, /\/fix登录/)
  assert.equal(expandInstructions('处理 /nope 即可', [{ ...presetFixInstruction, id: 'fix' }]).instructions.length, 0)
})

test('Scope conflicts resolve by project, global, and built-in priority; disabled entries have no effect', () => {
  const items = [
    { ...presetFixInstruction, id: 'builtin' },
    { ...presetFixInstruction, id: 'global', builtin: false },
    { ...presetFixInstruction, id: 'project', scope: 'project' as const, projectId: 'p1', builtin: false },
    { ...presetFixInstruction, id: 'disabled', scope: 'project' as const, projectId: 'p2', enabled: false, builtin: false },
  ]
  assert.equal(resolveInstruction('fix', items, 'p1')?.id, 'project')
  assert.equal(resolveInstruction('fix', items, 'p2')?.id, 'global')
  assert.equal(resolveInstruction('fix', items)?.id, 'global')
  assert.equal(resolveInstruction('fix', items.filter(item => item.id !== 'global'), 'p3')?.id, 'builtin')
  assert.deepEqual(effectiveInstructions(items, 'p1').map(item => item.id), ['project'])
  assert.deepEqual(effectiveInstructions(items, 'p2').map(item => item.id), ['global'])
  assert.deepEqual(effectiveInstructions(items).map(item => item.id), ['global'])
})

test('Arguments replace the placeholder or append after the body, taking only the rest of the same line', () => {
  assert.equal(expandInstructionBody('请修复：{{input}}', ' 登录页重复提交 '), '请修复：登录页重复提交')
  assert.equal(expandInstructionBody('请修复：{{input}}', ''), '请修复：')
  assert.equal(expandInstructionBody('保持工作区整洁。', '登录页重复提交'), '保持工作区整洁。\n\n登录页重复提交')
  assert.equal(expandInstructionBody('保持工作区整洁。'), '保持工作区整洁。')
  const lines = parseInstructionCommands('/fix 第一行\n第二行不传入')
  assert.equal(lines[0]?.args, '第一行')
  const spaced = parseInstructionCommands('/fix  abc def  ')
  assert.deepEqual(
    spaced.map(item => [item.args, item.argsStart, item.argsEnd, item.end, item.raw]),
    [['abc def', 6, 13, 13, '/fix  abc def']],
  )
})

test('Multiple resolved commands on one line do not overlap, and unregistered commands remain in arguments', () => {
  const definitions = [
    { id: 'fix', name: 'fix', description: '', body: '修复：{{input}}', scope: 'global' as const, enabled: true },
    { id: 'review', name: 'review', description: '', body: '审查：{{input}}', scope: 'global' as const, enabled: true },
  ]
  const expanded = expandInstructions('/fix 甲 /review 乙', definitions)
  assert.deepEqual(expanded.instructions.map(item => [item.name, item.args, item.body]), [
    ['fix', '甲', '修复：甲'],
    ['review', '乙', '审查：乙'],
  ])
  assert.ok(expanded.instructions[0]!.end <= expanded.instructions[1]!.start)
  assert.equal(expanded.remainingText, '')
  const repeated = expandInstructions('/fix 甲 /fix 乙', definitions)
  assert.deepEqual(repeated.instructions.map(item => [item.name, item.args]), [['fix', '甲'], ['fix', '乙']])
  const unknown = expandInstructions('/fix 先 /plan 一下', definitions)
  assert.deepEqual(unknown.instructions.map(item => [item.name, item.args]), [['fix', '先 /plan 一下']])
  assert.deepEqual(unknownInstructionCommands('/fix 参考 /nope 写法', definitions).map(item => item.name), [])
  assert.deepEqual(unknownInstructionCommands('/fix 甲\n/nope 乙', definitions).map(item => item.name), ['nope'])
})

test('A skill occupies only its name marker and ends the previous command argument', () => {
  const skill = {
    id: 'skill', kind: 'skill' as const, name: 'check', title: '检查', description: '检查页面',
    path: '/p/check/SKILL.md', level: 'user' as const, enabled: true, pathReadable: true,
  }
  const fix = { id: 'fix', name: 'fix', description: '', body: '修复：{{input}}', scope: 'global' as const, enabled: true }
  const expanded = expandInstructions('/fix 甲 /check 说明内容\n后续', [fix, skill])
  assert.deepEqual(expanded.instructions.map(item => [item.name, item.args, item.body]), [
    ['fix', '甲', '修复：甲'],
    ['check', '', '检查页面'],
  ])
  assert.equal(expanded.remainingText, '说明内容\n后续')
  const mixed = snapshotInstructions('\\/check /check　说明 “使用 /check 技能” \\/fix', [skill, fix])
  assert.deepEqual(mixed.instructions.map(item => item.name), ['check'])
  assert.ok(mixed.injected.endsWith('## 用户消息\n/check 说明 “使用 /check 技能” /fix'))
  const snapshot = snapshotInstructions('/check 说明内容', [skill])
  assert.ok(snapshot.injected.endsWith('## 用户消息\n说明内容'))
})

test('Inline images terminate argument parsing and act as command boundaries', () => {
  const definitions = [
    { id: 'fix', name: 'fix', description: '', body: '修复：{{input}}', scope: 'global' as const, enabled: true },
    { id: 'review', name: 'review', description: '', body: '审查：{{input}}', scope: 'global' as const, enabled: true },
  ]
  const cut = expandInstructions('/fix abcdef', definitions, undefined, [8])
  assert.deepEqual(cut.instructions.map(item => [item.name, item.args]), [['fix', 'abc']])
  assert.equal(cut.remainingText, 'def')
  const span = parseInstructionCommands('/fix abcdef', [8])
  assert.deepEqual(span.map(item => [item.args, item.argsStart, item.argsEnd, item.raw]), [['abc', 5, 8, '/fix abc']])
  const snapshot = snapshotInstructions('/fix abcdef', definitions, undefined, [8])
  assert.match(snapshot.section, /- \/fix：修复：abc/)
  assert.doesNotMatch(snapshot.section, /def/)
  const splitName = expandInstructions('/fix abc', definitions, undefined, [2])
  assert.equal(splitName.instructions.length, 0)
  const after = expandInstructions('/fix abc/review x', definitions, undefined, [8])
  assert.deepEqual(after.instructions.map(item => [item.name, item.args]), [['fix', 'abc'], ['review', 'x']])
  const plain = expandInstructions('/fix abc/review x', definitions)
  assert.deepEqual(plain.instructions.map(item => [item.name, item.args]), [['fix', 'abc/review x']])
})

test('Store preset /fix, /assess, and /is-ready instructions and validate same-scope duplicates, builtin flags, migrations, and archived projects', t => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: 'Project', directory: process.cwd(), description: '', testCommand: null })
  const archived = store.saveConfig('projects', { name: 'Archived', directory: process.cwd(), description: '', testCommand: null, archivedAt: new Date().toISOString() })
  const seeded = store.listConfig('instructions')
  assert.equal(seeded.length, 3)
  const fix = seeded.find(item => item.name === 'fix')
  const assess = seeded.find(item => item.name === 'assess')
  const ready = seeded.find(item => item.name === 'is-ready')
  assert.ok(fix && assess && ready)
  assert.ok(!seeded.some(item => item.name === 'deploy'))
  assert.equal(fix.builtin, true)
  assert.equal(fix.enabled, true)
  assert.equal(assess.builtin, true)
  assert.equal(assess.enabled, true)
  assert.equal(ready.builtin, true)
  assert.equal(ready.enabled, true)
  assert.equal(instructionError(presetAssessInstruction), undefined)
  assert.equal(instructionError(presetReadyInstruction), undefined)
  assert.match(ready.body, /与 main 同步/)
  assert.match(ready.body, /origin\/main/)
  assert.match(ready.body, /工作区是否干净/)
  assert.match(ready.body, /前置门槛/)

  const projectFix = store.saveInstruction({ ...presetFixInstruction, scope: 'project', projectId: project.id, builtin: undefined })
  assert.equal(projectFix.builtin, undefined)
  assert.equal(projectFix.scope, 'project')
  assert.ok(!('title' in projectFix))
  assert.throws(() => store.saveInstruction({ ...presetFixInstruction, builtin: undefined }), /同名指令/)
  assert.throws(() => store.saveInstruction({ ...presetAssessInstruction, builtin: undefined }), /同名指令/)
  assert.throws(() => store.saveInstruction({ ...presetReadyInstruction, builtin: undefined }), /同名指令/)
  assert.throws(() => store.saveInstruction({ ...presetFixInstruction, scope: 'project', projectId: project.id, builtin: undefined }), /同名指令/)
  assert.throws(() => store.saveInstruction({ ...presetFixInstruction, scope: 'project', projectId: archived.id, builtin: undefined }), /恢复归档项目/)
  assert.throws(() => store.saveInstruction({ ...presetFixInstruction, scope: 'project', projectId: 'missing', builtin: undefined }), /所属项目/)

  const edited = store.saveInstruction({ ...fix, description: '自定义修复', builtin: undefined }, fix.id)
  assert.equal(edited.builtin, true)
  assert.equal(edited.description, '自定义修复')
  const raw = store.db.prepare(`SELECT json FROM configs WHERE kind = 'instructions' AND id = ?`).get(fix.id)
  assert.ok(raw && !String(raw.json).includes('"title"'))

  store.db.prepare(`UPDATE configs SET json = json_set(json, '$.title', 'Old title') WHERE kind = 'instructions'`)
  store.db.prepare('DELETE FROM settings WHERE key = ?').run('instruction-title-removed-v1')
  initializeStorage(store)
  assert.ok(!store.listConfig('instructions').some(item => 'title' in item))
  const migrated = store.db.prepare(`SELECT json FROM configs WHERE kind = 'instructions' AND id = ?`).get(fix.id)
  assert.ok(migrated && !String(migrated.json).includes('"title"'))

  const legacyDeploy = {
    name: 'deploy', description: '完成修复和验证后，按项目要素将本次改动部署到测试环境，并核对部署结果。',
    body: '先确认本次修复和相关验证已完成；若验证未通过或未执行，先说明并询问是否仍需部署。读取当前项目或迭代要素中的「发布与交付」说明，按其指定方式只部署本次改动对应的分支、提交或构建，不带入无关的未提交改动。目标必须是项目要素定义的测试环境；环境不明确、存在生产风险，或缺少部署步骤、验证和回滚信息时，停下来说明缺口并询问，不猜测命令、不修改部署配置、不安装工具、不读取或输出密钥凭据。部署后报告实际执行的命令或操作、部署目标、版本或提交、结果和验证情况；失败时如实报告输出和影响，不声称成功，也不要冒险重试。文件和命令授权仍按当前权限执行。',
    scope: 'global' as const, enabled: true, builtin: true as const,
  }
  store.db.prepare('DELETE FROM settings WHERE key = ?').run('instructions-deploy-removed-v1')
  const legacy = store.saveConfig('instructions', legacyDeploy)
  initializeStorage(store)
  assert.ok(!store.listConfig('instructions').some(item => item.name === 'deploy'))
  store.db.prepare('DELETE FROM settings WHERE key = ?').run('instructions-deploy-removed-v1')
  store.saveConfig('instructions', { ...legacyDeploy, description: '项目自定义部署', body: '自定义正文' })
  initializeStorage(store)
  const preserved = store.listConfig('instructions').filter(item => item.name === 'deploy')
  assert.equal(preserved.length, 1)
  assert.equal(preserved[0]?.description, '项目自定义部署')
  assert.equal(preserved[0]?.builtin, undefined)
  assert.equal(store.getConfig('instructions', legacy.id), undefined)

  store.deleteConfig('instructions', projectFix.id)
  assert.equal(store.getConfig('instructions', projectFix.id), undefined)
})

test('HTTP API creates, edits, disables, and deletes global and project instructions and aggregates them into the catalog', { timeout: 30000 }, async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  const project = await app.api<Project>('/config/projects', 'POST', { name: 'Instruction project', directory: h.project })
  const initial = await app.api<Instruction[]>('/config/instructions')
  assert.equal(initial.length, 3)
  assert.deepEqual(initial.map(item => item.name), ['fix', 'assess', 'is-ready'])

  const created = await app.api<Instruction>('/config/instructions', 'POST', {
    name: 'review', description: '检查改动风险', body: '请审查以下改动：{{input}}', scope: 'global', enabled: true,
  })
  assert.ok(!('title' in created))
  const scoped = await app.api<Instruction>('/config/instructions', 'POST', {
    name: 'review', description: '', body: '按项目约定审查。', scope: 'project', projectId: project.id, enabled: true,
  })
  await assert.rejects(app.api('/config/instructions', 'POST', {
    name: 'review', description: '', body: '重复', scope: 'global', enabled: true,
  }), /同名指令/)
  await assert.rejects(app.api('/config/instructions', 'POST', {
    name: 'Bad Name', description: '', body: '正文', scope: 'global', enabled: true,
  }), /小写字母/)

  const disabled = await app.api<Instruction>(`/config/instructions/${created.id}`, 'PUT', {
    ...created, description: '审查改动', enabled: false, expectedConfig: created,
  })
  assert.equal(disabled.enabled, false)
  assert.equal(disabled.description, '审查改动')
  const catalog = await app.api<{ instructions: Instruction[] }>('/catalog')
  assert.equal(catalog.instructions.length, 5)
  assert.ok(catalog.instructions.some(item => item.id === scoped.id))

  await app.api(`/config/instructions/${scoped.id}`, 'DELETE')
  assert.equal((await app.api<Instruction[]>('/config/instructions')).length, 4)
})


test('Expansion snapshots record original text, matched entries, and the final injected section', () => {
  const definitions = [
    { ...presetFixInstruction, id: 'fix' },
    { id: 'review', name: 'review', description: '', body: '检查 {{input}} 风险', scope: 'global' as const, enabled: true },
  ]
  const text = '/fix\n请 /review 登录页\n保留'
  const snapshot = snapshotInstructions(text, definitions)
  assert.equal(snapshot.original, text)
  assert.deepEqual(snapshot.instructions.map(item => [item.name, item.args, item.source, item.scope]), [
    ['fix', '', 'builtin', 'global'],
    ['review', '登录页', 'custom', 'global'],
  ])
  assert.equal(snapshot.instructions[1]?.body, '检查 登录页 风险')
  assert.equal(snapshot.section, `## 本次指令（强调与补充）\n- /fix：${presetFixInstruction.body}\n- /review：检查 登录页 风险`)
  assert.equal(snapshot.injected, `${snapshot.section}\n\n${text}`)
})

test('Previews, saved tasks, and task prompts truncate instruction arguments at image offsets', { timeout: 30000 }, async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const project = store.saveConfig('projects', { name: 'Image instruction project', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  store.saveInstruction({
    ...presetFixInstruction, name: 'review', description: '', body: '检查 {{input}} 风险',
    scope: 'project', projectId: project.id, enabled: true,
  })
  const image = {
    id: randomUUID(), offset: 11,
    content: { mimeType: 'image/png' as const, data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' },
  }
  const input = { requestId: randomUUID(), projectId: project.id, engineId: engine.id, brief: '', goal: '/review abcdef', goalImages: [image] }
  const preview = await workflow.previewNewTask(input, 0)
  assert.match(preview.text, /## 本次指令（强调与补充）\n- \/review：检查 abc 风险/)
  assert.doesNotMatch(preview.text, /检查 abcdef/)
  const saved = await workflow.dispatch({ ...input, start: false })
  assert.match(saved.instructionSnapshot?.section ?? '', /检查 abc 风险/)
  const savedPreview = await workflow.previewPrompt(saved.id, 0)
  assert.match(savedPreview.text, /检查 abc 风险/)
})

test('Task prompts inject instructions for this turn before the goal and save a snapshot; starting saved tasks and retries follow the same rules', { timeout: 30000 }, async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const project = store.saveConfig('projects', { name: 'Instruction project', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const instruction = store.saveInstruction({
    ...presetFixInstruction, name: 'review', description: '', body: '检查 {{input}} 风险',
    scope: 'project', projectId: project.id, enabled: true,
  })
  const goal = '/review 登录页\n补充说明'
  const input = { requestId: randomUUID(), projectId: project.id, engineId: engine.id, brief: '', goal }
  const preview = await workflow.previewNewTask(input, 0)
  assert.match(preview.text, /## 本次指令（强调与补充）\n- \/review：检查 登录页 风险\n\n## 任务目标\n\/review 登录页\n补充说明/)
  assert.ok(preview.text.indexOf('## 本次指令') < preview.text.indexOf('## 任务目标'))

  const run = await workflow.dispatch(input)
  await workflow.waitForCleanup()
  const finished = workflow.requireRun(run.id)
  assert.equal(finished.status, 'succeeded', finished.error)
  const promptEvent = store.history(finished.id, 0).find(event => event.kind === 'input')
  const sentText = (promptEvent?.data as { text: string }).text
  assert.equal(sentText, preview.text)
  assert.equal(finished.instructionSnapshot?.section, '## 本次指令（强调与补充）\n- /review：检查 登录页 风险')
  assert.equal(finished.instructionSnapshot?.injected, '## 本次指令（强调与补充）\n- /review：检查 登录页 风险\n\n' + goal)

  const literal = '/review　“对比 /deploy 和 /fix 指令” $& $$ \\/fix\n```sh\n/deploy\n```'
  const request = { ...input, requestId: randomUUID(), goal: literal }
  const expected = await workflow.previewNewTask(request, 0)
  assert.ok(expected.text.includes('检查 “对比 /deploy 和 /fix 指令” $& $$ /fix 风险'))
  assert.ok(!expected.text.includes(presetFixInstruction.body))
  const actual = await workflow.dispatch(request)
  await workflow.waitForCleanup()
  const sent = store.history(actual.id, 0).find(event => event.kind === 'input')
  assert.equal((sent?.data as { text: string }).text, expected.text)
  assert.equal(workflow.requireRun(actual.id).goal, literal)

  const saved = await workflow.dispatch({ ...input, requestId: randomUUID(), goal: '/review 保存前', start: false })
  assert.match(saved.instructionSnapshot?.section ?? '', /检查 保存前 风险/)
  store.saveInstruction({ ...instruction, body: '更新后的正文：{{input}}' }, instruction.id)
  const savedPreview = await workflow.previewPrompt(saved.id, 0)
  assert.match(savedPreview.text, /## 本次指令（强调与补充）\n- \/review：更新后的正文：保存前/)
  await workflow.start(saved.id)
  await workflow.waitForCleanup()
  assert.match(workflow.requireRun(saved.id).instructionSnapshot?.section ?? '', /更新后的正文：保存前/)
  const savedInput = store.history(saved.id, 0).find(event => event.kind === 'input')
  assert.match((savedInput?.data as { text: string }).text, /## 本次指令（强调与补充）\n- \/review：更新后的正文：保存前/)

  const failedInput = { ...input, requestId: randomUUID(), goal: '/review FIXTURE_GOAL_IMAGE' }
  const failed = await workflow.dispatch(failedInput)
  await workflow.waitForCleanup()
  const failedRun = workflow.requireRun(failed.id)
  assert.equal(failedRun.status, 'failed')
  const oldSnapshot = failedRun.instructionSnapshot?.section
  assert.match(oldSnapshot ?? '', /更新后的正文：FIXTURE_GOAL_IMAGE/)
  store.saveInstruction({ ...instruction, body: '第三次修改：{{input}}' }, instruction.id)
  assert.match(workflow.requireRun(failed.id).instructionSnapshot?.section ?? '', /更新后的正文：FIXTURE_GOAL_IMAGE/)
  await workflow.retry(failed.id, false)
  await workflow.waitForCleanup()
  const retried = workflow.requireRun(failed.id)
  assert.equal(retried.instructionSnapshot?.section, oldSnapshot)
  const retriedPrompts = store.history(failed.id, 0).filter(event => event.kind === 'input')
  assert.ok(retriedPrompts.length >= 2)
  assert.equal(retried.attempts[0]?.length, 2)
  assert.match((retriedPrompts.at(-1)?.data as { text: string }).text, /更新后的正文：FIXTURE_GOAL_IMAGE/)
  assert.doesNotMatch((retriedPrompts.at(-1)?.data as { text: string }).text, /第三次修改/)
  assert.equal(workflow.requireRun(finished.id).instructionSnapshot?.section, '## 本次指令（强调与补充）\n- /review：检查 登录页 风险')
})

test('Follow-up messages expand by shared rules and save a snapshot; queued messages keep the definition from submission time', { timeout: 30000 }, async t => {
  const h = await harness()
  const store = new Store(':memory:')
  const workflow = new Workflow(store, () => defaultPreferences, () => '')
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const project = store.saveConfig('projects', { name: 'Follow-up project', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const template = store.saveConfig('templates', { name: 'Wait for supplement', description: '', stages: [stage('Waiting', { prompt: 'REQUEST_INPUT', advance: 'manual' })] })
  const instruction = store.saveInstruction({
    ...presetFixInstruction, name: 'review', description: '', body: '检查 {{input}} 风险',
    scope: 'global', builtin: undefined, enabled: true,
  })
  const run = await workflow.dispatch({ requestId: randomUUID(), projectId: project.id, engineId: engine.id, templateId: template.id, brief: '', goal: '原始目标' })
  for (let i = 0; i < 400 && workflow.requireRun(run.id).status !== 'waiting_approval'; i++) await delay(25)
  const waiting = workflow.requireRun(run.id)
  assert.equal(waiting.status, 'waiting_approval')
  await workflow.followup(run.id, '/review 补充指令 排队', undefined, 'next')
  const queued = workflow.requireRun(run.id).queuedFollowups?.[0]
  assert.ok(queued?.instructionSnapshot)
  assert.equal(queued.instructionSnapshot.section, '## 本次指令（强调与补充）\n- /review：检查 补充指令 排队 风险')
  assert.match(queued.instructionSnapshot.injected, /\/review 补充指令 排队$/)
  store.saveInstruction({ ...instruction, body: '修改后的正文：{{input}}' }, instruction.id)
  const approval = waiting.pending.find(item => item.type === 'approval')!
  await workflow.answer(run.id, approval.id, { choice: approval.choices![0]!.id })
  for (let i = 0; i < 400; i++) {
    const current = workflow.requireRun(run.id)
    if (current.pending.some(item => item.type === 'question') || current.status !== 'running') break
    await delay(25)
  }
  const question = workflow.requireRun(run.id).pending.find(item => item.type === 'question')!
  const option = question.questions![0]!.choices[0]!.id
  await workflow.answer(run.id, question.id, { answers: { scope: [option] } })
  for (let i = 0; i < 400; i++) {
    const current = workflow.requireRun(run.id)
    if (current.attempts[0]?.[0]?.output?.includes('已补充') || terminal(current.status)) break
    await delay(25)
  }
  const finished = workflow.requireRun(run.id)
  assert.match(finished.attempts[0]?.[0]?.output ?? '', /已补充/)
  const followupInput = store.history(run.id, 0).filter(event => event.kind === 'input' && event.name === '补充消息').at(-1)
  assert.ok(followupInput)
  const snapshot = (followupInput.data as { instructionSnapshot?: { section: string; injected: string } }).instructionSnapshot
  assert.equal(snapshot?.section, '## 本次指令（强调与补充）\n- /review：检查 补充指令 排队 风险')
  assert.match(snapshot?.injected ?? '', /## 本次指令（强调与补充）\n- \/review：检查 补充指令 排队 风险\n\n\/review 补充指令 排队/)
  assert.doesNotMatch(JSON.stringify(followupInput.data), /修改后的正文/)
})

function terminal(status: string) {
  return ['succeeded', 'failed', 'stopped', 'interrupted', 'waiting_stage'].includes(status)
}
