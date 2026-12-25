import { managedStream, checkStreamSession } from '../management-session.ts'
import { tr } from '../i18n/index.ts'
import { workspaceChanged, workspaceConnection } from '../poll-visible.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Bell, CheckCheck, CircleAlert, CircleCheck, Clock, X } from 'lucide-react'
import { taskNotificationPath } from '../../shared/task-notifications.ts'
import type { TaskNotification } from '../../shared/task-notifications.ts'
import { dateTime } from '../components/ui.tsx'
import { readStored, storageKeys, writeStored } from '../storage.ts'

type ReadState = { ids: Set<number>; through: number }

const noticeKeys = {
  approval: 'tasks.noticeApproval',
  reply: 'tasks.noticeReply',
  stage: 'tasks.noticeStage',
  failed: 'tasks.noticeFailed',
  interrupted: 'tasks.noticeInterrupted',
  blocked: 'tasks.noticeBlocked',
  verification: 'tasks.noticeVerification',
  review: 'tasks.noticeReview',
  completed: 'tasks.noticeCompleted',
} as const
const icons = { action: Clock, failed: CircleAlert, completed: CircleCheck }
const foreground = () => document.visibilityState === 'visible' && document.hasFocus()

function parseReadState(raw: string | null): ReadState {
  if (!raw) return { ids: new Set(), through: 0 }
  if (raw.trim().startsWith('[')) {
    try {
      const ids = JSON.parse(raw)
      if (Array.isArray(ids)) return { ids: new Set(ids.filter(id => typeof id === 'number' && Number.isInteger(id) && id > 0)), through: 0 }
    } catch { /* fall through to empty state */ }
    return { ids: new Set(), through: 0 }
  }
  const through = Number(raw)
  return { ids: new Set(), through: Number.isFinite(through) && through > 0 ? through : 0 }
}

function NoticeLink({ notice, open, showTime = false, unread = false }: {
  notice: TaskNotification; open: () => void; showTime?: boolean; unread?: boolean
}) {
  const Icon = icons[notice.kind]
  return <a href={taskNotificationPath(notice).slice(1)} className={`task-notice task-notice--${notice.kind}${unread ? ' task-notice--unread' : ''}`} onClick={open}>
    {showTime && <i className={`task-notice-indicator${unread ? ' task-notice-indicator--unread' : ''}`} aria-hidden="true" />}
    <Icon size={17} aria-hidden="true" />
    <span><strong>{notice.code && Object.hasOwn(noticeKeys, notice.code) ? tr(noticeKeys[notice.code]) : notice.label}</strong><span>{notice.title}</span>
      {(notice.stage || notice.detail) && <small>{[notice.stage, notice.detail].filter(Boolean).join(' · ')}</small>}
      {showTime && unread && <i className="task-notice-sr">{tr('tasks.notificationUnread')}</i>}
    </span>
    {showTime && <time dateTime={notice.at}>{dateTime(notice.at)}</time>}
  </a>
}

export function TaskNotifications({ dataDirectory }: { dataDirectory: string }) {
  const readKey = useMemo(() => storageKeys.taskNoticesRead(dataDirectory), [dataDirectory])
  const [readState, setReadState] = useState(() => parseReadState(readStored(readKey)))
  const [notices, setNotices] = useState<TaskNotification[]>([])
  const [toasts, setToasts] = useState<TaskNotification[]>([])
  const details = useRef<HTMLDetailsElement>(null)

  useEffect(() => {
    const closeOnOutsideClick = (event: MouseEvent) => {
      const panel = details.current
      if (panel?.open && !event.composedPath().includes(panel)) panel.open = false
    }
    document.addEventListener('click', closeOnOutsideClick, true)
    return () => document.removeEventListener('click', closeOnOutsideClick, true)
  }, [])

  useEffect(() => {
    const id = crypto.randomUUID()
    const url = `/api/task-notifications/${id}`
    let stream: EventSource | undefined
    let disposed = false
    let revision = 0
    let available = new Set<number>()
    const report = (active: boolean, delivered?: number) => fetch(url, { method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: ++revision, active, delivered }) }).then(response => {
        if (response.status === 401) checkStreamSession()
        return response
      })
    const presence = () => { if (stream?.readyState === EventSource.OPEN) void report(foreground()).catch(() => {}) }
    const leave = () => navigator.sendBeacon(url, new Blob([JSON.stringify({ revision: ++revision, active: false })], { type: 'application/json' }))
    const stop = managedStream(() => {
      stream = new EventSource(`/api/task-notifications/events?client=${id}`)
      stream.addEventListener('open', () => { workspaceConnection(true); presence() })
      stream.addEventListener('error', () => workspaceConnection(false))
      stream.addEventListener('workspace', event => workspaceChanged(JSON.parse(event.data)))
      stream.addEventListener('notices', event => {
        const next = JSON.parse(event.data) as TaskNotification[]
        available = new Set(next.map(item => item.id))
        setNotices(next)
        setToasts(current => current.filter(item => available.has(item.id)))
      })
      stream.addEventListener('delivery', event => {
        if (!foreground()) return
        const notice = JSON.parse(event.data) as TaskNotification
        void report(true, notice.id).then(response => response.ok && response.json()).then(result => {
          if (disposed || !result?.accepted || !available.has(notice.id)) return
          setToasts(current => [notice, ...current.filter(item => item.id !== notice.id)].slice(0, 3))
        }).catch(() => {})
      })
      return stream
    })
    const timer = window.setInterval(() => { if (foreground()) presence() }, 5000)
    window.addEventListener('focus', presence)
    window.addEventListener('blur', presence)
    window.addEventListener('pageshow', presence)
    window.addEventListener('pagehide', leave)
    document.addEventListener('visibilitychange', presence)
    return () => {
      disposed = true
      stop()
      workspaceConnection(false)
      window.clearInterval(timer)
      window.removeEventListener('focus', presence)
      window.removeEventListener('blur', presence)
      window.removeEventListener('pageshow', presence)
      window.removeEventListener('pagehide', leave)
      document.removeEventListener('visibilitychange', presence)
    }
  }, [])

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === readKey.current || event.key === readKey.legacy) setReadState(parseReadState(event.newValue))
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [readKey])

  useEffect(() => {
    if (!toasts.length) return
    const timer = window.setTimeout(() => setToasts([]), 8000)
    return () => window.clearTimeout(timer)
  }, [toasts])

  useEffect(() => {
    if (!notices.length) return
    setReadState(current => {
      const next = new Set<number>()
      for (const notice of notices) if (current.ids.has(notice.id) || notice.id <= current.through) next.add(notice.id)
      const unchanged = current.through === 0 && next.size === current.ids.size && [...next].every(id => current.ids.has(id))
      if (unchanged) return current
      const sorted = [...next].sort((a, b) => a - b).slice(-200)
      writeStored(readKey, JSON.stringify(sorted))
      return { ids: new Set(sorted), through: 0 }
    })
  }, [notices, readKey, readState.through])

  const isRead = (id: number) => readState.ids.has(id) || id <= readState.through
  function markRead(ids: number[]) {
    if (!ids.length) return
    setReadState(current => {
      const next = new Set<number>()
      if (notices.length) {
        for (const notice of notices) if (current.ids.has(notice.id) || notice.id <= current.through) next.add(notice.id)
      } else {
        for (const id of current.ids) next.add(id)
      }
      for (const id of ids) next.add(id)
      const sorted = [...next].sort((a, b) => a - b).slice(-200)
      writeStored(readKey, JSON.stringify(sorted))
      return { ids: new Set(sorted), through: 0 }
    })
  }

  const sortedNotices = useMemo(() => [...notices].sort((a, b) => b.id - a.id), [notices])
  const unreadNotices = sortedNotices.filter(item => !isRead(item.id))
  const orderedNotices = [...unreadNotices, ...sortedNotices.filter(item => isRead(item.id))]
  const count = sortedNotices.filter(item => item.kind === 'action' || !isRead(item.id)).length
  const countOverflow = count > 99

  function openNotice(notice: TaskNotification) {
    markRead([notice.id])
    if (details.current) details.current.open = false
  }

  return <div className="task-notifications">
    <details ref={details} onKeyDown={event => {
      if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus() }
    }}>
      <summary aria-label={count ? tr('tasks.notificationCount', { count: count }) : tr('tasks.taskNotifications')} title={tr('tasks.taskNotifications')}>
        <Bell size={17} aria-hidden="true" />
        {count > 0 && <span className={`topbar-badge topbar-badge--brand task-notice-badge${countOverflow ? ' topbar-badge--overflow' : ''}`} aria-hidden="true">
          {countOverflow ? '99+' : count}
        </span>}
      </summary>
      <div className="task-notice-list">
        <div className="task-notice-head">
          <h2>{tr('tasks.taskNotifications')}</h2>
          <button type="button" className="icon-button task-notice-read-all" disabled={!unreadNotices.length}
            aria-label={tr('tasks.markAllNotificationsRead')} title={tr('tasks.markAllNotificationsRead')}
            onClick={() => markRead(unreadNotices.map(item => item.id))}><CheckCheck size={15} aria-hidden="true" /></button>
        </div>
        {!notices.length && <p className="caption">{tr('tasks.noNotifications')}</p>}
        {orderedNotices.length > 0 && <div className="task-notice-items">
          {orderedNotices.map(notice => <NoticeLink key={notice.id} notice={notice} showTime unread={!isRead(notice.id)} open={() => openNotice(notice)} />)}
        </div>}
      </div>
    </details>
    <div className="task-notice-toasts" aria-live="polite">
      {toasts.map(notice => <div className="task-notice-toast" key={notice.id}>
        <NoticeLink notice={notice} open={() => { markRead([notice.id]); setToasts(current => current.filter(item => item.id !== notice.id)) }} />
        <button type="button" aria-label={tr('tasks.collapseNotifications')} onClick={() => setToasts(current => current.filter(item => item.id !== notice.id))}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>)}
    </div>
  </div>
}
