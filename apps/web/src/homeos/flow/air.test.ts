import { describe, expect, it } from 'vitest'
import { applyOps, createDocument, type Op } from '@opencalque/core'
import { createFlowSolver, readFlowModel } from '@opencalque/homeos/airflow'
import { standardRegistry } from '@opencalque/warehouse'
import { airPlan, airTest, walledIn } from './airPlan'
import { FieldTextures } from './layers/field'
import { ACROSS, emittersOf, ParticleCpu, sinksOf, straying } from './layers/particleCpu'
import { buildRoom, facingOf, inTheWay, shellOf } from './room'
import { inPolygon, sampleRoom } from './setup'

const add = (node: Record<string, unknown>): Op => ({ op: 'add_node', node: { parent: 'page_1', ...node } }) as Op
const wall = (id: string, ax: number, ay: number, bx: number, by: number, thickness = 200) => add({ type: 'wall', id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness })

/** Two rooms of 3 x 3 m side by side behind a 200 mm partition with a door, and a door to the outside. */
function two(open: boolean) {
  const doc = applyOps(createDocument(), [
    wall('n', 0, 0, 6200, 0),
    wall('e', 6200, 0, 6200, 3200),
    wall('s', 6200, 3200, 0, 3200),
    wall('w', 0, 3200, 0, 0),
    wall('p', 3100, 0, 3100, 3200),
    add({ type: 'parametric', id: 'between', kind: 'arch.door', x: 3100, y: 1600, rotation: 90, props: {} }),
    add({ type: 'parametric', id: 'front', kind: 'arch.door', x: 0, y: 1600, rotation: 90, props: {} }),
    add({ type: 'room', id: 'left', name: 'Left', x: 1500, y: 1500 }),
    add({ type: 'room', id: 'right', name: 'Right', x: 4600, y: 1500 }),
    add({ type: 'parametric', id: 'vent', kind: 'tech.supplyvent', x: 1000, y: 1000, rotation: 0, props: { airflowCfm: 300 } }),
  ])
  const made = readFlowModel(doc, 'page_1', 'home', standardRegistry())
  if (!made.ok) throw new Error(made.error)
  const { setup } = made.model
  return { ...setup, cellMm: 200, doorways: setup.doorways!.map((d) => ({ ...d, open })) }
}

describe('the building drawn', () => {
  it('stands its walls at their thickness on a floor that leaves no gap between rooms', () => {
    const shell = shellOf(two(false))
    const ground = [...shell.floors, ...shell.walls.filter((w) => w.bottom === 0).map((w) => w.outline)]
    let bare = 0
    for (let x = 1; x < 6200; x += 47) for (let y = 1; y < 3200; y += 47) if (!ground.some((ring) => inPolygon({ x, y }, ring))) bare++
    expect(bare).toBe(0)
    // The partition is 200 mm thick.
    const across = shell.walls.filter((w) => w.outline.every((p) => Math.abs(p.x - 3100) <= 100.5)).flatMap((w) => w.outline.map((p) => p.x))
    expect([Math.min(...across), Math.max(...across)].map(Math.round)).toEqual([3000, 3200])
    expect(shell.doors.map((d) => d.id).sort()).toEqual(['between', 'front'])
  })

  it('makes walls for a room that carries none', () => {
    const shell = shellOf(sampleRoom({ supply: 's', return: 'r', heat: 'h' }))
    expect(shell.walls.length).toBeGreaterThanOrEqual(4)
    expect(shell.floors.length).toBeGreaterThan(shell.walls.length - 1)
  })

  it('shows a door open or shut, an outside one always shut', () => {
    const doors = (open: boolean) => Object.fromEntries(buildRoom(two(open), { x: 3100, y: 1600 }).doors.map((d) => [d.id, d.open]))
    expect(doors(false)).toEqual({ between: false, front: false })
    expect(doors(true)).toEqual({ between: true, front: false })
  })

  it('lowers the walls between the eye and a room, a stub with no room beside it too', () => {
    const rooms = [{ outline: [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 3000 }, { x: 0, y: 3000 }], holes: [] }]
    const south = facingOf([{ x: 0, y: 3000 }, { x: 3000, y: 3000 }, { x: 3000, y: 3200 }, { x: 0, y: 3200 }], rooms)
    expect(inTheWay(south, { x: 1500, y: 8000 })).toBe(true)
    expect(inTheWay(south, { x: 1500, y: -5000 })).toBe(false)
    const stub = facingOf([{ x: 3000, y: 3200 }, { x: 3200, y: 3200 }, { x: 3200, y: 4200 }, { x: 3000, y: 4200 }], rooms)
    expect(inTheWay(stub, { x: 1500, y: 8000 })).toBe(true)
    expect(inTheWay(stub, { x: 1500, y: -5000 })).toBe(false)
  })
})

describe('what is air in the picture', () => {
  const field = { nx: 32, ny: 17, cellMm: 200, originMm: { x: 0, y: 0, z: 0 } }
  const walledAt = (open: boolean) => {
    const plan = airPlan(two(open), field)
    return (x: number, y: number, z = 1000) => walledIn(plan, x / 1000, y / 1000, z / 1000)
  }

  it('is the rooms up to the faces of their walls, and an open doorway up to its head', () => {
    const shut = walledAt(false)
    const open = walledAt(true)
    expect([shut(1500, 1500), shut(2980, 500), shut(3020, 500), shut(3100, 500)]).toEqual([false, false, true, true])
    expect([shut(3100, 1600), open(3100, 1600), open(3100, 1600, 2300), open(3100, 500)]).toEqual([true, false, true, true])
    expect(airTest(two(true))(3100, 1600, 1000)).toBe(true)
    expect(airTest(two(false))(3100, 1600, 1000)).toBe(false)
  })

  it.each([false, true])('keeps every particle and tail out of the walls, doors open: %s', (open) => {
    const setup = two(open)
    const solver = createFlowSolver(setup)
    for (let n = 0; n < 40; n++) solver.step()
    const flow = solver.field()
    const textures = new FieldTextures()
    textures.set(flow)
    textures.walls(setup)
    let seed = 1
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
    const sim = new ParticleCpu(600, Math.ceil(600 / ACROSS), 4, random)
    sim.setAir(flow, emittersOf(setup, flow), sinksOf(setup, flow), textures.cells, textures.cellCount, textures.walled)
    sim.reset(10)
    for (let step = 1; step <= 60; step++) {
      sim.step(0.1, 10 + step * 0.1)
      sim.record(step % sim.slots)
    }
    const air = airTest(setup)
    const o = flow.originMm
    const found = straying(flow, sim.state, sim.history, { count: sim.count, rows: sim.rows, slots: sim.slots, head: 60 % sim.slots }, (x, y, z) => air(x * 1000 + o.x, y * 1000 + o.y, z * 1000 + o.z), textures.walled)
    expect(found.pieces).toBeGreaterThan(500)
    // The plan is a grid of 10 mm: a particle may stand that far into a face.
    expect(found.outside).toBeLessThanOrEqual(3)
    expect(found.crossing).toBeLessThanOrEqual(3)
  }, 60000)
})
