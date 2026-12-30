/*
 * The flow solver on several cores. Every thread (a Web Worker: `apps/web/src/homeos/flow/worker.ts`
 * leads, `helper.ts` helps) makes the same solver over the same shared memory and calls `step`
 * together, each working on its own slab of the cells and meeting the others at a barrier before
 * anyone reads what another wrote (`createFlowSolver`, `FlowTeam`). Wherever that cannot be done,
 * or a thread is lost, the flow is solved on one, as without this file.
 */
import { createFlowSolver, type FlowSolver, type FlowTeam } from './airflow'
import type { FlowSetup } from './flow-types'

/** A grid with fewer cells than this is solved on one thread: meeting at the barriers costs what threads save. */
export const FLOW_THREAD_MIN_CELLS = 8000
const MAX_THREADS = 4
/** How long the helpers are given to set up, and a thread to reach a barrier, before the team is given up, ms. */
const READY_MS = 15_000
const BARRIER_MS = 5000
/** A sleeping thread looks up this often, ms. */
const SLICE_MS = 20
/** How many times a thread looks for the others before it sleeps: between these, by what has paid. */
const SPIN_MOST = 20_000
const SPIN_LEAST = 200

/**
 * The threads for a grid on a computer of `cores`: two cores are left to the window and the system.
 * Never three: the flow is cut in four parts (`FLOW_BLOCKS`), and three threads are no faster than two.
 */
export function flowThreads(cores: number, gridCells: number): number {
  if (!(gridCells >= FLOW_THREAD_MIN_CELLS)) return 1
  const free = Math.min(MAX_THREADS, Math.max(1, Math.floor(cores) - 2 || 1))
  return free === 3 ? 2 : free
}

/**
 * How long to look next time, after a wait where looking was enough or one that slept: up again at
 * once, down by degrees, so that one long wait among short ones costs nothing.
 */
export function spinAfter(spin: number, slept: boolean): number {
  return slept ? Math.max(SPIN_LEAST, spin - (spin >> 3)) : Math.min(SPIN_MOST, spin * 2)
}

/** A helper as the leader holds it: a worker, however the host makes one. */
export interface FlowHelperLink {
  post(message: FlowHelperRequest): void
  listen(heard: (reply: FlowHelperReply) => void, failed: () => void): void
  end(): void
}

export type FlowHelperRequest =
  | { type: 'join'; setup: FlowSetup; id: number; count: number; control: SharedArrayBuffer; arrays: SharedArrayBuffer[]; barrierMs: number }
  | { type: 'step' }
export type FlowHelperReply = { type: 'ready' } | { type: 'failed'; message: string }

/** The places of the barrier's words. */
const ARRIVED = 0
const TURN = 1
const BROKEN = 2

function breakTeam(control: Int32Array): void {
  Atomics.store(control, BROKEN, 1)
  Atomics.notify(control, TURN)
}

function teamOf(control: Int32Array, id: number, count: number, barrierMs: number, shared: (length: number) => Float64Array): FlowTeam {
  const lost = () => new Error('A thread of the flow solver was lost')
  let spin = SPIN_MOST
  const barrier = () => {
    if (Atomics.load(control, BROKEN)) throw lost()
    const turn = Atomics.load(control, TURN)
    if (Atomics.add(control, ARRIVED, 1) === count - 1) {
      Atomics.store(control, ARRIVED, 0)
      Atomics.add(control, TURN, 1)
      Atomics.notify(control, TURN)
      return
    }
    // Awake for a moment, as the others are usually a few microseconds behind. Where they are not
    // (a busy computer, with fewer cores free than threads), looking holds them up: then less of it.
    for (let i = 0; i < spin; i++)
      if (Atomics.load(control, TURN) !== turn) {
        spin = spinAfter(spin, false)
        return
      }
    spin = spinAfter(spin, true)
    // Counted in slices, not by the clock, so that a computer that slept does not give up its team.
    for (let slept = 0; Atomics.load(control, TURN) === turn; ) {
      if (Atomics.load(control, BROKEN)) throw lost()
      if (Atomics.wait(control, TURN, turn, SLICE_MS) === 'timed-out' && (slept += SLICE_MS) >= barrierMs) {
        breakTeam(control)
        throw lost()
      }
    }
  }
  return { id, count, barrier, shared }
}

/** A helper's side: give it what the leader sends. */
export function flowHelper(post: (reply: FlowHelperReply) => void): (request: FlowHelperRequest) => void {
  let solver: FlowSolver | null = null
  let control: Int32Array | null = null
  return (request) => {
    try {
      if (request.type === 'step') return void solver?.step()
      control = new Int32Array(request.control)
      const arrays = [...request.arrays]
      const team = teamOf(control, request.id, request.count, request.barrierMs, (length) => new Float64Array(arrays.shift()!, 0, length))
      solver = createFlowSolver(request.setup, {}, team)
      post({ type: 'ready' })
    } catch (error) {
      solver = null
      if (control) breakTeam(control)
      post({ type: 'failed', message: (error as Error).message })
    }
  }
}

export interface TeamSolver extends FlowSolver {
  /** The threads solving: 1 once a team is given up. */
  readonly cores: number
  /** Ends the helpers. The solver is not stepped after this. */
  close(): void
}

export interface TeamOptions {
  threads: number
  /** A new helper, running `flowHelper`. */
  spawn: () => FlowHelperLink
  readyMs?: number
  barrierMs?: number
}

/**
 * The solver on `threads` threads, or on one where there is no shared memory or a helper does not
 * start. A helper that fails or hangs later is found at a barrier; the flow then starts again on one.
 */
export async function createTeamSolver(setup: FlowSetup, { threads, spawn, readyMs = READY_MS, barrierMs = BARRIER_MS }: TeamOptions): Promise<TeamSolver> {
  const helpers: FlowHelperLink[] = []
  const end = () => {
    for (const helper of helpers.splice(0)) helper.end()
  }
  let solver: FlowSolver | null = null
  let cores = 1
  if (threads > 1 && typeof SharedArrayBuffer === 'function') {
    try {
      const control = new Int32Array(new SharedArrayBuffer(16))
      const arrays: SharedArrayBuffer[] = []
      const team = teamOf(control, 0, threads, barrierMs, (length) => {
        const array = new SharedArrayBuffer(length * Float64Array.BYTES_PER_ELEMENT)
        arrays.push(array)
        return new Float64Array(array)
      })
      const made = createFlowSolver(setup, {}, team)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          Promise.all(
            Array.from({ length: threads - 1 }, (_, n) => {
              const helper = spawn()
              helpers.push(helper)
              return new Promise<void>((ready, failed) => {
                const lose = () => {
                  breakTeam(control)
                  failed(new Error('A helper of the flow solver failed'))
                }
                helper.listen((reply) => (reply.type === 'ready' ? ready() : lose()), lose)
                helper.post({ type: 'join', setup, id: n + 1, count: threads, control: control.buffer as SharedArrayBuffer, arrays, barrierMs })
              })
            }),
          ),
          new Promise<never>((_, failed) => (timer = setTimeout(() => failed(new Error('A helper of the flow solver did not start')), readyMs))),
        ])
      } finally {
        clearTimeout(timer)
      }
      solver = made
      cores = threads
    } catch (error) {
      console.warn('The flow is solved on one core:', (error as Error).message)
      end()
    }
  }
  // What a setup is refused for is refused here too, and thrown to the caller.
  solver ??= createFlowSolver(setup)
  const alone = () => {
    end()
    cores = 1
    solver = createFlowSolver(setup)
  }
  return {
    step() {
      if (cores === 1) return solver!.step()
      try {
        for (const helper of helpers) helper.post({ type: 'step' })
        return solver!.step()
      } catch (error) {
        console.warn('The flow starts again on one core:', (error as Error).message)
        alone()
        return solver!.step()
      }
    },
    field: () => solver!.field(),
    diagnostics: () => solver!.diagnostics(),
    get assumptions() {
      return solver!.assumptions
    },
    get added() {
      return solver!.added
    },
    get cores() {
      return cores
    },
    close: end,
  }
}
