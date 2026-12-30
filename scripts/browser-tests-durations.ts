type SummaryEvent = {
  type?: string
  data?: {
    file?: string
    duration_ms?: number
    durationMs?: number
  }
}

// Minimal auxiliary reporter owned by the runner. It records only the per-file
// wall duration emitted by Node's test runner so the next run can balance shards
// by real historical cost without depending on the main reporter's event schema.
export default async function* reporter(source: AsyncIterable<SummaryEvent>) {
  for await (const event of source) {
    if (event.type !== 'test:summary') continue
    const file = event.data?.file
    if (typeof file !== 'string' || !file) continue
    const durationMs = event.data?.duration_ms ?? event.data?.durationMs
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) continue
    yield `${JSON.stringify({ file, durationMs })}\n`
  }
}
