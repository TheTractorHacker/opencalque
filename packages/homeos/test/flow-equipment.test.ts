import { applyEdit, createDocument, type Document, type Op } from '@opencalque/core'
import { standardRegistry } from '@opencalque/warehouse'
import { describe, expect, it } from 'vitest'
import { anglesOf, ASSUMED_SERVER_W, createFlowSolver, readFlowModel, sampleField, validateFlowSetup, type FlowSolver } from '../src/airflow'
import { flowMetrics } from '../src/flow-metrics'
import { applyFlowScenario, FLOW_RHO_CP } from '../src/flow-scenario'
import type { FlowModel, FlowSetup } from '../src/flow-types'

/* Racks and their equipment, window and portable air conditioners, and louvres, from a drawing to the air. */

const registry = standardRegistry()
const add = (node: Record<string, unknown>): Op => ({ op: 'add_node', node: { parent: 'page_1', rotation: 0, props: {}, ...node } }) as Op
const thing = (id: string, kind: string, x: number, y: number, props: Record<string, unknown> = {}, more: Record<string, unknown> = {}) => add({ type: 'parametric', id, kind, x, y, props, ...more })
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
const opening = (setup: FlowSetup, id: string) => setup.openings.find((o) => o.id === id)!
const run = (solver: FlowSolver, seconds: number) => {
  let last = solver.step()
  for (let n = 0; last.timeS < seconds && n < 20000; n++) last = solver.step()
}
const M3S = 0.00047194745

describe('a rack and its equipment', () => {
  const rack = () =>
    house(
      thing('rk', 'tech.rack', 2000, 1500),
      thing('a', 'tech.server', 2000, 1500, { watts: 400 }),
      thing('b', 'tech.server', 2000, 1500, { watts: 200, airflowCfm: 60 }),
      ...[1, 2, 3].map((n) => thing(`sw${n}`, 'tech.switch', 2000, 1500, { watts: 30, rackU: 8 + n })),
    )

  it('draws in at the front and blows out at the back, at its height, warmer by its watts and airflow', () => {
    const doc = rack()
    const { setup, devices, notes } = read(doc)
    const [supply, intake] = [opening(setup, 'b'), opening(setup, 'b:return')]
    const front = intake.centreMm.y - supply.centreMm.y
    expect(front).toBeGreaterThan(200)
    expect(intake.normal).toEqual({ x: 0, y: 1, z: 0 })
    expect(supply.normal).toEqual({ x: 0, y: -1, z: 0 })
    const node = doc.nodes.b as { z?: number }
    expect(node.z).toBeGreaterThan(100)
    expect(supply.centreMm.z).toBeCloseTo(node.z! + 44.45, 0)
    expect(supply).toMatchObject({ sensibleW: 200, returnId: 'b:return', flowM3s: 60 * M3S })
    // With no airflow stated, its fans follow its watts by an assumed rise.
    expect(opening(setup, 'a').flowM3s).toBeCloseTo(400 / (FLOW_RHO_CP * 12), 9)
    expect(devices.find((d) => d.id === 'a')!.basis.airflowCfm).toBe('assumed')
    expect(notes.join('\n')).toMatch(/assumed/)
    expect(setup.heat).toEqual([])
    expect(setup.bodies!.map((b) => b.id).sort()).toEqual(['a', 'b', 'rk', 'sw1', 'sw2', 'sw3'])
  })

  it('turns round for back to front', () => {
    const { setup } = read(house(thing('s', 'tech.server', 2000, 1500, { watts: 100, airflowDir: 'Back to front' })))
    expect(opening(setup, 's').normal.y).toBe(1)
    expect(opening(setup, 's:return').normal.y).toBe(-1)
    expect(opening(setup, 's').centreMm.y).toBeGreaterThan(opening(setup, 's:return').centreMm.y)
  })

  it('solves switches closer than a cell as one, keeps every watt, and recirculates what it blows', () => {
    const { setup } = read(rack())
    for (const cellMm of [100, 125, 200, 300]) {
      const solver = createFlowSolver({ ...setup, cellMm, surfaceWm2K: 3, surfaces: [] })
      run(solver, cellMm < 125 ? 12 : 30)
      const d = solver.diagnostics()
      const flows = setup.openings.reduce((sum, o) => sum + (o.kind === 'supply' ? o.flowM3s : 0), 0)
      expect(d.inflowM3s).toBeCloseTo(flows, 6)
      expect(d.outflowM3s).toBeCloseTo(flows, 6)
      expect(d.wallLeakM3s).toBe(0)
      expect(Object.keys(d.supplyC!).sort()).toEqual(['a', 'b', 'sw1', 'sw2', 'sw3'])
      // Behind the rack is warmer than in front of it, at a server's height.
      const at = (id: string, out: number) => {
        const o = opening(setup, id)
        return sampleField(solver.field(), { x: o.centreMm.x, y: o.centreMm.y + o.normal.y * out, z: o.centreMm.z + 100 }).temperatureC
      }
      expect(at('a', 250)).toBeGreaterThan(at('a:return', 250))
    }
  }, 120000)

  it('gives no heat without watts, takes new ones, and is not switched off by the passive preset', () => {
    const model = read(house(thing('s', 'tech.switch', 2000, 1500)))
    expect(opening(model.setup, 's')).toMatchObject({ flowM3s: 0, sensibleW: 0 })
    const still = createFlowSolver({ ...model.setup, surfaces: [] })
    still.step()
    expect(still.diagnostics().inflowM3s).toBe(0)
    const set = applyFlowScenario(model, { preset: 'passive', devices: { s: { watts: 600 } } })
    expect(opening(set.setup, 's').sensibleW).toBe(600)
    expect(opening(set.setup, 's').flowM3s).toBeCloseTo(600 / (FLOW_RHO_CP * 12), 9)
    const solver = createFlowSolver({ ...set.setup, surfaces: [] })
    run(solver, 10)
    const metrics = flowMetrics(solver.field(), set.setup, { stagnantMs: 0.05, draughtMs: 0.2, occupiedMm: 1800 }, solver.diagnostics())[0]
    expect(metrics.heatSourcesW).toBe(600)
    expect(metrics.supplyOutputW).toBeNull()
    expect(applyFlowScenario(model, { preset: 'custom', devices: { s: { on: false } } }).setup.openings).toEqual([])
  }, 60000)

  it('blows an assumed draw from a server that states no watts, and says so', () => {
    const { setup, devices, notes } = read(house(thing('s', 'tech.server', 2000, 1500)))
    expect(opening(setup, 's').sensibleW).toBe(ASSUMED_SERVER_W)
    expect(opening(setup, 's').flowM3s).toBeCloseTo(ASSUMED_SERVER_W / (FLOW_RHO_CP * 12), 9)
    expect(devices[0]).toMatchObject({ watts: ASSUMED_SERVER_W, basis: { watts: 'assumed' } })
    expect(notes.join('\n')).toContain('assumed, it states no watts')
  })

  it('runs flush against a wall, and beside a vent with no return drawn', () => {
    const { setup, notes } = read(house(thing('s', 'tech.server', 2000, 450, { watts: 300 }), thing('v', 'tech.supplyvent', 1000, 2000, { airflowCfm: 100 })))
    expect(notes.join('\n')).toContain('No return vent is drawn')
    for (const cellMm of [125, 250]) {
      const solver = createFlowSolver({ ...setup, cellMm })
      run(solver, 10)
      const d = solver.diagnostics()
      expect(d.inflowM3s).toBeCloseTo(100 * M3S + 300 / (FLOW_RHO_CP * 12), 6)
      expect(d.outflowM3s).toBeCloseTo(d.inflowM3s, 9)
    }
  }, 60000)
})

describe('a window air conditioner', () => {
  const unit = (props: Record<string, unknown> = {}) => house(thing('win', 'arch.window', 2000, 0), thing('ac', 'tech.windowac', 2000, 100, { capacityBtuh: 8000, watts: 700, ...props }))

  it('blows from the top louvres as they are set, draws in below them, and leaves its heat outdoors', () => {
    const { setup, devices, notes } = read(unit({ louverUp: 25, louverSide: 30 }))
    const [supply, intake] = [opening(setup, 'ac'), opening(setup, 'ac:return')]
    expect(intake.centreMm.z).toBeLessThan(supply.centreMm.z - supply.heightMm / 2)
    expect(intake.centreMm.y).toBeCloseTo(250)
    expect(supply.centreMm.y).toBeCloseTo(250)
    expect(intake.normal).toEqual({ x: 0, y: 1, z: 0 })
    expect(anglesOf(supply)).toEqual({ tiltDeg: -25, panDeg: 30 })
    expect(supply.normal.x).toBeGreaterThan(0.4)
    expect(supply.normal.z).toBeCloseTo(Math.sin((25 * Math.PI) / 180), 6)
    expect(supply.sensibleW).toBeLessThan(0)
    expect(setup.heat).toEqual([])
    expect(setup.bodies!.find((b) => b.id === 'ac')!.outdoors!.direction).toEqual({ x: 0, y: -1, z: 0 })
    expect(devices[0]).toMatchObject({ tiltDeg: -25, panDeg: 30, basis: { tiltDeg: 'drawing', panDeg: 'drawing' } })
    expect(notes.join('\n')).toContain('outdoors')
    for (const cellMm of [100, 200, 300]) {
      const solver = createFlowSolver({ ...setup, cellMm, surfaces: [], surfaceWm2K: 0 })
      run(solver, 8)
      expect(solver.diagnostics().outflowM3s).toBeCloseTo(supply.flowM3s, 6)
      expect(Math.max(...solver.field().temperature)).toBeLessThanOrEqual(24.01)
    }
  }, 120000)

  it('turns its louvres in a what-if, and the jet goes there', () => {
    const model = read(unit())
    expect(model.devices[0]).toMatchObject({ tiltDeg: -20, panDeg: 0, basis: { tiltDeg: 'assumed' } })
    const speedAt = (tiltDeg: number, panDeg: number) => {
      const set = applyFlowScenario(model, { preset: 'custom', devices: { ac: { tiltDeg, panDeg } } })
      expect(anglesOf(opening(set.setup, 'ac'))).toEqual({ tiltDeg, panDeg })
      const solver = createFlowSolver({ ...set.setup, cellMm: 200 })
      run(solver, 12)
      const o = opening(set.setup, 'ac')
      // To its +X side of the middle, ahead of it.
      return sampleField(solver.field(), { x: o.centreMm.x + 500, y: o.centreMm.y + 500, z: o.centreMm.z }).velocity.x
    }
    expect(speedAt(0, 45)).toBeGreaterThan(speedAt(0, -45) + 0.2)
  }, 120000)

  it('in no wall keeps its heat in the room, warming it by what it draws', () => {
    const { setup, notes } = read(house(thing('ac', 'tech.windowac', 2000, 1500, { capacityBtuh: 8000, watts: 700 })))
    const supply = opening(setup, 'ac')
    expect(setup.heat).toMatchObject([{ id: 'ac:condenser', deviceId: 'ac', condenserW: 700 }])
    expect(setup.heat[0].watts + supply.sensibleW!).toBeCloseTo(700, 6)
    expect(notes.join('\n')).toContain('in no wall')
    const more = applyFlowScenario({ setup, devices: read(house(thing('ac', 'tech.windowac', 2000, 1500, { capacityBtuh: 8000, watts: 700 }))).devices, notes: [] }, { preset: 'custom', devices: { ac: { watts: 900 } } })
    expect(more.setup.heat[0].watts + opening(more.setup, 'ac').sensibleW!).toBeCloseTo(900, 6)
  })
})

describe('a portable air conditioner', () => {
  it('sends its heat out of the hose, or keeps it in the room', () => {
    const out = read(house(thing('p', 'tech.portableac', 2000, 1500)))
    expect(out.setup.heat).toEqual([])
    expect(out.setup.bodies![0].outdoors).toBeDefined()
    expect(out.notes.join('\n')).toContain('single-hose')
    expect(anglesOf(opening(out.setup, 'p'))).toEqual({ tiltDeg: -30, panDeg: 0 })
    const kept = read(house(thing('p', 'tech.portableac', 2000, 1500, { exhaust: 'Into the room', capacityBtuh: 10000, watts: 1100 })))
    expect(kept.setup.heat[0].watts + opening(kept.setup, 'p').sensibleW!).toBeCloseTo(1100, 6)
  })
})

describe('vent louvres', () => {
  it('turn a ceiling vent off straight down', () => {
    const { setup } = read(house(thing('v', 'tech.supplyvent', 2000, 1500, { louverUp: 30, louverSide: 0 })))
    const o = opening(setup, 'v')
    // Positive towards the vent's own -Y, up the plan.
    expect(o.normal.y).toBeCloseTo(-0.5, 6)
    expect(o.normal.z).toBeCloseTo(-Math.cos(Math.PI / 6), 6)
    createFlowSolver(setup).step()
  })
})

describe('a window unit whose front is not in what is solved', () => {
  const two = (rotation: number, y: number, at: { x: number; y: number }) => {
    const points = [[0, 0], [4200, 0], [4200, 6400], [0, 6400]]
    const walls = points.map(([x, py], i) => add({ type: 'wall', id: `w${i}`, a: { x, y: py }, b: { x: points[(i + 1) % 4][0], y: points[(i + 1) % 4][1] }, thickness: 200 }))
    const doc = applyEdit(createDocument(), [...walls, add({ type: 'wall', id: 'mid', a: { x: 0, y: 3200 }, b: { x: 4200, y: 3200 }, thickness: 200 }), thing('ac', 'tech.windowac', 2000, y, { capacityBtuh: 8000, watts: 700, inside: 150 }, { rotation })], registry).doc
    const made = readFlowModel(doc, 'page_1', at, registry)
    if (!made.ok) throw new Error(made.error)
    return made.model
  }
  const whole = Math.round(8000 * 0.29307107 * 0.75) + 700

  it('gives its condenser heat to the room its back is in, from the room next door', () => {
    // Fixed on the lower face of the wall between the rooms, its front in the lower room, its back in the upper.
    const model = two(0, 3300, { x: 2000, y: 1500 })
    expect(model.setup.heat).toMatchObject([{ id: 'ac:condenser', condenserW: 700 }])
    expect(Math.abs(model.setup.heat[0].watts - whole)).toBeLessThanOrEqual(2)
    expect(applyFlowScenario(model, { preset: 'custom' }).setup.heat[0].watts).toBeCloseTo(model.setup.heat[0].watts, 6)
  })

  it('heats the room when turned round, its front outdoors', () => {
    // On the outer face of the top wall, facing out: its hot end is in the room.
    const model = two(180, -100, { x: 2000, y: 1500 })
    expect(model.setup.heat).toMatchObject([{ id: 'ac:condenser', condenserW: 700 }])
    expect(model.notes.join('\n')).toContain('outdoors: it gives off')
  })
})
