import { randomUUID } from 'node:crypto'
import { existsSync, renameSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Store } from '../storage/index.ts'
import { ensureCollaborationSchema, getMeta, setMeta } from './schema.ts'
import { validateCopy } from './integrity.ts'

const key = 'migration.pending'
const same = (a:string,b:string) => relative(a,b)===''
export function migrationLock(store:Store) {
  return getMeta(store.db,key) || getMeta(store.db,'migration.protected')
}

// The copy inherits the lock before VACUUM writes a single row. Only the directory
// selected by the persisted preferences can finish a matching pending transfer.
export function recoverTransfer(store:Store, file:string) {
  ensureCollaborationSchema(store.db)
  const raw=getMeta(store.db,key)
  if (!raw) return
  try {
    const record=JSON.parse(raw)
    if(!/^[a-f0-9-]{36}$/.test(record.id))return
    const target=same(store.dataDirectory,record.target)
    if (!target && !same(store.dataDirectory,record.source)) return
    file+='.'+record.id
    const claim=file+(target?'.target':'.source')
    if(existsSync(file) && readFileSync(file,'utf8')===raw)renameSync(file,claim)
    if (!existsSync(claim) || readFileSync(claim,'utf8')!==raw) return
    if (target) {
      if (getMeta(store.db,'migration.ready')!==record.id) return
      validateCopy(store.db,false)
    }
    store.transaction(()=>{
      store.db.prepare("DELETE FROM collab_meta WHERE key IN ('migration.pending','migration.ready','migration.protected')").run()
      setMeta(store.db,'migration.last', JSON.stringify({...record,result:target?'completed':'rolledBack'}))
    })
    rmSync(claim,{force:true})
  } catch { /* Leave unmatched or damaged copies locked for owner inspection. */ }
}

export function transfer(store:Store, directory:string, file:string, save:()=>void) {
  if (migrationLock(store)) throw new Error('Migration locked')
  const id=randomUUID()
  const raw=JSON.stringify({id,source:store.dataDirectory,target:directory})
  writeFileSync(file+'.'+id,raw,{mode:0o600,flag:'wx',flush:true})
  try {
    setMeta(store.db,key,raw)
    const target=store.copyTo(join(directory,'workbench.sqlite'),copy=>{
      copy.transaction(()=>{validateCopy(copy.db,true);setMeta(copy.db,key,raw)})
      setMeta(copy.db,'migration.ready',id)
      setMeta(store.db,'migration.protected',directory)
      save()
    })
    recoverTransfer(target,file)
    return target
  } catch (error) {
    recoverTransfer(store,file)
    throw error
  }
}
