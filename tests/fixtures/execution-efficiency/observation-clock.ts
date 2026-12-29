import { mock } from 'node:test'
import { Store } from '../../../server/storage/index.ts'

// Only preloaded in the isolated service. Advance the server's own clock
// between tool batches without introducing threshold overrides in production.
mock.timers.enable({ apis: ['Date'], now: Date.now() })
const append = Store.prototype.append
Store.prototype.append = function (run, kind, name, data) {
  if ((name === 'tool_call' || name === 'item/started') &&
    /^observe-[12]-0$/.test((data as { toolCallId: string }).toolCallId ?? (data as { id: string }).id)) {
    mock.timers.tick(330_000)
  }
  return append.call(this, run, kind, name, data)
}
