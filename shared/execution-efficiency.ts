/** Only aggregates leave the execution owner. No titles, paths or model text. */
export type ExecutionObservation = {
  stage: number
  attempt: number
  turn: number
  enabled: boolean
  limited: boolean
  operations: number
  reads: number
  edits: number
  failures: number
  repeated: number
  matchingFailures: number
  minutes: number
  review: 'reads' | 'failures' | 'plan' | null
  overlap?: { shared: number; total: number }
  reviewId?: string
}

export type ExecutionReview = { id: string; turn: number; reviewId: string; title: string }
