import { applyOps, createDocument, type Op } from '@opencalque/core'
import { standardRegistry } from '@opencalque/warehouse'
import { describe, expect, it } from 'vitest'
import {
  createFlowSolver,
  flowFieldFromOpenFoam,
  flowSetupFromDocument,
  readFlowModel,
  sampleField,
  steadyOnAverage,
  validateFlowSetup,
  type FlowField,
  type FlowOpening,
  type FlowSetup,
  type FlowSolver,
  type FlowWindowMeans,
} from '../src/airflow'
import { buildOpenFoamCase, type CfdHeat, type CfdRoomInput } from '../src/cfd'

const rectangle = (w: number, d: number) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: d }, { x: 0, y: d }]
const supply = (over: Partial<FlowOpening> = {}): FlowOpening => ({ id: 's', name: 'Supply', kind: 'supply', centreMm: { x: 0, y: 1250, z: 2000 }, widthMm: 500, heightMm: 250, normal: { x: 1, y: 0, z: 0 }, flowM3s: 0.15, temperatureC: 14, ...over })
const back = (over: Partial<FlowOpening> = {}): FlowOpening => ({ id: 'r', name: 'Return', kind: 'return', centreMm: { x: 3000, y: 1250, z: 500 }, widthMm: 500, heightMm: 500, normal: { x: -1, y: 0, z: 0 }, flowM3s: 0, temperatureC: 24, ...over })
const room = (over: Partial<FlowSetup> = {}): FlowSetup => ({ outline: rectangle(3000, 2500), holes: [], heightMm: 2500, cellMm: 250, openings: [supply(), back()], fans: [], heat: [], initialTemperatureC: 24, ...over })
const heater = (watts: number, x = 1500, y = 1250) => ({ id: 'h', name: 'Heater', centreMm: { x, y, z: 250 }, sizeMm: { x: 500, y: 500, z: 500 }, watts })

/** Runs for `seconds` of the solver's time. */
function run(solver: FlowSolver, seconds: number) {
  let last = solver.step()
  for (let n = 0; last.timeS < seconds && n < 20000; n++) last = solver.step()
  return last
}
const finite = (a: ArrayLike<number>) => Array.from(a).every(Number.isFinite)

describe('airflow setup', () => {
  it('accepts a sound room and names what is wrong with another', () => {
    expect(validateFlowSetup(room())).toEqual([])
    expect(validateFlowSetup(room({ openings: [supply()] })).join()).toContain('no return')
    expect(validateFlowSetup(room({ cellMm: 20 })).join()).toContain('cells, more than')
    expect(validateFlowSetup(room({ openings: [supply({ flowM3s: NaN }), back()] }))).not.toEqual([])
    expect(validateFlowSetup(room({ openings: [supply({ flowM3s: 5 }), back()] })).join()).toContain('faster than')
    expect(validateFlowSetup(room({ openings: [supply({ normal: { x: 2, y: 0, z: 0 } }), back()] })).join()).toContain('length 1')
    expect(validateFlowSetup(room({ heat: [heater(1e9)] }))).not.toEqual([])
    expect(() => createFlowSolver(room({ outline: [] }))).toThrow('refused')
  })
})

describe('airflow solver', () => {
  it('keeps the air: no divergence, what goes in comes out, nothing through a wall', () => {
    const solver = createFlowSolver(room({ heat: [heater(500)] }))
    run(solver, 20)
    const d = solver.diagnostics()
    expect(d.inflowM3s).toBeCloseTo(0.15, 9)
    expect(d.outflowM3s).toBeCloseTo(0.15, 9)
    expect(d.wallLeakM3s).toBe(0)
    // Against the jet's speed over a cell, about 5 per second.
    expect(d.maxDivergence).toBeLessThan(0.01)
  })

  it('carries out the heat put in, within 3%', () => {
    const solver = createFlowSolver(room({ heat: [heater(600)] }))
    run(solver, 150)
    // The plume sways, so the heat carried out is taken over a while, not at one instant.
    let sum = 0
    let time = 0
    for (let last = solver.step(); last.timeS < 300; last = solver.step()) {
      sum += solver.diagnostics().carriedW * last.dtS
      time += last.dtS
    }
    expect(Math.abs(sum / time - 600) / 600).toBeLessThan(0.03)
    // The return's air is warmer than the supply by the heat over what the flow can carry.
    const out = sampleField(solver.field(), { x: 2900, y: 1250, z: 500 }).temperatureC
    expect(out).toBeGreaterThan(14 + 2)
    expect(out).toBeLessThan(14 + 600 / (1.2 * 1005 * 0.15) + 3)
  })

  it('takes heat from surfaces that stay at the room temperature, and balances it', () => {
    const solver = createFlowSolver(room({ surfaceWm2K: 3 }))
    run(solver, 120)
    const d = solver.diagnostics()
    expect(Math.abs(d.carriedW - d.surfaceW) / d.surfaceW).toBeLessThan(0.05)
    // Far warmer than the 14 °C supply, which a room that passes no heat would end at.
    const out = sampleField(solver.field(), { x: 2900, y: 1250, z: 500 }).temperatureC
    expect(out).toBeGreaterThan(17)
    expect(out).toBeLessThan(24)
  })

  it('lets warm air rise, and leaves still air still', () => {
    const still = createFlowSolver(room({ openings: [] }))
    const rest = run(still, 40)
    expect(rest.maxSpeedMs).toBeLessThan(1e-6)
    expect(rest.settled).toBe(true)
    const solver = createFlowSolver(room({ openings: [], heat: [heater(500)] }))
    run(solver, 30)
    const field = solver.field()
    expect(sampleField(field, { x: 1500, y: 1250, z: 1200 }).velocity.z).toBeGreaterThan(0.1)
    expect(sampleField(field, { x: 1500, y: 1250, z: 2300 }).temperatureC).toBeGreaterThan(sampleField(field, { x: 300, y: 300, z: 300 }).temperatureC)
  })

  it('sends a cold jet down and keeps it cool near where it comes in', () => {
    const solver = createFlowSolver(room())
    run(solver, 30)
    const near = sampleField(solver.field(), { x: 200, y: 1250, z: 2000 })
    expect(near.velocity.x).toBeGreaterThan(0.4)
    expect(near.temperatureC).toBeLessThan(20)
  })

  it('stays finite and bounded with fast jets and a fan', () => {
    const solver = createFlowSolver(
      room({ openings: [supply({ flowM3s: 1.8 }), back()], fans: [{ id: 'f', name: 'Fan', centreMm: { x: 1500, y: 1250, z: 2250 }, radiusMm: 600, direction: { x: 0, y: 0, z: -1 }, speedMs: 10 }] }),
    )
    const last = run(solver, 15)
    const field = solver.field()
    expect(finite(field.velocity) && finite(field.temperature)).toBe(true)
    expect(last.maxSpeedMs).toBeLessThan(30)
    expect(Math.min(...field.temperature)).toBeGreaterThanOrEqual(13.5)
    expect(Math.max(...field.temperature)).toBeLessThanOrEqual(24.5)
  })

  it('blows a fan the way it points', () => {
    const solver = createFlowSolver(room({ openings: [], fans: [{ id: 'f', name: 'Fan', centreMm: { x: 1500, y: 1250, z: 2250 }, radiusMm: 600, direction: { x: 0, y: 0, z: -1 }, speedMs: 1.5 }] }))
    run(solver, 15)
    expect(sampleField(solver.field(), { x: 1500, y: 1250, z: 1700 }).velocity.z).toBeLessThan(-0.3)
  })

  it('gives mirrored fields for mirrored rooms', () => {
    const left = createFlowSolver(room({ heat: [heater(400, 750, 750)] }))
    const right = createFlowSolver(room({ openings: [supply({ centreMm: { x: 3000, y: 1250, z: 2000 }, normal: { x: -1, y: 0, z: 0 } }), back({ centreMm: { x: 0, y: 1250, z: 500 }, normal: { x: 1, y: 0, z: 0 } })], heat: [heater(400, 2250, 750)] }))
    for (let n = 0; n < 60; n++) {
      left.step()
      right.step()
    }
    const [a, b] = [left.field(), right.field()]
    let worst = 0
    let warmest = 0
    for (let k = 0; k < a.nz; k++)
      for (let j = 0; j < a.ny; j++)
        for (let i = 0; i < a.nx; i++) {
          const n = i + a.nx * (j + a.ny * k)
          const m = a.nx - 1 - i + a.nx * (j + a.ny * k)
          worst = Math.max(worst, Math.abs(a.velocity[3 * n] + b.velocity[3 * m]), Math.abs(a.velocity[3 * n + 1] - b.velocity[3 * m + 1]), Math.abs(a.velocity[3 * n + 2] - b.velocity[3 * m + 2]))
          warmest = Math.max(warmest, Math.abs(a.temperature[n] - b.temperature[m]))
        }
    // The pressure is solved to a tolerance, in an order that does not mirror.
    expect(worst).toBeLessThan(0.02)
    expect(warmest).toBeLessThan(0.2)
  })

  /** At the app's default cells, where a step several cells long used to weaken the jet, unevenly. */
  it('keeps the jet of a supply at 125 mm cells, the same from either side', () => {
    const jet = (mirrored: boolean) => {
      const at = (x: number) => (mirrored ? 3000 - x : x)
      const way = mirrored ? -1 : 1
      const solver = createFlowSolver(room({ cellMm: 125, openings: [supply({ centreMm: { x: at(0), y: 1250, z: 2000 }, normal: { x: way, y: 0, z: 0 }, temperatureC: 24 }), back({ centreMm: { x: at(3000), y: 1250, z: 500 }, normal: { x: -way, y: 0, z: 0 } })] }))
      run(solver, 25)
      return Math.abs(sampleField(solver.field(), { x: at(700), y: 1250, z: 2000 }).velocity.x)
    }
    const [left, right] = [jet(false), jet(true)]
    expect(Math.abs(left - right)).toBeLessThan(0.02)
    // Two openings' heights downstream the core of a real jet is still whole: 1.2 m/s through the opening.
    expect(left).toBeGreaterThan(0.9)
    expect(left).toBeLessThan(1.3)
  }, 60000)

  it('blows the right way and speed from a wall off the grid', () => {
    for (const degrees of [30, 45]) {
      const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)]
      const turn = (x: number, y: number) => ({ x: x * c - y * s, y: x * s + y * c })
      const solver = createFlowSolver(
        room({ cellMm: 125, outline: [turn(0, 0), turn(3000, 0), turn(3000, 2500), turn(0, 2500)], openings: [supply({ centreMm: { ...turn(0, 1250), z: 2000 }, normal: { x: c, y: s, z: 0 } }), back({ centreMm: { ...turn(3000, 1250), z: 500 }, normal: { x: -c, y: -s, z: 0 } })] }),
      )
      run(solver, 10)
      const v = sampleField(solver.field(), { ...turn(500, 1250), z: 2000 }).velocity
      expect(Math.hypot(v.x, v.y)).toBeGreaterThan(0.6)
      expect(Math.hypot(v.x, v.y)).toBeLessThan(1.4)
      expect((v.x * c + v.y * s) / Math.hypot(v.x, v.y)).toBeGreaterThan(Math.cos((6 * Math.PI) / 180))
      expect(solver.diagnostics().inflowM3s).toBeCloseTo(0.15, 9)
      expect(solver.diagnostics().wallLeakM3s).toBe(0)
    }
  }, 60000)

  it('settles on its averages where the jet never stops swaying', () => {
    const jet = supply({ centreMm: { x: 0, y: 1250, z: 2200 }, widthMm: 400, flowM3s: 0.2, temperatureC: 13 })
    const out = back({ centreMm: { x: 3500, y: 0, z: 1200 }, normal: { x: 0, y: 1, z: 0 }, widthMm: 400, heightMm: 250 })
    const solver = createFlowSolver(room({ outline: rectangle(7000, 2500), surfaceWm2K: 3, openings: [jet, out], heat: [heater(1200, 5500, 1250)] }))
    let last = solver.step()
    while (!last.settled && last.timeS < 400) last = solver.step()
    expect(last.settled).toBe(true)
    // Still changing from window to window, so only its averages say it is steady.
    expect(last.change).toBeGreaterThan(0.12)
    expect(last.timeS).toBeGreaterThanOrEqual(180)
  }, 60000)

  it('never says settled while a closed room with heat keeps warming', () => {
    const solver = createFlowSolver(room({ openings: [], heat: [heater(1000)] }))
    let last = solver.step()
    let ever = false
    while (last.timeS < 80) {
      last = solver.step()
      ever ||= last.settled
    }
    expect(ever).toBe(false)
  }, 60000)

  it('makes no air colder than the supply where nothing cools', () => {
    const solver = createFlowSolver(room())
    let coldest = 24
    let last = solver.step()
    for (let n = 1; last.timeS < 40; n++) {
      last = solver.step()
      if (n % 10 === 0) coldest = Math.min(coldest, ...solver.field().temperature)
    }
    expect(coldest).toBeGreaterThan(14 - 0.01)
  })

  it('leaves a unit close under the ceiling its intake, at any cell size', () => {
    for (const cellMm of [125, 200, 300, 400])
      for (const top of [2350, 2450, 2500]) {
        const unit = [supply({ centreMm: { x: 1500, y: 220, z: top - 255 }, widthMm: 680, heightMm: 60, normal: { x: 0, y: 0.866, z: -0.5 } }), back({ centreMm: { x: 1500, y: 110, z: top }, widthMm: 800, heightMm: 220, normal: { x: 0, y: 0, z: 1 } })]
        const solver = createFlowSolver(room({ cellMm, openings: unit }))
        solver.step()
        expect(solver.diagnostics().outflowM3s).toBeCloseTo(0.15, 9)
      }
  }, 60000)

  it('works in an L-shaped room with a column, with nothing moving inside the solids', () => {
    const outline = [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 2000 }, { x: 2000, y: 2000 }, { x: 2000, y: 4000 }, { x: 0, y: 4000 }]
    const hole = [{ x: 750, y: 750 }, { x: 1250, y: 750 }, { x: 1250, y: 1250 }, { x: 750, y: 1250 }]
    const solver = createFlowSolver(room({ outline, holes: [hole], openings: [supply({ centreMm: { x: 4000, y: 1000, z: 2000 }, normal: { x: -1, y: 0, z: 0 } }), back({ centreMm: { x: 1000, y: 4000, z: 500 }, normal: { x: 0, y: -1, z: 0 } })] }))
    run(solver, 40)
    const field = solver.field()
    for (let n = 0; n < field.solid.length; n++) if (field.solid[n]) for (let a = 0; a < 3; a++) expect(field.velocity[3 * n + a]).toBe(0)
    expect(sampleField(field, { x: 3000, y: 3000, z: 1000 }).inside).toBe(false)
    expect(sampleField(field, { x: 1000, y: 1000, z: 1000 }).inside).toBe(false)
    expect(sampleField(field, { x: -10, y: 1000, z: 1000 }).inside).toBe(false)
    // The air has to turn the corner to reach the return.
    expect(sampleField(field, { x: 1000, y: 3000, z: 1000 }).velocity.y).toBeGreaterThan(0.01)
    const d = solver.diagnostics()
    expect(d.outflowM3s).toBeCloseTo(0.15, 9)
    expect(d.wallLeakM3s).toBe(0)
  })

  it('gives an opening in the open a casing to stand on', () => {
    const solver = createFlowSolver(room({ openings: [supply(), back({ centreMm: { x: 1500, y: 1250, z: 1500 }, normal: { x: 0, y: 0, z: 1 } })] }))
    run(solver, 5)
    expect(solver.diagnostics().outflowM3s).toBeCloseTo(0.15, 9)
  })

  /**
   * The square cavity with a sliding lid at Re = 100 against Ghia, Ghia and Shin (1982), Table I:
   * u along the vertical centre line. It checks momentum, pressure and walls, not turbulence or heat.
   */
  it('matches the lid-driven cavity of Ghia et al. at Re 100', () => {
    const solver = createFlowSolver(
      { outline: rectangle(1000, 25), holes: [], heightMm: 1000, cellMm: 25, openings: [], fans: [], heat: [], initialTemperatureC: 20 },
      { viscosityM2s: 0.01, wallSlip: -1, movingCeilingMs: 1, planarY: true },
    )
    run(solver, 30)
    const field = solver.field()
    const ghia: [number, number][] = [[0.9766, 0.84123], [0.9531, 0.68717], [0.8516, 0.23151], [0.7344, 0.00332], [0.6172, -0.13641], [0.5, -0.20581], [0.4531, -0.2109], [0.2813, -0.15662], [0.1719, -0.1015], [0.0703, -0.04775]]
    const errors = ghia.map(([z, u]) => Math.abs(sampleField(field, { x: 500, y: 12.5, z: z * 1000 }).velocity.x - u))
    const worst = Math.max(...errors)
    console.log(`cavity Re 100, 40 x 40: largest error ${worst.toFixed(4)}, mean ${(errors.reduce((a, b) => a + b) / errors.length).toFixed(4)} of the lid speed`)
    expect(worst).toBeLessThan(0.04)
  }, 60000)
})

/**
 * What matters for air in a room, against published flows. The measured errors, at these and other
 * cell sizes, are in ARCHITECTURE, "How far to trust it": the limits here are a little above them.
 */
describe('airflow against reference flows', () => {
  /** Runs for `seconds`, and gives `read` of the field averaged from `from` on, sampled every 2 s. */
  const averaged = (solver: FlowSolver, from: number, seconds: number, read: (field: FlowField) => number[]) => {
    let sum: number[] = []
    let count = 0
    let next = from
    for (let last = solver.step(); last.timeS < seconds; last = solver.step()) {
      if (last.timeS < next) continue
      next += 2
      const values = read(solver.field())
      sum = values.map((v, i) => v + (sum[i] ?? 0))
      count++
    }
    return sum.map((v) => v / count)
  }

  /**
   * The square cavity heated on one side and cooled on the other, laminar, Pr 0.71: de Vahl Davis
   * (1983). At Ra 1e5 the mean Nusselt number is 4.519 and the greatest speeds, in units of the
   * diffusivity over the side, 34.73 across and 68.59 up.
   */
  it('matches the differentially heated cavity of de Vahl Davis at Ra 1e5', () => {
    const [side, cellMm, ra, prandtl] = [4000, 100, 1e5, 0.71]
    const L = side / 1000
    const nu = Math.sqrt((9.81 * 3.4e-3 * 10 * L ** 3 * prandtl) / ra)
    const solver = createFlowSolver(
      { outline: rectangle(side, cellMm), holes: [], heightMm: side, cellMm, openings: [], fans: [], heat: [], initialTemperatureC: 20 },
      { viscosityM2s: nu, prandtl, wallSlip: -1, planarY: true, xWallTemperaturesC: [25, 15] },
    )
    run(solver, 0.3 * ((L * L * prandtl) / nu))
    const field = solver.field()
    let nusselt = 0
    for (let k = 0; k < field.nz; k++) nusselt += (((2 * (25 - field.temperature[field.nx * k])) / (cellMm / 1000)) * (L / 10)) / field.nz
    const unit = L / (nu / prandtl)
    const along = Array.from({ length: 401 }, (_, n) => (n / 400) * side)
    const across = unit * Math.max(...along.map((z) => Math.abs(sampleField(field, { x: side / 2, y: cellMm / 2, z }).velocity.x)))
    const up = unit * Math.max(...along.map((x) => Math.abs(sampleField(field, { x, y: cellMm / 2, z: side / 2 }).velocity.z)))
    expect(Math.abs(nusselt / 4.519 - 1)).toBeLessThan(0.07)
    expect(Math.abs(across / 34.73 - 1)).toBeLessThan(0.04)
    expect(Math.abs(up / 68.59 - 1)).toBeLessThan(0.04)
  }, 60000)

  /**
   * IEA Annex 20's two-dimensional room (Nielsen 1990): 9 m by 3 m, a 168 mm slot under the ceiling
   * blowing at 0.455 m/s, a 480 mm outlet at the floor of the far wall. The values are u over the
   * inlet speed, measured by laser Doppler at x = H and 2H, at distances below the ceiling over H
   * (Aalborg University's benchmark data).
   */
  it('matches the measured wall jet and return flow of the IEA Annex 20 room, at 125 mm cells', () => {
    const measured: [number, number, number][] = [
      [3000, 0.0435, 0.7818], [3000, 0.1093, 0.5035], [3000, 0.2947, 0.075], [3000, 0.5826, -0.0738], [3000, 0.861, -0.1167], [3000, 0.9699, -0.1108],
      [6000, 0.0357, 0.6351], [6000, 0.0973, 0.5497], [6000, 0.212, 0.3021], [6000, 0.4983, -0.0317], [6000, 0.7759, -0.2477], [6000, 0.9231, -0.3064],
    ]
    const slot = supply({ centreMm: { x: 0, y: 62.5, z: 2916 }, widthMm: 125, heightMm: 168, flowM3s: 0.455 * 0.168 * 0.125, temperatureC: 20 })
    const outlet = back({ centreMm: { x: 9000, y: 62.5, z: 240 }, widthMm: 125, heightMm: 480 })
    const solver = createFlowSolver({ outline: rectangle(9000, 125), holes: [], heightMm: 3000, cellMm: 125, openings: [slot, outlet], fans: [], heat: [], initialTemperatureC: 20 }, { planarY: true, inletIntensity: 0.04 })
    const u = averaged(solver, 240, 400, (field) => measured.map(([x, below]) => sampleField(field, { x, y: 62.5, z: 3000 * (1 - below) }).velocity.x / 0.455))
    const rms = Math.sqrt(u.reduce((sum, v, i) => sum + (v - measured[i][2]) ** 2, 0) / u.length)
    expect(rms).toBeLessThan(0.11)
    // The jet under the ceiling at x = H and 2H, and the air coming back along the floor at 2H.
    expect(Math.abs(u[0] - 0.7818)).toBeLessThan(0.12)
    expect(Math.abs(u[6] - 0.6351)).toBeLessThan(0.1)
    expect(Math.abs(u[11] + 0.3064)).toBeLessThan(0.1)
  }, 60000)

  /** A large room with a jet blown level into the middle of it, without buoyancy. */
  const jetRoom = (cellMm: number, widthMm: number, heightMm: number, speed: number) => {
    const opening = supply({ centreMm: { x: 0, y: 2000, z: 1500 }, widthMm, heightMm, flowM3s: (speed * widthMm * heightMm) / 1e6, temperatureC: 22 })
    const out = back({ centreMm: { x: 6000, y: 2000, z: 250 }, widthMm: 4000, heightMm: 500 })
    return createFlowSolver(room({ outline: rectangle(6000, 4000), heightMm: 3000, cellMm, openings: [opening, out], initialTemperatureC: 22 }))
  }
  /** The fastest air along the room, over the inlet speed, in the plane `x`. */
  const core = (field: FlowField, x: number, speed: number) => {
    let most = 0
    for (let y = 1400; y <= 2600; y += 50) for (let z = 900; z <= 2100; z += 50) most = Math.max(most, sampleField(field, { x, y, z }).velocity.x)
    return most / speed
  }

  /**
   * A free jet's centre line: u over the inlet speed is about 6.5 times the root of the opening's
   * area over the distance (round jet, B = 5.8 diameters: from memory, itself good to some 15%).
   */
  it('lets a supply jet die away about as a free jet does', () => {
    for (const cellMm of [150, 200]) {
      const [near, far] = averaged(jetRoom(cellMm, 350, 250, 1.5), 15, 30, (field) => [core(field, 1000, 1.5), core(field, 2000, 1.5)])
      expect(near).toBeGreaterThan(0.7)
      expect(Math.abs(far / ((6.5 * Math.sqrt(0.35 * 0.25)) / 2) - 1)).toBeLessThan(0.3)
    }
  }, 60000)

  /** A wall unit's louvre, 30 degrees below level: what the air does a metre out, at coarse and default cells. */
  it('sends a louvred jet down at about the angle it is given', () => {
    for (const cellMm of [125, 200]) {
      const louvre = supply({ centreMm: { x: 2000, y: 220, z: 2035 }, widthMm: 680, heightMm: 60, normal: { x: 0, y: 0.866, z: -0.5 }, flowM3s: 0.14, temperatureC: 24 })
      const intake = back({ centreMm: { x: 2000, y: 110, z: 2290 }, widthMm: 800, heightMm: 220, normal: { x: 0, y: 0, z: 1 } })
      const solver = createFlowSolver(room({ outline: rectangle(4000, 5000), heightMm: 2600, cellMm, openings: [louvre, intake] }))
      // The fastest air heading away from the wall in the plane a metre out.
      const [vy, vz] = averaged(solver, 15, 30, (field) => {
        let best = { y: 0, z: 0 }
        for (let z = 50; z < 2600; z += 25) {
          const v = sampleField(field, { x: 2000, y: 1220, z }).velocity
          if (v.y > 0 && Math.hypot(v.y, v.z) > Math.hypot(best.y, best.z)) best = v
        }
        return [best.y, best.z]
      })
      const degrees = (Math.atan2(-vz, vy) * 180) / Math.PI
      expect(degrees).toBeGreaterThan(18)
      expect(degrees).toBeLessThan(42)
      expect(Math.hypot(vy, vz)).toBeGreaterThan(0.8)
    }
  }, 60000)

  /**
   * An opening narrower than a cell is blown through whole cells: the flow is kept, and so must the
   * momentum be (flow times the speed through the real opening), or the jet dies far too soon.
   */
  it('keeps the momentum of an opening smaller than the cells it blows through', () => {
    for (const [widthMm, heightMm] of [[200, 200], [680, 60]]) {
      const speed = 3
      const momentum = speed * ((speed * widthMm * heightMm) / 1e6)
      const [flux, inflow] = averaged(jetRoom(200, widthMm, heightMm, speed), 15, 30, (field) => {
        let forward = 0
        for (let y = 100; y < 4000; y += 200) for (let z = 100; z < 3000; z += 200) forward += Math.max(0, sampleField(field, { x: 2000, y, z }).velocity.x) ** 2 * 0.04
        return [forward, core(field, 2000, speed)]
      })
      expect(Math.abs(flux / momentum - 1)).toBeLessThan(0.3)
      expect(inflow).toBeGreaterThan(0.3)
    }
  }, 60000)
})

const add = (node: Record<string, unknown>): Op => ({ op: 'add_node', node: { parent: 'page_1', ...node } }) as Op
const walls = (points: [number, number][]): Op[] =>
  points.map(([x, y], i) => {
    const [bx, by] = points[(i + 1) % points.length]
    return add({ type: 'wall', id: `w${i}`, a: { x, y }, b: { x: bx, y: by }, thickness: 200 })
  })
const thing = (id: string, kind: string, x: number, y: number, props: Record<string, unknown> = {}, rotation = 0) => add({ type: 'parametric', id, kind, x, y, rotation, props })

describe('the room of a drawing', () => {
  const registry = standardRegistry()
  const shape: [number, number][] = [[0, 0], [5200, 0], [5200, 4200], [0, 4200]]

  it('gives off the condenser heat of a unit against a wall over it, where there is air to take it', () => {
    for (const [kind, y, props] of [['tech.windowac', 275, {}], ['tech.portableac', 305, { exhaust: 'Into the room' }]] as const) {
      const doc = applyOps(createDocument(), [...walls(shape), thing('ac', kind, 2600, y, props)])
      const made = flowSetupFromDocument(doc, 'page_1', { x: 2600, y: 2100 }, registry)
      if (!made.ok) throw new Error(made.error)
      const condenser = made.setup.heat.find((h) => h.id === 'ac:condenser')!
      expect(condenser.centreMm.y).toBeGreaterThan(100)
      expect(condenser.centreMm.z).toBeGreaterThan(1000)
      expect(made.notes.join()).toContain('there is no room behind it')
    }
  })

  it('makes openings, a fan and heat of what stands in it, and says what it assumed', () => {
    const doc = applyOps(createDocument(), [
      ...walls(shape),
      thing('ac', 'arch.aircon', 2000, 100),
      thing('v', 'tech.supplyvent', 1000, 2000, { airflowCfm: 200 }),
      thing('fan', 'tech.ceilingfan', 2600, 2100),
      thing('hot', 'tech.heater', 4000, 3000),
      thing('srv', 'tech.server', 4500, 1000, { watts: 300 }),
      thing('outside', 'tech.heater', 9000, 9000),
    ])
    const made = flowSetupFromDocument(doc, 'page_1', { x: 2500, y: 2000 }, registry)
    if (!made.ok) throw new Error(made.error)
    const { setup, notes } = made
    expect(validateFlowSetup(setup)).toEqual([])
    expect(setup.openings.map((o) => o.id)).toEqual(['ac', 'ac:return', 'v', 'srv', 'srv:return'])
    const ac = setup.openings[0]
    // Against the top wall, blowing down the plan and downwards.
    expect(ac.normal.y).toBeCloseTo(Math.cos(Math.PI / 6), 6)
    expect(ac.normal.z).toBeCloseTo(-0.5, 6)
    expect(ac.centreMm).toMatchObject({ x: 2400, y: 320 })
    expect(setup.openings[2].flowM3s).toBeCloseTo(200 * 0.00047194745, 9)
    expect(setup.fans).toHaveLength(1)
    // The server's heat leaves in the air of its own fans.
    expect(setup.heat.map((h) => [h.id, h.watts])).toEqual([['hot', 1500]])
    expect(setup.openings.find((o) => o.id === 'srv')!.sensibleW).toBe(300)
    expect(notes.join('\n')).toMatch(/assumed/)
    const solver = createFlowSolver(setup)
    for (let n = 0; n < 5; n++) solver.step()
    expect(solver.diagnostics().inflowM3s).toBeCloseTo(500 * 0.00047194745 + 300 / (1.2 * 1005 * 12), 6)
  }, 30000)

  it('adds a return when a supply has none, takes any shape of room, and refuses no room', () => {
    const l: [number, number][] = [[0, 0], [4200, 0], [4200, 2200], [2200, 2200], [2200, 4200], [0, 4200]]
    const doc = applyOps(createDocument(), [...walls(l), thing('v', 'tech.supplyvent', 3000, 1000)])
    const made = flowSetupFromDocument(doc, 'page_1', { x: 1000, y: 1000 })
    if (!made.ok) throw new Error(made.error)
    expect(made.setup.outline.length).toBeGreaterThanOrEqual(6)
    expect(made.setup.openings.map((o) => o.kind)).toEqual(['supply', 'return'])
    expect(made.notes.join('\n')).toContain('No return vent is drawn')
    const solver = createFlowSolver(made.setup)
    solver.step()
    expect(solver.diagnostics().wallLeakM3s).toBe(0)
    expect(flowSetupFromDocument(doc, 'page_1', { x: 9000, y: 9000 })).toMatchObject({ ok: false })
  }, 30000)
})

describe('vents of a drawing', () => {
  it('point the way their height says: floor up, ceiling down, a wall beside them inwards', () => {
    const vent = (id: string, x: number, y: number, z: number | undefined) => add({ type: 'parametric', id, kind: 'tech.supplyvent', x, y, ...(z === undefined ? {} : { z }), rotation: 0, props: {} })
    const doc = applyOps(createDocument(), [...walls([[0, 0], [5200, 0], [5200, 4200], [0, 4200]]), vent('a', 1000, 2000, 0), vent('b', 2500, 2000, undefined), vent('c', 300, 2000, 1500)])
    const made = flowSetupFromDocument(doc, 'page_1', { x: 2500, y: 3000 })
    if (!made.ok) throw new Error(made.error)
    const [floor, ceiling, wall] = made.setup.openings
    expect(floor.normal).toEqual({ x: 0, y: 0, z: 1 })
    expect(ceiling.normal).toEqual({ x: 0, y: 0, z: -1 })
    expect(wall.normal.x).toBeCloseTo(1)
    expect(wall.centreMm.x).toBeCloseTo(100)
    expect(made.notes.join('\n')).toContain('blowing straight up')
    createFlowSolver(made.setup).step()
  }, 60000)
})

describe('an OpenFOAM result', () => {
  const still: CfdHeat = { kind: 'adiabatic' }
  const input: CfdRoomInput = {
    name: 'x',
    widthMm: 4000,
    depthMm: 3000,
    heightMm: 2500,
    cellSizeMm: 250,
    inlet: { wall: 'left', offsetMm: 1000, widthMm: 1000, bottomMm: 2000, heightMm: 250, airflow: { value: 0.1, unit: 'm3/s' }, temperatureC: 15 },
    outlet: { wall: 'right', offsetMm: 1000, widthMm: 1000, bottomMm: 250, heightMm: 250 },
    heat: { left: still, right: still, top: still, bottom: still, floor: still, ceiling: still },
  }

  it('is put on a uniform grid in plan axes', () => {
    const { mesh } = buildOpenFoamCase(input)
    const [nx, ny] = [mesh.x.length - 1, mesh.y.length - 1]
    const list = (type: string, values: string[]) => `internalField nonuniform List<${type}> ${values.length}\n(\n${values.join('\n')}\n)\n;`
    // u is the height of the cell in the case's y (up the plan), v is 1 up the plan.
    const U = list('vector', Array.from({ length: mesh.cells }, (_, n) => {
      const j = Math.floor(n / nx) % ny
      return `(${(mesh.y[j] + mesh.y[j + 1]) / 2} 1 0)`
    }))
    const T = list('scalar', Array.from({ length: mesh.cells }, () => '293.15'))
    const field = flowFieldFromOpenFoam(input, U, T)
    expect([field.nx, field.ny, field.nz, field.cellMm]).toEqual([16, 12, 10, 250])
    const at = sampleField(field, { x: 2000, y: 625, z: 1250 })
    expect(at.velocity.x).toBeCloseTo((3000 - 625) / 1000, 3)
    expect(at.velocity.y).toBeCloseTo(-1, 6)
    expect(at.temperatureC).toBeCloseTo(20, 4)
    expect(() => flowFieldFromOpenFoam(input, 'nothing', T)).toThrow()
  })
})

// ---------------------------------------------------------------- a storey

/**
 * A flat of 9 x 6 m: a living room on the left, a bedroom and an office on the right, behind 100 mm
 * partitions, with a door between each two and one to the outside.
 */
const flat = () =>
  applyOps(createDocument(), [
    ...walls([[0, 0], [9000, 0], [9000, 6000], [0, 6000]]),
    add({ type: 'wall', id: 'p1', a: { x: 4000, y: 0 }, b: { x: 4000, y: 6000 }, thickness: 100 }),
    add({ type: 'wall', id: 'p2', a: { x: 4000, y: 3000 }, b: { x: 9000, y: 3000 }, thickness: 100 }),
    thing('d1', 'arch.door', 4000, 1000, {}, 90),
    thing('d2', 'arch.door', 4000, 4000, {}, 90),
    thing('d3', 'arch.door', 6000, 3000),
    thing('front', 'arch.door', 0, 2500, {}, 90),
    add({ type: 'room', id: 'living', name: 'Living', x: 2000, y: 3000 }),
    add({ type: 'room', id: 'bed', name: 'Bedroom', x: 6500, y: 1500 }),
    add({ type: 'room', id: 'office', name: 'Office', x: 6500, y: 4500 }),
    thing('ac', 'arch.aircon', 1500, 100, { }),
    thing('v', 'tech.supplyvent', 6500, 1500, { airflowCfm: 120 }),
    thing('srv', 'tech.switch', 8000, 5000),
  ])

const home = (open: string[] = []) => {
  const made = readFlowModel(flat(), 'page_1', 'home', standardRegistry())
  if (!made.ok) throw new Error(made.error)
  const { setup } = made.model
  return { ...made.model, setup: { ...setup, doorways: setup.doorways!.map((d) => ({ ...d, open: open.includes(d.id) })) } }
}

/** The zone of the cell at a point, -1 in a solid. */
const zoneAt = (field: FlowField, x: number, y: number, z = 1000) => {
  const [i, j, k] = [(x - field.originMm.x) / field.cellMm, (y - field.originMm.y) / field.cellMm, z / field.cellMm].map(Math.floor)
  return field.zone![i + field.nx * (j + field.ny * k)]
}
/** The fastest air in a box of the plan, m/s. */
const fastestIn = (field: FlowField, x0: number, x1: number, y0: number, y1: number) => {
  let most = 0
  for (let x = x0; x <= x1; x += 100)
    for (let y = y0; y <= y1; y += 100)
      for (let z = 100; z < 2500; z += 200) {
        const v = sampleField(field, { x, y, z }).velocity
        most = Math.max(most, Math.hypot(v.x, v.y, v.z))
      }
  return most
}

describe('the storey of a drawing', () => {
  it('reads every room, the doors between them, the outer walls and the equipment', () => {
    const made = readFlowModel(flat(), 'page_1', 'home', standardRegistry())
    if (!made.ok) throw new Error(made.error)
    const { setup, devices, notes } = made.model
    expect(validateFlowSetup(setup)).toEqual([])
    expect(setup.rooms!.map((r) => r.id).sort()).toEqual(['bed', 'living', 'office'])
    expect(setup.outline).toEqual([{ x: 100, y: 100 }, { x: 8900, y: 100 }, { x: 8900, y: 5900 }, { x: 100, y: 5900 }])
    // The outside door is no doorway, and the inside ones are shut until opened.
    expect(setup.doorways!.map((d) => [d.id, d.open, d.wallMm, d.heightMm])).toEqual([['d1', false, 100, 2040], ['d2', false, 100, 2040], ['d3', false, 100, 2040]])
    expect(setup.doorways![0].a.x).toBeCloseTo(4000)
    expect(setup.doorways![0].name).toContain('Living')
    expect(notes.join('\n')).toMatch(/3 inside doors are taken as shut[\s\S]*1 outside door is shut/)
    // Outer walls only: none along the partitions.
    expect(setup.surfaces!.length).toBe(7)
    for (const f of setup.surfaces!) expect([100, 8900].some((x) => Math.abs(f.a.x - x) < 1 && Math.abs(f.b.x - x) < 1) || [100, 5900].some((y) => Math.abs(f.a.y - y) < 1 && Math.abs(f.b.y - y) < 1)).toBe(true)
    expect(devices.map((d) => [d.id, d.role, d.roomId])).toEqual([['ac', 'ac', 'living'], ['srv', 'heat', 'office'], ['v', 'supply', 'bed']])
    expect(devices[1].watts).toBeUndefined()
    expect(notes.join('\n')).toContain('states no watts')
  })

  it('shuts each room off behind shut doors, with its own balanced air and nothing through a wall', () => {
    const { setup } = home()
    const solver = createFlowSolver(setup)
    run(solver, 15)
    const field = solver.field()
    const zones = [zoneAt(field, 2000, 3000), zoneAt(field, 6500, 1500), zoneAt(field, 6500, 4500)]
    expect(new Set(zones).size).toBe(3)
    expect(zones).not.toContain(-1)
    // The partitions and the shut doors are solid.
    expect(zoneAt(field, 4000, 1450)).toBe(-1)
    expect(zoneAt(field, 6450, 3000)).toBe(-1)
    // The bedroom is blown into and has no return: one is taken to be under a door.
    expect(solver.added.map((o) => o.name)).toEqual([expect.stringContaining('Gap under')])
    expect(solver.assumptions.join('\n')).toMatch(/no return is drawn/)
    const d = solver.diagnostics()
    expect(d.inflowM3s).toBeCloseTo((300 + 120) * 0.00047194745, 6)
    expect(d.outflowM3s).toBeCloseTo(d.inflowM3s, 9)
    expect(d.wallLeakM3s).toBe(0)
    expect(d.maxDivergence).toBeLessThan(0.02)
    // Nothing moves in the office, which nothing blows into or heats.
    expect(fastestIn(field, 4100, 8800, 3100, 5800)).toBeLessThan(1e-9)
  }, 60000)

  it('passes air through an open door and none through the shut ones', () => {
    const { setup } = home(['d2'])
    const solver = createFlowSolver(setup)
    run(solver, 40)
    const field = solver.field()
    expect(zoneAt(field, 2000, 3000)).toBe(zoneAt(field, 6500, 4500))
    expect(zoneAt(field, 2000, 3000)).not.toBe(zoneAt(field, 6500, 1500))
    expect(zoneAt(field, 4000, 4450)).toBe(zoneAt(field, 2000, 3000))
    // Above the door head the wall is whole.
    expect(zoneAt(field, 4000, 4450, 2400)).toBe(-1)
    expect(fastestIn(field, 4100, 8800, 3100, 5800)).toBeGreaterThan(0.02)
    expect(Math.abs(sampleField(field, { x: 4000, y: 4450, z: 500 }).velocity.x)).toBeGreaterThan(0.005)
    // The unit's cool air is felt in the office.
    expect(sampleField(field, { x: 6500, y: 4500, z: 300 }).temperatureC).toBeLessThan(23.9)
    const d = solver.diagnostics()
    expect(d.outflowM3s).toBeCloseTo(d.inflowM3s, 9)
    expect(d.wallLeakM3s).toBe(0)
    expect(d.maxDivergence).toBeLessThan(0.02)
    // Every door open: one air, and no return need be assumed.
    const all = createFlowSolver(home(['d1', 'd2', 'd3']).setup)
    all.step()
    expect(new Set(all.field().zone).size).toBe(2)
    expect(all.added).toEqual([])
  }, 120000)

  /** Walls far thinner than the cells, so that no cell's middle falls in them. */
  it('stays watertight through walls thinner than a cell, at every cell size', () => {
    const rooms = (gap: number) => [
      { id: 'a', name: 'A', outline: rectangle(3000, 2500), holes: [] },
      { id: 'b', name: 'B', outline: [{ x: 3000 + gap, y: 0 }, { x: 6000 + gap, y: 0 }, { x: 6000 + gap, y: 2500 }, { x: 3000 + gap, y: 2500 }], holes: [] },
    ]
    const doorway = { id: 'd', name: 'Door', a: { x: 3020, y: 800 }, b: { x: 3020, y: 1700 }, sillMm: 0, heightMm: 2040, wallMm: 40, open: false }
    for (const cellMm of [125, 200, 250, 300, 400]) {
      const setup: FlowSetup = { ...room({ cellMm, openings: [supply()] }), outline: rectangle(6040, 2500), rooms: rooms(40), doorways: [doorway] }
      const solver = createFlowSolver(setup)
      run(solver, 8)
      const field = solver.field()
      expect(zoneAt(field, 1500, 1250)).not.toBe(zoneAt(field, 4500, 1250))
      for (let n = 0; n < field.zone!.length; n++)
        if (field.zone![n] === zoneAt(field, 4500, 1250)) expect(Math.hypot(field.velocity[3 * n], field.velocity[3 * n + 1], field.velocity[3 * n + 2])).toBeLessThan(1e-9)
      expect(solver.diagnostics().wallLeakM3s).toBe(0)
      const open = createFlowSolver({ ...setup, doorways: [{ ...doorway, open: true }] })
      run(open, 8)
      expect(zoneAt(open.field(), 1500, 1250)).toBe(zoneAt(open.field(), 4500, 1250))
    }
    // Rooms that only a divider parts are one air.
    const open = createFlowSolver({ ...room({ openings: [supply()] }), outline: rectangle(6000, 2500), rooms: rooms(0) })
    open.step()
    expect(zoneAt(open.field(), 1500, 1250)).toBe(zoneAt(open.field(), 4500, 1250))
  }, 120000)

  it('does not leak through a partition within one room', () => {
    // A stub 40 mm thick from the top wall, most of the way across.
    const outline = [{ x: 0, y: 0 }, { x: 1480, y: 0 }, { x: 1480, y: 1800 }, { x: 1520, y: 1800 }, { x: 1520, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 2500 }, { x: 0, y: 2500 }]
    const solver = createFlowSolver(room({ outline, cellMm: 250, openings: [supply({ centreMm: { x: 0, y: 500, z: 1000 } }), back({ centreMm: { x: 3000, y: 500, z: 1000 } })] }))
    run(solver, 20)
    const field = solver.field()
    // Straight across, the air goes round: at the partition's foot it runs down the plan and back.
    expect(sampleField(field, { x: 1100, y: 500, z: 1000 }).velocity.y).toBeGreaterThan(0.005)
    expect(sampleField(field, { x: 1900, y: 500, z: 1000 }).velocity.y).toBeLessThan(-0.005)
    expect(solver.diagnostics().wallLeakM3s).toBe(0)
  }, 60000)
})

describe('what else the flow gives', () => {
  it('gives pressure and turbulence, the age of the air, and says what it cannot', () => {
    const solver = createFlowSolver(room({ surfaceWm2K: 3 }))
    const before = solver.field()
    expect(before.pressure).toBeUndefined()
    expect(before.age).toBeUndefined()
    expect(before.info!.pressure!.status).toBe('unavailable')
    run(solver, 100)
    const field = solver.field()
    expect(field.info!.humidity).toMatchObject({ status: 'unavailable' })
    expect(field.humidity).toBeUndefined()
    expect(finite(field.pressure!)).toBe(true)
    expect(field.pressure!.reduce((a, b) => a + b, 0) / field.pressure!.length).toBeCloseTo(0, 4)
    expect(Math.max(...field.pressure!)).toBeGreaterThan(0.01)
    expect(Math.min(...field.turbulence!)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...field.turbulence!)).toBeGreaterThan(1e-3)
    expect(finite(field.age!)).toBe(true)
    const age = (x: number, z: number) => field.age![Math.floor(x / 250) + field.nx * (5 + field.ny * Math.floor(z / 250))]
    // Young where it is blown in; on the way out about the room's volume over the flow, 125 s.
    expect(age(100, 2000)).toBeLessThan(60)
    expect(age(2900, 500)).toBeGreaterThan(70)
    expect(age(2900, 500)).toBeLessThan(200)
    expect(age(2900, 500)).toBeGreaterThan(2 * age(100, 2000))
    const still = createFlowSolver(room({ openings: [], heat: [heater(500)] }))
    run(still, 95)
    expect(still.field().age).toBeUndefined()
    expect(still.field().info!.age!.reason).toContain('No supply')
  }, 60000)

  it('warms or cools with a rated unit, blowing what it draws in by its sensible output', () => {
    const unit = (sensibleW: number) => {
      const solver = createFlowSolver(room({ surfaceWm2K: 3, openings: [supply({ sensibleW, returnId: 'r' }), back()] }))
      run(solver, 60)
      const d = solver.diagnostics()
      const drawn = sampleField(solver.field(), { x: 2900, y: 1250, z: 500 }).temperatureC
      return { supplyC: d.supplyC!.s, drawn, mean: solver.field().temperature.reduce((a, b) => a + b, 0) / solver.field().temperature.length }
    }
    const [cool, heat] = [unit(-800), unit(800)]
    expect(cool.mean).toBeLessThan(23)
    expect(heat.mean).toBeGreaterThan(25)
    for (const [made, watts] of [[cool, -800], [heat, 800]] as const) expect(Math.abs(made.supplyC - made.drawn - watts / (1.2 * 1005 * 0.15))).toBeLessThan(1.5)
    // However much is asked of it, a coil blows no colder than 8 C.
    expect(unit(-20000).supplyC).toBeGreaterThanOrEqual(8)
  }, 120000)

  it('turns a fan round', () => {
    const at = (z: number) => {
      const solver = createFlowSolver(room({ openings: [], fans: [{ id: 'f', name: 'Fan', centreMm: { x: 1500, y: 1250, z: 2000 }, radiusMm: 600, direction: { x: 0, y: 0, z }, speedMs: 1.5 }] }))
      run(solver, 15)
      return sampleField(solver.field(), { x: 1500, y: 1250, z: 2000 }).velocity.z
    }
    expect(at(1)).toBeGreaterThan(0.3)
    expect(at(-1)).toBeLessThan(-0.3)
  })

  it('cools a room by an outer wall with cold behind it', () => {
    const mean = (outsideC: number) => {
      const solver = createFlowSolver(room({ openings: [], surfaceWm2K: 3, surfaces: [{ a: { x: 0, y: 0 }, b: { x: 0, y: 2500 }, uWm2K: 2, outsideC }] }))
      run(solver, 60)
      const t = solver.field()
      expect(solver.diagnostics().surfaceW).not.toBeNaN()
      return { west: sampleField(t, { x: 200, y: 1250, z: 300 }).temperatureC, east: sampleField(t, { x: 2800, y: 1250, z: 300 }).temperatureC, flow: sampleField(t, { x: 100, y: 1250, z: 1200 }).velocity.z }
    }
    expect(mean(24).west).toBeCloseTo(24, 6)
    const cold = mean(-10)
    expect(cold.west).toBeLessThan(23)
    expect(cold.west).toBeLessThan(cold.east)
    // Air falls down the cold wall.
    expect(cold.flow).toBeLessThan(-0.02)
  }, 60000)

  it('blows a heater with a fan from its front with its watts, at any cell size', () => {
    const doc = applyOps(createDocument(), [...walls([[0, 0], [4200, 0], [4200, 3200], [0, 3200]]), thing('h', 'tech.heater', 2000, 800, { airflowCfm: 100, watts: 1500 })])
    const made = readFlowModel(doc, 'page_1', { x: 1000, y: 2000 }, standardRegistry())
    if (!made.ok) throw new Error(made.error)
    const { setup, devices } = made.model
    expect(setup.heat).toEqual([])
    expect(setup.openings.map((o) => [o.id, o.kind, o.sensibleW, o.deviceId])).toEqual([['h', 'supply', 1500, 'h'], ['h:return', 'return', undefined, 'h']])
    expect(devices).toMatchObject([{ id: 'h', role: 'heater', mode: 'heating', watts: 1500 }])
    for (const cellMm of [125, 150, 200, 250, 300]) {
      const solver = createFlowSolver({ ...setup, cellMm })
      run(solver, 5)
      const d = solver.diagnostics()
      expect(d.outflowM3s).toBeCloseTo(100 * 0.00047194745, 9)
      expect(d.supplyC!.h).toBeGreaterThan(30)
    }
  }, 120000)
})

describe('air leakage', () => {
  it('settles a heated closed room where the leaking air carries its heat away', () => {
    const solver = createFlowSolver(room({ openings: [], heat: [heater(60)], surfaceWm2K: 0, leak: { ach: 1, outsideC: 10 } }))
    run(solver, 300)
    // 60 W over 1 air change an hour of 18.75 m3 at 1206 J/m3K: 9.55 K above outdoors.
    const field = solver.field()
    const air = [...field.temperature].filter((_, i) => !field.solid[i])
    expect(air.reduce((sum, v) => sum + v, 0) / air.length).toBeCloseTo(10 + 60 / ((18.75 * 1206) / 3600), 0)
    expect(solver.diagnostics().leakW).toBeCloseTo(-60, -1)
  })
})

describe('a swaying flow, judged by its averages', () => {
  /** `seconds` of 4 s windows, of one room in one space of air. */
  const history = (seconds: number, temperature: (t: number) => number, speed: (t: number) => number = () => 0.3, off: (t: number) => number = () => 0): FlowWindowMeans[] =>
    Array.from({ length: seconds / 4 }, (_, n) => {
      const t = 4 * (n + 1)
      return { endS: t, durationS: 4, temperatureC: [temperature(t)], speedMs: [speed(t)], offK: [off(t)] }
    })
  const swing = (t: number) => Math.sin((2 * Math.PI * t) / 100)

  it('is steady when it swings about a level that stays', () => {
    const windows = history(400, (t) => 15 + 0.25 * swing(t), (t) => 0.34 + 0.03 * swing(t), (t) => 0.3 * swing(t))
    expect(steadyOnAverage(windows)).toBe(true)
    // Not before there are three whole blocks to compare.
    expect(steadyOnAverage(windows.slice(0, 40))).toBe(false)
  })

  it('is not while the room still warms, the air still gathers speed, or the heat does not balance', () => {
    expect(steadyOnAverage(history(400, (t) => 15 + 0.003 * t + 0.25 * swing(t)))).toBe(false)
    // Coming to a level slowly: not before it is all but there.
    expect(steadyOnAverage(history(400, (t) => 20 - 5 * Math.exp(-t / 200)))).toBe(false)
    expect(steadyOnAverage(history(400, () => 15, (t) => 0.2 + 0.0003 * t))).toBe(false)
    expect(steadyOnAverage(history(400, () => 15, undefined, () => 0.4))).toBe(false)
    expect(steadyOnAverage([])).toBe(false)
  })
})
