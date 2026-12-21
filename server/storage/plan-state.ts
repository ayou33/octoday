import type { Store } from './index.ts'
import type { PlanStatus } from '../../shared/plans.ts'
import { deliveryCounts } from '../../shared/task-review.ts'

export type PlanChange = { source: 'manual' | 'execution' | 'continuation' | 'followup' | 'retry' | 'migration'; runId?: string }
export type PlanOwner = 'tasks' | 'iterations'

export function recordPlanChange(store: Store, kind: PlanOwner, id: string, previous: PlanStatus | undefined,
  status: PlanStatus, change: PlanChange, at = new Date().toISOString()) {
  store.db.prepare(`INSERT INTO plan_status_history (kind, owner_id, previous, status, source, run_id, at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(kind, id, previous ?? null, status, change.source, change.runId ?? null, at)
  return { planStatus: status, completedAt: status === 'done' && change.source !== 'migration' ? at : undefined }
}

export function initializePlanState(store: Store) {
  const { db } = store
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='plan_status_history'").get()) return
  store.transaction(() => {
    db.exec(`CREATE TABLE plan_status_history (
      seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, owner_id TEXT NOT NULL, previous TEXT,
      status TEXT NOT NULL, source TEXT NOT NULL, run_id TEXT, at TEXT NOT NULL
    );
    CREATE INDEX plan_status_by_owner ON plan_status_history(kind, owner_id, at, seq);
    CREATE TRIGGER clear_task_plan_history AFTER DELETE ON runs BEGIN
      DELETE FROM plan_status_history WHERE kind='tasks' AND owner_id=OLD.id;
    END;
    CREATE TRIGGER clear_iteration_plan_history AFTER DELETE ON configs WHEN OLD.kind='iterations' BEGIN
      DELETE FROM plan_status_history WHERE kind='iterations' AND owner_id=OLD.id;
    END;`)
    // Freeze the former derived value once. Unknown completion dates stay unknown.
    const tasks = db.prepare(`SELECT root.id, json_extract(root.json,'$.taskPlan.status') AS override,
      (SELECT id FROM run_summaries WHERE root_id=root.id ORDER BY archived, created_at DESC, rowid DESC LIMIT 1) AS latest
      FROM runs root JOIN run_summaries s ON s.id=root.id WHERE s.root_id=root.id AND s.iteration_id=''
      AND json_extract(root.json,'$.dueDate') IS NOT NULL`).all()
    const update = db.prepare("UPDATE runs SET json=json_set(json,'$.planStatus',?,'$.taskPlan.status',?) WHERE id=?")
    for (const row of tasks) {
      const id = String(row.id)
      let status = row.override as PlanStatus | null
      if (!status) {
        const latest = store.getRun(String(row.latest))
        const delivery = latest?.status === 'succeeded' && store.taskDelivery(latest.id)
        const counts = delivery && deliveryCounts(delivery)
        status = counts && !counts.remaining && !counts.blockedStages ? 'done'
          : !latest || latest.status === 'saved' || latest.status === 'queued' ? 'planned' : 'in-progress'
      }
      recordPlanChange(store, 'tasks', id, undefined, status, { source: 'migration' })
      update.run(status, status, id)
    }
    for (const iteration of store.listConfig('iterations')) {
      if (!iteration.schedule) continue
      const state = recordPlanChange(store, 'iterations', iteration.id, undefined, iteration.schedule.status, { source: 'migration' })
      store.saveConfig('iterations', { ...iteration, ...state }, iteration.id)
    }
  })
}

export function planAt(store: Store, kind: PlanOwner, id: string, until: string) {
  const row = store.db.prepare(`SELECT status, at, source FROM plan_status_history
    WHERE kind=? AND owner_id=? AND (at < ? OR source='migration') ORDER BY at DESC, seq DESC LIMIT 1`).get(kind, id, until)
  return { status: (row?.status ?? 'planned') as PlanStatus,
    completedAt: row?.status === 'done' && row.source === 'manual' ? String(row.at) : undefined }
}
