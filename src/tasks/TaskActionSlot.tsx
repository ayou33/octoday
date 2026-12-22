import { createContext, useContext, type ComponentType } from 'react'

export type TaskActionProps = { id:string; project:string; iteration:string }
export type TaskAction = { key:string; component:ComponentType<TaskActionProps> }
export const TaskActions = createContext<readonly TaskAction[]>([])

export function TaskActionSlot(props:TaskActionProps) {
  const actions = useContext(TaskActions)
  return <>{actions.map(({key, component:Action}) => <Action key={key} {...props}/>)}</>
}
