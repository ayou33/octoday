import { createContext } from 'react'
import type { Run } from '../../shared/contracts.ts'
import type { RichTextValue } from '../rich-text/RichTextContent.tsx'

export type TaskSource={id:string;revision:number}
export const TaskLauncher=createContext<{
  create:(source:TaskSource)=>void
  resume:(parent:Run,goal:RichTextValue,source:TaskSource)=>void
}|null>(null)
