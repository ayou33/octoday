import { tr } from '../i18n/index.ts'
import { Component, Suspense } from 'react'
import type { ReactNode } from 'react'
import { ErrorLine } from './ui.tsx'

export class PageBoundary extends Component<{ label: string; children: ReactNode }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return <Suspense fallback={<div className="loading" role="status">{tr('components.loadingPage', { page: this.props.label })}</div>}>
      {this.props.children}
    </Suspense>
    return <div className="loading stack">
      <ErrorLine text={tr('components.couldNotLoadThisPageReload')} />
      <div><button className="button" onClick={() => window.location.reload()}>{tr('components.reload')}</button></div>
    </div>
  }
}
