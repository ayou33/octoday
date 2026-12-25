import { tr } from '../i18n/index.ts'
import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowDownToLine, ArrowUpToLine } from 'lucide-react'

export function OutputReader({ viewKey, followInitially, initialAnchor, attemptScope, toolbar, children }: {
  viewKey: string; followInitially: boolean; initialAnchor?: string; attemptScope?: { expanded: boolean; onToggle: () => void }
  toolbar: (navigation: ReactNode) => ReactNode; children: ReactNode
}) {
  const viewport = useRef<HTMLDivElement>(null)
  const anchored = useRef('')
  const [scroll, setScroll] = useState({ viewKey, following: followInitially })
  const [layout, setLayout] = useState({ viewKey, scrollable: false })
  const following = scroll.viewKey === viewKey ? scroll.following : followInitially
  const scrollable = layout.viewKey === viewKey && layout.scrollable

  function measure() {
    const element = viewport.current
    if (!element) return
    const next = element.scrollHeight - element.clientHeight > 1
    setLayout(previous => previous.viewKey === viewKey && previous.scrollable === next ? previous : { viewKey, scrollable: next })
  }

  useLayoutEffect(() => {
    if (scroll.viewKey !== viewKey) setScroll({ viewKey, following: followInitially })
    const element = viewport.current
    if (!element) return
    const target = initialAnchor && anchored.current !== viewKey ? element.querySelector<HTMLElement>(initialAnchor) : null
    if (target) {
      anchored.current = viewKey
      element.scrollTop = Math.max(0, target.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop)
      setScroll(previous => previous.viewKey === viewKey && !previous.following ? previous : { viewKey, following: false })
      measure()
      return
    }
    if (following && element) element.scrollTop = element.scrollHeight
    measure()
  }, [children, followInitially, following, initialAnchor, scroll.viewKey, viewKey])

  useLayoutEffect(() => {
    const element = viewport.current
    if (!element) return
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(element)
    return () => observer?.disconnect()
  }, [viewKey])

  function jump(latest: boolean) {
    const element = viewport.current
    if (!element) return
    setScroll({ viewKey, following: latest })
    element.scrollTop = latest ? element.scrollHeight : 0
  }

  const followingActive = following && scrollable

  return <>
    {toolbar(<div className="output-navigation" role="group" aria-label={tr('run.outputControls')}>
      {attemptScope && <button type="button" className="output-scope-toggle" aria-pressed={attemptScope.expanded}
        title={attemptScope.expanded ? tr('run.backToTurn') : tr('run.viewFullAttempt')} onClick={attemptScope.onToggle}>{tr('run.fullAttempt')}</button>}
      <button type="button" aria-label={tr('run.jumpToStart')} title={tr('run.jumpToStart')} disabled={!scrollable} onClick={() => jump(false)}><ArrowUpToLine size={15} /></button>
      <button type="button" aria-label={tr('run.jumpToLatest')} aria-pressed={followingActive} title={followingActive ? tr('run.followingLatestOutput') : tr('run.jumpToLatest')}
        disabled={!scrollable} className={followingActive ? 'following' : undefined} onClick={() => jump(true)}><ArrowDownToLine size={15} /></button>
    </div>)}
    <div key={viewKey} ref={viewport} className="output-viewport" role="region" aria-label={tr('run.output')} tabIndex={0} onScroll={event => {
      const element = event.currentTarget
      const next = element.scrollHeight - element.clientHeight - element.scrollTop <= 24
      if (following !== next) setScroll({ viewKey, following: next })
      measure()
    }}>{children}</div>
  </>
}
