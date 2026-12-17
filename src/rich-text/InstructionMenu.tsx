import { tr } from '../i18n/index.ts'
import { instructionDisplayDescription } from '../i18n/labels.ts'
import { useLayoutEffect } from 'react'
import { useInstructionPopover } from './useInstructionPopover.ts'
import type { InstructionChoice } from '../../shared/contracts.ts'
import { isSkill } from '../../shared/skills.ts'
import type { InstructionMenuGroup } from './instruction-menu.ts'

export function InstructionMenu({ anchor, groups, activeIndex, onSelect, onHover }: {
  anchor: () => { left: number; top: number; bottom: number } | undefined
  groups: readonly InstructionMenuGroup[]
  activeIndex: number
  onSelect: (item: InstructionChoice) => void
  onHover: (index: number) => void
}) {
  const ref = useInstructionPopover(anchor, 260, 5)
  useLayoutEffect(() => {
    ref.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, ref])
  let index = -1
  return <div ref={ref} popover="manual" className="instruction-menu" role="listbox" aria-label={tr('richText.commandMenu')}>
    {groups.length === 0 && <div className="instruction-menu-empty">{tr('richText.noMatchingCommands')}</div>}
    {groups.map(group => <div className="instruction-menu-group" key={group.key} role="group" aria-label={group.label}>
      <div className="instruction-menu-label">{group.label}</div>
      {group.items.map(item => {
        index += 1
        const current = index
        const description = instructionDisplayDescription(item)
        return <button type="button" role="option" key={item.id} aria-selected={current === activeIndex}
          className={`instruction-menu-item${current === activeIndex ? ' is-active' : ''}`}
          onMouseDown={event => event.preventDefault()}
          onMouseEnter={() => onHover(current)}
          onClick={() => onSelect(item)}>
          <span className="instruction-menu-name">{isSkill(item) ? item.name : `/${item.name}`}</span>
          {isSkill(item) && item.title && item.title !== item.name && <span className="instruction-menu-title">{item.title}</span>}
          {description && <span className="instruction-menu-description">{description}</span>}
        </button>
      })}
    </div>)}
  </div>
}
