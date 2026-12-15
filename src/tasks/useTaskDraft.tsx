import { useLayoutEffect, useRef, useState } from 'react'
import { hasDraftChanges, readDrafts } from './task-draft.ts'
import type { StoredDraft, TaskDraft } from './task-draft.ts'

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
    const save = () => {
      if (submitted.current) return
      try {
        if (dirty) localStorage.setItem(key, serialized)
        else localStorage.removeItem(key)
        if (previousKey.current !== key) localStorage.removeItem(previousKey.current)
        previousKey.current = key
        for (const old of consumed.current) localStorage.removeItem(old)
        consumed.current.clear()
        setFailed(false)
      } catch { setFailed(true) }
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
    try {
      localStorage.removeItem(item.key)
      setAvailable(items => items.filter(entry => entry.key !== item.key))
    } catch { setFailed(true) }
  }
  function finish() {
    submitted.current = true
    try {
      for (const old of [key, previousKey.current, ...consumed.current]) localStorage.removeItem(old)
    } catch { setFailed(true) }
  }

  const notice = <>
    {failed && <p role="alert">浏览器本地草稿不可用，请在关闭前另行保存。</p>}
    {available.map(item => <div className="panel-note" key={item.key}>
      <p>有未提交的草稿 · {(item.value.text || item.value.settings?.title || item.value.settings?.brief || '执行设置').slice(0, 60)}</p>
      <div className="action-row">
        <button type="button" className="button compact" onClick={() => {
          apply(item.value, initial)
          consumed.current.add(item.key)
          setAvailable(items => items.filter(entry => entry.key !== item.key))
        }}>恢复草稿</button>
        <button type="button" className="button compact" onClick={() => remove(item)}>删除草稿</button>
      </div>
    </div>)}
  </>
  return { notice, finish }
}
