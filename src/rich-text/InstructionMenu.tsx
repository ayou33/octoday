import type { InstructionChoice } from '../../shared/contracts.ts'
import { isSkill } from '../../shared/skills.ts'
import type { InstructionMenuGroup } from './instruction-menu.ts'

export function InstructionMenu({ groups, activeIndex, onSelect, onHover }: {
  groups: readonly InstructionMenuGroup[]
  activeIndex: number
  onSelect: (item: InstructionChoice) => void
  onHover: (index: number) => void
}) {
  let index = -1
  return <div className="instruction-menu" role="listbox" aria-label="指令菜单">
    {groups.length === 0 && <div className="instruction-menu-empty">没有匹配的指令</div>}
    {groups.map(group => <div className="instruction-menu-group" key={group.key} role="group" aria-label={group.label}>
      <div className="instruction-menu-label">{group.label}</div>
      {group.items.map(item => {
        index += 1
        const current = index
        return <button type="button" role="option" key={item.id} aria-selected={current === activeIndex}
          className={`instruction-menu-item${current === activeIndex ? ' is-active' : ''}`}
          onMouseDown={event => event.preventDefault()}
          onMouseEnter={() => onHover(current)}
          onClick={() => onSelect(item)}>
          <span className="instruction-menu-name">{isSkill(item) ? item.name : `/${item.name}`}</span>
          {isSkill(item) && item.title && item.title !== item.name && <span className="instruction-menu-title">{item.title}</span>}
          {item.description && <span className="instruction-menu-description">{item.description}</span>}
        </button>
      })}
    </div>)}
  </div>
}
