import { tr } from '../i18n/index.ts'
import { inputCaret, useInstructionPopover } from './useInstructionPopover.ts'
import { useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import { parseInstructionCommands, resolveInstruction, snapshotInstructions } from '../../shared/instructions.ts'
import type { InstructionChoice } from '../../shared/contracts.ts'
import { isSkill, skillPathUnavailableNote } from '../../shared/skills.ts'

export function InstructionPreview({ text, instructions, projectId, className, host }: {
  host: RefObject<HTMLElement | null>
  text: string
  instructions: readonly InstructionChoice[]
  projectId?: string
  className?: string
}) {
  const snapshot = useMemo(() => snapshotInstructions(text, instructions, projectId), [text, instructions, projectId])
  const unknown = useMemo(() => {
    const found = new Map<string, string>()
    for (const command of parseInstructionCommands(text)) {
      if (!resolveInstruction(command.name, instructions, projectId)) found.set(command.name, `/${command.name}`)
    }
    return [...found.values()]
  }, [text, instructions, projectId])
  const [anchor, setAnchor] = useState<(() => DOMRect | ReturnType<typeof inputCaret>) | null>(null)
  const panel = useInstructionPopover(() => anchor?.(), 260, 0)
  useLayoutEffect(() => setAnchor(null), [text])
  useLayoutEffect(() => {
    const element = host.current
    if (!element || !snapshot.instructions.length) return
    let hovered: Element | number | null = null
    const move = (event: MouseEvent) => {
      if (element.parentElement?.dataset.instructionMenuOpen) return close()
      if (element instanceof HTMLInputElement) {
        for (const item of snapshot.instructions) {
          const left = inputCaret(element, item.start).left
          if (event.clientX >= left && event.clientX <= inputCaret(element, item.start + item.name.length + 1).left) {
            if (hovered === item.start && panel.current) return
            hovered = item.start
            setAnchor(() => () => inputCaret(element, item.start))
            return
          }
        }
      } else {
        const mark = (event.target as Element).closest('.rich-command')
        if (mark) {
          if (hovered === mark && panel.current) return
          hovered = mark
          setAnchor(() => () => mark.getBoundingClientRect())
          return
        }
      }
      setAnchor(null)
    }
    const leave = (event: MouseEvent) => {
      if (!panel.current?.contains(event.relatedTarget as Node | null)) setAnchor(null)
    }
    const close = () => setAnchor(null)
    element.addEventListener('mousemove', move)
    element.addEventListener('mouseleave', leave)
    element.addEventListener('keydown', close)
    element.addEventListener('scroll', close, true)
    return () => {
      element.removeEventListener('mousemove', move)
      element.removeEventListener('mouseleave', leave)
      element.removeEventListener('keydown', close)
      element.removeEventListener('scroll', close, true)
    }
  }, [host, panel, snapshot])
  if (!anchor && !unknown.length) return null
  return <div className={`instruction-preview${className ? ' ' + className : ''}`}>
    {!!unknown.length && <span>{tr('richText.unregisteredCommand')} {unknown.join('、')} {tr('richText.willBeSentAsPlainText')}</span>}
    {anchor && <div ref={panel} popover="manual" className="instruction-preview-body" onMouseLeave={() => setAnchor(null)}>
      {!!snapshot.instructions.length && <ul className="instruction-preview-list">
        {snapshot.instructions.map((item, index) => <li key={`${item.start}-${item.name}-${index}`}>
          <div className="instruction-preview-heading">
            <strong>{item.source === 'skill' ? tr('richText.skillName', { name: item.name }) : `/${item.name}`}</strong>
            {item.source === 'skill' && item.title && item.title !== item.name && <span>{item.title}</span>}
          </div>
          {item.args && <span className="instruction-preview-args">{tr('richText.arguments')}{item.args}</span>}
          <pre className="instruction-preview-body-text">{item.body || (item.source === 'skill' ? tr('config.noDescription') : '')}</pre>
          {item.source === 'skill' && <>
            <span className="instruction-preview-args">{tr('richText.source')}{item.path}</span>
            {item.truncated && <p className="instruction-preview-hint">{tr('richText.descriptionTruncated')}</p>}
            {item.pathReadable !== true && <p className="instruction-preview-hint">{skillPathUnavailableNote}</p>}
          </>}
        </li>)}
      </ul>}
      {!!snapshot.instructions.length && <div className="instruction-preview-final">
        <span>{tr('richText.textSentToTheAgent')}</span>
        <pre>{snapshot.injected}</pre>
      </div>}
    </div>}
  </div>
}
