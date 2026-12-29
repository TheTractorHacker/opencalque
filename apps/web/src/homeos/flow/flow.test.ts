import { describe, expect, it } from 'vitest'
import { createDocument } from '@opencalque/core'
import { SWEEP_PERIOD_S, sweepReachMm } from '@opencalque/homeos/fans'
import { aimJet, anglesOf, createFlowSolver, sampleField, validateFlowSetup, type FlowField, type FlowSetup } from '@opencalque/homeos/airflow'
import { colourInto } from './colors'
import { sortFoamFiles } from './openfoam'
import { boundsOf, fineCell, newFan, newHeat, newOpening, place, placementOf, sampleRoom, setupFromCfd, wallsOf, withHeight } from './setup'
import { FieldTextures } from './layers/field'
import { Governor } from './layers/governor'
import { ACROSS, emittersOf, ParticleCpu, sinksOf, substepsFor, turnedEmitters } from './layers/particleCpu'
import { classOf } from './layers/stagnation'
import { arrowsOf } from './layers/vectors'
import { DEFAULT_FLOW_VIEW } from './options'
import { unitsOf } from './format'
import { applyInputs, layersOfMode, MODES, modeOf, runtimeOf, type Inputs } from './pipeline'
import { cutAt, extremesAt } from './plane'
import { buildRoom, slabCorners, swingHeads, wallPanels } from './room'
import { available, rangeOf, seedsOf, trace } from './trails'

const names = { supply: 'Supply 1', return: 'Return 1', heat: 'Heat 1' }

/** Air going right at 1 m/s everywhere in a 2 x 1 x 1 m box, warmer to the right. */
function uniform(): FlowField {
  const [nx, ny, nz] = [10, 5, 5]
  const n = nx * ny * nz
  const velocity = new Float32Array(n * 3)
  const temperature = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    velocity[i * 3] = 1
    temperature[i] = 18 + (i % nx)
  }
  return { nx, ny, nz, cellMm: 200, originMm: { x: 0, y: 0, z: 0 }, solid: new Uint8Array(n), velocity, temperature, timeS: 0 }
}

describe('where things stand', () => {
  it('names the walls of an L-shaped room, their normals into it', () => {
    const walls = wallsOf([{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 2000 }, { x: 2000, y: 2000 }, { x: 2000, y: 4000 }, { x: 0, y: 4000 }])
    expect(walls.map((w) => w.side)).toEqual(['top', 'right', 'bottom', 'right', 'bottom', 'left'])
  })

  it('puts an opening on a wall, tilted, and reads back where it is', () => {
    const room = sampleRoom(names)
    const supply = place(room, room.openings[0], { alongMm: 1000, upMm: 2000, downDeg: 30 })
    expect(placementOf(room, supply)).toEqual({ surface: placementOf(room, room.openings[0]).surface, alongMm: 1000, downDeg: 30 })
    expect(Math.hypot(supply.normal.x, supply.normal.y, supply.normal.z)).toBeCloseTo(1)
    const up = place(room, supply, { surface: 'ceiling' })
    expect(up.centreMm.z).toBe(room.heightMm)
    expect(withHeight({ ...room, openings: [up] }, 3000).openings[0].centreMm.z).toBe(3000)
  })

  it('makes setups the solver takes, with what is added to them', () => {
    const room = sampleRoom(names)
    expect(validateFlowSetup(room)).toEqual([])
    const more = { ...room, openings: [...room.openings, newOpening(room, 'supply', (n) => `S${n}`)], fans: [newFan(room, (n) => `F${n}`)], heat: [...room.heat, newHeat(room, (n) => `H${n}`)] }
    expect(validateFlowSetup(more)).toEqual([])
    expect(new Set([...more.openings, ...more.heat].map((x) => x.id)).size).toBe(more.openings.length + more.heat.length)
    expect(boundsOf(room.outline)).toEqual({ minX: 0, maxX: 5000, minY: 0, maxY: 4000 })
  })

  it('draws the room of an OpenFOAM case', () => {
    const setup = setupFromCfd({ name: 'x', widthMm: 4000, depthMm: 3000, heightMm: 2500, inlet: { wall: 'left', offsetMm: 1000, widthMm: 400, bottomMm: 2000, heightMm: 200, airflow: { value: 100, unit: 'L/s' }, temperatureC: 14 }, outlet: { wall: 'bottom', offsetMm: 500, widthMm: 600, bottomMm: 100, heightMm: 300 }, heat: {} as never }, names)
    expect(setup.openings.map((o) => o.centreMm)).toEqual([{ x: 0, y: 1200, z: 2100 }, { x: 800, y: 3000, z: 250 }])
    expect(setup.openings[0].flowM3s).toBeCloseTo(0.1)
  })
})

describe('the animation', () => {
  it('traces a trajectory with the air, timed by its speed, and spans the colours over the values', () => {
    const field = uniform()
    const supply = { id: 's', name: 's', kind: 'supply' as const, centreMm: { x: 0, y: 500, z: 500 }, widthMm: 400, heightMm: 200, normal: { x: 1, y: 0, z: 0 }, flowM3s: 0.08, temperatureC: 14 }
    const seeds = seedsOf({ openings: [supply], fans: [], heat: [] }, field.cellMm)
    expect(seeds.length).toBeGreaterThan(20)
    const line = trace(field, seeds[0], 60, [supply])
    const last = (line.length - 1) * 3
    expect(line.points[last]).toBeGreaterThan(1800)
    expect(line.points[last + 1]).toBeCloseTo(seeds[0].at.y)
    // At 1 m/s, a second a metre.
    expect(line.time[line.length - 1]).toBeCloseTo((line.points[last] - line.points[0]) / 1000, 2)
    expect(line.alpha.slice(line.length).every((a) => a === 0)).toBe(true)
    // Traced backwards, it is given in the order the air goes.
    const back = trace(field, { at: { x: 1500, y: 500, z: 500 }, way: -1 }, 60, [supply])
    expect(back.points[0]).toBeLessThan(200)
    expect(back.points[(back.length - 1) * 3]).toBe(1500)
    expect(rangeOf(field, 'speed')).toEqual([0, 1])
    expect(rangeOf(field, 'temperature')).toEqual([18, 27])
    const rgb = new Float32Array(3)
    colourInto('speed', 99, [0, 1], rgb, 0)
    expect(rgb[0]).toBe(1)
  })

  it('runs the solver on the sample room into air that moves, with lines that go far', () => {
    const room = { ...sampleRoom(names), cellMm: 400 }
    const solver = createFlowSolver(room)
    for (let i = 0; i < 40; i++) solver.step()
    expect(rangeOf(solver.field(), 'speed')[1]).toBeGreaterThanOrEqual(0.2)
    const lengths = seedsOf(room, 400).map((seed) => trace(solver.field(), seed, 100, room.openings).length)
    expect(Math.max(...lengths)).toBeGreaterThan(20)
  })

  it('makes finer cells for high quality, within the cap', () => {
    const room = sampleRoom(names)
    expect(fineCell(room)).toBeLessThan(room.cellMm)
    expect(validateFlowSetup({ ...room, cellMm: fineCell(room) })).toEqual([])
    const hall = { ...room, outline: [{ x: 0, y: 0 }, { x: 20000, y: 0 }, { x: 20000, y: 15000 }, { x: 0, y: 15000 }], cellMm: 200 }
    expect(validateFlowSetup({ ...hall, cellMm: fineCell(hall) })).toEqual(validateFlowSetup(hall))
  })
})

it('tells the files of an OpenFOAM case apart', () => {
  const found = sortFoamFiles(['FoamFile { object T; }', 'FoamFile\n{\n    object      U;\n}', '{"widthMm": 1, "inlet": {}, "outlet": {}}', 'noise'])
  expect(found.U).toContain('U;')
  expect(found.T).toContain('T;')
  expect(found.input?.widthMm).toBe(1)
})

describe('the particles', () => {
  let seed = 1
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646
  const supply = { id: 's', name: 's', kind: 'supply' as const, centreMm: { x: 0, y: 500, z: 500 }, widthMm: 400, heightMm: 200, normal: { x: 1, y: 0, z: 0 }, flowM3s: 0.08, temperatureC: 14 }

  /** The uniform box with a wall one cell thick across it at cell i, and the air of cells given. */
  function run(field: FlowField, emitters = emittersOf({ openings: [], fans: [] }, field), sinks = sinksOf({ openings: [] }, field)) {
    const textures = new FieldTextures()
    textures.set(field)
    const sim = new ParticleCpu(200, 1, 4, random)
    sim.setAir(field, emitters, sinks, textures.cells, textures.cellCount)
    sim.reset(10)
    return sim
  }
  const cellOf = (field: FlowField, sim: ParticleCpu, p: number) => [0, 1, 2].map((a) => Math.floor((sim.state[p * 4 + a] * 1000) / field.cellMm))

  it('are born in the air and carried with it', () => {
    const field = uniform()
    const sim = run(field)
    const before = Float32Array.from(sim.state)
    sim.step(0.05, 10.05)
    let carried = 0
    for (let p = 0; p < sim.count; p++) {
      const [i, j, k] = cellOf(field, sim, p)
      expect(i >= 0 && i < 10 && j >= 0 && j < 5 && k >= 0 && k < 5).toBe(true)
      // Those not born anew went 5 cm along x.
      if (sim.state[p * 4 + 3] === before[p * 4 + 3]) {
        carried++
        expect(sim.state[p * 4]).toBeLessThanOrEqual(before[p * 4] + 0.0501)
      }
    }
    expect(carried).toBeGreaterThan(100)
  })

  it('never pass through a wall one cell thick, however long the step', () => {
    const field = uniform()
    // Fast air, and a wall across it that the field says is solid.
    for (let c = 0; c < field.solid.length; c++) {
      field.velocity[c * 3] = 4
      field.velocity[c * 3 + 1] = 1
      if (c % field.nx === 5) field.solid[c] = 1
    }
    const sim = run(field)
    for (let step = 0; step < 40; step++) {
      const side = Array.from({ length: sim.count }, (_, p) => cellOf(field, sim, p)[0] < 5)
      const born = Array.from({ length: sim.count }, (_, p) => sim.state[p * 4 + 3])
      sim.step(0.2, 10 + (step + 1) * 0.2)
      for (let p = 0; p < sim.count; p++) {
        const [i] = cellOf(field, sim, p)
        expect(i).not.toBe(5)
        if (sim.state[p * 4 + 3] === born[p]) expect(i < 5).toBe(side[p])
      }
    }
  })

  it('never pass between two solid cells that touch at an edge', () => {
    const field = uniform()
    // A slanting wall one cell thick: its cells meet only at their edges.
    for (let c = 0; c < field.solid.length; c++) {
      field.velocity[c * 3] = 2
      field.velocity[c * 3 + 1] = 0.7
      if ((c % field.nx) + (Math.floor(c / field.nx) % field.ny) === 6) field.solid[c] = 1
    }
    const sim = run(field)
    const side = (p: number) => cellOf(field, sim, p)[0] + cellOf(field, sim, p)[1] < 6
    for (let step = 1; step <= 100; step++) {
      const was = Array.from({ length: sim.count }, (_, p) => side(p))
      const born = Array.from({ length: sim.count }, (_, p) => sim.state[p * 4 + 3])
      sim.step(0.1, 10 + step * 0.1)
      for (let p = 0; p < sim.count; p++) if (sim.state[p * 4 + 3] === born[p]) expect(side(p)).toBe(was[p])
    }
    // Trajectories too: from one side, never to the other.
    for (let j = 0; j < 5; j++) {
      const line = trace(field, { at: { x: 100, y: 100 + j * 200, z: 500 }, way: 1 }, 100, [])
      const sides = Array.from({ length: line.length }, (_, n) => Math.floor(line.points[n * 3] / 200) + Math.floor(line.points[n * 3 + 1] / 200) < 6)
      expect(new Set(sides).size).toBe(1)
    }
  })

  it('keep their number on a screen held to 30 frames a second', () => {
    const governor = new Governor()
    for (let i = 0; i < 900; i++) governor.push(33.4)
    expect(governor.share).toBe(1)
    // Frames that fewer particles do make quicker are still thinned for.
    const slow = new Governor()
    for (let i = 0; i < 900; i++) slow.push(10 + 60 * slow.share)
    expect(10 + 60 * slow.share).toBeLessThanOrEqual(33)
  })

  it('leave by a return and are born at what moves the air', () => {
    const field = uniform()
    const back = { ...supply, id: 'r', kind: 'return' as const, centreMm: { x: 2000, y: 500, z: 500 }, widthMm: 1000, heightMm: 1000, normal: { x: -1, y: 0, z: 0 } }
    const emitters = emittersOf({ openings: [supply], fans: [] }, field)
    expect(emitters).toHaveLength(1)
    expect(emitters[0].upTo).toBeCloseTo(1)
    const sim = run(field, emitters, sinksOf({ openings: [back] }, field))
    let atSupply = 0
    for (let step = 1; step <= 60; step++) {
      sim.step(0.05, 10 + step * 0.05)
      for (let p = 0; p < sim.count; p++) {
        // None stays against the far wall: it is gone as it reaches the return.
        if (sim.state[p * 4 + 3] !== Math.fround(10 + step * 0.05)) expect(sim.state[p * 4]).toBeLessThan(2 - 0.1)
        if (sim.state[p * 4 + 3] === Math.fround(10 + step * 0.05) && sim.state[p * 4] < 0.13) atSupply++
      }
    }
    expect(atSupply).toBeGreaterThan(20)
  })

  it('keeps a record of where they were, in the layout of the texture', () => {
    const sim = run(uniform())
    sim.record(2)
    expect(sim.history.slice(2 * ACROSS * 4, 2 * ACROSS * 4 + 8)).toEqual(sim.state.slice(0, 8))
    expect(substepsFor(2, 0.2, 200)).toBe(4)
    expect(substepsFor(0, 0.2, 200)).toBe(1)
  })

  it('are thinned when frames come slowly, and given back slowly', () => {
    const governor = new Governor()
    for (let i = 0; i < 50; i++) governor.push(40)
    expect(governor.share).toBeLessThan(1)
    const thinned = governor.share
    for (let i = 0; i < 70; i++) governor.push(16)
    expect(governor.share).toBe(thinned)
    for (let i = 0; i < 200; i++) governor.push(16)
    expect(governor.share).toBeGreaterThan(thinned)
    expect(governor.fps).toBeCloseTo(62.5)
  })
})

describe('the other layers', () => {
  it('point arrows along the air, on a grid no finer than asked', () => {
    const { arrows, spacingMm } = arrowsOf(uniform(), 500, 'speed')
    expect(spacingMm).toBe(500)
    expect(arrows).toHaveLength(4 * 2 * 2)
    expect(arrows[0].way).toEqual([1, 0, 0])
    expect(arrows[0].value).toBeCloseTo(1)
    expect(arrowsOf(uniform(), 500, 'speed', (x) => x < 1000).arrows).toHaveLength(8)
  })

  it('keep a cut in the air and name its hottest and coldest', () => {
    const field = uniform()
    expect(cutAt(field, 'z', 5000)).toBe(900)
    expect(cutAt(field, 'x', -5)).toBe(100)
    const { hot, cold } = extremesAt(field, 500, () => true)
    expect([cold!.value, hot!.value]).toEqual([18, 27])
    expect(hot!.x).toBe(1900)
  })

  it('show no colours for what the field does not hold', () => {
    const field = uniform()
    expect(available(field, 'pressure')).toBe(false)
    expect(rangeOf(field, 'age')).toEqual([0, 1])
    field.pressure = new Float32Array(field.solid.length).fill(-0.2)
    expect(available(field, 'pressure')).toBe(true)
    expect(rangeOf(field, 'pressure')).toEqual([-0.2, 0.2])
  })

  it('tells stagnant air from calm and draughty', () => {
    const t = DEFAULT_FLOW_VIEW.thresholds
    expect([0.01, 0.1, 0.5].map((v) => classOf(v, t))).toEqual(['stagnant', 'calm', 'draughty'])
  })

  it('cuts an open doorway out of the walls it goes through, and leaves a closed one', () => {
    const door = { id: 'd', name: 'd', a: { x: 1000, y: -50 }, b: { x: 1900, y: -50 }, sillMm: 0, heightMm: 2000, wallMm: 100, open: true }
    const panels = wallPanels({ x: 0, y: 0 }, { x: 3000, y: 0 }, 2500, [door])
    expect(panels).toEqual([{ from: 0, to: 1000, low: 0, high: 2500 }, { from: 1000, to: 1900, low: 2000, high: 2500 }, { from: 1900, to: 3000, low: 0, high: 2500 }])
    expect(wallPanels({ x: 0, y: 0 }, { x: 3000, y: 0 }, 2500, [{ ...door, open: false }])).toHaveLength(1)
    expect(wallPanels({ x: 0, y: 4000 }, { x: 3000, y: 4000 }, 2500, [door])).toHaveLength(1)
  })

})

describe('from the drawing to what is solved', () => {
  const setup = () => ({ ...sampleRoom(names), surfaces: [{ a: { x: 0, y: 0 }, b: { x: 5000, y: 0 }, uWm2K: 3, outsideC: 24 }], heat: [{ id: 'server', name: 'Server', centreMm: { x: 1000, y: 1000, z: 500 }, sizeMm: { x: 400, y: 400, z: 400 }, watts: 200, deviceId: 'server' }] })
  const inputs = (): Inputs => ({ doc: createDocument(), setup: setup(), planId: null, devices: [{ id: 'server', name: 'Server', kind: 'tech.server', role: 'heat', haEntity: 'switch.server', on: true, watts: 200, basis: { on: 'assumed' } }], notes: [], choice: 'custom', own: {}, entities: null, at: null, outdoorEntity: '', dataset: undefined, hvac: undefined })

  it('keeps the outer walls apart only with an outdoor temperature', () => {
    expect(applyInputs(inputs())!.model.setup.surfaces).toBeUndefined()
    expect(applyInputs({ ...inputs(), own: { outdoorC: 2 } })!.model.setup.surfaces![0]).toMatchObject({ outsideC: 2, uWm2K: 0.5 })
  })

  it('lays what a person changed over what was read, and says where each came from', () => {
    const entities = [{ id: 'switch.server', state: 'off', unit: null }]
    const read = applyInputs({ ...inputs(), choice: 'live', entities })!
    expect(read.model.devices[0]).toMatchObject({ on: false, basis: { on: 'measured' } })
    expect(read.model.setup.heat).toHaveLength(0)
    const changed = applyInputs({ ...inputs(), choice: 'live', entities, own: { devices: { server: { on: true } } } })!
    expect(changed.model.devices[0]).toMatchObject({ on: true, basis: { on: 'entered' } })
  })

  it('switches and changes what was added by hand, as it does what is drawn', () => {
    const room: Inputs = { ...inputs(), setup: sampleRoom(names), devices: [] }
    const supply = (choice: Inputs['choice']) => applyInputs({ ...room, choice })!.model.setup.openings.find((o) => o.kind === 'supply')
    expect(supply('passive')).toBeUndefined()
    expect(supply('heating')!.temperatureC).toBeGreaterThan(supply('custom')!.temperatureC)
    expect(applyInputs(room)!.model.setup).toEqual(sampleRoom(names))
  })

  it('tells the modes by their layers', () => {
    expect(modeOf(DEFAULT_FLOW_VIEW.layers)).toBe('particles')
    for (const mode of Object.keys(MODES) as (keyof typeof MODES)[]) expect(modeOf(layersOfMode(mode))).toBe(mode)
    expect(modeOf({ ...layersOfMode('vectors'), stagnation: true })).toBe('combined')
  })

  it('writes temperatures in the unit asked for', () => {
    expect(unitsOf('auto', true).temperature(20)).toBe('68 °F')
    expect(unitsOf('C', true).temperature(20)).toBe('20 °C')
    expect(unitsOf('F', false).celsius(212)).toBe(100)
  })
})

describe('runtime from a history', () => {
  const sample = (entityId: string, h: number, value: number | null, state: string, quantity: 'power' | 'text') => ({ entityId, t: h * 3.6e6, value, unit: quantity === 'power' ? 'W' : '', quantity, state, originalValue: state, originalUnit: '', originalTimestamp: '', dataKind: 'measured' as const, source: 'test', quality: 'good' })

  it('counts a thermostat in any mode but off, and a meter above a few watts', () => {
    const climate = ['cool', 'off', 'heat', 'heat'].map((state, h) => sample('climate.a', h, null, state, 'text'))
    expect(runtimeOf(climate, 'climate.a')).toMatchObject({ starts: 1 })
    expect(runtimeOf(climate, 'climate.a').onMs).toBeGreaterThan(0)
    const meter = [200, 0, 300, 300].map((v, h) => sample('sensor.p', h, v, String(v), 'power'))
    expect(runtimeOf(meter, 'sensor.p').starts).toBe(1)
    // A temperature says nothing of running, however far above the threshold of a meter.
    const warm = [20, 60, 60].map((v, h) => ({ ...sample('sensor.t', h, v, String(v), 'power'), unit: '°C', quantity: 'temperature' as const }))
    expect(runtimeOf(warm, 'sensor.t')).toEqual({ onMs: 0, knownMs: 0, starts: 0 })
  })
})

describe('equipment drawn as it looks', () => {
  const louvres = { facing: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, side: { x: 0, y: -1, z: 0 } }

  it('raises the slabs of a body, sloped ones included', () => {
    const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]
    const flat = slabCorners({ outline: square, bottom: 10, top: 20 })
    expect(flat).toHaveLength(4 * 6 + 2 * 2 * 3)
    expect(new Set(flat.map((p) => p.z))).toEqual(new Set([10, 20]))
    const sloped = slabCorners({ outline: square, bottom: 10, top: 40, bottoms: [10, 10, 30, 30], tops: [20, 20, 40, 40] })
    expect(sloped.filter((p) => p.x === 100 && p.y === 100).map((p) => p.z).sort()).toContain(30)
  })

  it('starts particles and lines on a louvred grille, whichever way its jet leaves, and none at fans that move nothing', () => {
    const room = sampleRoom(names)
    const out = { id: 'u', name: 'u', kind: 'supply' as const, centreMm: { x: 100, y: 2000, z: 1000 }, widthMm: 400, heightMm: 100, normal: aimJet(louvres, -30, 40), louvres, flowM3s: 0.1, temperatureC: 14 }
    const idle = { ...out, id: 's', louvres: undefined, normal: { x: 1, y: 0, z: 0 }, flowM3s: 0, gear: {}, returnId: 's:return' }
    const intake = { ...idle, id: 's:return', kind: 'return' as const, returnId: undefined }
    const setup = { ...room, openings: [out, idle, intake] }
    const [emitter] = emittersOf({ openings: setup.openings, fans: [] }, uniform())
    // Across the grille and up it: nothing of them along the way it faces.
    expect([emitter.u[0], emitter.v[0]].map(Math.abs)).toEqual([0, 0])
    expect(sinksOf(setup, uniform())).toEqual([])
    const seeds = seedsOf({ openings: setup.openings, fans: [], heat: [] }, 200)
    expect(seeds.every((s) => s.at.x === 210)).toBe(true)
  })

  it('keeps a louvred supply turned as it was when it is moved to another wall', () => {
    const room = sampleRoom(names)
    const supply = { ...room.openings[0], louvres, normal: aimJet(louvres, 10, 25) }
    const moved = place(room, supply, { surface: 0, alongMm: 2000 })
    expect(anglesOf(moved)).toEqual({ tiltDeg: 10, panDeg: 25 })
    expect(placementOf(room, moved)).toMatchObject({ surface: 0, downDeg: 10 })
    expect(place(room, moved, { surface: 'ceiling' }).louvres).toBeUndefined()
  })
})

describe('room fans in the picture', () => {
  const still: FlowSetup['fans'][number] = { id: 'a', name: 'Desk fan', style: 'desk', footMm: 750, centreMm: { x: 1000, y: 500, z: 1000 }, radiusMm: 150, direction: { x: 0, y: 1, z: 0 }, speedMs: 3 }
  const fans: FlowSetup['fans'] = [still, { ...still, id: 'b', style: 'tower', radiusMm: 64, tallMm: 600, footMm: 0, sweepDeg: 90 }, { ...still, id: 'c', style: 'box', off: true }]
  const room: FlowSetup = { outline: [{ x: 0, y: 0 }, { x: 2000, y: 0 }, { x: 2000, y: 1000 }, { x: 0, y: 1000 }], holes: [], heightMm: 1000, cellMm: 100, openings: [], fans, heat: [], initialTemperatureC: 22 }

  it('gives off particles and lines only from those that run, over the arc of one that sweeps', () => {
    const field = uniform()
    const emitters = emittersOf(room, field)
    expect(emitters.map((e) => [e.disc, !!e.sweep])).toEqual([[true, false], [false, true]])
    // A quarter of the sweep's time on, it is 45 degrees to one side, out where its air is pushed.
    const [kept, swung] = turnedEmitters(emitters, SWEEP_PERIOD_S / 4)
    expect(kept).toBe(emitters[0])
    const reach = sweepReachMm(fans[1], field.cellMm) / 1000
    expect(swung.c[0]).toBeCloseTo(1 - reach * Math.SQRT1_2, 6)
    expect(swung.c[1]).toBeCloseTo(0.5 + reach * Math.SQRT1_2, 6)
    expect(swung.c[2]).toBeCloseTo(1, 6)
    expect(seedsOf({ openings: [], fans: [fans[2]], heat: [] }, 100)).toEqual([])
    const across = seedsOf({ openings: [], fans: [fans[1]], heat: [] }, 100).map((s) => s.at.x)
    expect(Math.min(...across)).toBeLessThan(850)
    expect(Math.max(...across)).toBeGreaterThan(1150)
  })

  it('draws each on its foot, turning the heads that sweep and the blades of those on', () => {
    const built = buildRoom(room, { x: 1000, y: 500 })
    // The box fan is off and the tower shows no rotor.
    expect(built.rotors).toHaveLength(1)
    expect(built.swings.map((s) => s.deg)).toEqual([90])
    swingHeads(built.swings, SWEEP_PERIOD_S / 4)
    expect(built.swings[0].head.rotation.y).toBeCloseTo(-Math.PI / 4, 9)
    expect(built.labels.map((l) => l.text)).toEqual(['Desk fan', 'Desk fan', 'Desk fan'])
  })
})
