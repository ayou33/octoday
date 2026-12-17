import { tr } from '../i18n/index.ts'
import type { Run } from '../../shared/contracts.ts'
import { goalImageUrl, maxGoalImages } from '../../shared/goal-images.ts'
import type { GoalImageContent } from '../../shared/goal-images.ts'
import type { RichTextValue } from '../rich-text/RichTextContent.tsx'

export function taskGoalValue(run?: Pick<Run, 'id' | 'goal' | 'goalImages'>): RichTextValue {
  return { text: run?.goal ?? '', images: run?.goalImages?.map(image => ({ ...image, src: goalImageUrl(run.id, image.id) })) ?? [] }
}

/** Append a quick-composer goal onto a saved task goal, keeping existing image refs. */
export function mergeGoalAppend(run: Pick<Run, 'id' | 'goal' | 'goalImages'>, addition: RichTextValue): RichTextValue {
  const base = taskGoalPreview(taskGoalValue(run))
  const next = taskGoalPreview(addition)
  const prefix = base.goal ?? ''
  const suffix = next.goal ?? ''
  const joiner = prefix && suffix ? '\n\n' : ''
  const text = `${prefix}${joiner}${suffix}`
  const shift = prefix.length + joiner.length
  const images = [
    ...taskGoalValue(run).images.map((image, index) => ({ ...image, offset: base.goalImages[index]?.offset ?? image.offset })),
    ...addition.images.map((image, index) => ({ ...image, offset: shift + (next.goalImages[index]?.offset ?? 0) })),
  ]
  if (images.length > maxGoalImages) throw new Error(tr('tasks.imageLimit', { limit: maxGoalImages }))
  return { text, images }
}

export async function readImageContent(file: File): Promise<GoalImageContent> {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error(tr('tasks.imageReadError')))
    reader.readAsDataURL(file)
  })
  return { mimeType: file.type as GoalImageContent['mimeType'], data }
}

export function taskGoalPreview(value: RichTextValue) {
  const goal = value.text.trim()
  const leading = value.text.length - value.text.trimStart().length
  const goalImages = value.images.map(image => ({
    id: image.id, offset: Math.max(0, Math.min(goal.length, image.offset - leading)),
  }))
  return { goal: goal || undefined, goalImages }
}

export async function taskGoalPayload(value: RichTextValue) {
  const preview = taskGoalPreview(value)
  const goalImages = await Promise.all(preview.goalImages.map(async (ref, index) => {
    const file = value.images[index].file
    if (!file) return ref
    return { ...ref, content: await readImageContent(file) }
  }))
  return { goal: preview.goal, goalImages }
}
