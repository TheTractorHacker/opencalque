import { flowGridCells } from '@opencalque/homeos/airflow'
import { createTeamSolver, flowThreads, type FlowHelperLink, type TeamSolver } from '@opencalque/homeos/flow-team'
import type { FlowWorkerReply, FlowWorkerRequest } from './layers/types'

/* The solver, off the window's thread: given a setup, it sends the air as it develops until it settles. Paused and resumed by message, terminated to stop it. Where the page may share memory, more cores help, each a worker of this one (`flow-team.ts`). */

/** Between two states sent, in milliseconds. */
const EVERY = 250
/** It is left there when it has not settled after this much of the air's time, in seconds. */
const LONGEST = 900

let solver: TeamSolver | null = null
/** Asked to wait, maybe while the solver was still being set up. */
let paused = false
/** Counts the starts, so that one overtaken is dropped. */
let starts = 0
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
    const message: FlowWorkerReply = { type: 'field', field, maxSpeedMs: last.maxSpeedMs, change: last.change, settled: last.settled, done, assumptions: solver.assumptions, diagnostics: solver.diagnostics(), added: solver.added, cores: solver.cores }
    self.postMessage(message, { transfer: [field.solid.buffer, field.velocity.buffer, field.temperature.buffer] })
    if (done) solver.close()
    else timer = setTimeout(round, 0)
  } catch (error) {
    failed(error)
  }
}

function helper(): FlowHelperLink {
  const made = new Worker(new URL('./helper.ts', import.meta.url), { type: 'module' })
  return {
    post: (message) => made.postMessage(message),
    listen: (heard, lost) => {
      made.onmessage = ({ data }) => heard(data)
      made.onerror = lost
    },
    end: () => made.terminate(),
  }
}

self.onmessage = async ({ data }: MessageEvent<FlowWorkerRequest>) => {
  clearTimeout(timer)
  paused = data.type === 'pause'
  if (data.type === 'pause') return
  if (data.type === 'resume') return round()
  try {
    const start = ++starts
    longest = data.longestS ?? LONGEST
    solver?.close()
    solver = null
    const threads = typeof Worker === 'function' ? flowThreads(navigator.hardwareConcurrency, flowGridCells(data.setup)) : 1
    const made = await createTeamSolver(data.setup, { threads, spawn: helper })
    if (start !== starts) return made.close()
    solver = made
    if (!paused) round()
  } catch (error) {
    failed(error)
  }
}
