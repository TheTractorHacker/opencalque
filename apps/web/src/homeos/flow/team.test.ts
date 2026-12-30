import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { createFlowSolver, type FlowSolver } from '@opencalque/homeos/airflow'
import { createTeamSolver, flowThreads, FLOW_THREAD_MIN_CELLS, spinAfter, type FlowHelperLink, type TeamOptions } from '@opencalque/homeos/flow-team'
import type { FlowSetup } from '@opencalque/homeos/flow-types'
import { build } from 'vite'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

/* The flow solver on several threads, run on real ones (Node's), against itself on one. */

const rectangle = (x: number, w: number, d: number) => [{ x, y: 0 }, { x: x + w, y: 0 }, { x: x + w, y: d }, { x, y: d }]
/** A room with a jet, a return, a fan, a heater, walls that pass heat and leaking air: every part of a step. */
const room: FlowSetup = {
  outline: rectangle(0, 3000, 2500),
  holes: [],
  heightMm: 2500,
  cellMm: 200,
  openings: [
    { id: 's', name: 'Supply', kind: 'supply', centreMm: { x: 0, y: 1250, z: 2000 }, widthMm: 500, heightMm: 250, normal: { x: 1, y: 0, z: 0 }, flowM3s: 0.15, temperatureC: 14, sensibleW: -900 },
    { id: 'r', name: 'Return', kind: 'return', centreMm: { x: 3000, y: 1250, z: 500 }, widthMm: 500, heightMm: 500, normal: { x: -1, y: 0, z: 0 }, flowM3s: 0, temperatureC: 24 },
  ],
  fans: [{ id: 'f', name: 'Fan', centreMm: { x: 1500, y: 1250, z: 2250 }, radiusMm: 600, direction: { x: 0, y: 0, z: -1 }, speedMs: 2 }],
  heat: [{ id: 'h', name: 'Heater', centreMm: { x: 2200, y: 600, z: 250 }, sizeMm: { x: 500, y: 500, z: 500 }, watts: 700 }],
  initialTemperatureC: 24,
  surfaceWm2K: 3,
  leak: { ach: 0.5, outsideC: 30 },
}
/** Two rooms as a storey, with a doorway between: more than one room's means, and a heater in the far one. */
const storey: FlowSetup = {
  ...room,
  outline: rectangle(0, 6000, 2500),
  rooms: [
    { id: 'a', name: 'A', outline: rectangle(0, 2900, 2500), holes: [] },
    { id: 'b', name: 'B', outline: rectangle(3100, 2900, 2500), holes: [] },
  ],
  doorways: [{ id: 'd', name: 'Door', a: { x: 3000, y: 800 }, b: { x: 3000, y: 1700 }, sillMm: 0, heightMm: 2000, wallMm: 200, open: false }],
  openings: [room.openings[0], { ...room.openings[1], centreMm: { x: 2900, y: 1250, z: 500 } }],
  heat: [{ ...room.heat[0], centreMm: { x: 4500, y: 1250, z: 250 } }],
}

let folder: string
beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'flow-team-'))
  const entry = join(folder, 'entry.ts')
  const source = resolve(__dirname, '../../../../../packages/homeos/src/flow-team.ts')
  const solverSource = resolve(__dirname, '../../../../../packages/homeos/src/airflow.ts')
  // Threads that run one at a time between barriers, in the order asked: a word counts the turns taken.
  const serial = join(folder, 'serial-entry.ts')
  writeFileSync(
    serial,
    `import { parentPort, workerData } from 'node:worker_threads'
import { createFlowSolver } from ${JSON.stringify(solverSource)}
const { setup, id, count, order, steps, arrays } = workerData
const done = new Int32Array(workerData.done)
let phase = 0
const mine = () => phase * count + (order === 'forward' || (order === 'mixed' && phase % 3) ? id : count - 1 - id)
const take = () => { for (let now; (now = Atomics.load(done, 0)) !== mine(); ) Atomics.wait(done, 0, now, 20) }
const release = () => { Atomics.add(done, 0, 1); Atomics.notify(done, 0) }
let at = 0
const solver = createFlowSolver(setup, {}, { id, count, barrier: () => { release(); phase++; take() }, shared: (length) => new Float64Array(arrays[at++], 0, length) })
take()
let last
for (let n = 0; n < steps; n++) last = solver.step()
if (id) release()
else {
  const field = solver.field()
  parentPort!.postMessage({ last, velocity: Array.from(field.velocity), temperature: Array.from(field.temperature) })
}
`,
  )
  await build({ configFile: false, logLevel: 'silent', root: folder, ssr: { noExternal: true }, resolve: { preserveSymlinks: false }, build: { ssr: serial, outDir: folder, emptyOutDir: false, rollupOptions: { output: { entryFileNames: 'serial.mjs' } } } })
  writeFileSync(
    entry,
    `import { parentPort } from 'node:worker_threads'
import { flowHelper } from ${JSON.stringify(source)}
const hear = flowHelper((reply) => parentPort!.postMessage(reply))
parentPort!.on('message', hear)
`,
  )
  await build({ configFile: false, logLevel: 'silent', root: folder, ssr: { noExternal: true }, resolve: { preserveSymlinks: false }, build: { ssr: entry, outDir: folder, emptyOutDir: false, rollupOptions: { output: { entryFileNames: 'helper.mjs' } } } })
}, 60000)
afterAll(() => rmSync(folder, { recursive: true, force: true }))

const running = new Set<Worker>()
afterEach(async () => {
  await Promise.all([...running].map((worker) => worker.terminate()))
  running.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function spawn(change: (link: FlowHelperLink, worker: Worker) => Partial<FlowHelperLink> = () => ({})): () => FlowHelperLink {
  return () => {
    const worker = new Worker(pathToFileURL(join(folder, 'helper.mjs')))
    running.add(worker)
    worker.on('exit', () => running.delete(worker))
    const link: FlowHelperLink = {
      post: (message) => worker.postMessage(message),
      listen: (heard, failed) => {
        worker.on('message', heard)
        worker.on('error', failed)
      },
      end: () => void worker.terminate(),
    }
    return { ...link, ...change(link, worker) }
  }
}

const STEPS = 120

/** What a run of `STEPS` steps ends as. */
function result(solver: FlowSolver) {
  let last = solver.step()
  for (let n = 1; n < STEPS; n++) last = solver.step()
  const field = solver.field()
  return { last, velocity: Array.from(field.velocity), temperature: Array.from(field.temperature), diagnostics: solver.diagnostics() }
}

async function solved(setup: FlowSetup, options: Partial<TeamOptions> & { threads: number }) {
  const solver = await createTeamSolver(setup, { spawn: spawn(), ...options })
  const all = result(solver)
  const { cores } = solver
  solver.close()
  return { ...all, cores }
}

/** The greatest difference between two lists. */
const apart = (a: number[], b: number[]) => a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i])), 0)

/** A run of `count` threads taking turns: what the first of them ends with. */
async function inTurns(setup: FlowSetup, count: number, order: 'forward' | 'backward' | 'mixed', steps: number) {
  const arrays: SharedArrayBuffer[] = []
  createFlowSolver(setup, {}, { id: 0, count, barrier: () => {}, shared: (length) => new Float64Array(arrays[arrays.push(new SharedArrayBuffer(length * 8)) - 1]) })
  const done = new SharedArrayBuffer(4)
  return new Promise<unknown>((ended, failed) => {
    for (let id = 0; id < count; id++) {
      const worker = new Worker(pathToFileURL(join(folder, 'serial.mjs')), { workerData: { setup, id, count, order, steps, arrays, done } })
      running.add(worker)
      worker.on('exit', () => running.delete(worker))
      worker.on('message', ended)
      worker.on('error', failed)
    }
  })
}

describe('the flow solver on several threads', () => {
  it('reads nothing another thread writes before they have met, in whatever order they run', { timeout: 120_000 }, async () => {
    for (const setup of [room, storey]) {
      const forward = await inTurns(setup, 4, 'forward', 30)
      for (const order of ['backward', 'mixed'] as const) expect(await inTurns(setup, 4, order, 30)).toEqual(forward)
      expect(await inTurns(setup, 2, 'backward', 30)).toEqual(forward)
    }
  })

  it('looks for the others for less long where they keep it waiting, and longer again where they do not', () => {
    let spin = 20_000
    spin = spinAfter(spin, true)
    expect(spin).toBe(17_500)
    for (let n = 0; n < 100; n++) spin = spinAfter(spin, true)
    expect(spin).toBe(200)
    for (let n = 0; n < 10; n++) spin = spinAfter(spin, false)
    expect(spin).toBe(20_000)
  })

  it('takes two cores less than there are, at most four, and one for a small grid', () => {
    expect([1, 2, 3, 4, 5, 6, 8, 64].map((cores) => flowThreads(cores, 50_000))).toEqual([1, 1, 1, 2, 2, 4, 4, 4])
    expect(flowThreads(16, FLOW_THREAD_MIN_CELLS - 1)).toBe(1)
    expect(flowThreads(NaN, 50_000)).toBe(1)
  })

  for (const [name, setup] of [['a room', room], ['a storey', storey]] as const)
    it(`gives the same for ${name} run again and on any number of threads, and close to one thread's`, { timeout: 120_000 }, async () => {
      const one = result(createFlowSolver(setup))
      const four = await solved(setup, { threads: 4 })
      expect(four.cores).toBe(4)
      for (const threads of [4, 2, 3]) {
        const again = await solved(setup, { threads })
        expect(again.cores).toBe(threads)
        expect(again.velocity).toEqual(four.velocity)
        expect(again.temperature).toEqual(four.temperature)
        expect(again.last).toEqual(four.last)
        expect(again.diagnostics).toEqual(four.diagnostics)
      }
      // The pressure is solved a little otherwise (in four parts), to the same tolerance.
      expect(apart(four.velocity, one.velocity)).toBeLessThan(0.05)
      expect(apart(four.temperature, one.temperature)).toBeLessThan(0.5)
      expect(four.last.timeS).toBeCloseTo(one.last.timeS, 1)
      expect(four.diagnostics.maxDivergence).toBeLessThan(0.02)
    })

  it('settles a swaying jet on its averages on several threads as on one', { timeout: 240_000 }, async () => {
    const jet: FlowSetup = {
      outline: rectangle(0, 7000, 2500),
      holes: [],
      heightMm: 2500,
      cellMm: 250,
      openings: [
        { ...room.openings[0], centreMm: { x: 0, y: 1250, z: 2200 }, widthMm: 400, flowM3s: 0.2, temperatureC: 13, sensibleW: undefined },
        { ...room.openings[1], centreMm: { x: 3500, y: 0, z: 1200 }, normal: { x: 0, y: 1, z: 0 }, widthMm: 400, heightMm: 250 },
      ],
      fans: [],
      heat: [{ ...room.heat[0], centreMm: { x: 5500, y: 1250, z: 250 }, watts: 1200 }],
      initialTemperatureC: 24,
      surfaceWm2K: 3,
    }
    const settle = async (threads: number) => {
      const solver = await createTeamSolver(jet, { threads, spawn: spawn() })
      let last = solver.step()
      while (!last.settled && last.timeS < 400) last = solver.step()
      const { cores } = solver
      solver.close()
      return { cores, last }
    }
    const two = await settle(2)
    const four = await settle(4)
    expect([two.cores, four.cores]).toEqual([2, 4])
    expect(four.last).toEqual(two.last)
    expect(four.last.settled).toBe(true)
    // Still changing from window to window: it is the averages, kept by the first thread, that say so.
    expect(four.last.change).toBeGreaterThan(0.12)
  })

  const alone = () => result(createFlowSolver(room))
  const same = (got: ReturnType<typeof result> & { cores: number }) => {
    const one = alone()
    expect(got.cores).toBe(1)
    expect(got.velocity).toEqual(one.velocity)
    expect(got.temperature).toEqual(one.temperature)
  }

  it('solves as without threads where no memory can be shared, or one is asked for', async () => {
    const never = () => {
      throw new Error('No helper is wanted')
    }
    same(await solved(room, { threads: 1, spawn: never }))
    vi.stubGlobal('SharedArrayBuffer', undefined)
    same(await solved(room, { threads: 4, spawn: never }))
  })

  it('solves on one when a helper cannot be made or does not start, and ends the others', { timeout: 60_000 }, async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let made = 0
    const make = spawn()
    same(
      await solved(room, {
        threads: 4,
        spawn: () => {
          if (made++) throw new Error('No more workers')
          return make()
        },
      }),
    )
    same(await solved(room, { threads: 2, spawn: spawn(() => ({ post: () => {} })), readyMs: 300 }))
    await vi.waitFor(() => expect(running.size).toBe(0))
  })

  for (const [name, lose] of [
    ['hangs', (): void => {}],
    ['dies', (worker: Worker): void => void worker.terminate()],
  ] as const)
    it(`starts again on one thread when a helper ${name}, without waiting for ever`, { timeout: 60_000 }, async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      let steps = 0
      const solver = await createTeamSolver(room, {
        threads: 2,
        barrierMs: 300,
        spawn: spawn((link, worker) => ({
          post: (message) => {
            if (message.type !== 'step' || ++steps <= 5) return link.post(message)
            lose(worker)
          },
        })),
      })
      for (let n = 0; n < 5; n++) solver.step()
      expect(solver.cores).toBe(2)
      const all = result(solver)
      same({ ...all, cores: solver.cores })
      solver.close()
      await vi.waitFor(() => expect(running.size).toBe(0))
    })

  it('refuses a setup as one thread does', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(createTeamSolver({ ...room, outline: [] }, { threads: 4, spawn: spawn() })).rejects.toThrow('refused')
  })
})
