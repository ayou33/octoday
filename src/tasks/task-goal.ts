import type { Run } from '../../shared/contracts.ts'
import { goalImageUrl } from '../../shared/goal-images.ts'
import type { GoalImageContent } from '../../shared/goal-images.ts'
import type { RichTextValue } from '../rich-text/RichTextContent.tsx'

export function taskGoalValue(run?: Pick<Run, 'id' | 'goal' | 'goalImages'>): RichTextValue {
  return { text: run?.goal ?? '', images: run?.goalImages?.map(image => ({ ...image, src: goalImageUrl(run.id, image.id) })) ?? [] }
}

export async function readImageContent(file: File): Promise<GoalImageContent> {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('无法读取图片，请重新选择'))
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
