import { Fragment, isValidElement, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactElement, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check } from 'lucide-react'

export type SelectOption = { value: string; label: string; icon?: ReactNode; disabled?: boolean }
export type SelectGroup = { label: string; options: SelectOption[] }
export type SelectItem = SelectOption | SelectGroup

export type SelectChangeEvent = { target: { value: string }; currentTarget: { value: string } }

export type SelectProps = {
  value?: string | number | null
  defaultValue?: string
  onChange?: (event: SelectChangeEvent) => void
  onValueChange?: (value: string) => void
  options?: SelectItem[]
  children?: ReactNode
  placeholder?: string
  trigger?: ReactNode
  disabled?: boolean
  required?: boolean
  autoFocus?: boolean
  className?: string
  id?: string
  name?: string
  title?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-describedby'?: string
}

type RenderedGroup = {
  key: string
  label?: string
  labelId?: string
  items: { option: SelectOption; index: number }[]
}

function isGroup(item: SelectItem): item is SelectGroup {
  return 'options' in item
}

function readNativeItems(select: HTMLSelectElement): SelectItem[] {
  const items: SelectItem[] = []
  for (const node of Array.from(select.children)) {
    if (node instanceof HTMLOptGroupElement) {
      const options: SelectOption[] = Array.from(node.children)
        .filter((child): child is HTMLOptionElement => child instanceof HTMLOptionElement)
        .map(option => ({ value: option.value, label: option.text, disabled: option.matches(':disabled') }))
      if (options.length) items.push({ label: node.label || node.textContent?.trim() || '', options })
    } else if (node instanceof HTMLOptionElement) {
      const option: SelectOption = { value: node.value, label: node.text, disabled: node.matches(':disabled') }
      const last = items.at(-1)
      if (last && isGroup(last)) last.options.push(option)
      else items.push({ label: '', options: [option] })
    }
  }
  return items
}

function itemValues(items: SelectItem[]): string[] {
  return items.flatMap(item => isGroup(item) ? item.options.map(option => option.value) : [item.value])
}

type OptionElementProps = { value?: unknown; label?: string; disabled?: boolean; children?: ReactNode }

function flattenOptionText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flattenOptionText).join('')
  if (isValidElement(node)) return flattenOptionText((node.props as OptionElementProps).children)
  return ''
}

// The native option.text IDL attribute strips and collapses ASCII whitespace.
function optionText(node: ReactNode) {
  return flattenOptionText(node).replace(/[\t\n\f\r ]+/g, ' ').trim()
}

function reactOption(props: OptionElementProps, inheritedDisabled: boolean): SelectOption {
  const label = optionText(props.children)
  return {
    value: props.value !== undefined && props.value !== null ? String(props.value) : label,
    label,
    disabled: inheritedDisabled || !!props.disabled,
  }
}

function readReactOptions(nodes: ReactNode, inheritedDisabled: boolean): SelectOption[] {
  const options: SelectOption[] = []
  const visit = (node: ReactNode, disabled: boolean) => {
    if (node === null || node === undefined || typeof node === 'boolean'
      || typeof node === 'string' || typeof node === 'number') return
    if (Array.isArray(node)) { for (const child of node) visit(child, disabled); return }
    if (!isValidElement(node)) return
    const element = node as ReactElement<OptionElementProps>
    if (element.type === Fragment) { visit(element.props.children, disabled); return }
    if (element.type === 'optgroup') { visit(element.props.children, disabled || !!element.props.disabled); return }
    if (element.type === 'option') options.push(reactOption(element.props, disabled))
  }
  visit(nodes, inheritedDisabled)
  return options
}

/**
 * Legacy `children` are plain option/optgroup elements most of the time. Reading them
 * during the first render keeps the trigger label (and therefore toolbar wrapping)
 * stable before the hidden native select is mirrored on commit; helper components
 * that produce options still synchronize from the native select afterwards.
 */
function readReactItems(children: ReactNode): SelectItem[] {
  const items: SelectItem[] = []
  const visit = (node: ReactNode) => {
    if (node === null || node === undefined || typeof node === 'boolean'
      || typeof node === 'string' || typeof node === 'number') return
    if (Array.isArray(node)) { for (const child of node) visit(child); return }
    if (!isValidElement(node)) return
    const element = node as ReactElement<OptionElementProps>
    if (element.type === Fragment) { visit(element.props.children); return }
    if (element.type === 'optgroup') {
      const options = readReactOptions(element.props.children, !!element.props.disabled)
      const label = element.props.label ? String(element.props.label) : flattenOptionText(element.props.children).trim()
      if (options.length) items.push({ label, options })
      return
    }
    if (element.type === 'option') {
      const option = reactOption(element.props, false)
      const last = items.at(-1)
      if (last && isGroup(last)) last.options.push(option)
      else items.push({ label: '', options: [option] })
    }
  }
  visit(children)
  return items
}

/**
 * Custom select with icon support in both the trigger and the option list.
 * Structured `options` carry icons; legacy `children` (native option/optgroup nodes,
 * including option helper components) are mirrored from a hidden native select.
 * The menu uses the popover API so it escapes dialog and scroll clipping.
 */
export function Select(props: SelectProps) {
  const {
    value: valueProp, defaultValue, onChange, onValueChange, options, children, placeholder, trigger,
    disabled, required, autoFocus, className, id, name, title,
    'aria-label': ariaLabel, 'aria-labelledby': ariaLabelledBy, 'aria-describedby': ariaDescribedBy,
  } = props
  const generatedId = useId()
  const listId = `${generatedId}-list`
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const nativeRef = useRef<HTMLSelectElement>(null)
  const scrollActiveRef = useRef(false)
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const controlled = valueProp !== undefined && valueProp !== null
  const controlledValue = controlled ? String(valueProp) : ''
  const initial = useRef<{ items: SelectItem[]; signature: string } | undefined>(undefined)
  if (initial.current === undefined) {
    const items = children === undefined ? [] : readReactItems(children)
    initial.current = { items, signature: JSON.stringify(items) }
  }
  const [domItems, setDomItems] = useState<SelectItem[]>(() => initial.current!.items)
  const domSignature = useRef(initial.current.signature)
  const [formId, setFormId] = useState<string>()
  const [uncontrolled, setUncontrolled] = useState<string | undefined>(() => {
    if (controlled || children === undefined) return undefined
    const values = itemValues(initial.current!.items)
    return defaultValue !== undefined && values.includes(defaultValue) ? defaultValue : values[0]
  })
  const items = options ?? domItems
  const currentValue = controlled ? controlledValue : uncontrolled ?? ''

  // Keep native form constraint validation for required selects without adding another labelled control.
  useLayoutEffect(() => {
    if (!required) return
    const form = triggerRef.current?.closest('form')
    if (!form) return
    if (!form.id) form.id = `${generatedId}-form`
    setFormId(current => current === form.id ? current : form.id)
  })

  // Mirror legacy option children from a hidden select outside the label so labels stay unambiguous.
  useLayoutEffect(() => {
    if (children === undefined) return
    const select = nativeRef.current
    if (!select) return
    const next = readNativeItems(select)
    const signature = JSON.stringify(next)
    if (signature !== domSignature.current) {
      domSignature.current = signature
      setDomItems(next)
    }
    if (!controlled && (uncontrolled === undefined || !itemValues(next).includes(uncontrolled))) {
      setUncontrolled(select.value)
    }
  })

  const flat: SelectOption[] = []
  const groups: RenderedGroup[] = []
  for (const [groupIndex, item] of items.entries()) {
    if (isGroup(item)) {
      if (!item.options.length) continue
      groups.push({
        key: `group-${groupIndex}`,
        label: item.label,
        labelId: `${generatedId}-group-${groupIndex}`,
        items: item.options.map(option => {
          const index = flat.length
          flat.push(option)
          return { option, index }
        }),
      })
    } else {
      const index = flat.length
      flat.push(item)
      const current = groups.at(-1)
      if (current && !current.label) current.items.push({ option: item, index })
      else groups.push({ key: `option-${groupIndex}`, items: [{ option: item, index }] })
    }
  }
  const selected = flat.find(option => option.value === currentValue)
  const selectedIndex = flat.findIndex(option => option.value === currentValue)
  const enabledIndexes = flat.flatMap((option, index) => option.disabled ? [] : [index])

  function moveActive(direction: 1 | -1) {
    if (!enabledIndexes.length) return
    scrollActiveRef.current = true
    const position = enabledIndexes.indexOf(activeIndex)
    if (position < 0) {
      setActiveIndex(direction > 0 ? enabledIndexes[0]! : enabledIndexes.at(-1)!)
      return
    }
    const next = Math.min(Math.max(0, position + direction), enabledIndexes.length - 1)
    setActiveIndex(enabledIndexes[next]!)
  }

  function openMenu(start?: number) {
    if (disabled) return
    const selectedEnabled = selectedIndex >= 0 && !flat[selectedIndex]?.disabled
    scrollActiveRef.current = true
    setActiveIndex(start ?? (selectedEnabled ? selectedIndex : enabledIndexes[0] ?? -1))
    setOpen(true)
  }

  function choose(option: SelectOption) {
    if (option.disabled) return
    const next = option.value
    if (!controlled) setUncontrolled(next)
    if (next !== currentValue) {
      onValueChange?.(next)
      onChange?.({ target: { value: next }, currentTarget: { value: next } })
    }
    setOpen(false)
    triggerRef.current?.focus()
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        if (open) moveActive(1)
        else openMenu()
        break
      case 'ArrowUp':
        event.preventDefault()
        if (open) moveActive(-1)
        else openMenu()
        break
      case 'Home':
        if (open) {
          event.preventDefault()
          scrollActiveRef.current = true
          setActiveIndex(enabledIndexes[0] ?? -1)
        }
        break
      case 'End':
        if (open) {
          event.preventDefault()
          scrollActiveRef.current = true
          setActiveIndex(enabledIndexes.at(-1) ?? -1)
        }
        break
      case 'Enter':
      case ' ':
        event.preventDefault()
        if (open) {
          const option = flat[activeIndex]
          if (option) choose(option)
        } else openMenu()
        break
      case 'Tab':
        if (open) setOpen(false)
        break
      default:
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const search = event.key.toLowerCase()
          const ordered = open
            ? [...enabledIndexes.filter(index => index > activeIndex), ...enabledIndexes.filter(index => index <= activeIndex)]
            : enabledIndexes
          const match = ordered.find(index => flat[index]!.label.toLowerCase().startsWith(search))
          if (match !== undefined) {
            event.preventDefault()
            if (open) { scrollActiveRef.current = true; setActiveIndex(match) }
            else openMenu(match)
          }
        }
    }
  }

  useEffect(() => {
    if (disabled && open) setOpen(false)
  }, [disabled, open])

  useEffect(() => {
    if (!open) return
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const closeEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', closeOutside, true)
    document.addEventListener('keydown', closeEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside, true)
      document.removeEventListener('keydown', closeEscape)
    }
  }, [open])

  useLayoutEffect(() => {
    const menu = menuRef.current
    const triggerNode = triggerRef.current
    if (!menu || !triggerNode) return
    if (!open) {
      if (menu.matches(':popover-open')) menu.hidePopover()
      return
    }
    if (!menu.matches(':popover-open')) menu.showPopover()

    let frame = 0
    const position = () => {
      const rect = triggerNode.getBoundingClientRect()
      const gap = 4
      const inset = 8
      const maxHeight = 320
      menu.style.minWidth = `${rect.width}px`
      const desiredHeight = menu.scrollHeight
      const availableBelow = window.innerHeight - rect.bottom - gap - inset
      const availableAbove = rect.top - gap - inset
      const placeAbove = availableBelow < Math.min(desiredHeight, 200) && availableAbove > availableBelow
      menu.style.maxHeight = `${Math.max(0, Math.min(maxHeight, placeAbove ? availableAbove : availableBelow))}px`
      const width = menu.offsetWidth
      const height = menu.offsetHeight
      menu.style.left = `${Math.max(inset, Math.min(rect.left, window.innerWidth - width - inset))}px`
      const preferredTop = placeAbove ? rect.top - gap - height : rect.bottom + gap
      menu.style.top = `${Math.max(inset, Math.min(preferredTop, window.innerHeight - inset - height))}px`
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(position)
    }
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menu.contains(event.target)) return
      schedule()
    }
    position()
    if (scrollActiveRef.current) {
      scrollActiveRef.current = false
      menu.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' })
    }
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, activeIndex, items])

  const label = selected?.label ?? placeholder ?? ''

  return <span className={`ui-select${open ? ' is-open' : ''}${disabled ? ' is-disabled' : ''}${className ? ` ${className}` : ''}`}
    data-select-menu-open={open ? '' : undefined}>
    <button ref={triggerRef} type="button" id={id} className="ui-select-trigger" role="combobox" data-value={currentValue}
      title={title} aria-haspopup="listbox" aria-expanded={open} aria-controls={listId}
      aria-label={ariaLabel} aria-labelledby={ariaLabelledBy} aria-describedby={ariaDescribedBy} aria-required={required || undefined}
      aria-activedescendant={open && activeIndex >= 0 ? `${listId}-opt-${activeIndex}` : undefined}
      disabled={disabled} autoFocus={autoFocus} onClick={() => { if (open) setOpen(false); else openMenu() }} onKeyDown={handleKeyDown}>
      {trigger ?? <>
        {selected?.icon && <span className="ui-select-icon">{selected.icon}</span>}
        <span className="ui-select-value">{label}</span>
      </>}
    </button>
    {name !== undefined && <input type="hidden" name={name} value={currentValue} />}
    {required && formId && typeof document !== 'undefined' && createPortal(
      <input className="u-visually-hidden" form={formId} tabIndex={-1} aria-hidden="true" required
        value={currentValue} onChange={() => {}} />, document.body)}
    {children !== undefined && typeof document !== 'undefined' && createPortal(
      <select ref={nativeRef} hidden aria-hidden="true" tabIndex={-1} defaultValue={controlled ? undefined : defaultValue} onChange={() => {}}>
        {children}
      </select>, document.body)}
    <div ref={menuRef} id={listId} popover="manual" className="ui-select-menu" role="listbox">
      {groups.map(group => {
        const optionNodes = group.items.map(({ option, index }) => {
          const active = activeIndex === index
          const current = option.value === currentValue
          return <button key={`${option.value}-${index}`} type="button" id={`${listId}-opt-${index}`} role="option"
            data-value={option.value}
            className={`ui-select-option${active ? ' is-active' : ''}${current ? ' is-selected' : ''}`}
            aria-selected={current} aria-disabled={option.disabled || undefined} disabled={option.disabled}
            onMouseDown={event => event.preventDefault()} onMouseEnter={() => { if (!option.disabled) setActiveIndex(index) }}
            onClick={() => choose(option)}>
            {option.icon && <span className="ui-select-icon">{option.icon}</span>}
            <span className="ui-select-option-label">{option.label}</span>
            {current && <Check className="ui-select-check" size={14} aria-hidden="true" />}
          </button>
        })
        return group.label
          ? <div key={group.key} role="group" aria-labelledby={group.labelId} className="ui-select-group">
              <div id={group.labelId} className="ui-select-group-label">{group.label}</div>
              {optionNodes}
            </div>
          : <div key={group.key} className="ui-select-group">{optionNodes}</div>
      })}
    </div>
  </span>
}
