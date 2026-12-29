import { createFlowSolver, type FlowSolver } from '@opencalque/homeos/airflow'
import type { FlowWorkerReply, FlowWorkerRequest } from './layers/types'

/* The solver, off the window's thread: given a setup, it sends the air as it develops until it settles. Paused and resumed by message, terminated to stop it. */

/** Between two states sent, in milliseconds. */
const EVERY = 250
/** It is left there when it has not settled after this much of the air's time, in seconds. */
const LONGEST = 900

let solver: FlowSolver | null = null
let longest = LONGEST
let timer: ReturnType<typeof setTimeout> | undefined

const failed = (error: unknown) => self.postMessage({ type: 'error', message: (error as Error).message } satisfies FlowWorkerReply)

function round() {
  if (!solver) return
  try {
    const start = performance.now()
    let last = solver.step()
    while (!last.settled && last.timeS < longest && performance.now() - start < EVERY) last = solver.step()
    const now = solver.field()
    // Copies: the solver goes on writing its own.
    const field = { ...now, solid: now.solid.slice(), velocity: now.velocity.slice(), temperature: now.temperature.slice() }
    const done = last.settled || last.timeS >= longest
    const message: FlowWorkerReply = { type: 'field', field, maxSpeedMs: last.maxSpeedMs, change: last.change, settled: last.settled, done, assumptions: solver.assumptions, diagnostics: solver.diagnostics(), added: solver.added }
    self.postMessage(message, { transfer: [field.solid.buffer, field.velocity.buffer, field.temperature.buffer] })
    if (!done) timer = setTimeout(round, 0)
  } catch (error) {
    failed(error)
  }
}

self.onmessage = ({ data }: MessageEvent<FlowWorkerRequest>) => {
  clearTimeout(timer)
  if (data.type === 'pause') return
  if (data.type === 'resume') return round()
  try {
    longest = data.longestS ?? LONGEST
    solver = createFlowSolver(data.setup)
    round()
  } catch (error) {
    failed(error)
  }
}
