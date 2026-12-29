import { applyEdit, createDocument, rotate, type Document, type Op, type Vec2 } from '@opencalque/core'
import { standardRegistry } from '@opencalque/warehouse'
import { describe, expect, it } from 'vitest'
import { createFlowSolver, readFlowModel, validateFlowSetup } from '../src/airflow'
import type { FlowSetup } from '../src/flow-types'

/* Whatever stands against a wall keeps its air and its heat on its own side of it. */

const registry = standardRegistry()
const add = (node: Record<string, unknown>): Op => ({ op: 'add_node', node: { parent: 'page_1', rotation: 0, props: {}, ...node } }) as Op

/** A thing placed against a wall that runs along x, the thing's room on its +y side. */
interface Placed {
  id: string
  kind: string
  /** From the wall's face to its origin, mm. */
  off: number
  x?: number
  turn?: number
  z?: number
  props?: Record<string, unknown>
}

interface Case {
  wallMm: number
  /** How deep the two rooms are, which sets where the wall falls on the grid. */
  phase: number
  /** The whole plan turned, degrees. */
  turn: number
}

/** Two rooms with no doorway, one above the other in plan before it is turned; the things stand in the lower one. */
function twoRooms(things: Placed[], { wallMm, phase, turn }: Case): { doc: Document; middle: number; at: (p: Vec2) => Vec2 } {
  const middle = 2500 + phase
  const end = middle + 2600 + phase / 2
  const at = (p: Vec2) => rotate(p, turn)
  const wall = (id: string, a: [number, number], b: [number, number], thickness = 200) => add({ type: 'wall', id, a: at({ x: a[0], y: a[1] }), b: at({ x: b[0], y: b[1] }), thickness })
  const face = middle + wallMm / 2
  const ops = [
    wall('w0', [0, 0], [3600, 0]),
    wall('w1', [3600, 0], [3600, end]),
    wall('w2', [3600, end], [0, end]),
    wall('w3', [0, end], [0, 0]),
    wall('mid', [0, middle], [3600, middle], wallMm),
    ...things.map((t) => add({ type: 'parametric', id: t.id, kind: t.kind, ...at({ x: t.x ?? 1800, y: face + t.off }), rotation: ((t.turn ?? 0) + turn) % 360, props: t.props ?? {}, ...(t.z === undefined ? {} : { z: t.z }) })),
  ]
  return { doc: applyEdit(createDocument(), ops, registry).doc, middle, at }
}

const home = (doc: Document): FlowSetup => {
  const made = readFlowModel(doc, 'page_1', 'home', registry)
  if (!made.ok) throw new Error(made.error)
  expect(validateFlowSetup(made.model.setup)).toEqual([])
  return { ...made.model.setup, surfaceWm2K: 0, surfaces: [] }
}

/** Runs a few steps and tells what reached each of the two rooms. */
function reached(setup: FlowSetup, middle: number, turn: number) {
  const solver = createFlowSolver(setup)
  for (let n = 0; n < 4; n++) solver.step()
  const field = solver.field()
  const { nx, ny, nz, cellMm, originMm, solid, velocity, temperature } = field
  const near = { moved: 0, warmed: 0 }
  const far = { moved: 0, warmed: 0, air: 0 }
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const c = i + nx * (j + ny * k)
        if (solid[c]) continue
        const p = rotate({ x: originMm.x + (i + 0.5) * cellMm, y: originMm.y + (j + 0.5) * cellMm }, -turn)
        const side = p.y < middle ? far : near
        side.moved = Math.max(side.moved, Math.hypot(velocity[3 * c], velocity[3 * c + 1], velocity[3 * c + 2]))
        side.warmed = Math.max(side.warmed, Math.abs(temperature[c] - setup.initialTemperatureC))
        if (side === far) far.air++
      }
  return { near, far, said: solver.assumptions.join('\n') }
}

const RACK: Placed[] = [
  { id: 'rk', kind: 'tech.rack', off: 500 },
  { id: 'a', kind: 'tech.server', off: 500, props: { watts: 600 } },
  { id: 'b', kind: 'tech.server', off: 500, props: { watts: 400, airflowCfm: 60 } },
  { id: 'sw', kind: 'tech.switch', off: 500, props: { watts: 60, rackU: 20 } },
]

/** Each with what it must do to its own room: move its air, or only warm it. */
const THINGS: [name: string, things: Placed[], moves: boolean][] = [
  // A rack is 1000 mm deep and a server 700 mm: back to the wall, front to the wall, and pushed into it.
  ['a filled rack with its back flush', RACK, true],
  ['a filled rack with its front flush', RACK.map((t) => ({ ...t, turn: 180 })), true],
  ['a rack pushed 150 mm into the wall', RACK.map((t) => ({ ...t, off: 350 })), true],
  ['a loose server on the floor, back flush', [{ id: 's', kind: 'tech.server', off: 350, props: { watts: 500 } }], true],
  ['a loose server, side to the wall', [{ id: 's', kind: 'tech.server', off: 225, turn: 90, props: { watts: 500 } }], true],
  ['a router against the wall', [{ id: 'r', kind: 'tech.router', off: 80, props: { watts: 40 } }], true],
  ['a portable unit exhausting into the room, back flush', [{ id: 'ac', kind: 'tech.portableac', off: 200, props: { exhaust: 'Into the room', capacityBtuh: 8000 } }], true],
  ['a portable unit exhausting into the room, front to the wall', [{ id: 'ac', kind: 'tech.portableac', off: 200, turn: 180, props: { exhaust: 'Into the room', capacityBtuh: 8000 } }], true],
  ['a portable unit with a hose, back flush', [{ id: 'ac', kind: 'tech.portableac', off: 200, props: { capacityBtuh: 8000 } }], true],
  ['a wall unit on the wall', [{ id: 'ac', kind: 'arch.aircon', off: 0, x: 1400, props: { capacityBtuh: 9000 } }], true],
  ['a wall unit facing the wall', [{ id: 'ac', kind: 'arch.aircon', off: 220, x: 2200, turn: 180, props: { capacityBtuh: 9000 } }], true],
  ['a wall unit facing the wall, its front 60 mm into it', [{ id: 'ac', kind: 'arch.aircon', off: 160, x: 2200, turn: 180, props: { capacityBtuh: 9000 } }], true],
  ['a heater with a fan facing the wall, its front well into it', [{ id: 'h', kind: 'tech.heater', off: 60, turn: 180, props: { airflowCfm: 80, watts: 1500 } }], true],
  ['a window unit in no wall, facing it, its front into it', [{ id: 'ac', kind: 'tech.windowac', off: 100, turn: 180, props: { inside: 150, capacityBtuh: 8000 } }], true],
  ['a supply and a return vent on the wall', [{ id: 'v', kind: 'tech.supplyvent', off: 130, x: 1000, z: 1200, props: { airflowCfm: 150 } }, { id: 'r', kind: 'tech.returnvent', off: 180, x: 2600, z: 400 }], true],
  ['ceiling vents at the wall', [{ id: 'v', kind: 'tech.supplyvent', off: 130, x: 1000, props: { airflowCfm: 150 } }, { id: 'r', kind: 'tech.returnvent', off: 180, x: 2600 }], true],
  ...(['pedestal', 'desk', 'tower', 'box'] as const).flatMap((style): [string, Placed[], boolean][] => [
    [`a ${style} fan facing away from the wall`, [{ id: 'f', kind: `tech.fan.${style}`, off: 120 }], true],
    [`a ${style} fan facing the wall`, [{ id: 'f', kind: `tech.fan.${style}`, off: 420, turn: 180 }], true],
  ]),
  ['a ceiling fan at the wall', [{ id: 'f', kind: 'tech.ceilingfan', off: 100 }], true],
  ['a heater with a fan, back flush', [{ id: 'h', kind: 'tech.heater', off: 125, props: { airflowCfm: 80, watts: 1500 } }], true],
  ['a heater with a fan, facing the wall', [{ id: 'h', kind: 'tech.heater', off: 125, turn: 180, props: { airflowCfm: 80, watts: 1500 } }], true],
  ['a plain heater against the wall', [{ id: 'h', kind: 'tech.heater', off: 125, props: { watts: 1500 } }], false],
  ['a radiator on the wall', [{ id: 'h', kind: 'arch.radiator', off: 0, x: 1200 }], false],
  ['a window unit in no wall, its back flush', [{ id: 'ac', kind: 'tech.windowac', off: 350, props: { inside: 150, capacityBtuh: 8000 } }], true],
]

/* The full run of walls, cells and turns was made when this was written; these are a spread of it. */
const CASES: (Case & { cells: number[] })[] = [
  { wallMm: 100, phase: 0, turn: 0, cells: [125, 200] },
  { wallMm: 50, phase: 70, turn: 90, cells: [200] },
  { wallMm: 100, phase: 130, turn: 180, cells: [200] },
  { wallMm: 300, phase: 70, turn: 270, cells: [300] },
  { wallMm: 100, phase: 0, turn: 30, cells: [200] },
]

const WIDE = typeof process !== 'undefined' && process.env.FLOW_WALLS === 'wide'
const cases = WIDE
  ? [50, 100, 200, 300].flatMap((wallMm) => [0, 70, 130].flatMap((phase) => [0, 90, 180, 270, 30].map((turn) => ({ wallMm, phase, turn, cells: [125, 200, 300] }))))
  : CASES

describe('equipment against a thin wall', () => {
  it.each(THINGS)('keeps to its own room: %s', (_, things, moves) => {
    const failed: string[] = []
    for (const one of cases) {
      const { doc, middle } = twoRooms(things, one)
      const setup = home(doc)
      const bare = home(twoRooms([], one).doc)
      for (const cellMm of one.cells) {
        const label = `wall ${one.wallMm}, phase ${one.phase}, turn ${one.turn}, cells ${cellMm}`
        const { near, far, said } = reached({ ...setup, cellMm }, middle, one.turn)
        if (far.moved > 1e-3 || far.warmed > 1e-4) failed.push(`${label}: reached the far room (${far.moved.toExponential(1)} m/s, ${far.warmed.toExponential(1)} K)`)
        // A room fan whose blades are all in the cells of a wall says that it has no air to push.
        const walled = things.some((t) => t.kind.includes('fan')) && said.includes('with no air to push')
        // A ceiling fan moves no air on cells so large that no face lies at its height, wall or no wall.
        const coarse = cellMm >= 250 && things.some((t) => t.kind === 'tech.ceilingfan')
        if (!(moves ? near.moved > 0.01 : near.warmed > 0) && !walled && !coarse) failed.push(`${label}: did nothing in its own room`)
        // Nothing of it is solid over there either.
        const air = reached({ ...bare, cellMm }, middle, one.turn).far.air
        if (far.air !== air) failed.push(`${label}: ${air - far.air} cells of the far room are solid`)
      }
    }
    expect(failed).toEqual([])
  }, 600000)

  it('keeps the heat of equipment whose air has no place', () => {
    const face = (id: string, kind: 'supply' | 'return', x: number) => ({ id, name: id, kind, centreMm: { x, y: 1000, z: 300 }, atMm: { x: 1000, y: 1000 }, widthMm: 400, heightMm: 100, normal: { x: kind === 'supply' ? 1 : -1, y: 0, z: 0 }, flowM3s: kind === 'supply' ? 0.03 : 0, temperatureC: 24, gear: {} })
    const setup: FlowSetup = {
      outline: [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 2000 }, { x: 0, y: 2000 }],
      holes: [],
      heightMm: 2400,
      cellMm: 200,
      // The intake is drawn well outside the room.
      openings: [{ ...face('server', 'supply', 1200), sensibleW: 500, returnId: 'intake' }, face('intake', 'return', 9000)],
      fans: [],
      heat: [],
      initialTemperatureC: 24,
      surfaceWm2K: 0,
    }
    const solver = createFlowSolver(setup)
    for (let n = 0; n < 4; n++) solver.step()
    expect(solver.assumptions.join()).toContain('Left out')
    expect(Math.max(...solver.field().temperature)).toBeGreaterThan(24)
  })

  it('lets a window unit in the wall put its condenser heat next door, which is what it is for', () => {
    for (const wallMm of [100, 200]) {
      const { doc, middle } = twoRooms([{ id: 'ac', kind: 'tech.windowac', off: 0, props: { inside: 150, capacityBtuh: 8000 }, z: 1000 }], { wallMm, phase: 0, turn: 0 })
      const setup = home(doc)
      expect(setup.heat.map((x) => x.id)).toEqual(['ac:condenser'])
      const { far } = reached({ ...setup, cellMm: 200 }, middle, 0)
      expect(far.warmed).toBeGreaterThan(0)
      // Its fan is its own room's.
      expect(far.moved).toBeLessThan(0.05)
    }
  })
})
