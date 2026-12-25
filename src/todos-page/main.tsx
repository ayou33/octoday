import { Fragment, StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Check, Inbox, KeyRound, ListTodo, Pencil, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { Preferences, ThemeMode } from '../../shared/preferences.ts'
import type { ManualTodo, TodoDocItem, TodoList } from '../../shared/todos.ts'
import { browserLanguage, currentLocale, i18n, tr } from '../i18n/index.ts'
import { responseError } from '../i18n/server-errors.ts'
import { confirmSession, restored, sessionRequest } from '../management-session.ts'
import { applyTheme, watchSystemTheme } from '../preferences/theme.ts'
import './todos.css'

type AuthState = 'checking' | 'pair' | 'confirm' | 'ready'
type DocGroup = { docPath: string; docTitle: string; items: TodoDocItem[] }

function authState(response: Response): AuthState {
  return response.headers.get('X-Octoday-Session') === 'confirm' ? 'confirm' : 'pair'
}

function errorText(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function shortDocTitle(docPath: string, docTitle: string) {
  switch (docPath) {
    case 'docs/features/agent-resource-access/README.md': return tr('todos.shortAgentAccess')
    case 'docs/features/engine-mcp/README.md': return tr('todos.shortEngineMcp')
    case 'docs/features/system-optimization/README.md': return tr('todos.shortSystemOptimization')
    case 'docs/features/web-login/README.md': return tr('todos.shortWebLogin')
    case 'docs/features/workspace-mcp/README.md': return tr('todos.shortWorkspaceMcp')
    default: return docTitle
  }
}

function renderTodoText(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = /\*\*(.+?)\*\*/g
  let last = 0
  let index = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index))
    nodes.push(<strong key={`strong-${index++}`} className="todos-strong">{match[1]}</strong>)
    last = match.index + match[0].length
    const punctuation = /^[。．.]/.exec(text.slice(last))
    if (punctuation) {
      last += punctuation[0].length
      if (text.slice(last).trim()) nodes.push(<span key={`sep-${index++}`} className="todos-text-sep" aria-hidden="true">·</span>)
    }
  }
  if (last < text.length) nodes.push(text.slice(last))
  return nodes.length ? nodes : [text]
}

function DocItem({ item, expanded, onToggle }: { item: TodoDocItem; expanded: boolean; onToggle: (id: string) => void }) {
  const textRef = useRef<HTMLParagraphElement>(null)
  const [overflowing, setOverflowing] = useState(false)
  useEffect(() => {
    const node = textRef.current
    if (!node) return
    const measure = () => setOverflowing(node.scrollHeight > node.clientHeight + 1)
    measure()
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [item.text, expanded])
  return <li className={`todos-item${item.checked ? ' is-done' : ''}`}>
    <span className={`todos-check${item.checked ? ' is-done' : ''}`} aria-hidden="true">{item.checked && <Check size={12} />}</span>
    <div className="todos-item-body">
      <p ref={textRef} className={`todos-text${item.checked ? ' is-done' : ''}${!expanded ? ' is-clamped' : ''}`}>
        {renderTodoText(item.text)}<span className="todos-sr"> · {item.checked ? tr('todos.statusDone') : tr('todos.statusOpen')}</span>
      </p>
      {(expanded || overflowing) && <button type="button" className="todos-expand" aria-expanded={expanded} onClick={() => onToggle(item.id)}>
        {expanded ? tr('todos.collapse') : tr('todos.expand')}
      </button>}
      <div className="todos-item-meta">
        <span className="todos-path" title={`${item.docPath}:${item.line}`}>:{item.line}</span>
      </div>
    </div>
  </li>
}

function ConfirmDeleteDialog({ item, busy, onClose, onConfirm }: {
  item: ManualTodo; busy: boolean; onClose: () => void; onConfirm: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const [opener] = useState<HTMLElement | null>(() => (document.activeElement instanceof HTMLElement ? document.activeElement : null))
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    cancelRef.current?.focus({ preventScroll: true })
    return () => {
      if (dialog.open) dialog.close()
      if (opener instanceof HTMLElement) {
        window.setTimeout(() => {
          if (opener.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus({ preventScroll: true })
        }, 0)
      }
    }
  }, [])
  return <dialog ref={ref} className="todos-confirm" aria-labelledby="todos-confirm-title" aria-describedby="todos-confirm-desc"
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <div className="todos-panel">
      <div className="todos-confirm-body">
        <h2 id="todos-confirm-title">{tr('todos.deleteAction')}</h2>
        <p id="todos-confirm-desc">{tr('todos.deleteConfirm', { title: item.title })}</p>
      </div>
      <div className="todos-confirm-actions">
        <button ref={cancelRef} type="button" className="todos-button" disabled={busy} onClick={onClose}>{tr('common.cancel')}</button>
        <button type="button" className="todos-button danger" disabled={busy} onClick={onConfirm}>
          {busy ? tr('common.submitting') : tr('common.deleteAction')}
        </button>
      </div>
    </div>
  </dialog>
}

function TodosPage() {
  const { i18n: translation } = useTranslation()
  const [auth, setAuth] = useState<AuthState>('checking')
  const [pairFailed, setPairFailed] = useState(false)
  const [pairBusy, setPairBusy] = useState(false)
  const [theme, setTheme] = useState<ThemeMode>('auto')
  const [todos, setTodos] = useState<TodoList>({ docs: [], manual: [] })
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [title, setTitle] = useState('')
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState('')
  const [query, setQuery] = useState('')
  const [activeDoc, setActiveDoc] = useState<string | null>(null)
  const [openOnly, setOpenOnly] = useState(false)
  const [expandedDocs, setExpandedDocs] = useState<Set<string>>(() => new Set())
  const [expandedItems, setExpandedItems] = useState<Set<string>>(() => new Set())
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [rowBusy, setRowBusy] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<ManualTodo>()
  const [manualError, setManualError] = useState('')
  const loadSequence = useRef(0)

  const applyPreferences = useCallback(async () => {
    try {
      const response = await fetch('/api/preferences', { cache: 'no-store' })
      if (!response.ok) return
      const preferences = await response.json() as Preferences
      setTheme(preferences.theme)
      const language = preferences.language === 'auto' ? browserLanguage() : preferences.language
      if (i18n.resolvedLanguage !== language) await i18n.changeLanguage(language)
    } catch {
      /* Fall back to browser language and system theme. */
    }
  }, [])

  const loadTodos = useCallback(async () => {
    const sequence = ++loadSequence.current
    setLoading(true)
    setLoadError('')
    try {
      const response = await fetch('/api/todos', { cache: 'no-store' })
      if (sequence !== loadSequence.current) return
      if (response.status === 401) {
        setAuth(authState(response))
        return
      }
      const payload = await response.json().catch(() => ({}))
      if (sequence !== loadSequence.current) return
      if (!response.ok) throw new Error(responseError(payload) || tr('common.requestFailed', { status: response.status }))
      setTodos(payload as TodoList)
      setLoaded(true)
    } catch (error) {
      if (sequence === loadSequence.current) setLoadError(errorText(error, tr('todos.loadFailed')))
    } finally {
      if (sequence === loadSequence.current) setLoading(false)
    }
  }, [])

  const applyLocalChange = (update: (current: TodoList) => TodoList) => {
    loadSequence.current += 1
    setLoading(false)
    setTodos(update)
  }

  const connect = useCallback(() => {
    restored()
    setAuth('ready')
    setPairFailed(false)
    void applyPreferences()
    void loadTodos()
  }, [applyPreferences, loadTodos])

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await sessionRequest(undefined, controller.signal)
        if (controller.signal.aborted) return
        if (response.ok) connect()
        else if (response.status === 401) setAuth(authState(response))
        else setAuth('pair')
      } catch {
        if (!controller.signal.aborted) setAuth('pair')
      }
    })()
    return () => controller.abort()
  }, [connect])

  useEffect(() => {
    applyTheme(theme)
    if (theme !== 'auto') return
    return watchSystemTheme(() => applyTheme(theme))
  }, [theme])

  useEffect(() => {
    document.documentElement.lang = currentLocale().value
  }, [translation.resolvedLanguage])

  useEffect(() => {
    if (auth !== 'ready') return
    const refresh = () => { if (document.visibilityState === 'visible') void loadTodos() }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [auth, loadTodos])

  useEffect(() => {
    if (auth !== 'ready') return
    let last = 0
    const activity = (event: Event) => {
      if (!event.isTrusted || document.hidden || Date.now() - last < 60_000) return
      last = Date.now()
      void sessionRequest({ activity: true }).catch(() => { last = 0 })
    }
    const events = ['pointerdown', 'keydown', 'input', 'wheel', 'touchmove']
    for (const event of events) window.addEventListener(event, activity, { passive: true, capture: true })
    return () => { for (const event of events) window.removeEventListener(event, activity, true) }
  }, [auth])

  async function submitPair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pairBusy) return
    const form = event.currentTarget
    setPairBusy(true)
    setPairFailed(false)
    try {
      const confirming = auth === 'confirm'
      const response = confirming
        ? await confirmSession()
        : await sessionRequest({ code: String(new FormData(form).get('code') ?? '').trim() })
      if (!response.ok) {
        if (confirming && response.status === 401) {
          if ((await sessionRequest()).ok) { connect(); return }
          setAuth('pair')
          setPairFailed(true)
        } else setPairFailed(true)
        return
      }
      connect()
    } catch {
      setPairFailed(true)
    } finally {
      setPairBusy(false)
    }
  }

  async function addTodo(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = title.trim()
    if (!value || adding) return
    setAdding(true)
    setAddError('')
    try {
      const response = await fetch('/api/todos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: value }),
      })
      if (response.status === 401) {
        setAuth(authState(response))
        return
      }
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(responseError(payload) || tr('todos.addFailed'))
      const item = payload as ManualTodo
      applyLocalChange(current => ({ ...current, manual: [item, ...current.manual.filter(entry => entry.id !== item.id)] }))
      setTitle('')
    } catch (error) {
      setAddError(errorText(error, tr('todos.addFailed')))
    } finally {
      setAdding(false)
    }
  }

  function startEdit(item: ManualTodo) {
    setEditingId(item.id)
    setEditTitle(item.title)
    setManualError('')
  }

  function cancelEdit() {
    if (rowBusy) return
    setEditingId(null)
    setEditTitle('')
  }

  async function saveEdit(event: FormEvent<HTMLFormElement>, item: ManualTodo) {
    event.preventDefault()
    const value = editTitle.trim()
    if (!value || rowBusy) return
    setRowBusy(item.id)
    setManualError('')
    try {
      const response = await fetch(`/api/todos/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: value }),
      })
      if (response.status === 401) {
        setAuth(authState(response))
        return
      }
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(responseError(payload) || tr('todos.updateFailed'))
      const updated = payload as ManualTodo
      applyLocalChange(current => ({ ...current, manual: current.manual.map(entry => entry.id === updated.id ? updated : entry) }))
      setEditingId(null)
      setEditTitle('')
    } catch (error) {
      setManualError(errorText(error, tr('todos.updateFailed')))
    } finally {
      setRowBusy(null)
    }
  }

  async function deleteTodo(item: ManualTodo) {
    if (rowBusy) return
    setConfirmDelete(undefined)
    setRowBusy(item.id)
    setManualError('')
    try {
      const response = await fetch(`/api/todos/${encodeURIComponent(item.id)}`, { method: 'DELETE' })
      if (response.status === 401) {
        setAuth(authState(response))
        return
      }
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(responseError(payload) || tr('todos.deleteFailed'))
      applyLocalChange(current => ({ ...current, manual: current.manual.filter(entry => entry.id !== item.id) }))
      if (editingId === item.id) {
        setEditingId(null)
        setEditTitle('')
      }
    } catch (error) {
      setManualError(errorText(error, tr('todos.deleteFailed')))
    } finally {
      setRowBusy(null)
    }
  }

  const docGroups = useMemo<DocGroup[]>(() => {
    const groups = new Map<string, DocGroup>()
    for (const item of todos.docs) {
      const group = groups.get(item.docPath) ?? { docPath: item.docPath, docTitle: item.docTitle, items: [] }
      group.items.push(item)
      groups.set(item.docPath, group)
    }
    return [...groups.values()]
      .map(group => ({
        ...group,
        items: [...group.items].sort((left, right) => Number(left.checked) - Number(right.checked) || left.line - right.line),
      }))
      .sort((left, right) => left.docPath.localeCompare(right.docPath))
  }, [todos.docs])

  const normalizedQuery = query.trim().toLowerCase()
  const filteredGroups = useMemo<(DocGroup & { visibleItems: TodoDocItem[] })[]>(() =>
    docGroups.flatMap(group => {
      if (activeDoc && group.docPath !== activeDoc) return []
      const visibleItems = group.items.filter(item => {
        if (openOnly && item.checked) return false
        if (!normalizedQuery) return true
        return item.text.toLowerCase().includes(normalizedQuery)
          || item.heading.toLowerCase().includes(normalizedQuery)
          || group.docTitle.toLowerCase().includes(normalizedQuery)
          || group.docPath.toLowerCase().includes(normalizedQuery)
      })
      return visibleItems.length ? [{ ...group, visibleItems }] : []
    }), [docGroups, activeDoc, openOnly, normalizedQuery])

  useEffect(() => {
    if (normalizedQuery || activeDoc || openOnly) setExpandedDocs(new Set(filteredGroups.map(group => group.docPath)))
  }, [normalizedQuery, activeDoc, openOnly])

  useEffect(() => {
    if (activeDoc && !docGroups.some(group => group.docPath === activeDoc)) setActiveDoc(null)
  }, [docGroups, activeDoc])

  const allGroupsOpen = filteredGroups.length > 0 && filteredGroups.every(group => expandedDocs.has(group.docPath))
  const toggleDoc = (docPath: string) => setExpandedDocs(current => {
    const next = new Set(current)
    if (next.has(docPath)) next.delete(docPath)
    else next.add(docPath)
    return next
  })
  const toggleAllDocs = () => {
    if (allGroupsOpen) setExpandedDocs(new Set())
    else setExpandedDocs(new Set(filteredGroups.map(group => group.docPath)))
  }
  const toggleExpanded = (id: string) => setExpandedItems(current => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  const filtersActive = !!normalizedQuery || !!activeDoc
  const renderDocItems = (items: TodoDocItem[]) => {
    const blocks: { heading: string; items: TodoDocItem[] }[] = []
    for (const item of items) {
      const last = blocks.at(-1)
      if (last && last.heading === item.heading) last.items.push(item)
      else blocks.push({ heading: item.heading, items: [item] })
    }
    return blocks.map(block => <Fragment key={`${block.heading}:${block.items[0].id}`}>
      {block.heading && <p className="todos-chapter" title={block.heading}>{block.heading}</p>}
      <ul className="todos-list">{block.items.map(item =>
        <DocItem key={item.id} item={item} expanded={expandedItems.has(item.id)} onToggle={toggleExpanded} />)}</ul>
    </Fragment>)
  }

  const openCount = todos.docs.filter(item => !item.checked).length
  const doneCount = todos.docs.length - openCount
  const formatTime = (value: string) => {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return value
    return new Intl.DateTimeFormat(currentLocale().locale, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
  }

  if (auth === 'checking') {
    return <main className="todos-page todos-centered"><div className="todos-loading" role="status">{tr('todos.loading')}</div></main>
  }

  if (auth !== 'ready') {
    const confirming = auth === 'confirm'
    return <main className="todos-page todos-centered">
      <form className="todos-panel todos-pair" onSubmit={submitPair}>
        <header className="todos-pair-head">
          <span className="todos-pair-icon" aria-hidden="true"><KeyRound size={20} /></span>
          <div>
            <h1>{confirming ? tr('common.resumeTitle') : tr('common.pairTitle')}</h1>
            <p>{confirming ? tr('common.resumeHelp') : tr('common.pairHelp')}</p>
          </div>
        </header>
        {!confirming && <label className="todos-field">{tr('common.pairCode')}
          <input autoFocus required type="password" name="code" autoComplete="off" />
        </label>}
        <p role="status" className="todos-status is-fail">{pairFailed ? tr('common.pairFailed') : ''}</p>
        <button className="todos-button primary" disabled={pairBusy}>
          {confirming ? tr('common.resumeAction') : tr('common.pairAction')}
        </button>
      </form>
    </main>
  }

  return <main className="todos-page">
    <header className="todos-head">
      <div className="todos-brand">
        <span className="todos-brand-icon" aria-hidden="true"><ListTodo size={17} /></span>
        <div className="todos-head-copy">
          <h1>{tr('todos.title')}</h1>
          <p>{tr('todos.description')}</p>
        </div>
      </div>
      <button type="button" className="todos-button todos-refresh" onClick={() => void loadTodos()} disabled={loading}>
        <RefreshCw size={14} aria-hidden="true" className={loading ? 'todos-spin' : 'todos-refresh-icon'} />
        {loading && loaded ? tr('todos.refreshing') : tr('todos.refresh')}
      </button>
    </header>

    <p role="alert" className="todos-status is-fail todos-page-error">{loadError}</p>

    <section className="todos-panel todos-manual-panel">
      <div className="todos-section-head">
        <h2>{tr('todos.manualTitle')}</h2>
        <span className={`todos-pill${todos.manual.length > 0 ? ' is-active' : ''}`}>{todos.manual.length}</span>
      </div>
      <form className="todos-add-form" onSubmit={addTodo}>
        <label className="todos-sr" htmlFor="todo-title">{tr('todos.addLabel')}</label>
        <div className="todos-add-row">
          <input id="todo-title" value={title} maxLength={200} disabled={adding}
            placeholder={tr('todos.addPlaceholder')}
            onChange={event => { setTitle(event.target.value); if (addError) setAddError('') }} />
          <kbd className={`todos-enter-hint${title.trim() ? ' is-visible' : ''}`} aria-hidden="true">↵</kbd>
          <button className="todos-button primary" disabled={adding || !title.trim()}>
            <Plus size={15} aria-hidden="true" />
            {adding ? tr('todos.addSaving') : tr('todos.addAction')}
          </button>
        </div>
        <p role="alert" className={`todos-status is-fail${addError ? ' has-error' : ''}`}>{addError}</p>
      </form>
      {todos.manual.length === 0
        ? <p className="todos-manual-empty"><Inbox size={15} aria-hidden="true" /><span>{tr('todos.manualEmpty')}</span></p>
        : <ul className="todos-list todos-manual-list">
          {todos.manual.map(item => <li key={item.id} className="todos-item todos-manual-item">
            <span className="todos-marker" aria-hidden="true" />
            <div className="todos-item-body">
              {editingId === item.id
                ? <form className="todos-edit-form" onSubmit={event => void saveEdit(event, item)}>
                  <input autoFocus value={editTitle} maxLength={200} disabled={rowBusy === item.id}
                    aria-label={tr('todos.editInputLabel')}
                    onChange={event => setEditTitle(event.target.value)}
                    onKeyDown={event => { if (event.key === 'Escape') cancelEdit() }} />
                  <div className="todos-edit-actions">
                    <button type="submit" className="todos-button primary todos-mini" disabled={rowBusy === item.id || !editTitle.trim()}>
                      {rowBusy === item.id ? tr('todos.saving') : tr('todos.save')}
                    </button>
                    <button type="button" className="todos-button todos-mini" disabled={rowBusy === item.id} onClick={cancelEdit}>
                      {tr('todos.cancel')}
                    </button>
                  </div>
                </form>
                : <>
                  <div className="todos-manual-row">
                    <p className="todos-text">{item.title}</p>
                    <div className="todos-item-actions">
                      <button type="button" className="todos-icon-button" disabled={rowBusy === item.id}
                        aria-label={`${tr('todos.editAction')} ${item.title}`} title={tr('todos.editAction')}
                        onClick={() => startEdit(item)}>
                        <Pencil size={14} aria-hidden="true" />
                      </button>
                      <button type="button" className="todos-icon-button is-danger" disabled={rowBusy === item.id}
                        aria-label={`${tr('todos.deleteAction')} ${item.title}`} title={tr('todos.deleteAction')}
                        onClick={() => setConfirmDelete(item)}>
                        <Trash2 size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <time className="todos-meta" dateTime={item.createdAt}>{formatTime(item.createdAt)}</time>
                </>}
            </div>
          </li>)}
        </ul>}
      <p role="alert" className={`todos-status is-fail todos-manual-error${manualError ? ' has-error' : ''}`}>{manualError}</p>
    </section>

    <section className="todos-panel todos-docs-panel">
      <div className="todos-section-head">
        <h2>{tr('todos.docsTitle')}</h2>
        <span className="todos-count">
          <span className={`todos-count-open${openCount === 0 ? ' is-zero' : ''}`}>{tr('todos.docsCountOpen', { open: openCount })}</span>
          <span className="todos-count-sep" aria-hidden="true">·</span>
          <span className="todos-count-done">{tr('todos.docsCountDone', { done: doneCount })}</span>
        </span>
      </div>
      <div className="todos-toolbar">
        <div className="todos-search">
          <Search size={14} aria-hidden="true" />
          <input type="search" value={query} placeholder={tr('todos.filterPlaceholder')}
            aria-label={tr('todos.filterDocs')}
            onChange={event => setQuery(event.target.value)} />
          {query && <button type="button" className="todos-search-clear" onClick={() => setQuery('')} aria-label={tr('todos.clearFilter')}>
            <X size={14} aria-hidden="true" />
          </button>}
        </div>
        <div className="todos-toolbar-actions">
          <button type="button" className={`todos-toggle${openOnly ? ' is-active' : ''}`} aria-pressed={openOnly}
            onClick={() => setOpenOnly(value => !value)}>{tr('todos.filterOpenOnly')}</button>
          <button type="button" className="todos-toggle" disabled={!filteredGroups.length} onClick={toggleAllDocs}>
            {allGroupsOpen ? tr('todos.collapseAll') : tr('todos.expandAll')}
          </button>
        </div>
      </div>
      <div className="todos-chips" role="group" aria-label={tr('todos.filterDocs')}>
        <button type="button" className={`todos-chip${!activeDoc ? ' is-active' : ''}`} aria-pressed={!activeDoc}
          title={tr('todos.filterAllTitle')} onClick={() => setActiveDoc(null)}>{tr('todos.filterAll')}</button>
        {docGroups.map(group => <button key={group.docPath} type="button"
          className={`todos-chip${activeDoc === group.docPath ? ' is-active' : ''}`}
          aria-pressed={activeDoc === group.docPath} title={`${group.docTitle} · ${group.docPath}`}
          onClick={() => setActiveDoc(current => current === group.docPath ? null : group.docPath)}>
          {shortDocTitle(group.docPath, group.docTitle)}
        </button>)}
      </div>
      {!loaded
        ? <div className="todos-loading" role="status">{tr('todos.loading')}</div>
        : docGroups.length === 0
          ? <p className="todos-empty">{tr('todos.docsEmpty')}</p>
          : filteredGroups.length === 0
            ? <p className="todos-empty">{tr('todos.docsNoMatch')}</p>
            : <div className="todos-docs">{filteredGroups.map(group => {
              const groupOpen = group.items.filter(item => !item.checked).length
              const groupDone = group.items.length - groupOpen
              const openItems = group.visibleItems.filter(item => !item.checked)
              const doneItems = group.visibleItems.filter(item => item.checked)
              const open = expandedDocs.has(group.docPath)
              return <section key={group.docPath} className={`todos-doc${open ? ' is-open' : ''}`}>
                <button type="button" className="todos-doc-summary" aria-expanded={open} onClick={() => toggleDoc(group.docPath)}>
                  <span className="todos-doc-main">
                    <span className="todos-doc-title">{group.docTitle}</span>
                    <span className="todos-doc-path" title={group.docPath}>{group.docPath}</span>
                  </span>
                  <span className="todos-doc-side">
                    <span className="todos-doc-counts">
                      {groupDone > 0 && <span className="todos-doc-badge-done">{tr('todos.groupBadgeDone', { done: groupDone })}</span>}
                      <span className={`todos-doc-badge${groupOpen > 0 ? ' has-open' : ''}`}>
                        <span className="todos-doc-badge-open">{tr('todos.groupBadgeOpen', { open: groupOpen })}</span>
                      </span>
                    </span>
                    <span className="todos-doc-chevron" aria-hidden="true" />
                  </span>
                </button>
                {open && <div className="todos-doc-body">
                  {openItems.length > 0 && renderDocItems(openItems)}
                  {!openOnly && doneItems.length > 0 && <details className="todos-done" open={!!normalizedQuery || (openItems.length === 0 && filtersActive)}>
                    <summary>{tr('todos.completed', { count: doneItems.length })}</summary>
                    {renderDocItems(doneItems)}
                  </details>}
                </div>}
                {groupDone > 0 && <span className="todos-doc-progress" aria-hidden="true">
                  <span style={{ width: `${Math.round(groupDone / group.items.length * 100)}%` }} />
                </span>}
              </section>
            })}</div>}
    </section>
    {confirmDelete && <ConfirmDeleteDialog item={confirmDelete} busy={rowBusy === confirmDelete.id}
      onClose={() => { if (!rowBusy) setConfirmDelete(undefined) }} onConfirm={() => void deleteTodo(confirmDelete)} />}
  </main>
}

createRoot(document.getElementById('root')!).render(<StrictMode><TodosPage /></StrictMode>)
