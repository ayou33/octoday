import { Fragment, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

export function ScopeSeparator() {
  return <ChevronRight className="scope-sep" size="0.9em" aria-hidden="true" />
}

export function ScopePath({ items, className }: { items: (ReactNode | null | undefined | false)[]; className?: string }) {
  const visible = items.filter(Boolean)
  return <span className={className ? `scope-path ${className}` : 'scope-path'}>
    {visible.map((item, index) => <Fragment key={index}>
      {index > 0 && <>{' '}<ScopeSeparator />{' '}</>}
      {item}
    </Fragment>)}
  </span>
}
