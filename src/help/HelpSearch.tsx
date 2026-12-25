import { tr } from '../i18n/index.ts'
import { ArrowDown, ArrowUp, Search, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'

// Match across inline formatting without rewriting React's text nodes.
function findMatches(content: HTMLElement, query: string) {
  const ranges: Range[] = []
  if (!query) return ranges
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  for (const block of content.querySelectorAll('h2, h3, p, .help-list li, .help-steps strong, summary, th, td, pre')) {
    const matches = (block.textContent ?? '').matchAll(pattern)
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    let node = walker.nextNode()
    let offset = 0
    function point(index: number): [Node, number] {
      while (node instanceof Text && offset + node.length < index) {
        offset += node.length
        node = walker.nextNode()
      }
      return [node!, index - offset]
    }
    for (const match of matches) {
      const range = new Range()
      range.setStart(...point(match.index))
      range.setEnd(...point(match.index + match[0].length))
      ranges.push(range)
    }
  }
  return ranges
}

function reveal(match: Range) {
  const target = match.startContainer.parentElement!
  const question = target.closest('details')
  if (question) question.open = true
  target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
  const viewport = target.closest('main')
  if (viewport) {
    const center = viewport.getBoundingClientRect().top + viewport.clientHeight / 2
    viewport.scrollBy({ top: match.getBoundingClientRect().top - center, behavior: 'instant' })
  }
}

export function HelpSearch() {
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<Range[]>([])
  const [index, setIndex] = useState(0)
  const active = matches[index]

  useLayoutEffect(() => {
    const layout = input.current!.closest<HTMLElement>('.help-layout')!
    const headers = document.querySelectorAll<HTMLElement>('.sidebar, .topbar')
    const observer = new ResizeObserver(() => {
      const header = Array.from(headers).findLast(el => el.offsetHeight)
      if (header) layout.style.setProperty('--help-top', header.offsetHeight + 'px')
    })
    headers.forEach(header => observer.observe(header))
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (!CSS.highlights || !matches.length) return
    CSS.highlights.set('help-match', new Highlight(...matches))
    return () => { CSS.highlights.delete('help-match') }
  }, [matches])

  useLayoutEffect(() => {
    if (!active) return
    reveal(active)
    if (CSS.highlights) CSS.highlights.set('help-current', new Highlight(active))
    else {
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(active)
    }
    return () => {
      if (CSS.highlights) CSS.highlights.delete('help-current')
      else window.getSelection()?.removeAllRanges()
    }
  }, [active])

  function search(value: string) {
    setQuery(value)
    setIndex(0)
    setMatches(findMatches(document.querySelector<HTMLElement>('.help-content')!, value.trim()))
  }

  function move(step: number) {
    if (matches.length === 1) reveal(active)
    else if (matches.length) setIndex(current => (current + step + matches.length) % matches.length)
  }

  return <div role="search" aria-label={tr('help.helpArticles')} className="panel help-search">
    <Search size={17} aria-hidden="true" />
    <input ref={input} type="search" aria-label={tr('help.searchHelp')} placeholder={tr('help.searchHelp')} value={query}
      onChange={event => {
        if ((event.nativeEvent as InputEvent).isComposing) setQuery(event.target.value)
        else search(event.target.value)
      }}
      onCompositionEnd={event => search(event.currentTarget.value)}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Enter') {
          event.preventDefault()
          move(event.shiftKey ? -1 : 1)
        }
        if (event.key === 'Escape') search('')
      }} />
    <span role="status">{query.trim() && (matches.length ? `${index + 1} / ${matches.length}` : tr('help.noMatches'))}</span>
    <button type="button" className="icon-button" aria-label={tr('help.previous')} title={tr('help.previousShiftEnter')} disabled={!matches.length} onClick={() => move(-1)}><ArrowUp size={15} /></button>
    <button type="button" className="icon-button" aria-label={tr('help.next')} title={tr('help.nextEnter')} disabled={!matches.length} onClick={() => move(1)}><ArrowDown size={15} /></button>
    {query && <button type="button" className="icon-button" aria-label={tr('help.clearSearch')} title={tr('help.clearSearchEsc')} onClick={() => { search(''); input.current?.focus() }}><X size={15} /></button>}
  </div>
}
