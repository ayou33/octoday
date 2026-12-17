import { tr } from '../i18n/index.ts'
import { useLayoutEffect, useRef, useState } from 'react'
import { RotateCcw, Trash2 } from 'lucide-react'
import { dateTime } from '../components/ui.tsx'
import { draftPreview, hasDraftChanges, readDrafts } from './task-draft.ts'
import type { StoredDraft, TaskDraft } from './task-draft.ts'
import { removeStored, storageKey, writeStored } from '../storage.ts'

export function useTaskDraft(prefix: string, value: TaskDraft, apply: (saved: TaskDraft, initial: TaskDraft) => void) {
  const [initial] = useState(value)
  const [id] = useState(() => crypto.randomUUID())
  const [available, setAvailable] = useState<StoredDraft[]>([])
  const [failed, setFailed] = useState(false)
  const submitted = useRef(false)
  const consumed = useRef(new Set<string>())
  const previousKey = useRef(prefix + id)
  const key = prefix + id
  const serialized = JSON.stringify(value)
  const dirty = hasDraftChanges(value, initial)
  const latest = useRef<() => void>(() => {})

  useLayoutEffect(() => {
    try { setAvailable(readDrafts(localStorage, prefix).filter(item => item.key !== key)) }
    catch { setFailed(true) }
  }, [key, prefix])

  useLayoutEffect(() => {
    const savedAt = new Date().toISOString()
    const save = () => {
      if (submitted.current) return
      let ok = dirty ? writeStored(storageKey(key), JSON.stringify({ ...value, savedAt })) : removeStored(storageKey(key))
      if (previousKey.current !== key) ok = removeStored(storageKey(previousKey.current)) && ok
      previousKey.current = key
      for (const old of consumed.current) ok = removeStored(storageKey(old)) && ok
      consumed.current.clear()
      setFailed(!ok)
    }
    latest.current = save
    const timer = window.setTimeout(save, 350)
    return () => window.clearTimeout(timer)
  }, [dirty, key, serialized])

  useLayoutEffect(() => {
    const flush = () => latest.current()
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])

  function remove(item: StoredDraft) {
    if (removeStored(storageKey(item.key))) setAvailable(items => items.filter(entry => entry.key !== item.key))
    else setFailed(true)
  }
  function finish() {
    submitted.current = true
    let ok = true
    for (const old of [key, previousKey.current, ...consumed.current]) ok = removeStored(storageKey(old)) && ok
    if (!ok) setFailed(true)
  }

  const notice = <>
    {failed && <p role="alert">{tr('tasks.localDraftUnavailableSaveACopy')}</p>}
    {available.map(item => <div className="task-draft" key={item.key}>
      <div className="task-draft-body">
        <div className="task-draft-meta">{tr('tasks.draft')} {item.value.savedAt
          ? <time dateTime={item.value.savedAt}>{dateTime(item.value.savedAt, 'fixed')}</time>
          : tr('tasks.saveTimeUnknown')}</div>
        <p>{draftPreview(item.value)}</p>
      </div>
      <div className="task-draft-actions">
        <button type="button" className="icon-button" title={tr('tasks.restoreDraft')} aria-label={tr('tasks.restoreDraft')} onClick={() => {
          apply(item.value, initial)
          consumed.current.add(item.key)
          setAvailable(items => items.filter(entry => entry.key !== item.key))
        }}><RotateCcw size={16} aria-hidden="true" /></button>
        <button type="button" className="icon-button danger-icon" title={tr('tasks.deleteDraft')} aria-label={tr('tasks.deleteDraft')}
          onClick={() => remove(item)}><Trash2 size={16} aria-hidden="true" /></button>
      </div>
    </div>)}
  </>
  return { notice, finish }
}
