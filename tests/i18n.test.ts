import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { HttpError, validationDetails } from '../server/errors.ts'
import { responseError, serverMessage } from '../src/i18n/server-errors.ts'
import { browserLanguage } from '../src/i18n/index.ts'
import { languages } from '../shared/preferences.ts'
import { httpErrors } from '../shared/http-errors.ts'
import { i18n, tr, languageLoaders } from '../src/i18n/index.ts'
import { factNoteText, instructionDisplayDescription, resourceIssueText } from '../src/i18n/labels.ts'
import { resourceIssues } from '../shared/facts.ts'
import { errorKeys } from '../src/i18n/error-keys.ts'
import { presetAssessInstruction, presetFixInstruction, presetReadyInstruction } from '../shared/instructions.ts'

test('注册语言的模块、语义键和插值变量与中文一致', async () => {
  const base = await languageLoaders['zh-CN']()
  const variables = (value: string) => (value.match(/{{\w+}}/g) ?? []).sort()
  assert.deepEqual(Object.keys(languageLoaders).sort(), [...languages].sort())
  for (const [lang, load] of Object.entries(languageLoaders)) {
    const modules = await load()
    assert.deepEqual(Object.keys(modules).sort(), Object.keys(base).sort())
    for (const [module, entries] of Object.entries(modules)) {
      const original: Record<string, string> = base[module as keyof typeof base]
      assert.deepEqual(Object.keys(entries).sort(), Object.keys(original).sort())
      for (const [key, value] of Object.entries<string>(entries)) {
        const id = lang + '/' + module + '.' + key
        assert.match(key, /^[a-z][a-zA-Z0-9]+$/, id)
        assert.ok(value.trim(), id)
        assert.deepEqual(variables(value), variables(original[key]), id)
      }
    }
  }
  assert.deepEqual(Object.keys(errorKeys).sort(), Object.keys(httpErrors).sort())
})

test('切换语言只替换界面文案，保留变量中的原文', async () => {
  const name = '项目 <A> & {{name}}'
  assert.equal(tr('common.edit', { name }), '编辑' + name)
  await i18n.changeLanguage('en')
  try {
    assert.equal(tr('common.edit', { name }), 'Edit ' + name)
    assert.equal(tr('tasks.create'), 'New task')
  } finally {
    await i18n.changeLanguage('zh-CN')
  }
})

test('内置指令说明按界面语言显示，已编辑说明保持原文', async () => {
  assert.equal(instructionDisplayDescription(presetFixInstruction), '定位问题根因并做最小修复，复测原场景和相关回归。')
  assert.equal(instructionDisplayDescription(presetAssessInstruction), '从可行性、成本、必要性和收益四个角度评估参数内容，给出依据、风险和建议。')
  assert.equal(instructionDisplayDescription(presetReadyInstruction), '检查分支同步和工作区是否干净，作为编辑或修改前的前置门槛。未通过时停止改动。')
  await i18n.changeLanguage('en')
  try {
    assert.equal(instructionDisplayDescription(presetFixInstruction), 'Identify the root cause, make a minimal fix and retest the original scenario and related behavior.')
    assert.equal(instructionDisplayDescription(presetAssessInstruction), 'Evaluate the parameter content across feasibility, cost, necessity and benefit, with evidence, risks and recommendations.')
    assert.equal(instructionDisplayDescription(presetReadyInstruction), 'Check branch sync and a clean working tree before edits or modifications. Stop changing files if either check fails.')
    assert.equal(instructionDisplayDescription({ ...presetFixInstruction, description: '自定义修复' }), '自定义修复')
  } finally {
    await i18n.changeLanguage('zh-CN')
  }
})

test('按浏览器偏好顺序匹配区域语言，不支持时回退到简体中文', () => {
  assert.equal(browserLanguage(['fr', 'en-GB', 'zh-CN']), 'en')
  assert.equal(browserLanguage(['zh-Hant-TW', 'en']), 'zh-CN')
  assert.equal(browserLanguage(['de']), 'zh-CN')
  assert.equal(browserLanguage([]), 'zh-CN')
})

test('各语言帮助保留相同的章节、步骤、表格、链接与示例结构', () => {
  const structure = (language: string) => {
    const source = readFileSync(new URL('../src/i18n/' + language + '/HelpContent.tsx', import.meta.url), 'utf8')
    return source.match(/<(?:section|h[23]|li|p|tr|td|th|code|kbd|a|DisclosureSummary)\b[^>]*>/g)
  }
  const original = structure('zh-CN')
  assert.ok(original && original.length > 500)
  for (const language of languages) assert.deepEqual(structure(language), original)
})

test('接口错误保留协议原文，支持具名变量、多条校验和嵌套诊断', async () => {
  const path = 'D:/项目/{{name}}/$&'
  const failure = HttpError.coded(400, 'directory_access', { path })
  assert.equal(failure.message, '无法浏览该目录 · ' + path)
  const issue = validationDetails({ code: 'custom', message: '请输入任务目标', path: ['goal'] })
  const payload = { code: failure.errorCode, error: failure.message, params: failure.params }
  assert.equal(responseError(payload), failure.message)
  await i18n.changeLanguage('en')
  try {
    assert.equal(responseError(payload), 'Cannot browse directory · ' + path)
    assert.equal(responseError({ issues: [issue, payload] }), 'Enter a task goal. · Cannot browse directory · ' + path)
    assert.equal(serverMessage('阶段「接口」缺少执行器，请编辑任务重新选择。'), 'Stage “接口” lacks an executor. Edit the task to select one.')
    assert.equal(serverMessage('项目会话检查失败 · Agent 连接已经关闭'), 'Project session check failed · Agent connection closed.')
    assert.equal(serverMessage('来自 CLI 的未知诊断'), '来自 CLI 的未知诊断')
    assert.match(serverMessage(httpErrors.report_placeholder), /{{plans}}/)
    assert.match(serverMessage('请保留 {{title}}'), /{{title}}/)
  } finally {
    await i18n.changeLanguage('zh-CN')
  }
})


test('资料问题和来源状态使用结构化代码并完整切换中英文', async () => {
  const base = { projectId: 'p', category: '需求', kind: 'text' as const, prompt: '', fetch: false, accountId: '' }
  const resources = [
    { ...base, id: 'a', name: '退款规范', value: '相同正文' },
    { ...base, id: 'b', name: '退款规范副本', value: '相同正文' },
    { ...base, id: 'c', name: '退款期限', value: '7 天', factStatus: 'confirmed' as const, factKey: 'refund.deadline' },
    { ...base, id: 'd', name: '退款期限', value: '14 天', factStatus: 'confirmed' as const, factKey: 'refund.deadline' },
  ]
  const issues = resourceIssues(resources)
  const missing = issues.find(issue => issue.code === 'missing_classification')!
  const duplicate = issues.find(issue => issue.code === 'duplicate_content')!
  const conflict = issues.find(issue => issue.code === 'fact_conflict')!
  assert.equal(missing.severity, 'suggestion')
  assert.equal(duplicate.severity, 'actionable')
  assert.equal(duplicate.params?.name, '退款规范')
  assert.match(resourceIssueText(duplicate), /内容或地址相同/)
  assert.match(resourceIssueText(conflict), /需求事实存在冲突/)
  assert.match(factNoteText({ ...resources[2], factStatus: 'pending' }, new Set()), /待确认/)
  assert.match(factNoteText({ ...resources[2], factStatus: 'invalid' }, new Set()), /仅供历史查阅/)
  await i18n.changeLanguage('en')
  try {
    assert.match(resourceIssueText(duplicate), /Same content or address/)
    assert.match(resourceIssueText(missing), /classification/)
    assert.match(resourceIssueText(conflict), /Requirement facts conflict/)
    assert.match(factNoteText({ ...resources[2], factStatus: 'pending' }, new Set()), /not a confirmed requirement/)
    assert.match(factNoteText({ ...resources[2], factStatus: 'superseded' }, new Set()), /reference only/)
    assert.doesNotMatch(resourceIssueText(duplicate) + resourceIssueText(missing) + resourceIssueText(conflict), /内容或地址相同|未设置模块|需求事实存在冲突/)
  } finally {
    await i18n.changeLanguage('zh-CN')
  }
})
