import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KeyRound } from 'lucide-react'
import { tr } from './i18n/index.ts'
import { confirmSession, reportActivity, restored, sessionRequest } from './management-session.ts'
import { App } from './App.tsx'

const Workspace = memo(App)

type Prompt = 'initial' | 'confirm' | 'repair'

export function ManagementAccess() {
  useTranslation()
  const [active, setActive] = useState(false)
  const [prompt, setPrompt] = useState<Prompt>()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const channel = useRef<BroadcastChannel | null>(null)
  const confirming = prompt === 'confirm'
  function connected() {
    dialog.current?.close()
    setPrompt(undefined)
    setFailed(false)
    setActive(true)
    restored()
  }
  useLayoutEffect(() => {
    const modal = dialog.current
    if (!modal) return
    const previous = document.activeElement
    const field = previous instanceof HTMLInputElement || previous instanceof HTMLTextAreaElement ? previous : null
    const start = field?.selectionStart
    const end = field?.selectionEnd
    const direction = field?.selectionDirection
    modal.showModal()
    return () => {
      modal.close()
      if (!(previous instanceof HTMLElement) || !previous.isConnected) return
      previous.focus({ preventScroll: true })
      if (field && start != null && end != null && field.selectionStart != null) field.setSelectionRange(start, end, direction ?? undefined)
    }
  }, [!!prompt])
  useEffect(() => {
    const expired = (event: Event) => setPrompt((event as CustomEvent<boolean>).detail ? 'confirm' : 'repair')
    window.addEventListener('octoday-expired', expired)
    const controller = new AbortController()
    const { signal } = controller
    const check = async (initial: boolean) => {
      try {
        const response = await sessionRequest(undefined, signal)
        if (signal.aborted) return
        if (response.ok) connected()
        else if (initial) setPrompt('initial')
      } catch { if (initial && !signal.aborted) setPrompt('initial') }
    }
    void check(true)
    const tabs = typeof BroadcastChannel === 'function' ? new BroadcastChannel('octoday-management') : null
    channel.current = tabs
    if (tabs) tabs.onmessage = () => void check(false)
    return () => {
      controller.abort()
      tabs?.close()
      window.removeEventListener('octoday-expired', expired)
    }
  }, [])
  useEffect(() => {
    if (!active || prompt) return
    let last = 0
    const activity = (event: Event) => {
      if (!event.isTrusted || document.hidden || Date.now() - last < 60_000) return
      last = Date.now()
      void reportActivity().catch(() => { last = 0 })
    }
    const events = ['pointerdown', 'keydown', 'input', 'wheel', 'touchmove']
    for (const event of events) window.addEventListener(event, activity, { passive: true, capture: true })
    return () => { for (const event of events) window.removeEventListener(event, activity, true) }
  }, [active, prompt])

  return <>
    {active && <Workspace />}
    {prompt && <dialog ref={dialog} onCancel={event => event.preventDefault()} className="management-pair" aria-labelledby="pair-heading" aria-describedby="pair-help">
      <form onSubmit={async event => {
        event.preventDefault()
        if (busy) return
        const code = String(new FormData(event.currentTarget).get('code') ?? '').trim()
        setBusy(true)
        try {
          const response = confirming ? await confirmSession() : await sessionRequest({ code })
          if (!response.ok) {
            if (confirming && response.status === 401) {
              if ((await sessionRequest()).ok) { connected(); return }
              setPrompt('repair')
              setFailed(false)
            } else setFailed(true)
            return
          }
          connected()
          channel.current?.postMessage('paired')
        } catch { setFailed(true) } finally { setBusy(false) }
      }}>
        <header className="management-pair-head">
          <span className="section-icon" aria-hidden="true"><KeyRound size={20} /></span>
          <div>
            <h2 id="pair-heading">{prompt === 'initial' ? tr('common.pairTitle') : tr('common.resumeTitle')}</h2>
            <p id="pair-help">{confirming ? tr('common.resumeHelp') : prompt === 'repair' ? tr('common.repairHelp') : tr('common.pairHelp')}</p>
          </div>
        </header>
        {!confirming && <label className="field">{tr('common.pairCode')}<input autoFocus required type="password" name="code" autoComplete="off" /></label>}
        <p role="status" className={failed ? 'is-fail' : undefined}>{failed ? tr('common.pairFailed') : ''}</p>
        <button className="button primary" disabled={busy}>{prompt === 'initial' ? tr('common.pairAction') : tr('common.resumeAction')}</button>
      </form>
    </dialog>}
  </>
}
