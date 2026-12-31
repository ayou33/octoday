import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Attempt, Iteration, Project, Run } from '../shared/contracts.ts'
import { Store } from '../server/storage/index.ts'
import { taskQuality } from '../server/run/quality.ts'
import { knowledgeMaintenancePage } from '../server/knowledge-maintenance.ts'
import { listProjectExperiences, matchingExperiences, saveKnowledgeSuggestion, updateExperience } from '../server/project-experiences.ts'

// Chinese labels, keywords, and rules stay Chinese to exercise CJK trigger matching and task-type detection.
const scenarios = [
  { key: 'development', label: '开发', type: 'development', keyword: '开发功能', rule: '开发功能前先核对接口变更说明' },
  { key: 'bugfix', label: '缺陷修复', type: 'bugfix', keyword: '修复缺陷', rule: '修复缺陷前先补充可复现步骤' },
  { key: 'requirements', label: '需求', type: 'requirements', keyword: '整理需求', rule: '整理需求前先核对验收标准' },
  { key: 'testing', label: '测试', type: 'verification', keyword: '执行测试', rule: '执行测试前先确认环境与测试数据' },
  { key: 'docs', label: '文档', type: undefined, keyword: '更新文档', rule: '更新文档前先核对操作步骤截图' },
] as const

function makeStore(t: test.TestContext, name: string) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = store.saveConfig('projects', { name, directory: process.cwd(), description: 'Synthetic impact benchmark', testCommand: null })
  const iteration = store.saveIteration({ projectId: project.id, name: 'Current iteration', description: '' })
  const otherIteration = store.saveIteration({ projectId: project.id, name: 'Other iteration', description: '' })
  return { store, project, iteration, otherIteration }
}

function makeRun(id: string, project: Project, iteration: Iteration, scenario: typeof scenarios[number], options: {
  supplement?: string; createdAt: string; preparationMs: number; promptChars: number
  delivered?: { id: string; revision: number; text: string }[]; passed: boolean
}): Run {
  const attempt: Attempt = {
    number: 1, status: 'succeeded', startedAt: options.createdAt,
    preparation: { ms: options.preparationMs, promptChars: options.promptChars },
    materialAccess: [],
    promptContext: { submitted: { mode: 'fresh', items: [] } },
    ...(options.delivered ? { projectExperiences: options.delivered } : {}),
  }
  return {
    id, title: id, brief: '', goal: `${scenario.keyword}${scenario.label}场景任务`, templateName: '', project, iteration,
    ...(scenario.type ? { taskType: scenario.type } : {}),
    status: 'succeeded', started: true, stageIndex: 0, stages: [], resources: [], accounts: [], pending: [],
    attempts: [[attempt]], createdAt: options.createdAt, updatedAt: options.createdAt,
    reviewItems: [{ id: randomUUID(), text: scenario.label + '检查', review: { first: options.passed ? 'passed' : 'failed',
      status: options.passed ? 'passed' : 'failed', ...(options.passed ? {} : { cause: 'missing' as const }) } }],
  } as Run
}

test('K24 synthetic impact benchmark for five task types: repeated supplements before and after reuse, goal-only tasks, scope accuracy, maintenance benefit, preparation cost, and maintenance page performance', t => {
  const baseline = makeStore(t, 'Baseline project before reuse')
  const improved = makeStore(t, 'Improved project after reuse')
  const baselineCreatedAt = new Date(Date.now() + 5000).toISOString()
  const improvedCreatedAt = new Date(Date.now() + 6000).toISOString()
  const baselineRules: Record<string, string> = {}
  const improvedRules: Record<string, string> = {}
  const improvedIterationRules: Record<string, string> = {}
  for (const scenario of scenarios) {
    const saved = saveKnowledgeSuggestion(baseline.store, { projectId: baseline.project.id, scope: 'project',
      text: scenario.rule, trigger: scenario.keyword, knowledge: 'preference', sources: [] }).entry
    baselineRules[scenario.key] = saved.id
    const improvedRule = saveKnowledgeSuggestion(improved.store, { projectId: improved.project.id, scope: 'project',
      text: scenario.rule, trigger: scenario.keyword, knowledge: 'preference', sources: [] }).entry
    improvedRules[scenario.key] = improvedRule.id
    const iterationRule = saveKnowledgeSuggestion(improved.store, { projectId: improved.project.id,
      iterationId: improved.iteration.id, scope: 'iteration', text: `本迭代${scenario.rule}需额外记录复核结果`,
      trigger: scenario.keyword, knowledge: 'preference', sources: [] }).entry
    improvedIterationRules[scenario.key] = iterationRule.id
  }
  const baselineRulesById = new Map(listProjectExperiences(baseline.store, baseline.project.id).map(item => [item.id, item]))
  let baselineTasks = 0, baselineGoalOnly = 0
  let improvedTasks = 0, improvedGoalOnly = 0
  const improvedRuns: { run: Run; scenario: typeof scenarios[number]; inIteration: boolean }[] = []
  for (const scenario of scenarios) {
    for (let index = 0; index < 4; index++) {
      const baselineRun = makeRun('base-' + scenario.key + '-' + index, baseline.project, baseline.iteration, scenario, {
        supplement: scenario.rule, createdAt: baselineCreatedAt, preparationMs: 750, promptChars: 720, passed: false,
      })
      baseline.store.saveRun(baselineRun)
      baseline.store.append(baselineRun, 'turn', 'supplement', { text: scenario.rule })
      baselineTasks++
      const targetIteration = index < 2 ? improved.iteration : improved.otherIteration
      const inIteration = index < 2
      const projectRule = listProjectExperiences(improved.store, improved.project.id).find(item => item.id === improvedRules[scenario.key])!
      const iterationRule = listProjectExperiences(improved.store, improved.project.id).find(item => item.id === improvedIterationRules[scenario.key])!
      const delivered = [{ id: projectRule.id, revision: projectRule.revision, text: projectRule.text },
        ...(inIteration ? [{ id: iterationRule.id, revision: iterationRule.revision, text: iterationRule.text }] : [])]
      const run = makeRun('improved-' + scenario.key + '-' + index, improved.project, targetIteration, scenario, {
        createdAt: improvedCreatedAt, preparationMs: 300, promptChars: 240, delivered, passed: true,
      })
      improved.store.saveRun(run)
      improvedRuns.push({ run, scenario, inIteration })
      improvedTasks++
      improvedGoalOnly++
    }
  }
  const baselineReport = taskQuality(baseline.store, baseline.project.id)
  const improvedReport = taskQuality(improved.store, improved.project.id)
  assert.equal(baselineReport.reuse.repeatedSupplement.numerator, 20)
  assert.equal(baselineReport.reuse.repeatedSupplement.denominator, 20)
  assert.equal(baselineReport.reuse.repeatedSupplement.ratio, 1)
  assert.equal(baselineReport.reuse.repeatedSupplement.categories.known_omission, 20)
  assert.equal(baselineReport.reuse.goalOnlyCompletion.denominator, 0)
  assert.equal(improvedReport.reuse.repeatedSupplement.numerator, 0)
  assert.equal(improvedReport.reuse.repeatedSupplement.denominator, 20)
  assert.equal(improvedReport.reuse.repeatedSupplement.ratio, 0)
  assert.equal(improvedReport.reuse.goalOnlyCompletion.numerator, 20)
  assert.equal(improvedReport.reuse.goalOnlyCompletion.denominator, 20)
  assert.equal(improvedReport.reuse.goalOnlyCompletion.ratio, 1)
  assert.ok(baselineReport.reuse.preparation.meanMs && improvedReport.reuse.preparation.meanMs!)
  assert.ok(improvedReport.reuse.preparation.meanMs! < baselineReport.reuse.preparation.meanMs!)
  assert.ok(improvedReport.reuse.preparation.meanChars! < baselineReport.reuse.preparation.meanChars!)

  // Scope accuracy and stale/wrong reuse checks against the real matching function.
  let scopeCorrect = 0
  let wrongScopeReuse = 0
  for (const { run, scenario, inIteration } of improvedRuns) {
    const matched = matchingExperiences(improved.store, run)
    const ids = new Set(matched.map(item => item.id))
    const expectProject = ids.has(improvedRules[scenario.key])
    const expectIteration = ids.has(improvedIterationRules[scenario.key])
    if (expectProject && expectIteration === inIteration) scopeCorrect++
    else if (expectIteration !== inIteration) wrongScopeReuse++
  }
  assert.equal(scopeCorrect, 20)
  assert.equal(wrongScopeReuse, 0)

  const updatedEntry = listProjectExperiences(improved.store, improved.project.id).find(item => item.id === improvedRules.development)!
  const replacement = '开发功能前先核对接口变更说明和灰度开关'
  updateExperience(improved.store, improved.project.id, updatedEntry.id, { ...updatedEntry, text: replacement })
  const staleCheck = makeRun('stale-check', improved.project, improved.iteration, scenarios[0], {
    createdAt: new Date(Date.now() + 7000).toISOString(), preparationMs: 300, promptChars: 240, passed: true,
  })
  improved.store.saveRun(staleCheck)
  const staleMatches = matchingExperiences(improved.store, staleCheck)
  const updatedMatch = staleMatches.find(item => item.id === updatedEntry.id)
  const staleReuse = updatedMatch && (updatedMatch.revision !== updatedEntry.revision + 1 || updatedMatch.text !== replacement) ? 1 : 0
  assert.equal(staleReuse, 0)
  assert.ok(staleMatches.some(item => item.id === updatedEntry.id && item.text === replacement))

  // Each maintained knowledge entry (project + iteration rules) supports independent tasks; count actual matches.
  const matchedTaskEntryPairs = improvedRuns.reduce((total, item) => total + matchingExperiences(improved.store, item.run).length, 0)
  const benefitedTasks = new Set(improvedRuns.filter(item => matchingExperiences(improved.store, item.run).length > 0).map(item => item.run.id)).size
  const maintenanceCount = listProjectExperiences(improved.store, improved.project.id).length
  const manualInputsBefore = baselineTasks
  const manualConfirmationsAfter = maintenanceCount
  const benefitPerMaintenance = benefitedTasks / maintenanceCount

  const maintenanceStart = performance.now()
  const maintenancePage = knowledgeMaintenancePage(improved.store, improved.project.id, improved.iteration.id, { limit: 40 })
  const maintenanceMs = Math.round((performance.now() - maintenanceStart) * 100) / 100
  assert.ok(maintenanceMs < 500)

  const summary = {
    scenario: 'synthetic reproducible benchmark; not production user data',
    taskTypes: scenarios.map(item => item.label),
    chains: { baseline: baselineTasks, improved: improvedTasks },
    baseline: {
      repeatedSupplementRatio: baselineReport.reuse.repeatedSupplement.ratio,
      repeatedSupplement: `${baselineReport.reuse.repeatedSupplement.numerator}/${baselineReport.reuse.repeatedSupplement.denominator}`,
      goalOnlyTaskRatio: baselineGoalOnly / baselineTasks,
      goalOnlyFirstPass: baselineReport.reuse.goalOnlyCompletion.ratio ?? null,
      prepMeanMs: baselineReport.reuse.preparation.meanMs,
      promptCharsMean: baselineReport.reuse.preparation.meanChars,
      manualTaskTimeRuleInputs: manualInputsBefore,
    },
    improved: {
      repeatedSupplementRatio: improvedReport.reuse.repeatedSupplement.ratio,
      repeatedSupplement: `${improvedReport.reuse.repeatedSupplement.numerator}/${improvedReport.reuse.repeatedSupplement.denominator}`,
      goalOnlyTaskRatio: improvedGoalOnly / improvedTasks,
      goalOnlyFirstPass: improvedReport.reuse.goalOnlyCompletion.ratio,
      scopeAccuracy: scopeCorrect / improvedTasks,
      wrongScopeReuse,
      staleReuse,
      manualMaintenanceConfirmations: manualConfirmationsAfter,
      benefitedIndependentTasks: benefitedTasks,
      matchedTaskEntryPairs,
      benefitedTasksPerMaintenance: benefitPerMaintenance,
      prepMeanMs: improvedReport.reuse.preparation.meanMs,
      promptCharsMean: improvedReport.reuse.preparation.meanChars,
      maintenanceApiMs: maintenanceMs,
      maintenanceItems: maintenancePage.total,
    },
    unprovableWithoutRealUse: ['real_user_long_term_behavior_change', 'real_production_prompt_quality', 'real_maintenance_time_savings', 'real_user_acceptance_satisfaction'],
  }
  t.diagnostic(JSON.stringify(summary))
  assert.ok(manualConfirmationsAfter < manualInputsBefore)
  assert.ok(benefitPerMaintenance >= 2)
  void baselineRulesById
})
