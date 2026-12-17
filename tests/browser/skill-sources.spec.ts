import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Project } from '../../shared/contracts.ts'
import { browserHarness } from '../support.ts'

async function writeSkill(root: string, directory: string, name: string, content: string) {
  const folder = join(root, directory, name)
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'SKILL.md'), content, 'utf8')
}

test('技能分组、目录管理与冲突提示', { timeout: 60_000 }, async t => {
  const { h, app, browser } = await browserHarness(t)
  const manualRoot = join(h.dir, 'manual-skill-sources')
  const systemRoot = join(h.dir, 'system-skill-sources')
  const longDescription = '很长的手动技能说明'.repeat(40)
  await writeSkill(manualRoot, '.', 'manual-check', `---\nname: manual-check\ntitle: 手动检查\ndescription: ${longDescription}\n---\nSECRET_MANUAL_BODY`)
  await writeSkill(manualRoot, '.', 'shared-name', '---\nname: shared-name\ntitle: 手动技能标题\ndescription: 与项目指令同名的技能\n---\n')
  await writeSkill(systemRoot, '.', 'system-check', '---\nname: system-check\ndescription: 系统技能说明\n---\n')
  const project = await app.api<Project>('/config/projects', 'POST', { name: '手动目录页面项目', directory: h.project })
  await app.api('/skills/sources', 'POST', { path: systemRoot })
  await app.api('/config/instructions', 'POST', {
    name: 'shared-name', description: '', body: '项目自定义正文',
    scope: 'project', projectId: project.id, enabled: true,
  })

  const page = await browser.newPage({ locale: 'zh-CN' })
  page.setDefaultTimeout(8000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.baseUrl + '/#/commands')
  await page.getByRole('heading', { name: '指令与技能' }).waitFor()
  await page.getByRole('tab', { name: 'MCP（待开发）' }).click()
  await page.getByText('MCP 功能待开发').waitFor()
  await page.getByRole('tab', { name: '技能', exact: true }).click()

  const skillsPanel = page.locator('.skill-groups-section')
  const conflictsPanel = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: '同名冲突' }) })
  assert.equal(await page.getByRole('heading', { name: '技能分组' }).count(), 0)

  await skillsPanel.getByRole('button', { name: '管理目录' }).click()
  const manager = page.getByRole('dialog', { name: '扫描目录' })
  await manager.waitFor()
  const systemGroup = manager.locator('.source-group').filter({ hasText: systemRoot })
  await systemGroup.getByText('system-check', { exact: true }).waitFor()
  assert.equal(await manager.getByText(join(h.project, '.claude', 'skills')).count(), 0)
  assert.equal(await manager.getByText('目录不存在').count(), 0)

  await manager.getByRole('button', { name: '登记目录' }).click()
  const addDialog = page.getByRole('dialog', { name: '登记扫描目录' })
  await addDialog.waitFor()
  await addDialog.getByRole('button', { name: '选择目录' }).waitFor()
  await addDialog.getByLabel('目录路径').fill(manualRoot)
  await addDialog.getByLabel('关联项目').selectOption(project.id)
  await addDialog.getByRole('button', { name: '登记目录' }).click()
  await addDialog.waitFor({ state: 'detached' })

  const sourceRow = manager.locator('.settings-row').filter({ hasText: manualRoot })
  const projectGroup = manager.locator('.source-group').filter({ has: page.locator('.source-group-title', { hasText: project.name }) })
  await projectGroup.waitFor()
  const groupHeader = projectGroup.locator('.source-group-header')
  await groupHeader.getByText(project.name, { exact: true }).waitFor()
  assert.match(await groupHeader.innerText(), /1 个目录 · 2 个技能/)
  assert.match(await groupHeader.innerText(), /正常 1/)
  assert.doesNotMatch(await groupHeader.innerText(), /目录不存在/)
  await sourceRow.waitFor()
  await sourceRow.getByText('手动', { exact: true }).waitFor()
  await sourceRow.getByText('正常', { exact: true }).waitFor()
  await sourceRow.getByText('manual-check', { exact: true }).waitFor()
  await sourceRow.getByText('shared-name', { exact: true }).waitFor()
  await sourceRow.getByText(/2 个技能/).waitFor()
  await sourceRow.getByText(/最近扫描/).waitFor()
  await manager.getByRole('button', { name: '关闭' }).click()
  await manager.waitFor({ state: 'detached' })

  const systemSkillGroup = skillsPanel.locator('.skill-group').filter({ has: page.locator('.skill-group-header', { hasText: '系统' }) })
  const projectSkillGroup = skillsPanel.locator('.skill-group').filter({ has: page.locator('.skill-group-header', { hasText: project.name }) })
  await systemSkillGroup.getByText('system-check', { exact: true }).waitFor()
  await projectSkillGroup.locator('.skill-group-header .project-icon').waitFor()
  await projectSkillGroup.locator('.skill-group-header').getByText(project.name, { exact: true }).waitFor()
  const manualSkillRow = projectSkillGroup.locator('.settings-row').filter({ hasText: 'manual-check' })
  const sharedSkillRow = projectSkillGroup.locator('.settings-row').filter({ hasText: 'shared-name' })
  await manualSkillRow.waitFor()
  await sharedSkillRow.waitFor()
  await manualSkillRow.getByText('manual-check', { exact: true }).waitFor()
  await manualSkillRow.getByText('手动', { exact: true }).waitFor()
  await manualSkillRow.getByText('说明将截断', { exact: true }).waitFor()
  assert.ok(!(await manualSkillRow.innerText()).includes('/manual-check'))
  assert.ok(!(await skillsPanel.innerText()).includes('SECRET_MANUAL_BODY'))

  assert.equal(await manualSkillRow.getByRole('button', { name: '预览' }).count(), 0)
  await manualSkillRow.click()
  const preview = page.getByRole('dialog', { name: '技能预览' })
  await preview.locator('.skill-preview-heading').getByText('manual-check', { exact: true }).waitFor()
  await preview.locator('.skill-preview-heading').getByText('手动检查', { exact: true }).waitFor()
  const previewStyle = await preview.locator('.skill-preview').evaluate(element => {
    const parent = element.parentElement
    const style = getComputedStyle(element)
    const parentStyle = parent ? getComputedStyle(parent) : undefined
    return { display: style.display, gap: style.gap, parentClass: parent?.className ?? '', paddingTop: parentStyle ? Number.parseFloat(parentStyle.paddingTop) : 0 }
  })
  assert.equal(previewStyle.display, 'flex')
  assert.equal(previewStyle.gap, '14px')
  assert.equal(previewStyle.parentClass, 'dialog-body')
  assert.ok(previewStyle.paddingTop > 0)
  await preview.locator('.skill-preview-path').getByText(join(manualRoot, 'manual-check', 'SKILL.md')).waitFor()
  await preview.locator('.skill-preview-content').getByText(/SECRET_MANUAL_BODY/).waitFor()
  await preview.getByText(/说明最多保留 240 字符/).waitFor()
  await preview.getByRole('button', { name: '关闭' }).click()
  await preview.waitFor({ state: 'detached' })

  const conflictRow = conflictsPanel.locator('.conflict-row').filter({ hasText: '/shared-name' })
  await conflictRow.waitFor()
  await conflictRow.getByText('生效').waitFor()
  const conflictText = await conflictRow.innerText()
  assert.ok(conflictText.includes('shared-name（手动目录页面项目 · 项目指令）'), conflictText)
  await conflictRow.getByText('被覆盖').waitFor()
  await conflictRow.getByText(/手动技能标题/).waitFor()
  await conflictsPanel.getByText(project.name, { exact: true }).waitFor()

  await skillsPanel.getByRole('button', { name: '管理目录' }).click()
  await manager.locator('.settings-row').filter({ hasText: manualRoot }).getByRole('button', { name: '停用' }).click()
  await manager.locator('.settings-row').filter({ hasText: manualRoot }).getByText('已停用', { exact: true }).waitFor()
  await manager.getByRole('button', { name: '关闭' }).click()
  await manager.waitFor({ state: 'detached' })
  await manualSkillRow.waitFor({ state: 'detached' })
  await sharedSkillRow.waitFor({ state: 'detached' })
  await conflictsPanel.getByText('无冲突', { exact: true }).waitFor()
  const conflictFold = conflictsPanel.locator('details.commands-fold')
  assert.equal(await conflictFold.getAttribute('open'), null)
  await conflictFold.locator('summary').click()
  await conflictsPanel.getByText('当前没有同名冲突。').waitFor()

  await skillsPanel.getByRole('button', { name: '管理目录' }).click()
  await manager.locator('.settings-row').filter({ hasText: manualRoot }).getByRole('button', { name: '启用' }).click()
  await manager.locator('.settings-row').filter({ hasText: manualRoot }).getByText('正常', { exact: true }).waitFor()
  await manager.getByRole('button', { name: '关闭' }).click()
  await manager.waitFor({ state: 'detached' })
  await manualSkillRow.waitFor()
  await conflictRow.waitFor()

  await skillsPanel.getByRole('button', { name: '管理目录' }).click()
  const managerSourceRow = manager.locator('.settings-row').filter({ hasText: manualRoot })
  page.once('dialog', confirm => confirm.accept())
  await managerSourceRow.getByRole('button', { name: '移除' }).click()
  await managerSourceRow.waitFor({ state: 'detached' })
  await manager.getByRole('button', { name: '关闭' }).click()
  await manager.waitFor({ state: 'detached' })
  await manualSkillRow.waitFor({ state: 'detached' })
  await sharedSkillRow.waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
})
