import type { Store } from '../storage/index.ts'
import { migrationLock } from './migration.ts'

export function writableRequest(store:Store,id:string){
  const row=store.db.prepare('SELECT * FROM collab_inbox WHERE id=?').get(id)
  if(!row || migrationLock(store))return
  const project=store.getConfig('projects',String(row.project_id))
  const iteration=store.getConfig('iterations',String(row.iteration_id))
  if(project&&!project.archivedAt&&iteration&&!iteration.archivedAt&&iteration.projectId===project.id)return row
}
