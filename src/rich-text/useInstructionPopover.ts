import { useLayoutEffect, useRef } from 'react'

type Anchor = { left: number; top: number; bottom: number }

let measureContext: CanvasRenderingContext2D | undefined

export function inputCaret(input: HTMLInputElement, index = input.selectionStart ?? input.value.length) {
  const rect = input.getBoundingClientRect()
  const style = getComputedStyle(input)
  const context = measureContext ??= document.createElement('canvas').getContext('2d')!
  context.font = style.font || `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  context.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing
  const width = context.measureText(input.value.slice(0, index)).width
  return { left: rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft) + width - input.scrollLeft,
    top: rect.top, bottom: rect.bottom }
}

// Native popovers stay inside the dialog's DOM but escape scrolling and clipping ancestors.
export function useInstructionPopover(anchor: () => Anchor | undefined, height: number, gap: number) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const panel = ref.current
    if (!panel) return
    if (!panel.matches(':popover-open')) panel.showPopover()
    const position = () => {
      const rect = anchor()
      if (!rect) return
      const above = rect.top - gap - 8
      const below = window.innerHeight - rect.bottom - gap - 8
      const up = below < height && above > below
      panel.style.maxHeight = Math.max(0, Math.min(height, up ? above : below)) + 'px'
      panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 8)) + 'px'
      panel.style.top = (up ? rect.top - gap - panel.offsetHeight : rect.bottom + gap) + 'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(panel)
    window.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
    }
  })
  return ref
}
