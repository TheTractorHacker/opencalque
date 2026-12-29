import { applyEdit, createDocument, type Document, type Op } from '@opencalque/core'
import { standardRegistry } from '@opencalque/warehouse'
import { describe, expect, it } from 'vitest'
import { createFlowSolver, readFlowModel, sampleField, validateFlowSetup, type FlowSolver } from '../src/airflow'
import { fanPush, outletM2, SWEEP_PERIOD_S, sweepYawDeg, turned } from '../src/fans'
import { applyFlowScenario } from '../src/flow-scenario'
import type { FlowModel, FlowSetup, P3 } from '../src/flow-types'

/* Room fans, from a drawing to the air they move. */

const registry = standardRegistry()
const add = (node: Record<string, unknown>): Op => ({ op: 'add_node', node: { parent: 'page_1', rotation: 0, props: {}, ...node } }) as Op
const fan = (id: string, kind: string, x: number, y: number, props: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => add({ type: 'parametric', id, kind: `tech.fan.${kind}`, x, y, props, ...more })
/** A room of 4 x 3 m inside walls 200 mm thick, its top wall's face at y = 100. */
const house = (...ops: Op[]): Document => {
  const points = [[0, 0], [4200, 0], [4200, 3200], [0, 3200]]
  const walls = points.map(([x, y], i) => add({ type: 'wall', id: `w${i}`, a: { x, y }, b: { x: points[(i + 1) % 4][0], y: points[(i + 1) % 4][1] }, thickness: 200 }))
  return applyEdit(createDocument(), [...walls, ...ops], registry).doc
}
const read = (doc: Document): FlowModel => {
  const made = readFlowModel(doc, 'page_1', { x: 2000, y: 1600 }, registry)
  if (!made.ok) throw new Error(made.error)
  expect(validateFlowSetup(made.model.setup)).toEqual([])
  return made.model
}
/** On coarser cells than the window's, which is enough for what is asked of it here. */
const solved = (setup: FlowSetup, seconds = 16): FlowSolver => {
  const solver = createFlowSolver({ ...setup, cellMm: 150 })
  let last = solver.step()
  for (let n = 0; last.timeS < seconds && n < 5000; n++) last = solver.step()
  return solver
}
const velocity = (solver: FlowSolver, p: P3) => sampleField(solver.field(), p).velocity
const speed = (solver: FlowSolver, p: P3) => Math.hypot(...Object.values(velocity(solver, p)))
const fastest = (solver: FlowSolver) => solver.field().velocity.reduce((most, v) => Math.max(most, Math.abs(v)), 0)
const M3S = 0.00047194745

describe('a room fan read from a drawing', () => {
  it('blows from its head, at the height and the way it is drawn, its assumed figures said', () => {
    const { setup, devices, notes } = read(house(fan('p', 'pedestal', 1000, 500, { oscillate: false, tilt: 10 })))
    const [made] = setup.fans
    expect(made).toMatchObject({ style: 'pedestal', radiusMm: 200, deviceId: 'p' })
    expect(made.sweepDeg).toBeUndefined()
    expect(made.centreMm.z).toBeCloseTo(1250 - 224, 6)
    expect(made.direction.y).toBeCloseTo(Math.cos(Math.PI / 18), 9)
    expect(made.direction.z).toBeCloseTo(Math.sin(Math.PI / 18), 9)
    // 75% at Medium of the 1800 CFM assumed, through its blades' disc.
    expect(made.speedMs).toBeCloseTo((1350 * M3S) / (Math.PI * 0.2 ** 2), 6)
    expect(devices[0]).toMatchObject({ role: 'fan', on: true, fanPct: 75, airflowCfm: 1350, oscillate: false, sweepDeg: 80 })
    expect(devices[0].basis.airflowCfm).toBe('assumed')
    expect(notes.join('\n')).toMatch(/Medium is 75% \(assumed\) of 1800 CFM at full speed \(assumed\)/)
    // A fan gives no heat, watts stated or not.
    expect(read(house(fan('p', 'pedestal', 1000, 500, { watts: 60 }))).setup.heat).toEqual([])
  })

  it('reads each sort: a desk fan, a tower by its slot, a box fan that does not turn', () => {
    const { setup, devices } = read(house(fan('d', 'desk', 800, 600), fan('t', 'tower', 2000, 600, { airflowCfm: 500, speed: 'High' }), fan('b', 'box', 3200, 600)))
    const of = (id: string) => setup.fans.find((f) => f.id === id)!
    expect(of('d')).toMatchObject({ style: 'desk', radiusMm: 150, sweepDeg: 80 })
    expect(of('t')).toMatchObject({ style: 'tower', radiusMm: 64, tallMm: 620 })
    expect(of('t').speedMs).toBeCloseTo((500 * M3S) / (0.128 * 0.62), 6)
    expect(of('b').sweepDeg).toBeUndefined()
    expect(devices.find((d) => d.id === 'b')!.oscillate).toBeUndefined()
    expect(devices.find((d) => d.id === 't')!.basis.airflowCfm).toBe('drawing')
  })

  it('takes as many as are drawn, and numbers those named alike', () => {
    const { setup, devices } = read(house(...Array.from({ length: 40 }, (_, i) => fan(`f${String(i).padStart(2, '0')}`, 'desk', 300 + (i % 10) * 380, 300 + Math.floor(i / 10) * 700))))
    expect(setup.fans).toHaveLength(40)
    expect(new Set(devices.map((d) => d.name)).size).toBe(40)
    expect(devices[0].name).toBe('Desk fan 1')
  })
})

describe('the air a room fan moves', () => {
  const still = (more: Record<string, unknown> = {}, props: Record<string, unknown> = {}) => read(house(fan('p', 'pedestal', 2100, 500, { oscillate: false, ...props }, more))).setup

  it('goes where the fan faces', () => {
    const solver = solved(still())
    expect(velocity(solver, { x: 2100, y: 1300, z: 1026 }).y).toBeGreaterThan(1.5)
    // Turned a quarter, its front is towards -X.
    const turnedOne = still({ rotation: 90, x: 3500, y: 1600 })
    expect(turnedOne.fans[0].direction.x).toBeCloseTo(-1, 9)
    expect(velocity(solved(turnedOne), { x: 2700, y: 1600, z: 1026 }).x).toBeLessThan(-1.5)
    expect(createFlowSolver(turnedOne).assumptions.join('\n')).toMatch(/push on the air/)
  }, 60000)

  it('spread over its arc when it oscillates: more to the sides, less straight ahead, and said to be an average', () => {
    const narrow = solved(still())
    const sweeping = still({}, { oscillate: true, oscillationAngle: 120 })
    const wide = solved(sweeping)
    // 1.2 m from the fan, 45 degrees off its middle, and straight ahead.
    const aside = { x: 2100 - 850, y: 500 + 850, z: 1026 }
    const ahead = { x: 2100, y: 1900, z: 1026 }
    expect(speed(wide, aside)).toBeGreaterThan(2 * speed(narrow, aside))
    expect(speed(narrow, ahead)).toBeGreaterThan(speed(wide, ahead))
    expect(velocity(wide, ahead).y).toBeGreaterThan(0.3)
    expect(wide.assumptions.join('\n')).toMatch(/averaged over its arc/)
    expect(narrow.assumptions.join('\n')).not.toMatch(/averaged over its arc/)
  }, 60000)

  it('keeps its momentum however wide it sweeps', () => {
    const [base] = still().fans
    for (const sweepDeg of [0, 40, 90, 150]) {
      const one = { ...base, sweepDeg }
      const push = fanPush(one, 125)
      // On its middle: at the outlet, or out where the arc is taken.
      const v = push.at(sweepDeg ? { x: 0, y: 400, z: 0 } : { x: 0, y: 0, z: 0 })!
      expect(push.areaM2 * (v.x ** 2 + v.y ** 2 + v.z ** 2)).toBeCloseTo(outletM2(one) * one.speedMs ** 2, 9)
    }
  })

  it('still blows, unswept, where it faces a wall too close for its arc', () => {
    // Its middle 100 mm from the bottom wall's face, which it faces.
    const solver = solved(read(house(fan('p', 'pedestal', 2100, 3000))).setup, 3)
    expect(fastest(solver)).toBeGreaterThan(1)
    expect(solver.assumptions.join('\n')).toMatch(/Too close to a wall/)
  }, 30000)

  it('moves none when switched off, and is switched on, turned and sped up by a scenario', () => {
    const model = read(house(fan('p', 'pedestal', 2100, 500, { on: false })))
    expect(model.setup.fans[0].off).toBe(true)
    expect(model.devices[0]).toMatchObject({ on: false })
    expect(fastest(solved(model.setup, 5))).toBeLessThan(0.01)

    const on = applyFlowScenario(model, { preset: 'custom', devices: { p: { on: true, fanPct: 100, oscillate: false } } })
    expect(on.setup.fans[0].off).toBeUndefined()
    expect(on.setup.fans[0].sweepDeg).toBeUndefined()
    expect(on.setup.fans[0].speedMs).toBeCloseTo((model.setup.fans[0].speedMs * 100) / 75, 6)
    expect(on.devices[0].airflowCfm).toBe(1800)
    expect(fastest(solved(on.setup, 5))).toBeGreaterThan(1)

    // Off again, it stays where it stands, to be seen; a season does not turn it round.
    const off = applyFlowScenario(on, { preset: 'custom', devices: { p: { on: false } } })
    expect(off.setup.fans).toMatchObject([{ id: 'p', off: true }])
    const winter = applyFlowScenario(model, { preset: 'custom', season: 'winter', devices: { p: { on: true } } })
    expect(winter.setup.fans[0].direction).toEqual(model.setup.fans[0].direction)
    expect(applyFlowScenario(model, { preset: 'custom', devices: { p: { on: true, oscillate: true, sweepDeg: 60 } } }).setup.fans[0].sweepDeg).toBe(60)
  }, 60000)
})

describe('a sweeping head', () => {
  it('goes to one side, back and to the other, evenly, and comes to where it began', () => {
    const at = (part: number) => sweepYawDeg(90, part * SWEEP_PERIOD_S)
    expect([at(0), at(0.125), at(0.25), at(0.5), at(0.75), at(1)]).toEqual([0, 22.5, 45, 0, -45, 0])
    const d = turned({ x: 0, y: 1, z: 0.5 }, 90)
    expect([d.x, d.y, d.z]).toEqual([-1, expect.closeTo(0, 9), 0.5])
  })
})
