import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Catalog, Engine, Project, Skill } from '../shared/contracts.ts'
import { effectiveInstructions, instructionConflicts, resolveInstruction, snapshotInstructions, withoutSkillMarkers } from '../shared/instructions.ts'
import { parseSkillMarkdown, skillDescriptionMaxLength, skillPathUnavailableNote, skillPromptDescription } from '../shared/skills.ts'
import type { ManualSkillSource, SkillSourceStatus } from '../shared/skills.ts'
import { defaultPreferences } from '../shared/preferences.ts'
import { Store } from '../server/storage/index.ts'
import { openWithDefaultApp, SkillCatalog } from '../server/skills.ts'
import { instructionSnapshot, skillPathReadable } from '../server/run/instructions.ts'
import { Workflow } from '../server/run/workflow.ts'
import { harness, serve } from './support.ts'

const skillFile = '---\nname: review-changes\ntitle: 审查改动\ndescription: 检查本次改动的风险和回归\n---\n# 技能正文\nSECRET_SKILL_BODY\n'

async function writeSkill(root: string, directory: string, name: string, content: string) {
  const folder = join(root, directory, name)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'SKILL.md'), content, 'utf8')
}

function apiEngine(): Engine {
  return { id: 'api:test', name: 'API', provider: 'cursor', executable: '', model: '', mode: 'agent' }
}

test('解析 SKILL.md frontmatter，保留名称、说明和标题且不读取正文', () => {
  const parsed = parseSkillMarkdown(`---\nname: Review_Changes\ntitle: 代码审查\ndescription: >\n  检查本次改动\n  的风险与回归\n---\n## 正文\n不要注入这段正文`, 'folder')
  assert.deepEqual(parsed, { name: 'review-changes', title: '代码审查', description: '检查本次改动 的风险与回归' })
  assert.ok(!JSON.stringify(parsed).includes('不要注入'))
  assert.equal(parsed && parseSkillMarkdown(skillFile, 'folder')?.name, 'review-changes')
  assert.equal(parseSkillMarkdown(skillFile, 'folder')?.description, '检查本次改动的风险和回归')
  assert.equal(parseSkillMarkdown('# 标题\nSECRET_BODY', 'My Skill')?.description, '')
  assert.equal(parseSkillMarkdown('# 标题\nSECRET_BODY', 'My Skill')?.name, 'my-skill')
  assert.equal(parseSkillMarkdown('---\nname: "Bad Name"\n---\n', 'folder')?.name, 'bad-name')
  const long = '说明'.repeat(600)
  const cut = skillPromptDescription(long)
  assert.equal(cut.truncated, true)
  assert.equal(cut.text.length, skillDescriptionMaxLength)
  assert.ok(cut.text.endsWith('…'))
})

test('技能与自定义指令按项目、全局、项目技能、用户技能、内置优先级解析', () => {
  const custom = (id: string, scope: 'global' | 'project', label: string, projectId?: string) => ({
    id, name: 'review', description: '', body: `${label}正文`, scope, projectId, enabled: true,
  })
  const skill = (id: string, level: 'project' | 'user', title: string, projectId?: string): Skill => ({
    id, kind: 'skill', name: 'review', title, description: `${title}说明`, path: `/skills/${id}/SKILL.md`, directory: `/skills/${id}`,
    root: '/skills', level, projectId, enabled: true,
  })
  const builtin = { id: 'builtin', name: 'review', description: '', body: '内置正文', scope: 'global' as const, enabled: true, builtin: true }
  const projectSkill = skill('project-skill', 'project', '项目技能', 'p1')
  const userSkill = skill('user-skill', 'user', '用户技能')
  const globalCustom = custom('global', 'global', '全局')
  const projectCustom = custom('project', 'project', '项目', 'p1')

  assert.equal(resolveInstruction('review', [builtin, userSkill, projectSkill, globalCustom, projectCustom], 'p1')?.id, 'project')
  assert.equal(resolveInstruction('review', [builtin, userSkill, projectSkill, globalCustom], 'p1')?.id, 'global')
  assert.equal(resolveInstruction('review', [builtin, userSkill, projectSkill], 'p1')?.id, 'project-skill')
  assert.equal(resolveInstruction('review', [builtin, userSkill, projectSkill], 'p2')?.id, 'user-skill')
  assert.equal(resolveInstruction('review', [builtin, userSkill], 'p1')?.id, 'user-skill')
  assert.equal(resolveInstruction('review', [builtin], 'p1')?.id, 'builtin')
  assert.deepEqual(effectiveInstructions([userSkill, projectSkill, projectCustom, globalCustom, builtin], 'p1').map(item => item.id), ['project'])
  assert.deepEqual(effectiveInstructions([builtin, userSkill, projectSkill], 'p1').map(item => item.id), ['project-skill'])

  const manualProject: Skill = { ...userSkill, id: 'manual-project', level: 'manual', projectId: 'p1', title: '手动项目技能' }
  const manualGlobal: Skill = { ...userSkill, id: 'manual-global', level: 'manual', title: '手动全局技能' }
  assert.equal(resolveInstruction('review', [manualGlobal, manualProject], 'p1')?.id, 'manual-project')
  assert.equal(resolveInstruction('review', [manualGlobal, manualProject], 'p2')?.id, 'manual-global')
  assert.equal(resolveInstruction('review', [manualGlobal, manualProject], undefined)?.id, 'manual-global')
})

test('同名冲突按全局和项目列出生效项与被覆盖项，停用项不参与', () => {
  const skill = (id: string, level: Skill['level'], title: string, projectId?: string, enabled = true): Skill => ({
    id, kind: 'skill', name: 'review', title, description: `${title}说明`, path: `/skills/${id}/SKILL.md`,
    directory: `/skills/${id}`, root: '/skills', level, projectId, enabled,
  })
  const builtin = { id: 'builtin', name: 'review', description: '', body: '内置正文', scope: 'global' as const, enabled: true, builtin: true }
  const globalCustom = { id: 'global', name: 'review', description: '', body: '全局正文', scope: 'global' as const, enabled: true }
  const projectCustom = { id: 'project', name: 'review', description: '', body: '项目正文', scope: 'project' as const, projectId: 'p1', enabled: true }
  const disabledGlobal = { id: 'disabled', name: 'review', description: '', body: '停用正文', scope: 'global' as const, enabled: false }
  const projectSkill = skill('project-skill', 'project', '项目技能', 'p1')
  const manualProject = skill('manual-project', 'manual', '手动项目技能', 'p1')
  const manualGlobal = skill('manual-global', 'manual', '手动全局技能')
  const userSkill = skill('user-skill', 'user', '用户技能')
  const other = { id: 'other', name: 'other', description: '', body: '其他正文', scope: 'global' as const, enabled: true }
  const items = [builtin, disabledGlobal, globalCustom, userSkill, manualGlobal, projectSkill, manualProject, projectCustom, other]

  const global = instructionConflicts(items, undefined)
  assert.deepEqual(global.map(conflict => conflict.name), ['review'])
  assert.equal(global[0]?.winner.id, 'global')
  assert.deepEqual(global[0]?.shadowed.map(item => item.id), ['builtin', 'user-skill', 'manual-global'])
  assert.ok(!global[0]?.shadowed.some(item => item.id === 'disabled' || item.id === 'project' || item.id === 'project-skill'))

  const project = instructionConflicts(items, 'p1')
  assert.equal(project[0]?.winner.id, 'project')
  assert.deepEqual(project[0]?.shadowed.map(item => item.id), ['builtin', 'global', 'user-skill', 'manual-global', 'project-skill', 'manual-project'])
  assert.ok(!project[0]?.shadowed.some(item => item.id === 'disabled'))
  assert.equal(instructionConflicts(items, 'p2')[0]?.winner.id, 'global')
})

test('技能快照只注入名称、说明和源路径，截断与路径可读性标注清晰', () => {
  const skill: Skill = {
    id: 's1', kind: 'skill', name: 'review-changes', title: '审查改动', description: '检查改动风险',
    path: '/project/.claude/skills/review-changes/SKILL.md', directory: '/project/.claude/skills/review-changes',
    root: '/project/.claude/skills', level: 'project', projectId: 'p1', enabled: true,
  }
  const readable = snapshotInstructions('/review-changes 登录页\n继续', [{ ...skill, pathReadable: true }], 'p1')
  assert.equal(readable.instructions[0]?.source, 'skill')
  assert.equal(readable.instructions[0]?.scope, 'project')
  assert.equal(readable.instructions[0]?.body, '检查改动风险')
  assert.match(readable.section, /无关或缺少必要资源时直接跳过/)
  assert.ok(readable.section.startsWith('## 可选技能\n'))
  assert.ok(readable.section.endsWith(`- 技能 review-changes：检查改动风险\n  源路径：${skill.path}`))
  assert.doesNotMatch(readable.section, /本次指令/)
  assert.ok(readable.injected.endsWith('\n\n## 用户消息\n登录页\n继续'))
  assert.ok(!readable.injected.includes('SECRET_SKILL_BODY'))
  const unreadable = snapshotInstructions('/review-changes', [{ ...skill, pathReadable: false }], 'p1')
  assert.ok(unreadable.section.includes(`  ※ ${skillPathUnavailableNote}`))
  const unknown = snapshotInstructions('/review-changes', [{ ...skill, pathReadable: true }], 'p2')
  assert.equal(unknown.instructions.length, 0)
  assert.match(unknown.remainingText, /\/review-changes/)

  const longDescription = '很长的说明内容'.repeat(200)
  const cut = snapshotInstructions('/review-changes', [{ ...skill, description: longDescription, pathReadable: true }], 'p1')
  assert.equal(cut.instructions[0]?.truncated, true)
  assert.ok(cut.instructions[0]?.body.endsWith('…'))
  assert.ok(cut.section.length < longDescription.length + 200)
  const withLong = snapshotInstructions('/review-changes', [{ ...skill, description: longDescription, pathReadable: true }], 'p1')
  assert.ok(withLong.instructions[0]?.truncated)
})

test('混合输入按用途分组，技能标记不会进入指令参数或任务正文', () => {
  const text = '/review /inspect 页面 https://example.com/a\n/unknown 保留'
  const snapshot = snapshotInstructions(text, [
    { name: 'review', enabled: true, body: '核对 {{input}}' },
    { name: 'inspect', enabled: true, kind: 'skill', path: '/tools/inspect/SKILL.md', description: '检查页面' },
  ])
  assert.equal(snapshot.original, text)
  assert.equal(snapshot.instructions[0]?.args, '')
  assert.ok(snapshot.section.startsWith('## 本次指令（强调与补充）\n- /review：核对\n\n## 可选技能\n'))
  assert.ok(snapshot.section.includes('技能 inspect：检查页面'))
  assert.ok(snapshot.injected.endsWith('## 用户消息\n/review 页面 https://example.com/a\n/unknown 保留'))
  assert.doesNotMatch(snapshot.injected, /\/inspect /)
  const split = text.indexOf('/inspect')
  assert.equal(withoutSkillMarkers(text.slice(split), snapshot.skillMarkers, split), '页面 https://example.com/a\n/unknown 保留')
  assert.equal(withoutSkillMarkers(text, undefined), text)
})

test('技能路径可读性根据执行器和项目文件权限判断', () => {
  const project: Project = { id: 'p1', name: '项目', directory: '/project', description: '', testCommand: null }
  const projectSkill: Skill = {
    id: 's1', kind: 'skill', name: 'project-skill', title: '项目技能', description: '说明',
    path: '/project/.claude/skills/project-skill/SKILL.md', directory: '/project/.claude/skills/project-skill',
    root: '/project/.claude/skills', level: 'project', projectId: 'p1', enabled: true,
  }
  const userSkill: Skill = {
    id: 's2', kind: 'skill', name: 'user-skill', title: '用户技能', description: '说明',
    path: '/home/.claude/skills/user-skill/SKILL.md', directory: '/home/.claude/skills/user-skill',
    root: '/home/.claude/skills', level: 'user', enabled: true,
  }
  const local = { kind: 'local' } as unknown as Engine
  const api = { ...apiEngine(), kind: 'api' as const }
  assert.equal(skillPathReadable(project, { engine: local }, projectSkill, false), true)
  assert.equal(skillPathReadable(project, { engine: local }, userSkill, false), true)
  assert.equal(skillPathReadable(project, { engine: api }, projectSkill, true), true)
  assert.equal(skillPathReadable(project, { engine: api }, userSkill, true), false)
  assert.equal(skillPathReadable(project, { engine: api }, projectSkill, false), false)

  const store = new Store(':memory:')
  try {
    const snapshot = instructionSnapshot(store, { ...project, directory: '/project' }, '/project-skill\n/user-skill', [projectSkill, userSkill],
      [{ name: '任务执行', engine: api } as never], true)
    assert.ok(snapshot.section.includes('技能 project-skill'))
    assert.equal(snapshot.instructions[0]?.pathReadable, true)
    assert.equal(snapshot.instructions[1]?.pathReadable, false)
    assert.ok(snapshot.section.includes(`技能 user-skill：说明\n  源路径：${userSkill.path}\n  ※ ${skillPathUnavailableNote}`))
  } finally { store.close() }
})

test('扫描项目和用户技能，异常目录不影响其他来源并支持停用与缓存刷新', async t => {
  const h = await harness()
  t.after(() => h.cleanup())
  const home = join(h.dir, 'user-home')
  await writeSkill(h.project, '.claude/skills', 'project-review', '---\nname: project-review\ndescription: 项目审查说明\n---\nSECRET_SKILL_BODY')
  await writeSkill(h.project, '.cursor/skills', 'project-extra', '---\nname: project-extra\ndescription: 项目补充技能\n---\nSECRET_BODY')
  await writeSkill(home, '.agents/skills', 'global-review', '---\nname: global-review\ntitle: 全局技能\ndescription: 用户级技能说明\n---\nSECRET_GLOBAL_BODY')
  await mkdir(join(h.project, '.codex'), { recursive: true })
  await writeFile(join(h.project, '.codex', 'skills'), 'not a directory', 'utf8')

  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: '技能项目', directory: h.project, description: '', testCommand: null })
  const scanner = new SkillCatalog({ home })
  const initial = await scanner.scan(store)
  assert.deepEqual(initial.skills.map(item => item.name).sort(), ['global-review', 'project-extra', 'project-review'])
  const review = initial.skills.find(item => item.name === 'project-review')!
  const global = initial.skills.find(item => item.name === 'global-review')!
  assert.equal(review.level, 'project')
  assert.equal(review.projectId, project.id)
  assert.equal(global.level, 'user')
  assert.equal(global.projectId, undefined)
  assert.equal(review.path, join(h.project, '.claude/skills/project-review/SKILL.md'))
  assert.ok(!JSON.stringify(initial.skills).includes('SECRET_SKILL_BODY'))
  assert.ok(!JSON.stringify(initial.skills).includes('SECRET_BODY'))
  assert.ok(initial.sources.some(source => source.path === join(h.project, '.codex/skills') && source.status === 'error'))
  assert.ok(initial.sources.some(source => source.path === join(home, '.agents/skills') && source.status === 'ok' && source.count === 1))

  const forProject = await scanner.forProject(store, project)
  assert.deepEqual(forProject.map(item => item.name).sort(), ['global-review', 'project-extra', 'project-review'])

  store.setSkillEnabled(review.id, false)
  const disabled = await scanner.forProject(store, project)
  assert.equal(disabled.find(item => item.id === review.id)?.enabled, false)
  assert.equal(disabled.find(item => item.id === global.id)?.enabled, true)
  store.setSkillEnabled(review.id, true)
  assert.equal((await scanner.forProject(store, project)).find(item => item.id === review.id)?.enabled, true)

  await writeFile(review.path, '---\nname: project-review\ndescription: 更新后的说明内容\n---\nSECRET_UPDATED', 'utf8')
  scanner.invalidate()
  assert.equal((await scanner.forProject(store, project)).find(item => item.id === review.id)?.description, '更新后的说明内容')
})

test('任务提示词注入技能章节、保存快照且不内联 SKILL.md 正文', { timeout: 30000 }, async t => {
  const h = await harness()
  const home = join(h.dir, 'user-home')
  await writeSkill(h.project, '.claude/skills', 'review-changes', skillFile)
  await writeSkill(home, '.claude/skills', 'user-check', '---\nname: user-check\ndescription: 用户级检查\n---\nUSER_SECRET_BODY')
  const store = new Store(':memory:')
  const scanner = new SkillCatalog({ home })
  const workflow = new Workflow(store, () => defaultPreferences, () => '', scanner)
  t.after(async () => { await workflow.close(); store.close(); await h.cleanup() })
  const project = store.saveConfig('projects', { name: '技能任务项目', directory: h.project, description: '', testCommand: null })
  const engine = store.saveConfig('engines', { name: 'Codex', provider: 'codex', executable: h.wrappers.codex, model: '', mode: 'agent' })
  const projectSkill = (await scanner.forProject(store, project)).find(item => item.name === 'review-changes')!
  const input = { requestId: randomUUID(), projectId: project.id, engineId: engine.id, brief: '', goal: '/review-changes 登录页\n/user-check 补充检查' }
  const preview = await workflow.previewNewTask(input, 0)
  assert.match(preview.text, /## 可选技能\n.+\n- 技能 review-changes：检查本次改动的风险和回归\n  源路径：/)
  assert.match(preview.text, /- 技能 user-check：用户级检查\n  源路径：/)
  assert.ok(preview.text.indexOf('## 可选技能') < preview.text.indexOf('## 任务目标'))
  assert.match(preview.text, /## 任务目标\n登录页\n补充检查/)
  assert.ok(!preview.text.includes('SECRET_SKILL_BODY'))
  assert.ok(!preview.text.includes('USER_SECRET_BODY'))

  const run = await workflow.dispatch(input)
  await workflow.waitForCleanup()
  const finished = workflow.requireRun(run.id)
  assert.equal(finished.status, 'succeeded', finished.error)
  const prompt = store.history(finished.id, 0).find(event => event.kind === 'input')
  assert.equal((prompt?.data as { text: string }).text, preview.text)
  assert.equal(finished.instructionSnapshot?.instructions[0]?.source, 'skill')
  assert.equal(finished.instructionSnapshot?.instructions[1]?.source, 'skill')
  assert.equal(finished.instructionSnapshot?.instructions[0]?.pathReadable, true)
  assert.equal(finished.instructionSnapshot?.instructions[1]?.pathReadable, true)
  assert.ok(!finished.instructionSnapshot?.injected.includes('SECRET_SKILL_BODY'))

  store.setSkillEnabled(projectSkill.id, false)
  const next = await workflow.previewNewTask({ ...input, requestId: randomUUID(), goal: '/review-changes 再次检查' }, 0)
  assert.doesNotMatch(next.text, /技能 review-changes/)
  assert.doesNotMatch(next.text, /SECRET_SKILL_BODY/)

  const manualRoot = join(h.dir, 'manual-skills')
  await writeSkill(manualRoot, '.', 'manual-check', '---\nname: manual-check\ndescription: 手动目录检查\n---\nMANUAL_SECRET_BODY')
  const manualSource = store.saveManualSkillSource({ path: manualRoot })
  const manualPreview = await workflow.previewNewTask({ ...input, requestId: randomUUID(), goal: '/manual-check 检查' }, 0)
  assert.match(manualPreview.text, /技能 manual-check：手动目录检查\n  源路径：/)
  assert.ok(!manualPreview.text.includes('MANUAL_SECRET_BODY'))
  await writeSkill(manualRoot, 'nested', 'manual-added', '---\nname: manual-added\ndescription: 新登记技能\n---\n')
  const addedPreview = await workflow.previewNewTask({ ...input, requestId: randomUUID(), goal: '/manual-added 检查' }, 0)
  assert.match(addedPreview.text, /技能 manual-added：新登记技能/)
  store.deleteManualSkillSource(manualSource.id)
  const removedPreview = await workflow.previewNewTask({ ...input, requestId: randomUUID(), goal: '/manual-check 检查' }, 0)
  assert.doesNotMatch(removedPreview.text, /技能 manual-check/)
})

test('HTTP 提供技能查询、刷新、启停并汇总到 catalog', { timeout: 30000 }, async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  await writeSkill(h.project, '.claude/skills', 'project-skill', '---\nname: project-skill\ndescription: 项目技能说明\n---\nSECRET_PROJECT_BODY')
  await writeSkill(join(h.dir, 'skills-home'), '.agents/skills', 'user-skill', '---\nname: user-skill\ndescription: 用户技能说明\n---\nSECRET_USER_BODY')
  const project = await app.api<Project>('/config/projects', 'POST', { name: '技能接口项目', directory: h.project })
  const catalog = await app.api<Catalog>('/catalog')
  assert.deepEqual((catalog.skills ?? []).map(item => item.name).sort(), ['project-skill', 'user-skill'])
  assert.ok(catalog.skills?.find(item => item.name === 'project-skill')?.projectId === project.id)
  assert.ok(!JSON.stringify(catalog.skills).includes('SECRET_'))
  const scanned = await app.api<{ skills: Skill[]; sources: { status: string }[] }>(`/skills?projectId=${project.id}`)
  assert.equal(scanned.skills.length, 2)
  const skill = scanned.skills.find(item => item.name === 'project-skill')!
  const disabled = await app.api<Skill>(`/skills/${skill.id}`, 'PUT', { enabled: false })
  assert.equal(disabled.enabled, false)
  const updatedCatalog = await app.api<Catalog>('/catalog')
  assert.equal(updatedCatalog.skills?.find(item => item.id === skill.id)?.enabled, false)
  await app.api(`/skills/${skill.id}`, 'PUT', { enabled: true })
  assert.equal((await app.api<Catalog>('/catalog')).skills?.find(item => item.id === skill.id)?.enabled, true)

  await writeSkill(h.project, '.claude/skills', 'new-skill', '---\nname: new-skill\ndescription: 新技能\n---\n')
  const refreshed = await app.api<{ skills: Skill[] }>('/skills/refresh', 'POST')
  assert.ok(refreshed.skills.some(item => item.name === 'new-skill'))
  const skillContent = await app.api<{ content: string }>(`/skills/${skill.id}/content`)
  assert.match(skillContent.content, /^---\nname: project-skill/)
  assert.ok(skillContent.content.includes('SECRET_PROJECT_BODY'))
  await assert.rejects(app.api('/skills/missing/content'), /404/)
  await assert.rejects(app.api('/skills/missing/open', 'POST'), /404/)
  await assert.rejects(app.api('/skills/missing', 'PUT', { enabled: false }), /404/)
})

test('技能正文支持通过系统默认应用打开', async t => {
  const h = await harness()
  t.after(() => h.cleanup())
  const home = join(h.dir, 'user-home')
  await writeSkill(h.project, '.claude/skills', 'open-skill', '---\nname: open-skill\ndescription: 打开测试\n---\n')
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: '打开项目', directory: h.project, description: '', testCommand: null })
  const scanner = new SkillCatalog({ home })
  const skill = (await scanner.forProject(store, project))[0]!
  const launched: { program: string; args: string[] }[] = []
  const fakeSpawn = ((program: string, args: string[]) => {
    launched.push({ program, args })
    let spawnListener: (() => void) | undefined
    const child = {
      once(event: string, listener: (...values: never[]) => void) {
        if (event === 'spawn') spawnListener = listener as () => void
        queueMicrotask(() => spawnListener?.())
        return child
      },
      unref() {},
    }
    return child
  }) as unknown as typeof spawn
  await openWithDefaultApp('C:\\skills\\open-skill\\SKILL.md', 'win32', fakeSpawn)
  await openWithDefaultApp('/skills/open-skill/SKILL.md', 'darwin', fakeSpawn)
  await openWithDefaultApp('/skills/open-skill/SKILL.md', 'linux', fakeSpawn)
  assert.deepEqual(launched, [
    { program: 'explorer.exe', args: ['C:\\skills\\open-skill\\SKILL.md'] },
    { program: 'open', args: ['/skills/open-skill/SKILL.md'] },
    { program: 'xdg-open', args: ['/skills/open-skill/SKILL.md'] },
  ])
  const opened: string[] = []
  assert.equal((await scanner.open(store, skill.id, async path => { opened.push(path) }))?.id, skill.id)
  assert.deepEqual(opened, [skill.path])
  await assert.rejects(scanner.open(store, skill.id, async () => { throw new Error('没有可用应用') }), /无法使用系统默认应用打开/)
  assert.equal(await scanner.open(store, 'skill-missing', async () => {}), undefined)
})

test('HTTP 手动扫描目录登记、立即生效、停用、移除并支持关联项目和错误隔离', { timeout: 30000 }, async t => {
  const h = await harness()
  const app = await serve(h.dir)
  t.after(async () => { await app.stop(); await h.cleanup() })
  await mkdir(join(h.dir, 'other-project'))
  const project = await app.api<Project>('/config/projects', 'POST', { name: '手动目录项目', directory: h.project })
  const otherProject = await app.api<Project>('/config/projects', 'POST', { name: '其他项目', directory: join(h.dir, 'other-project') })
  await writeSkill(h.project, '.claude/skills', 'auto-skill', '---\nname: auto-skill\ndescription: 自动技能\n---\n')
  const manualRoot = join(h.dir, 'manual-skills')
  await writeSkill(manualRoot, '.', 'manual-skill', '---\nname: manual-skill\ndescription: 手动技能\n---\nMANUAL_SECRET')
  const projectManualRoot = join(h.dir, 'project-manual-skills')
  await writeSkill(projectManualRoot, '.', 'manual-project-skill', '---\nname: manual-project-skill\ndescription: 手动项目技能\n---\n')
  type SourceResponse = { source: ManualSkillSource; skills: Skill[]; sources: SkillSourceStatus[] }
  type RemoveResponse = { removed: boolean; skills: Skill[]; sources: SkillSourceStatus[] }

  await assert.rejects(app.api('/skills/sources', 'POST', { path: 'relative/skills' }), /400/)
  await assert.rejects(app.api('/skills/sources', 'POST', { path: manualRoot, projectId: 'missing-project' }), /400/)

  const global = await app.api<SourceResponse>('/skills/sources', 'POST', { path: manualRoot, projectId: null })
  assert.equal(global.source.enabled, true)
  assert.equal(global.source.projectId, undefined)
  assert.ok(global.skills.some(item => item.name === 'manual-skill' && item.level === 'manual' && item.sourceId === global.source.id))
  assert.ok(!JSON.stringify(global).includes('MANUAL_SECRET'))
  const globalSource = global.sources.find(source => source.id === global.source.id)!
  assert.equal(globalSource.kind, 'manual')
  assert.equal(globalSource.status, 'ok')
  assert.equal(globalSource.count, 1)
  await assert.rejects(app.api('/skills/sources', 'POST', { path: manualRoot }), /409/)

  await writeSkill(manualRoot, 'nested', 'manual-added', '---\nname: manual-added\ndescription: 新增手动技能\n---\n')
  const afterAdd = await app.api<{ skills: Skill[] }>('/skills')
  assert.ok(afterAdd.skills.some(item => item.name === 'manual-added' && item.level === 'manual'))

  const missingRoot = join(h.dir, 'missing-manual-skills')
  const missing = await app.api<SourceResponse>('/skills/sources', 'POST', { path: missingRoot })
  assert.equal(missing.sources.find(source => source.id === missing.source.id)?.status, 'missing')
  assert.ok(missing.skills.some(item => item.name === 'auto-skill'))

  const projectScoped = await app.api<SourceResponse>('/skills/sources', 'POST', { path: projectManualRoot, projectId: project.id })
  assert.equal(projectScoped.source.projectId, project.id)
  assert.equal(projectScoped.skills.find(item => item.name === 'manual-project-skill')?.projectId, project.id)
  const forProject = await app.api<{ skills: Skill[] }>(`/skills?projectId=${project.id}`)
  assert.ok(forProject.skills.some(item => item.name === 'manual-skill'))
  assert.ok(forProject.skills.some(item => item.name === 'manual-project-skill'))
  const forOther = await app.api<{ skills: Skill[] }>(`/skills?projectId=${otherProject.id}`)
  assert.ok(forOther.skills.some(item => item.name === 'manual-skill'))
  assert.ok(!forOther.skills.some(item => item.name === 'manual-project-skill'))

  const disabled = await app.api<SourceResponse>(`/skills/sources/${global.source.id}`, 'PUT', { enabled: false })
  assert.equal(disabled.source.enabled, false)
  assert.equal(disabled.sources.find(source => source.id === global.source.id)?.status, 'disabled')
  assert.ok(!disabled.skills.some(item => item.name === 'manual-skill'))
  const enabled = await app.api<SourceResponse>(`/skills/sources/${global.source.id}`, 'PUT', { enabled: true })
  assert.equal(enabled.sources.find(source => source.id === global.source.id)?.status, 'ok')
  assert.ok(enabled.skills.some(item => item.name === 'manual-skill'))

  const unlinked = await app.api<SourceResponse>(`/skills/sources/${projectScoped.source.id}`, 'PUT', { projectId: null })
  assert.equal(unlinked.source.projectId, undefined)
  assert.equal(unlinked.skills.find(item => item.name === 'manual-project-skill')?.projectId, undefined)
  await assert.rejects(app.api(`/skills/sources/${projectScoped.source.id}`, 'PUT', {}), /400/)
  await assert.rejects(app.api(`/skills/sources/${projectScoped.source.id}`, 'PUT', { projectId: 'missing-project' }), /400/)

  const removed = await app.api<RemoveResponse>(`/skills/sources/${global.source.id}`, 'DELETE')
  assert.equal(removed.removed, true)
  assert.ok(!removed.sources.some(source => source.id === global.source.id))
  assert.ok(!removed.skills.some(item => item.level === 'manual' && item.sourceId === global.source.id))
  await assert.rejects(app.api(`/skills/sources/${global.source.id}`, 'DELETE'), /404/)
})

test('同一名称的项目自定义指令优先于项目技能，停用技能不影响已有快照', () => {
  const definitions = [
    { id: 'skill', kind: 'skill' as const, name: 'check', title: '技能检查', description: '技能说明', path: '/p/check/SKILL.md', directory: '/p/check', root: '/p', level: 'project' as const, projectId: 'p1', enabled: true, pathReadable: true },
    { id: 'custom', name: 'check', description: '', body: '自定义正文', scope: 'project' as const, projectId: 'p1', enabled: true },
  ]
  const snapshot = snapshotInstructions('/check', definitions, 'p1')
  assert.equal(snapshot.instructions[0]?.source, 'custom')
  assert.equal(snapshot.instructions[0]?.body, '自定义正文')
  const saved = snapshot
  const later = snapshotInstructions('/check', definitions.map(item => ({ ...item, enabled: false })), 'p1')
  assert.equal(later.instructions.length, 0)
  assert.match(saved.section, /自定义正文/)
})

test('技能被停用后不参与解析和注入', async t => {
  const h = await harness()
  t.after(() => h.cleanup())
  const home = join(h.dir, 'user-home')
  await writeSkill(home, '.claude/skills', 'disabled-skill', '---\nname: disabled-skill\ndescription: 停用技能\n---\n')
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name: '停用项目', directory: h.project, description: '', testCommand: null })
  const scanner = new SkillCatalog({ home })
  const [skill] = await scanner.forProject(store, project)
  assert.ok(skill)
  store.setSkillEnabled(skill.id, false)
  const preview = snapshotInstructions('/disabled-skill', (await scanner.forProject(store, project)).map(item => ({ ...item, pathReadable: true })), project.id)
  assert.equal(preview.instructions.length, 0)
})
