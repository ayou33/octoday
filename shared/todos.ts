import { z } from 'zod'

export const todoDocItemSchema = z.object({
  id: z.string(),
  docPath: z.string(),
  docTitle: z.string(),
  heading: z.string(),
  text: z.string(),
  checked: z.boolean(),
  line: z.number().int().positive(),
})

export type TodoDocItem = z.infer<typeof todoDocItemSchema>

export const manualTodoSchema = z.object({
  id: z.string(),
  title: z.string(),
  createdAt: z.string(),
})

export type ManualTodo = z.infer<typeof manualTodoSchema>

export const todoListSchema = z.object({
  docs: z.array(todoDocItemSchema),
  manual: z.array(manualTodoSchema),
})

export type TodoList = z.infer<typeof todoListSchema>

export const manualTodoFileSchema = z.object({
  version: z.literal(1),
  items: z.array(manualTodoSchema),
})

export const todoCreateSchema = z.object({
  title: z.string().trim().min(1).max(200),
}).strict()


export type TodoCreate = z.infer<typeof todoCreateSchema>

export const todoUpdateSchema = todoCreateSchema

export type TodoUpdate = z.infer<typeof todoUpdateSchema>
