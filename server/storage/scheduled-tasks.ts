import type { Run, ScheduledTask } from '../../shared/contracts.ts'
import { scheduledPlanStatus } from '../../shared/plans.ts'
import type { PlanDates, PlanStatus, ScheduledTaskBrief } from '../../shared/plans.ts'
import { deliveryCounts, deliveryLabel } from '../../shared/task-review.ts'
import { taskChainDelivery } from '../run/task-delivery.ts'
import type { Store } from './index.ts'
import { parse } from './parse.ts'

export const taskPlanStart = "COALESCE(json_extract(root.json, '$.taskPlan.startDate'), json_extract(root.json, '$.dueDate'))"
export const taskPlanOverlap = `json_extract(root.json, '$.dueDate') >= ? AND ${taskPlanStart} <= ?`

export class ScheduledTasks {
  private store: Store

  constructor(store: Store) { this.store = store }

  scheduledTaskRows({ startDate, endDate }: PlanDates, brief: boolean) {
    return this.store.db.prepare(`SELECT summary.id AS root_id, summary.project_id, latest.id AS run_id, latest.status,
        json_extract(root.json, '$.title') AS title, json_extract(root.json, '$.dueDate') AS due_date, ${taskPlanStart} AS start_date,
        ${brief ? "json_extract(root.json, '$.taskPlan.status') AS plan_status" : "json_extract(root.json, '$.taskPlan') AS plan, latest_run.json"}
      FROM runs AS root JOIN run_summaries AS summary ON summary.id = root.id
      JOIN run_summaries AS latest ON latest.id = (SELECT recent.id FROM run_summaries AS recent
        WHERE recent.root_id = summary.id AND recent.archived = 0 ORDER BY recent.created_at DESC, recent.rowid DESC LIMIT 1)
      ${brief ? '' : 'JOIN runs AS latest_run ON latest_run.id = latest.id'}
      WHERE summary.id = summary.root_id AND summary.archived = 0 AND summary.iteration_id = ''
        AND ${taskPlanOverlap}
      ORDER BY due_date, title`).all(startDate, endDate)
  }

  private briefCache?: { changes: number; tasks: ScheduledTaskBrief[]; linked: ScheduledTaskBrief[] }

  scheduledTaskBrief(includeLinks = false): ScheduledTaskBrief[] {
    // Store owns a single writer. Never cache observations from a transaction that may roll back.
    const changes = this.store.changes.scheduleRevision
    if (!this.store.db.isTransaction && this.briefCache?.changes === changes) return includeLinks ? this.briefCache.linked : this.briefCache.tasks
    const projects = new Set(this.store.listConfig('projects').filter(project => !project.archivedAt).map(project => project.id))
    const rows = this.scheduledTaskRows({ startDate: '0001-01-01', endDate: '9999-12-31' }, true)
      .filter(row => projects.has(String(row.project_id)))
    const pending = rows.filter(row => !row.plan_status && row.status === 'succeeded')
    const deliveries = this.batchDeliveries(pending.map(row => [String(row.root_id), String(row.run_id)]))
    const linked = rows.flatMap(row => {
      const status = String(row.status)
      const override = row.plan_status as PlanStatus | null
      const delivery = deliveries.get(String(row.root_id))
      const counts = delivery && deliveryCounts(delivery)
      const planStatus = override ?? scheduledPlanStatus({ status, complete: !!counts && !counts.remaining && !counts.blockedStages })
      return planStatus === 'done' ? [] : [{
        ...(planStatus === 'in-progress' && { runId: String(row.run_id), title: String(row.title) }),
        projectId: String(row.project_id), endDate: String(row.due_date), status: planStatus,
      }]
    })
    const tasks = linked.map(({ projectId, endDate, status }) => ({ projectId, endDate, status }))
    if (!this.store.db.isTransaction) this.briefCache = { changes, tasks, linked }
    return includeLinks ? linked : tasks
  }

  private batchDeliveries(pairs: [string, string][]) {
    const deliveries = new Map<string, ReturnType<typeof taskChainDelivery>>()
    if (!pairs.length) return deliveries
    const chains = new Map<string, Run[]>()
    const records = this.store.db.prepare(`SELECT summary.root_id, runs.json FROM json_each(?) AS pair
      JOIN run_summaries AS summary ON summary.root_id = json_extract(pair.value, '$[0]')
      JOIN runs ON runs.id = summary.id
      WHERE summary.id IN (summary.root_id, json_extract(pair.value, '$[1]'))
        OR json_type(summary.json, '$.continuation.reviewItemId') = 'text'
      ORDER BY runs.created_at DESC, runs.rowid DESC`)
    for (const row of records.iterate(JSON.stringify(pairs))) {
      const id = String(row.root_id)
      const chain = chains.get(id) ?? []
      chain.push(parse<Run>(row))
      chains.set(id, chain)
    }
    for (const [id, latest] of pairs) {
      const chain = chains.get(id)
      const root = chain?.find(run => run.id === id)
      if (root && chain) deliveries.set(id, taskChainDelivery(root, chain, chain.find(run => run.id === latest)))
    }
    return deliveries
  }

  scheduledTasks(dates: PlanDates): ScheduledTask[] {
    const rows = this.scheduledTaskRows(dates, false)
    const deliveries = this.batchDeliveries(rows.map(row => [String(row.root_id), String(row.run_id)]))
    return rows.map(row => {
      const run = parse<Run>(row)
      const rootId = String(row.root_id)
      const delivery = deliveries.get(rootId) ?? taskChainDelivery(run, [run])
      const { remaining, blockedStages } = deliveryCounts(delivery)
      const deliveryText = deliveryLabel(delivery)
      return { rootId, runId: run.id, projectId: String(row.project_id), title: String(row.title),
        dueDate: String(row.due_date), status: run.status, ...(typeof row.plan === 'string' && { plan: JSON.parse(row.plan) as Run['taskPlan'] }),
        ...(deliveryText && { delivery: deliveryText }), complete: run.status === 'succeeded' && !remaining && !blockedStages }
    })
  }
}
