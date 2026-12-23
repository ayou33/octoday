import { existsSync } from 'node:fs'
import { join } from 'node:path'

// Only the isolated service observes the time jump. Real timers and the agent keep running.
const path = join(process.env.FRONT_DAY_DATA_DIR!, 'idle.flag')
const now = Date.now
const timer = setInterval(() => {
  if (!existsSync(path)) return
  clearInterval(timer)
  Date.now = () => now() + 13 * 60 * 60 * 1000
}, 30)
timer.unref()
