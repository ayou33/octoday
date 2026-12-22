import type { RichTextValue } from '../rich-text/RichTextContent.tsx'

export type ContinueIntent = { source?:import("./TaskLauncher.ts").TaskSource; goal?: RichTextValue; step?: 'handoff' }
