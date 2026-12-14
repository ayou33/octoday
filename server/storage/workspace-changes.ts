import type { DatabaseSync } from 'node:sqlite'
import type { WorkspaceTopic } from '../../shared/workspace-changes.ts'

// Watch this Store's writes only. Temporary triggers never become part of backups.
// A rollback may cause a redundant refresh, but no uncommitted data is sent.
export class WorkspaceChanges {
  scheduleRevision = 0
  private pending = new Set<WorkspaceTopic>()
  private listeners = new Set<(topics: WorkspaceTopic[]) => void>()
  private timer?: NodeJS.Timeout

  watch(db: DatabaseSync) {
    db.function('workspace_change', (topic) => {
      this.notify(topic as WorkspaceTopic)
      return null
    })
    const tables = {
      run_summaries: 'runs', task_attention_item_resolutions: 'attention',
      project_experiences: 'experiences', project_experience_feedback: 'experiences',
      settings: 'catalog', configs: 'catalog',
    }
    for (const [table, topic] of Object.entries(tables)) {
      for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
        const row = event === 'DELETE' ? 'OLD' : 'NEW'
        const value = table === 'configs' ? `CASE WHEN ${row}.kind LIKE 'plan-%' THEN 'plans' ELSE 'catalog' END`
          : table === 'settings' ? `CASE WHEN ${row}.key LIKE 'calendar-plan-order:%' THEN 'plans' ELSE 'catalog' END`
          : `'${topic}'`
        db.exec(`CREATE TEMP TRIGGER watch_${table}_${event} AFTER ${event} ON main.${table}
          BEGIN SELECT workspace_change(${value}); END`)
      }
    }
  }

  subscribe(listener: (topics: WorkspaceTopic[]) => void) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  notify(topic: WorkspaceTopic) {
    if (topic === 'catalog' || topic === 'runs') this.scheduleRevision++
    if (!this.listeners.size) return
    this.pending.add(topic)
    this.timer ??= setTimeout(() => {
      this.timer = undefined
      const topics = [...this.pending]
      this.pending.clear()
      for (const listener of this.listeners) listener(topics)
    }, 300)
  }

  close() {
    clearTimeout(this.timer)
    this.listeners.clear()
    this.pending.clear()
  }
}
