import { tr } from '../i18n/index.ts'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { links } from './links.ts'
import { RichImagePreview } from './RichImagePreview.tsx'
import { Fragment, Schema, Slice } from 'prosemirror-model'
import type { Node as EditorNode } from 'prosemirror-model'
import { EditorState, Plugin, TextSelection } from 'prosemirror-state'
import { Decoration, DecorationSet, EditorView } from 'prosemirror-view'
import { baseKeymap } from 'prosemirror-commands'
import { keymap } from 'prosemirror-keymap'
import { history, redo, undo } from 'prosemirror-history'
import 'prosemirror-view/style/prosemirror.css'
import '../styles/rich-text.css'
import { goalImageTypes, inlineParts, maxGoalImageBytes, maxGoalImages } from '../../shared/goal-images.ts'
import { resolveInstructionCommands } from '../../shared/instructions.ts'
import type { InstructionChoice } from '../../shared/contracts.ts'
import { isSkill } from '../../shared/skills.ts'
import type { RichImage, RichTextValue } from './RichTextContent.tsx'
import { InstructionMenu } from './InstructionMenu.tsx'
import { InstructionPreview } from './InstructionPreview.tsx'
import { flattenInstructionGroups, instructionDeletion, instructionMenuGroups, slashQuery } from './instruction-menu.ts'
import { pastedImageUrl } from './image-url.ts'
import { ErrorLine } from '../components/ui.tsx'

const schema = new Schema({ nodes: {
  doc: { content: 'inline*', whitespace: 'pre' },
  text: { group: 'inline' },
  image: { inline: true, group: 'inline', atom: true, draggable: false,
    attrs: { id: {}, src: {}, file: { default: null } },
    toDOM: node => ['span', { class: 'rich-image', contenteditable: 'false' },
      ['img', { src: node.attrs.src, alt: tr('richText.taskImage'), draggable: 'false', title: tr('richText.clickToPreview') }]] },
} })

function documentFrom(value: RichTextValue) {
  return schema.nodes.doc.create(null, inlineParts(value.text, value.images).map(part =>
    typeof part === 'string' ? schema.text(part) : schema.nodes.image.create(part)))
}

function documentValue(doc: EditorNode): RichTextValue {
  let text = ''
  const images: RichImage[] = []
  doc.forEach(node => {
    if (node.isText) text += node.text
    else images.push({ id: node.attrs.id, src: node.attrs.src, file: node.attrs.file, offset: text.length })
  })
  return { text, images }
}

function linkDecorations(doc: EditorNode) {
  const decorations: Decoration[] = []
  doc.forEach((node, pos) => {
    if (node.text) for (const link of links(node.text)) decorations.push(Decoration.inline(pos + link.start, pos + link.end,
      { nodeName: 'a', class: 'rich-link', href: link.href, title: link.href, target: '_blank', rel: 'noreferrer' }))
  })
  return DecorationSet.create(doc, decorations)
}

function commandDecorations(doc: EditorNode, instructions: readonly InstructionChoice[], projectId?: string) {
  if (!instructions.length) return []
  const decorations: Decoration[] = []
  const text = doc.textBetween(0, doc.content.size, '', '\uFFFC')
  for (const command of resolveInstructionCommands(text, instructions, projectId)) {
    const nameEnd = command.start + 1 + command.name.length
    decorations.push(Decoration.inline(command.start, nameEnd, { class: 'rich-command' }))
    if (!isSkill(command.instruction) && command.args) {
      decorations.push(Decoration.inline(command.argsStart, command.argsEnd, { class: 'rich-command-args' }))
    }
  }
  return decorations
}

export function RichTextInput({ label, placeholder, value, onChange, autoFocus = false, maxLength = 100_000, compact = false,
  trackEdits, hideHint = false, onModEnter, onModShiftEnter, instructions, projectId, action }: {
  trackEdits?: (edits: {start:number;end:number;insertLength:number}[])=>void
  label: string; placeholder: string; value: RichTextValue; onChange: (value: RichTextValue) => void; autoFocus?: boolean; maxLength?: number
  compact?: boolean; hideHint?: boolean; onModEnter?: () => void; onModShiftEnter?: () => void
  instructions?: readonly InstructionChoice[]; projectId?: string; action?: ReactNode
}) {
  const id = useId()
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const latest = useRef({ trackEdits, value, onChange, maxLength, onModEnter, onModShiftEnter, instructions, projectId })
  latest.current = { trackEdits, value, onChange, maxLength, onModEnter, onModShiftEnter, instructions, projectId }
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<string | null>(null)
  const [menu, setMenu] = useState<{ query: string; slashPos: number; to: number } | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const menuRef = useRef<{ query: string; slashPos: number; to: number } | null>(null)
  const activeRef = useRef(0)
  const dismissedRef = useRef<string | null>(null)
  const selectRef = useRef<(name: string) => void>(() => {})
  useLayoutEffect(() => {
    const closeMenu = () => {
      menuRef.current = null
      setMenu(null)
    }
    const updateMenu = (view: EditorView, state: EditorState) => {
      if (view.composing || !state.selection.empty) {
        if (menuRef.current) closeMenu()
        return
      }
      const from = state.selection.from
      const before = state.doc.textBetween(0, from, '', '\uFFFC')
      const found = slashQuery(before)
      if (!found) {
        dismissedRef.current = null
        if (menuRef.current) closeMenu()
        return
      }
      const slashPos = found.start
      const key = `${slashPos}:${found.query}`
      if (dismissedRef.current === key) {
        if (menuRef.current) closeMenu()
        return
      }
      const next = { query: found.query, slashPos, to: from }
      const previous = menuRef.current
      if (!previous || previous.slashPos !== next.slashPos || previous.query !== next.query) {
        activeRef.current = 0
        setActiveIndex(0)
      }
      menuRef.current = next
      setMenu(next)
    }
    const selectName = (name: string) => {
      const view = editor.current
      const current = menuRef.current
      if (!view || !current) return
      view.dispatch(view.state.tr.insertText(`/${name} `, current.slashPos, current.to).scrollIntoView())
      dismissedRef.current = null
      closeMenu()
      view.focus()
    }
    selectRef.current = selectName
    const newline = (state: EditorState, dispatch?: EditorView['dispatch']) => {
      dispatch?.(state.tr.insertText('\n').scrollIntoView())
      return true
    }
    const boundary = (end: boolean) => (state: EditorState, dispatch?: EditorView['dispatch']) => {
      dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, end ? state.doc.content.size : 0)).scrollIntoView())
      return true
    }
    const shortcut = (key: 'onModEnter' | 'onModShiftEnter') => () => {
      const action = latest.current[key]
      if (!action) return false
      action()
      return true
    }
    const decorationPlugin = new Plugin({
      state: { init: (_, state) => linkDecorations(state.doc), apply: (tr, previous) => tr.docChanged ? linkDecorations(tr.doc) : previous },
      props: { decorations(state) {
        const base = this.getState(state) ?? DecorationSet.empty
        const commands = commandDecorations(state.doc, latest.current.instructions ?? [], latest.current.projectId)
        const decorations = commands.length ? base.add(state.doc, commands) : base
        const { from, empty } = state.selection
        const active = empty && decorations.find(from, from).find(link => link.from < from && from < link.to)
        return active ? decorations.add(state.doc, [Decoration.inline(active.from, active.to, { class: 'rich-link-editing' })]) : decorations
      } },
    })
    const view: EditorView = new EditorView(host.current!, {
      state: EditorState.create({ doc: documentFrom(latest.current.value), plugins: [history(), decorationPlugin,
        keymap({ Enter: newline, 'Shift-Enter': newline, 'Mod-Enter': shortcut('onModEnter'), 'Mod-Shift-Enter': shortcut('onModShiftEnter'),
          'Mod-z': undo, 'Shift-Mod-z': redo, 'Mod-y': redo, 'Mod-Home': boundary(false), 'Mod-End': boundary(true) }), keymap(baseKeymap)] }),
      attributes: { ...(autoFocus && { autofocus: '' }), role: 'textbox', 'aria-multiline': 'true', 'aria-labelledby': id,
        ...(hideHint ? {} : { 'aria-describedby': id + '-hint' }),
        'data-placeholder': placeholder, 'aria-placeholder': placeholder, class: `rich-input${compact ? ' rich-input--compact' : ''}` },
      dispatchTransaction(transaction) {
        const next = view.state.apply(transaction)
        if (transaction.docChanged) {
          const nextValue = documentValue(next.doc)
          if (nextValue.text.length > latest.current.maxLength) {
            setError(tr('richText.characterLimit', { limit: latest.current.maxLength }))
            return
          }
          if (latest.current.trackEdits) {
            const edits:{start:number;end:number;insertLength:number}[]=[]
            transaction.mapping.maps.forEach((map,index)=>{
              const before=transaction.docs[index]
              const after=transaction.docs[index+1]??next.doc
              // ProseMirror counts inline images. Source ranges count text only.
              const changes:typeof edits=[]
              map.forEach((from,to,start,end)=>changes.push({
                start:before.textBetween(0,from).length,end:before.textBetween(0,to).length,
                insertLength:after.textBetween(start,end).length,
              }))
              edits.push(...changes.reverse())
            })
            latest.current.trackEdits(edits)
          }
          latest.current.onChange(nextValue)
          setError('')
        }
        const skipMenu = !!transaction.getMeta('skipInstructionMenu')
        view.updateState(next)
        if (!skipMenu) updateMenu(view, next)
      },
      handleKeyDown(view, event) {
        if (event.isComposing || event.keyCode === 229) return false
        const { doc, selection } = view.state
        if (selection.empty && (event.key === 'Backspace' || event.key === 'Delete')) {
          const range = instructionDeletion(doc.textBetween(0, doc.content.size, '', '\uFFFC'), selection.from,
            event, latest.current.instructions ?? [], latest.current.projectId)
          if (range) {
            view.dispatch(view.state.tr.delete(range.start, range.to).scrollIntoView())
            return true
          }
        }
        const current = menuRef.current
        if (!current) return false
        const items = flattenInstructionGroups(instructionMenuGroups(latest.current.instructions ?? [], current.query))
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          dismissedRef.current = `${current.slashPos}:${current.query}`
          closeMenu()
          return true
        }
        if (!items.length) return false
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const step = event.key === 'ArrowDown' ? 1 : -1
          const index = (activeRef.current + step + items.length) % items.length
          activeRef.current = index
          setActiveIndex(index)
          return true
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault()
          const item = items[Math.max(0, Math.min(activeRef.current, items.length - 1))]
          if (item) selectName(item.name)
          return true
        }
        return false
      },
      handleDOMEvents: {
        compositionend(view) {
          queueMicrotask(() => { if (!view.isDestroyed) updateMenu(view, view.state) })
          return false
        },
        blur() {
          closeMenu()
          return false
        },
      },
      handlePaste(view, event, slice) {
        const clipboard = event.clipboardData
        if (!clipboard) return false
        const files = Array.from(clipboard.files).filter(file => file.type.startsWith('image/'))
        if (!files.length) for (const item of clipboard.items) {
          const file = item.kind === 'file' && item.type.startsWith('image/') && item.getAsFile()
          if (file) files.push(file)
        }
        const text = (clipboard.getData('text/plain') || clipboard.getData('text/uri-list') || (files.length ? '' : slice.content.textBetween(0, slice.size, '\n'))).replace(/\r\n?/g, '\n')
        if (files.some(file => !goalImageTypes.some(type => type === file.type))) { setError(tr('richText.pasteAPngJpegOrWebp')); return true }
        if (files.some(file => file.size > maxGoalImageBytes)) { setError(tr('richText.maximum3MbPerImage')); return true }
        const { state } = view
        const retained = documentValue(state.tr.deleteSelection().doc).images.length
        if (retained + files.length > maxGoalImages) { setError(tr('tasks.imageLimit', { limit: maxGoalImages })); return true }
        const nodes = files.map(file => schema.nodes.image.create({ id: crypto.randomUUID(), src: pastedImageUrl(file), file }))
        if (text) nodes.unshift(schema.text(text))
        if (nodes.length) view.dispatch(state.tr.replaceSelection(new Slice(Fragment.fromArray(nodes), 0, 0)).scrollIntoView())
        return true
      },
      handleClickOn(_view, _pos, node) {
        if (node.type.name !== 'image') return false
        setPreview(node.attrs.src)
        return false
      },
      handleClick(_view, _pos, event) {
        const link = (event.target as Element).closest('a.rich-link')
        if (!link) return false
        event.preventDefault()
        if (event.ctrlKey || event.metaKey) window.open(link.getAttribute('href')!, '_blank', 'noopener,noreferrer')
        return false
      },
    })
    editor.current = view
    if (autoFocus) view.focus()
    return () => { editor.current = null; view.destroy() }
  }, [autoFocus, compact, hideHint, id, placeholder])

  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    const doc = documentFrom(value)
    if (!view.state.doc.eq(doc)) view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content).setMeta('skipInstructionMenu', true))
  }, [value])

  const instructionKey = (instructions ?? []).map(item => isSkill(item)
    ? [item.id, item.kind, item.name, item.title, item.description, item.path, item.level, item.projectId, item.enabled].join(':')
    : [item.id, item.name, item.description, item.body, item.scope, item.projectId, item.enabled, item.builtin].join(':')).join('|')
  useEffect(() => {
    const view = editor.current
    if (view) view.dispatch(view.state.tr.setMeta('skipInstructionMenu', true))
  }, [instructionKey, projectId])

  const groups = menu ? instructionMenuGroups(instructions ?? [], menu.query) : []
  return <div className={`field${compact ? ' field--compact-rich' : ''}`}>
    {action ? <div className="field-label-row">
      <span id={id} onClick={() => editor.current?.focus()}>{label}</span>
      {action}
    </div> : <span id={id} className={compact ? 'visually-hidden' : undefined} onClick={() => editor.current?.focus()}>{label}</span>}
    <div className="rich-input-shell" data-instruction-menu-open={menu ? 'true' : undefined}>
      <div ref={host} className={value.text || value.images.length ? '' : 'rich-empty'} />
      {menu && <InstructionMenu anchor={() => editor.current?.coordsAtPos(menu.to)} groups={groups} activeIndex={activeIndex}
        onSelect={item => selectRef.current(item.name)}
        onHover={index => { activeRef.current = index; setActiveIndex(index) }} />}
    </div>
    {!hideHint && <small id={id + '-hint'}>{tr('richText.pasteImagesClickToPreviewOr')}</small>}
    <ErrorLine text={error} />
    {instructions !== undefined && <InstructionPreview host={host} text={value.text} images={value.images} instructions={instructions} projectId={projectId} />}
    <RichImagePreview src={preview} onClose={() => { setPreview(null); editor.current?.focus() }} />
  </div>
}
