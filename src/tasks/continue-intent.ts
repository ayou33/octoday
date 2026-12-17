import type { RichTextValue } from '../rich-text/RichTextContent.tsx'

export type ContinueIntent = { goal?: RichTextValue; step?: 'handoff' }
