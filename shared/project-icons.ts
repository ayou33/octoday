export const projectIconTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'] as const
export const maxProjectIconBytes = 1024 * 1024

export type ProjectIconImageType = typeof projectIconTypes[number]
export type ProjectIcon =
  | { kind: 'emoji'; emoji: string }
  | { kind: 'image'; mimeType: ProjectIconImageType; revision: number }

const emojiSegmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : undefined

/** Trim and accept a single emoji grapheme cluster as the project icon. */
export function normalizeProjectEmoji(value: string) {
  const emoji = value.trim()
  if (!emoji || emoji.length > 16) return undefined
  const parts = emojiSegmenter
    ? [...emojiSegmenter.segment(emoji)].map(part => part.segment)
    : [emoji]
  if (parts.length !== 1) return undefined
  const glyph = parts[0] ?? ''
  if (!/\p{Extended_Pictographic}/u.test(glyph) && !/\p{Emoji_Presentation}/u.test(glyph)) return undefined
  return glyph
}

export function projectIconUrl(projectId: string, revision: number) {
  return `/api/config/projects/${encodeURIComponent(projectId)}/icon?v=${revision}`
}
