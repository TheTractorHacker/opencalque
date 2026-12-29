/**
 * Airflow PREVIEW of one room, or of a storey's rooms and the open doorways between them, for watching air move: incompressible flow on a uniform grid of cubic
 * cells (staggered MAC grid); momentum, temperature, k and epsilon carried as conservative, bounded
 * (van Leer) fluxes; a pressure projection by preconditioned conjugate gradients; the k-epsilon
 * turbulence model with the eddy viscosity limited as in Menter's SST; Boussinesq buoyancy. Pure: no
 * DOM, no Node.
 *
 * Checked against reference flows (ARCHITECTURE, "How far to trust it"), not against a room of a
 * drawing, and not an engineering calculation.
 *
 * Plan coordinates: millimetres, x right, y down as drawn, z up. Velocities in m/s in the same axes
 * (positive y is down the plan).
 */
import { applyTransform, courseOf, distToSegment, isRailing, leavesOf, levelCeiling, openingSpan, pointInPolygon, roomAt, roomRegions, storeyHeight, wallOpenings, wallSides, type Document, type NodeOf, type Region, type Registry, type Vec2 } from '@opencalque/core'
import { buildOpenFoamCase, parseFoamField, type CfdRoomInput } from './cfd'

import type { FlowDevice, FlowField, FlowFan, FlowHeat, FlowOpening, FlowSetup, P3, ReadFlowModel } from './flow-types'

export type { FlowField, FlowFan, FlowHeat, FlowOpening, FlowSetup, P3 }

export interface FlowStep {
  timeS: number
  dtS: number
  maxSpeedMs: number
  /** How much the flow and temperature still change, averaged window over window (relative); 1 until two windows are done. */
  change: number
  settled: boolean
}

export interface FlowDiagnostics {
  /** Largest |divergence| of any cell, 1/s. */
  maxDivergence: number
  /** Volume through the supply faces into the room, and through the return faces out of it, m3/s. */
  inflowM3s: number
  outflowM3s: number
  /** Sum of |flow| through every face of a solid that is no opening, m3/s. */
  wallLeakM3s: number
  /** Heat the air carries out less what it brings in, W. */
  carriedW: number
  /** Heat the walls, floor and ceiling give the air, W. */
  surfaceW: number
  /** Iterations of the last pressure solve. */
  pressureIterations: number
  /** The temperature each supply with a `sensibleW` blows at now, by opening id. */
  supplyC?: Record<string, number>
}

export interface FlowSolver {
  step(): FlowStep
  field(): FlowField
  assumptions: string[]
  diagnostics(): FlowDiagnostics
  /** Returns the solver added, so that air blown into a space of a storey has a way out of it. */
  added: FlowOpening[]
}

/** For checking the solver against reference flows; the app gives none. */
export interface FlowSolverOptions {
  /** A constant viscosity (and no turbulence model), m2/s. */
  viscosityM2s?: number
  /** Tangential velocity at walls: 1 free slip, -1 no slip. 0.5 when left out. */
  wallSlip?: number
  /** The ceiling slides along +x at this speed. */
  movingCeilingMs?: number
  /** The walls across y are free slip: a two-dimensional flow in x and z. */
  planarY?: boolean
  /** The walls at the least and the greatest x are held at these temperatures, the air conducting to them. */
  xWallTemperaturesC?: [number, number]
  /** Viscosity over heat diffusivity (the Prandtl number); 0.9, a turbulent one, when left out. */
  prandtl?: number
  /** Turbulence intensity of what the supplies blow in; 0.1 when left out. */
  inletIntensity?: number
}

export const FLOW_MAX_CELLS = 120_000

const AIR = { rho: 1.2, cp: 1005, beta: 3.4e-3, g: 9.81, prt: 0.9, nu: 1.5e-5 }
/** The constants of Launder and Spalding (1974), Menter's bound a1 on the shear stress, von Karman's. */
const KE = { cmu: 0.09, c1: 1.44, c2: 1.92, sigmaE: 1.3, a1: 0.31, kappa: 0.41 }
const RHO_CP = AIR.rho * AIR.cp
const M3S_PER_CFM = 0.00047194745
const MAX_JET_MS = 25
const WINDOW_S = 4
const W_PER_BTUH = 0.29307107
/** A unit's coil does not blow colder or hotter than this, however much is asked of it, C (assumed). */
const COIL_MIN_C = 8
const COIL_MAX_C = 55
/** Rooms closer than this are one air with no wall between (the two sides of a divider), mm. */
const ABUT_MM = 5
/** Spaces of a storey smaller than this many cells are pockets with no flow of their own. */
const MIN_ZONE_CELLS = 8
/** The age of the air is worked out once the flow has settled, or after this long, and then again this often, s. */
const AGE_AFTER_S = 90
const AGE_EVERY_S = 10

// ---------------------------------------------------------------- input

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function gridOf(setup: FlowSetup): { nx: number; ny: number; nz: number; originMm: P3 } {
  const xs = setup.outline.map((p) => p.x)
  const ys = setup.outline.map((p) => p.y)
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)]
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)]
  const h = setup.cellMm
  const nx = Math.max(1, Math.round((x1 - x0) / h))
  const ny = Math.max(1, Math.round((y1 - y0) / h))
  const nz = Math.max(1, Math.round(setup.heightMm / h))
  // The grid is centred over the room, so that a room that mirrors itself is cut into cells that do.
  return { nx, ny, nz, originMm: { x: (x0 + x1 - nx * h) / 2, y: (y0 + y1 - ny * h) / 2, z: 0 } }
}

/** Every reason the setup cannot be run, none when it can. */
export function validateFlowSetup(setup: FlowSetup): string[] {
  const errors: string[] = []
  if (typeof setup !== 'object' || setup === null) return ['No setup']
  const num = (v: unknown, what: string, min: number, max: number): boolean => {
    if (finite(v) && v >= min && v <= max) return true
    errors.push(`${what} must be a number from ${min} to ${max}`)
    return false
  }
  const point = (p: P3 | undefined, what: string) => !!p && [num(p.x, `${what} x`, -1e7, 1e7), num(p.y, `${what} y`, -1e7, 1e7), num(p.z, `${what} z`, -1e7, 1e7)].every(Boolean)
  const list = (v: unknown, what: string, max: number): v is unknown[] => {
    if (Array.isArray(v) && v.length <= max) return true
    errors.push(`${what} must be a list of at most ${max}`)
    return false
  }
  const unit = (p: P3 | undefined, what: string) => {
    if (point(p, what) && Math.abs(Math.hypot(p!.x, p!.y, p!.z) - 1) > 0.01) errors.push(`${what} must be of length 1`)
  }
  const ring = (v: unknown, what: string) => {
    if (!list(v, what, 500)) return false
    if (v.length < 3 || !(v as Vec2[]).every((p) => p && finite(p.x) && finite(p.y) && Math.abs(p.x) <= 1e7 && Math.abs(p.y) <= 1e7)) {
      errors.push(`${what} needs at least 3 points`)
      return false
    }
    return true
  }

  const outline = ring(setup.outline, 'Outline')
  if (list(setup.holes, 'Holes', 100)) setup.holes.forEach((h, i) => ring(h, `Hole ${i + 1}`))
  const height = num(setup.heightMm, 'Height (mm)', 20, 20000)
  const cell = num(setup.cellMm, 'Cell size (mm)', 20, 1000)
  num(setup.initialTemperatureC, 'Initial temperature (C)', -30, 80)
  if (setup.surfaceWm2K !== undefined) num(setup.surfaceWm2K, 'Heat through the surfaces', 0, 25)
  const xy = (p: Vec2 | undefined) => !!p && finite(p.x) && finite(p.y) && Math.abs(p.x) <= 1e7 && Math.abs(p.y) <= 1e7
  if (setup.rooms !== undefined && list(setup.rooms, 'Rooms', 300))
    setup.rooms.forEach((r, i) => {
      if (ring(r?.outline, `Room ${i + 1}`) && list(r.holes, `Room ${i + 1}: holes`, 100)) r.holes.forEach((h) => ring(h, `Room ${i + 1}: a hole`))
    })
  if (setup.doorways !== undefined && list(setup.doorways, 'Doorways', 300))
    for (const d of setup.doorways) {
      const what = d?.name || d?.id || 'Doorway'
      if (!d || !xy(d.a) || !xy(d.b) || typeof d.open !== 'boolean') errors.push(`${what}: needs two ends and whether it is open`)
      else {
        num(d.sillMm, `${what}: sill (mm)`, 0, 20000)
        num(d.heightMm, `${what}: height (mm)`, 1, 20000)
        num(d.wallMm, `${what}: wall (mm)`, 0, 3000)
      }
    }
  if (setup.surfaces !== undefined && list(setup.surfaces, 'Surfaces', 4000))
    for (const f of setup.surfaces) {
      if (!f || !xy(f.a) || !xy(f.b)) errors.push('A surface needs two ends')
      else {
        num(f.uWm2K, 'U-value of a surface', 0, 25)
        num(f.outsideC, 'Temperature behind a surface (C)', -60, 60)
      }
    }
  if (outline && height && cell) {
    const g = gridOf(setup)
    if (g.nx * g.ny * g.nz > FLOW_MAX_CELLS) errors.push(`${g.nx * g.ny * g.nz} cells, more than ${FLOW_MAX_CELLS}: use a larger cell size`)
  }

  let supply = 0
  let returns = 0
  if (list(setup.openings, 'Openings', 128))
    for (const o of setup.openings) {
      if (!o || (o.kind !== 'supply' && o.kind !== 'return')) {
        errors.push('An opening must be a supply or a return')
        continue
      }
      const what = o.name || o.id
      point(o.centreMm, `${what}: centre`)
      unit(o.normal, `${what}: normal`)
      const sized = [num(o.widthMm, `${what}: width (mm)`, 10, 20000), num(o.heightMm, `${what}: height (mm)`, 10, 20000)].every(Boolean)
      num(o.temperatureC, `${what}: temperature (C)`, -30, 80)
      if (o.sensibleW !== undefined) num(o.sensibleW, `${what}: sensible output (W)`, -1e5, 1e5)
      if (o.kind === 'return') returns++
      else if (num(o.flowM3s, `${what}: airflow (m3/s)`, 0, 5)) {
        supply += o.flowM3s
        if (sized && o.flowM3s / ((o.widthMm * o.heightMm) / 1e6) > MAX_JET_MS) errors.push(`${what}: faster than ${MAX_JET_MS} m/s: check the airflow and the size`)
      }
    }
  // In a storey each space is given its own way out by the solver.
  if (supply > 0 && returns === 0 && !setup.rooms?.length) errors.push('Air is supplied but there is no return for it to leave by')
  if (list(setup.fans, 'Fans', 32))
    for (const f of setup.fans) {
      const what = f?.name || f?.id || 'Fan'
      point(f?.centreMm, `${what}: centre`)
      unit(f?.direction, `${what}: direction`)
      num(f?.radiusMm, `${what}: radius (mm)`, 20, 5000)
      num(f?.speedMs, `${what}: speed (m/s)`, 0, 15)
    }
  if (list(setup.heat, 'Heat', 128))
    for (const s of setup.heat) {
      const what = s?.name || s?.id || 'Heat'
      point(s?.centreMm, `${what}: centre`)
      if (point(s?.sizeMm, `${what}: size`) && (s.sizeMm.x < 0 || s.sizeMm.y < 0 || s.sizeMm.z < 0)) errors.push(`${what}: size cannot be negative`)
      num(s?.watts, `${what}: watts`, -20000, 20000)
    }
  return errors
}

// ---------------------------------------------------------------- where the air is

/**
 * The cells of air on the padded grid: those whose middle is in a room, and those of an open
 * doorway. Watertight at any cell size: where the line between the middles of two neighbours crosses
 * a wall (rooms' floors apart) anywhere but in an open doorway, the one nearer that wall is made solid.
 */
function airMask(setup: FlowSetup, grid: ReturnType<typeof gridOf>): Uint8Array {
  const { nx, ny, nz, originMm } = grid
  const h = setup.cellMm
  const [NX, NY] = [nx + 2, ny + 2]
  const at = (i: number, j: number, k: number) => i + NX * (j + NY * k)
  const fluid = new Uint8Array(NX * NY * (nz + 2))
  const spaces = setup.rooms?.length ? setup.rooms : [{ outline: setup.outline, holes: setup.holes }]
  const sides = spaces.map((s) => [s.outline, ...s.holes].flatMap((ring) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]] as const)))
  const edges = sides.flat()
  const middle = (i: number, j: number): Vec2 => ({ x: originMm.x + (i - 0.5) * h, y: originMm.y + (j - 0.5) * h })

  const inRoom = new Uint8Array(NX * NY)
  for (let j = 1; j <= ny; j++)
    for (let i = 1; i <= nx; i++) {
      const p = middle(i, j)
      const inside =
        spaces.some((s) => pointInPolygon(p, s.outline) && !s.holes.some((hole) => pointInPolygon(p, hole))) ||
        // On the line two rooms share.
        (spaces.length > 1 && sides.filter((own) => own.some(([a, b]) => distToSegment(p, a, b) <= ABUT_MM)).length > 1)
      if (!inside) continue
      inRoom[i + NX * j] = 1
      for (let k = 1; k <= nz; k++) fluid[at(i, j, k)] = 1
    }

  const doors = (setup.doorways ?? [])
    .filter((d) => d.open)
    .flatMap((d) => {
      const len = Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y)
      if (len < 1) return []
      const [ux, uy] = [(d.b.x - d.a.x) / len, (d.b.y - d.a.y) / len]
      // A doorway narrower than a cell takes a cell's width, so that it is not lost.
      const [lo, hi] = len < h ? [len / 2 - h / 2, len / 2 + h / 2] : [0, len]
      const layers = Array.from({ length: nz }, (_, k) => k + 1).filter((k) => (k - 0.5) * h >= d.sillMm - 1 && (k - 0.5) * h <= d.sillMm + d.heightMm + 1)
      if (!layers.length) layers.push(clamp(Math.floor((d.sillMm + d.heightMm / 2) / h) + 1, 1, nz))
      /** True for a point over the doorway, no further than `reach` from its wall's middle. */
      const over = (p: Vec2, reach: number) => {
        const along = (p.x - d.a.x) * ux + (p.y - d.a.y) * uy
        return along >= lo - 1 && along <= hi + 1 && Math.abs((p.x - d.a.x) * uy - (p.y - d.a.y) * ux) <= reach
      }
      const aligned = Math.min(Math.abs(ux), Math.abs(uy)) < 0.01
      return [{ layers: new Set(layers), over, depth: d.wallMm / 2 + (aligned ? 1 : h / 2), wall: d.wallMm }]
    })
  for (const d of doors)
    for (let j = 1; j <= ny; j++)
      for (let i = 1; i <= nx; i++) if (d.over(middle(i, j), d.depth)) for (const k of d.layers) fluid[at(i, j, k)] = 1

  // Walls thinner than a cell: between two neighbours both in rooms.
  for (let j = 1; j <= ny; j++)
    for (let i = 1; i <= nx; i++) {
      if (!inRoom[i + NX * j]) continue
      for (const [di, dj] of [[1, 0], [0, 1]]) {
        if (!inRoom[i + di + NX * (j + dj)]) continue
        const p = middle(i, j)
        let first = Infinity
        let last = -Infinity
        for (const [a, b] of edges) {
          // Where the edge crosses the step from p, as a share of the step.
          const [across, from, to] = di ? [p.y, a.y - p.y, b.y - p.y] : [p.x, a.x - p.x, b.x - p.x]
          if (from > 0 === to > 0 || from === to || !finite(across)) continue
          const share = from / (from - to)
          const t = (di ? a.x + (b.x - a.x) * share - p.x : a.y + (b.y - a.y) * share - p.y) / h
          if (t < 0 || t > 1) continue
          first = Math.min(first, t)
          last = Math.max(last, t)
        }
        if (!((last - first) * h > ABUT_MM)) continue
        const mid = { x: p.x + (di * (first + last) * h) / 2, y: p.y + (dj * (first + last) * h) / 2 }
        const here = doors.filter((d) => d.over(mid, d.wall / 2 + h))
        for (let k = 1; k <= nz; k++) {
          const [a, b] = [at(i, j, k), at(i + di, j + dj, k)]
          if (fluid[a] && fluid[b] && !here.some((d) => d.layers.has(k))) fluid[first <= 1 - last ? a : b] = 0
        }
      }
    }
  return fluid
}

// ---------------------------------------------------------------- the solver

interface Face {
  /** Component (0 x, 1 y, 2 z) and index of the face. */
  a: 0 | 1 | 2
  f: number
  /** The fluid cell it opens into, and +1 when that cell is on the high side of the face. */
  cell: number
  s: 1 | -1
}

/** Throws when the setup is refused (`validateFlowSetup`) or an opening finds no place in the room. */
export function createFlowSolver(setup: FlowSetup, options: FlowSolverOptions = {}): FlowSolver {
  const errors = validateFlowSetup(setup)
  if (errors.length) throw new Error(`Airflow setup refused: ${errors.join('; ')}`)
  const { nx, ny, nz, originMm } = gridOf(setup)
  const hmm = setup.cellMm
  const h = hmm / 1000
  // Padded by one solid cell all round, so that no neighbour is ever out of bounds.
  const [NX, NY, NZ] = [nx + 2, ny + 2, nz + 2]
  const stride = [1, NX, NX * NY] as const
  const N = NX * NY * NZ
  const at = (i: number, j: number, k: number) => i + NX * (j + NY * k)
  const origin = [originMm.x, originMm.y, originMm.z]
  const size = [nx, ny, nz]
  const xyz = (p: P3) => [p.x, p.y, p.z]

  /** A storey's rooms rather than one room. */
  const home = !!setup.rooms?.length
  const fluid = airMask(setup, { nx, ny, nz, originMm })

  // ---- openings: each on the faces of a solid nearest to it, the plane of its normal's main axis

  const axes = setup.openings.map((o) => {
    const n = xyz(o.normal)
    const a = (Math.abs(n[2]) >= Math.abs(n[0]) && Math.abs(n[2]) >= Math.abs(n[1]) ? 2 : Math.abs(n[0]) >= Math.abs(n[1]) ? 0 : 1) as 0 | 1 | 2
    const s = (n[a] >= 0 ? 1 : -1) as 1 | -1
    // In-plane axes and the half sizes along them.
    const [u, v] = a === 2 ? [0, 1] : [1 - a, 2]
    return { a, s, u, v, hu: o.widthMm / 2, hv: o.heightMm / 2, c: xyz(o.centreMm), n }
  })
  /**
   * The cells of one layer (by index along `a`) under an opening's rectangle. Across a side thinner
   * than a cell, the nearest row: a slot keeps its length.
   */
  const under = (o: (typeof axes)[number], layer: number): number[] => {
    const along = (axis: number, half: number): number[] => {
      const away = Array.from({ length: size[axis] }, (_, p) => Math.abs(origin[axis] + (p + 0.5) * hmm - o.c[axis]))
      const inside = away.flatMap((d, p) => (d <= half + 0.01 ? [p + 1] : []))
      if (inside.length) return inside
      const least = Math.min(...away)
      return least <= half + 1.5 * hmm ? [away.indexOf(least) + 1] : []
    }
    const columns = along(o.u, o.hu)
    return along(o.v, o.hv).flatMap((q) => columns.map((p) => layer * stride[o.a] + p * stride[o.u] + q * stride[o.v]))
  }
  /** The faces of an opening in the plane `plane` (a face index along its axis): solid behind, fluid ahead. */
  const facesIn = (o: (typeof axes)[number], plane: number): Face[] => {
    const layer = o.s === 1 ? plane : plane - 1
    if (layer < 1 || layer > size[o.a]) return []
    return under(o, layer).flatMap((cell) => (fluid[cell] && !fluid[cell - o.s * stride[o.a]] ? [{ a: o.a, f: o.s === 1 ? cell : cell + stride[o.a], cell, s: o.s }] : []))
  }
  /** The plane nearest the opening that has faces for it, within a cell and a half. */
  const planeOf = (o: (typeof axes)[number]): Face[] => {
    const exact = (o.c[o.a] - origin[o.a]) / hmm + 1
    const planes = [-2, -1, 0, 1, 2].map((d) => Math.round(exact) + d).filter((p) => Math.abs(p - exact) <= 1.5)
    for (const plane of planes.sort((p, q) => Math.abs(p - exact) - Math.abs(q - exact))) {
      const faces = facesIn(o, plane)
      if (faces.length) return faces
    }
    return []
  }
  /**
   * The faces of an opening. A wall that runs off the grid is a staircase of cells, so one plane holds
   * few of its faces: those of every step under the opening are taken, across x and across y.
   */
  const facesOf = (o: (typeof axes)[number]): Face[] => {
    const flat = Math.hypot(o.n[0], o.n[1])
    if (o.a === 2 || Math.min(Math.abs(o.n[0]), Math.abs(o.n[1])) <= 0.1 * flat) return planeOf(o)
    const [ux, uy] = [o.n[0] / flat, o.n[1] / flat]
    const faces: Face[] = []
    const reach = o.hu + hmm
    const range = (a: 0 | 1) => [Math.max(1, Math.floor((o.c[a] - reach - origin[a]) / hmm) + 1), Math.min(size[a], Math.ceil((o.c[a] + reach - origin[a]) / hmm) + 1)]
    const [[i0, i1], [j0, j1]] = [range(0), range(1)]
    // At least the layer nearest its height, for a slot thinner than a cell.
    const nearest = clamp(Math.floor((o.c[2] - origin[2]) / hmm) + 1, 1, nz)
    for (let k = 1; k <= nz; k++) {
      if (k !== nearest && Math.abs(origin[2] + (k - 0.5) * hmm - o.c[2]) > o.hv + 0.01) continue
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const cell = at(i, j, k)
          if (!fluid[cell]) continue
          for (const a of [0, 1] as const) {
            const s = (o.n[a] >= 0 ? 1 : -1) as 1 | -1
            if (fluid[cell - s * stride[a]]) continue
            // The middle of the face, from the middle of the opening.
            const x = originMm.x + (i - 0.5 - (a === 0 ? s / 2 : 0)) * hmm - o.c[0]
            const y = originMm.y + (j - 0.5 - (a === 1 ? s / 2 : 0)) * hmm - o.c[1]
            if (Math.abs(x * uy - y * ux) <= Math.max(o.hu, hmm / 2) && Math.abs(x * ux + y * uy) <= 1.5 * hmm) faces.push({ a, f: s === 1 ? cell : cell + stride[a], cell, s })
          }
        }
    }
    return faces.length ? faces : planeOf(o)
  }
  // An opening that stands in the open (a unit's top, a duct) gets a casing one cell thick behind it.
  const casing: number[] = []
  for (const o of axes) {
    if (facesOf(o).length) continue
    // Close under the ceiling (or against a side of the grid) the casing is set back, so that one
    // cell of air is left ahead of it: a unit's intake a few centimetres below the ceiling.
    const near = Math.round((o.c[o.a] - origin[o.a]) / hmm) + 1
    const plane = o.s === 1 ? Math.min(near, size[o.a]) : Math.max(near, 2)
    const layer = o.s === 1 ? plane - 1 : plane
    if (layer >= 1 && layer <= size[o.a]) casing.push(...under(o, layer))
  }
  for (const c of casing) fluid[c] = 0

  // In one room only the largest space is solved: a pocket cut off by casings or voxels holds no
  // flow. In a storey every space is, each a zone of its own with its own air.
  const label = new Int32Array(N)
  const sizes = [0]
  const queue = new Int32Array(N)
  for (let start = 0, id = 0; start < N; start++) {
    if (!fluid[start] || label[start]) continue
    label[start] = ++id
    queue[0] = start
    let tail = 1
    for (let head = 0; head < tail; head++)
      for (const s of stride)
        for (const n of [queue[head] - s, queue[head] + s])
          if (fluid[n] && !label[n]) {
            label[n] = id
            queue[tail++] = n
          }
    sizes.push(tail)
  }
  const largest = sizes.indexOf(Math.max(...sizes))
  const kept = sizes.map((size, id) => id > 0 && (home ? size >= MIN_ZONE_CELLS : id === largest))
  const zoneIds = kept.flatMap((keep, id) => (keep ? [id] : []))
  const zones = zoneIds.length
  if (!zones || zones > 32_000) throw new Error('Airflow setup refused: no cell is inside the room; use a smaller cell size')
  const zoneOf = new Int16Array(N).fill(-1)
  for (let c = 0; c < N; c++) {
    if (fluid[c] && kept[label[c]]) zoneOf[c] = zoneIds.indexOf(label[c])
    else fluid[c] = 0
  }
  const cells = Int32Array.from({ length: N }, (_, c) => c).filter((c) => fluid[c] === 1)
  const zoneCells = new Float64Array(zones)
  for (const c of cells) zoneCells[zoneOf[c]]++

  // ---- faces: 1 between two fluid cells (solved), 2 between fluid and solid (given), 0 otherwise

  const type = [new Uint8Array(N), new Uint8Array(N), new Uint8Array(N)]
  const active: Int32Array[] = []
  for (let a = 0; a < 3; a++) {
    const list: number[] = []
    for (let f = stride[a]; f < N; f++) {
      const sum = fluid[f] + fluid[f - stride[a]]
      type[a][f] = sum === 2 ? 1 : sum === 1 ? 2 : 0
      if (sum === 2) list.push(f)
    }
    active.push(Int32Array.from(list))
  }

  const vel = [new Float64Array(N), new Float64Array(N), new Float64Array(N)]
  const taken = new Set<string>()
  const left: string[] = []
  const added: FlowOpening[] = []
  const openings = setup.openings.flatMap((o, n) => {
    let faces = facesOf(axes[n]).filter((face) => !taken.has(`${face.a}:${face.f}`))
    if (!faces.length) {
      if (!home) throw new Error(`Airflow setup refused: ${o.name || o.id} finds no free place in the room`)
      left.push(o.name || o.id)
      return []
    }
    // An opening is in one space: the one most of its faces are in.
    const count = new Map<number, number>()
    for (const face of faces) count.set(zoneOf[face.cell], (count.get(zoneOf[face.cell]) ?? 0) + 1)
    const zone = [...count].sort((a, b) => b[1] - a[1])[0][0]
    faces = faces.filter((face) => zoneOf[face.cell] === zone)
    for (const face of faces) taken.add(`${face.a}:${face.f}`)
    return [{ o, faces, zone }]
  })

  // A space of a storey that air is blown into and none is drawn out of: it leaves low on a wall, at
  // a shut door when the space has one (as under it), else as far from the supply as there is wall.
  const shut: string[] = []
  if (home)
    for (let zone = 0; zone < zones; zone++) {
      const fed = openings.find((x) => x.zone === zone && x.o.kind === 'supply' && x.o.flowM3s > 0)
      if (!fed || openings.some((x) => x.zone === zone && x.o.kind === 'return')) continue
      const found: { face: Face; x: number; y: number; z: number }[] = []
      for (const c of cells) {
        if (zoneOf[c] !== zone) continue
        const i = c % NX
        const j = Math.floor(c / NX) % NY
        const k = Math.floor(c / (NX * NY))
        for (const a of [0, 1] as const)
          for (const s of [1, -1] as const) {
            const f = s === 1 ? c : c + stride[a]
            if (fluid[c - s * stride[a]] || taken.has(`${a}:${f}`)) continue
            found.push({ face: { a, f, cell: c, s }, x: originMm.x + (i - 0.5 - (a === 0 ? s / 2 : 0)) * hmm, y: originMm.y + (j - 0.5 - (a === 1 ? s / 2 : 0)) * hmm, z: (k - 0.5) * hmm })
          }
      }
      if (!found.length) continue
      const floor = Math.max(400, Math.min(...found.map((x) => x.z)))
      const low = found.filter((x) => x.z <= floor)
      const door = (setup.doorways ?? []).find((d) => !d.open && low.some((x) => distToSegment(x, d.a, d.b) <= d.wallMm / 2 + hmm))
      const from = fed.o.centreMm
      const far = low.reduce((best, x) => (Math.hypot(x.x - from.x, x.y - from.y) > Math.hypot(best.x - from.x, best.y - from.y) ? x : best))
      const target = door ? { x: (door.a.x + door.b.x) / 2, y: (door.a.y + door.b.y) / 2, z: 0 } : { x: far.x, y: far.y, z: 0 }
      const near = (x: (typeof low)[number]) => Math.hypot(x.x - target.x, x.y - target.y, x.z - target.z)
      low.sort((p, q) => near(p) - near(q))
      // About 0.2 m2 of wall, all facing one way.
      const chosen = low.filter((x) => x.face.a === low[0].face.a && x.face.s === low[0].face.s).slice(0, Math.max(1, Math.round(0.2 / (h * h))))
      const mean = (read: (x: (typeof chosen)[number]) => number) => chosen.reduce((sum, x) => sum + read(x), 0) / chosen.length
      const side = Math.round(Math.sqrt(chosen.length) * hmm)
      const normal = { x: 0, y: 0, z: 0 }
      normal[chosen[0].face.a === 0 ? 'x' : 'y'] = chosen[0].face.s
      const name = door ? `Gap under ${door.name}` : 'Assumed return'
      const o: FlowOpening = { id: `assumed-return:${zone}`, name, kind: 'return', centreMm: { x: mean((x) => x.x), y: mean((x) => x.y), z: mean((x) => x.z) }, widthMm: side, heightMm: side, normal, flowM3s: 0, temperatureC: setup.initialTemperatureC }
      added.push(o)
      shut.push(`${fed.o.name || fed.o.id}: no return is drawn in the space it blows into, so its air is taken to leave ${door ? `under ${door.name}` : 'low on a far wall'}`)
      for (const x of chosen) taken.add(`${x.face.a}:${x.face.f}`)
      openings.push({ o, faces: chosen.map((x) => x.face), zone })
    }

  const supplies = openings.filter((x) => x.o.kind === 'supply')
  const returns = openings.filter((x) => x.o.kind === 'return')
  const totalQ = supplies.reduce((sum, x) => sum + x.o.flowM3s, 0)
  const zoneQ = new Float64Array(zones)
  for (const x of supplies) zoneQ[x.zone] += x.o.flowM3s

  /** Tangential velocity of a supply jet, by the face of the first fluid layer it is on. */
  const jet = [new Map<number, number>(), new Map<number, number>(), new Map<number, number>()]
  /**
   * The faces of the supplies with the velocity their air carries in: the flow through the whole cells,
   * at this speed, has the momentum of the real opening.
   */
  const blown: { a: number; f: number; s: 1 | -1; through: number; carries: number }[] = []
  let fastest = 0
  for (const { o, faces } of supplies) {
    const normal = xyz(o.normal)
    // Each face passes the share of the jet's velocity that lies along its axis (all of it for a
    // single plane), so that what they pass together is the flow asked for.
    const staircase = faces.some((face) => face.a !== faces[0].a)
    const share = (face: Face) => (staircase ? Math.abs(normal[face.a]) : 1)
    const open = faces.reduce((sum, face) => sum + share(face), 0) * h * h
    const speed = o.flowM3s / open
    // The cells are larger or smaller than the opening: the flow is theirs, but the momentum
    // (flow times the speed through the real opening) is what decides how far the jet goes
    // (Chen and Srebric's "momentum method").
    const boost = open / ((o.widthMm * o.heightMm) / 1e6)
    if (speed > MAX_JET_MS) throw new Error(`Airflow setup refused: ${o.name || o.id} would blow faster than ${MAX_JET_MS} m/s through the cells it has; use smaller cells`)
    fastest = Math.max(fastest, speed * Math.max(1, boost))
    for (const face of faces) {
      const through = speed * share(face)
      vel[face.a][face.f] = face.s * through
      blown.push({ a: face.a, f: face.f, s: face.s, through: face.s * through, carries: face.s * through * boost })
      for (let t = 0; t < 3; t++) {
        if (t === face.a || Math.abs(normal[t]) < 1e-6) continue
        // The square root of the boost, not all of it: these faces are held at every step and reach a
        // cell beyond the opening. So a louvred jet leaves at about the angle it is given, at any
        // cell size (checked in the tests).
        const along = (Math.sqrt(boost) * through * normal[t]) / Math.abs(normal[face.a])
        jet[t].set(face.cell, along)
        jet[t].set(face.cell + stride[t], along)
      }
    }
  }
  // What goes into a space comes out of it: a unit's own intake takes the unit's flow, and the other
  // returns share the rest by their size.
  for (let zone = 0; zone < zones; zone++) {
    const out = returns.filter((x) => x.zone === zone)
    if (!(zoneQ[zone] > 0) || !out.length) continue
    const own = out.map((r) => supplies.reduce((sum, x) => sum + (x.zone === zone && x.o.returnId === r.o.id ? x.o.flowM3s : 0), 0))
    const rest = Math.max(0, zoneQ[zone] - own.reduce((a, b) => a + b, 0))
    const free = out.filter((_, i) => own[i] === 0)
    const sharers = free.length ? free : out
    const faces = sharers.reduce((sum, x) => sum + x.faces.length, 0)
    out.forEach((r, i) => {
      const flow = own[i] + (sharers.includes(r) ? (rest * r.faces.length) / faces : 0)
      for (const face of r.faces) vel[face.a][face.f] = (-face.s * flow) / (r.faces.length * h * h)
    })
  }

  fastest = Math.max(fastest, Math.abs(options.movingCeilingMs ?? 0))

  // ---- ghost values: what a face inside a solid holds, so that interpolation sees the wall

  const slip = options.wallSlip ?? 0.5
  /**
   * A wall one cell thick holds one ghost value and has air on both sides: each side is given its own
   * here (`from` reads `ghost`, but should read `mul` of itself and `add`), or momentum would cross it.
   */
  const thin: { from: number; ghost: number; mul: number; add: number }[][] = [[], [], []]
  const ghosts = [0, 1, 2].map((a) => {
    const to: number[] = []
    const from: number[] = []
    const mul: number[] = []
    const add: number[] = []
    for (let f = 0; f < N; f++) {
      if (type[a][f]) continue
      const found: [number, number, number][] = []
      for (let d = 0; d < 3; d++) {
        if (d === a) continue
        for (const way of [-1, 1]) {
          const n = f + way * stride[d]
          if (n < 0 || n >= N || !type[a][n]) continue
          const moving = jet[a].get(n)
          if (moving !== undefined && !fluid[f]) found.push([n, -1, 2 * moving])
          else if (options.movingCeilingMs !== undefined && a === 0 && d === 2 && way === -1 && Math.floor(f / stride[2]) === nz + 1) found.push([n, -1, 2 * options.movingCeilingMs])
          else found.push([n, options.planarY && d === 1 ? 1 : slip, 0])
        }
      }
      const twoSided = found.some(([n]) => found.some(([other]) => n - other === 2 * stride[(a + 1) % 3] || n - other === 2 * stride[(a + 2) % 3]))
      for (const [n, m, c] of found) {
        if (twoSided && type[a][n] === 1) thin[a].push({ from: n, ghost: f, mul: m, add: c })
        to.push(f)
        from.push(n)
        mul.push(m / found.length)
        add.push(c / found.length)
      }
    }
    return { to: Int32Array.from(to), from: Int32Array.from(from), mul: Float64Array.from(mul), add: Float64Array.from(add) }
  })
  const setGhosts = () => {
    for (let a = 0; a < 3; a++) {
      const { to, from, mul, add } = ghosts[a]
      const v = vel[a]
      for (let i = 0; i < to.length; i++) v[to[i]] = 0
      for (let i = 0; i < to.length; i++) v[to[i]] += mul[i] * v[from[i]] + add[i]
    }
  }

  // ---- fans and heat, on the faces and cells they cover

  const centreOfCell = (c: number): number[] => {
    const i = c % NX
    const j = Math.floor(c / NX) % NY
    const k = Math.floor(c / (NX * NY))
    return [originMm.x + (i - 0.5) * hmm, originMm.y + (j - 0.5) * hmm, originMm.z + (k - 0.5) * hmm]
  }
  const fans = setup.fans.map((fan) => {
    const d = xyz(fan.direction)
    const centre = xyz(fan.centreMm)
    const faces: { a: number; f: number; target: number }[] = []
    for (let a = 0; a < 3; a++) {
      if (Math.abs(d[a]) < 1e-3) continue
      for (const f of active[a]) {
        const p = centreOfCell(f)
        p[a] -= hmm / 2
        const rel = p.map((v, i) => v - centre[i])
        const along = rel[0] * d[0] + rel[1] * d[1] + rel[2] * d[2]
        const across = Math.hypot(rel[0] - along * d[0], rel[1] - along * d[1], rel[2] - along * d[2])
        if (Math.abs(along) <= hmm * 0.75 && across <= Math.max(fan.radiusMm, hmm * 0.75)) faces.push({ a, f, target: fan.speedMs * d[a] })
      }
    }
    fastest = Math.max(fastest, fan.speedMs)
    return faces
  })

  const source = new Float64Array(N) // K/s
  const zoneHeatW = new Float64Array(zones)
  for (const s of setup.heat) {
    const centre = xyz(s.centreMm)
    const half = xyz(s.sizeMm).map((v) => v / 2)
    let inside: number[] = []
    let nearest = cells[0]
    let nearestD = Infinity
    for (const c of cells) {
      const rel = centreOfCell(c).map((v, i) => Math.abs(v - centre[i]))
      if (rel.every((v, i) => v <= half[i] + 0.01)) inside.push(c)
      const d = Math.hypot(...rel)
      if (d < nearestD) [nearest, nearestD] = [c, d]
    }
    if (!inside.length) inside = [nearest]
    for (const c of inside) {
      source[c] += s.watts / (RHO_CP * inside.length * h * h * h)
      zoneHeatW[zoneOf[c]] += s.watts / inside.length
    }
  }

  // ---- pressure: -laplacian p = -div u*, no flow through any given face (MIC(0) conjugate gradients)

  const diag = new Float64Array(N)
  for (const c of cells) for (const s of stride) diag[c] += fluid[c - s] + fluid[c + s]
  const precon = new Float64Array(N)
  for (const c of cells) {
    let e = diag[c]
    for (let d = 0; d < 3; d++) {
      const m = c - stride[d]
      if (!fluid[m]) continue
      let others = 0
      for (let o = 0; o < 3; o++) if (o !== d) others += fluid[m + stride[o]]
      e -= precon[m] * precon[m] * (1 + 0.97 * others)
    }
    if (e < 0.25 * diag[c]) e = diag[c]
    precon[c] = e > 0 ? 1 / Math.sqrt(e) : 0
  }
  const pressure = new Float64Array(N)
  const r = new Float64Array(N)
  const z = new Float64Array(N)
  const q = new Float64Array(N)
  const s = new Float64Array(N)
  const [sx, sy, sz] = stride
  // Every vector of the solve is zero outside the fluid, so solid neighbours add nothing.
  const applyA = (from: Float64Array, to: Float64Array) => {
    for (const c of cells) to[c] = diag[c] * from[c] - (from[c - sx] + from[c + sx] + from[c - sy] + from[c + sy] + from[c - sz] + from[c + sz])
  }
  const precondition = () => {
    for (let n = 0; n < cells.length; n++) {
      const c = cells[n]
      q[c] = (r[c] + precon[c - sx] * q[c - sx] + precon[c - sy] * q[c - sy] + precon[c - sz] * q[c - sz]) * precon[c]
    }
    for (let n = cells.length - 1; n >= 0; n--) {
      const c = cells[n]
      z[c] = (q[c] + precon[c] * (z[c + sx] + z[c + sy] + z[c + sz])) * precon[c]
    }
  }
  const dot = (a: Float64Array, b: Float64Array) => {
    let sum = 0
    for (const c of cells) sum += a[c] * b[c]
    return sum
  }
  const divergence = (c: number) => (vel[0][c + sx] - vel[0][c] + vel[1][c + sy] - vel[1][c] + vel[2][c + sz] - vel[2][c]) / h
  let pressureIterations = 0
  let pressureDt = 0
  const project = (speedScale: number, dt: number) => {
    // Solved for p' = p*dt/(rho*h), so that a face changes by the difference of p' across it. The
    // last step's answer is the first guess, for the step taken now.
    if (pressureDt > 0 && dt !== pressureDt) for (const c of cells) pressure[c] *= dt / pressureDt
    pressureDt = dt
    applyA(pressure, q)
    let largest = 0
    for (const c of cells) {
      r[c] = -divergence(c) * h - q[c]
      largest = Math.max(largest, Math.abs(r[c]))
    }
    const tolerance = Math.max(1e-9, 1e-4 * Math.max(0.05, speedScale))
    pressureIterations = 0
    if (largest > tolerance) {
      precondition()
      for (const c of cells) s[c] = z[c]
      let rz = dot(z, r)
      while (pressureIterations < 500) {
        pressureIterations++
        applyA(s, z)
        const alpha = rz / (dot(z, s) || 1)
        largest = 0
        for (const c of cells) {
          pressure[c] += alpha * s[c]
          r[c] -= alpha * z[c]
          largest = Math.max(largest, Math.abs(r[c]))
        }
        if (largest <= tolerance) break
        precondition()
        const next = dot(z, r)
        const beta = next / (rz || 1)
        for (const c of cells) s[c] = z[c] + beta * s[c]
        rz = next
      }
    }
    for (let a = 0; a < 3; a++) {
      const v = vel[a]
      const d = stride[a]
      for (const f of active[a]) v[f] -= pressure[f] - pressure[f - d]
    }
  }

  // ---- momentum: carried and diffused as fluxes between the control volumes round the faces (van Leer)

  // What one control volume gives, the next takes: a jet keeps the momentum it was blown in with,
  // which a backtrace (semi-Lagrangian) does not promise.
  const links = [0, 1, 2].map((a) =>
    [0, 1, 2].map((b) => {
      const d = stride[b]
      const at: number[] = []
      const behind: number[] = []
      const beyond: number[] = []
      for (let l = 0; l + d < N; l++) {
        const rr = l + d
        if (type[a][l] !== 1 && type[a][rr] !== 1) continue
        at.push(l)
        // With nothing two volumes upwind, the face takes the upwind value (first order).
        behind.push(l - d >= 0 && type[a][l - d] ? l - d : l)
        beyond.push(rr + d < N && type[a][rr + d] ? rr + d : rr)
      }
      return { at: Int32Array.from(at), behind: Int32Array.from(behind), beyond: Int32Array.from(beyond) }
    }),
  )
  const frozen = [new Float64Array(N), new Float64Array(N), new Float64Array(N)]
  const gain = new Float64Array(N)
  /** The viscosity of each control volume. */
  const around = new Float64Array(N)
  const carry = (dt: number, substeps: number) => {
    const part = dt / substeps
    for (let a = 0; a < 3; a++) frozen[a].set(vel[a])
    // What moves the air is the flow (`frozen`); what a supply's air brings with it is its own speed.
    for (const { a, f, carries } of blown) vel[a][f] = carries
    for (let step = 0; step < substeps; step++) {
      setGhosts()
      for (let a = 0; a < 3; a++) {
        const u = vel[a]
        const d = stride[a]
        for (const f of active[a]) around[f] = (nu[f] + nu[f - d]) / 2
        gain.fill(0)
        for (let b = 0; b < 3; b++) {
          const { at, behind, beyond } = links[a][b]
          const to = stride[b]
          const w = frozen[b]
          // The two faces of the advecting component round the middle of the link.
          const one = a === b ? 0 : to
          const two = a === b ? to : to - d
          const kind = type[a]
          for (let n = 0; n < at.length; n++) {
            const l = at[n]
            const rr = l + to
            const through = 0.5 * (w[l + one] + w[l + two])
            const low = u[l]
            const high = u[rr]
            let from: number
            let back: number
            let jump: number
            if (through > 0) {
              from = low
              back = low - u[behind[n]]
              jump = high - low
            } else {
              from = high
              back = high - u[beyond[n]]
              jump = low - high
            }
            const carried = back * jump > 0 ? from + ((back * jump) / (back + jump)) * (1 - (Math.abs(through) * part) / h) : from
            const k = kind[l] === 1 ? (kind[rr] === 1 ? 0.5 * (around[l] + around[rr]) : around[l]) : around[rr]
            const flux = (through * carried - (k * (high - low)) / h) / h
            gain[l] -= flux
            gain[rr] += flux
          }
        }
        for (const side of thin[a]) gain[side.from] += (around[side.from] * (side.mul * u[side.from] + side.add - u[side.ghost])) / (h * h)
        // Only the air from the opening comes in at the opening's speed: the little more that crosses
        // the first volume's face has been drawn in from beside it, and no momentum is conducted
        // from the opening. So each supply gives exactly its flow times its speed.
        for (const inlet of blown) {
          if (inlet.a !== a) continue
          const first = inlet.f + inlet.s * d
          if (type[a][first] !== 1) continue
          const crossing = 0.5 * (frozen[a][inlet.f] + frozen[a][first])
          if (crossing * inlet.s <= 0) continue
          const short = u[first] - inlet.carries
          gain[first] += (inlet.s * (crossing - inlet.through) * short) / h + (around[first] * short) / (h * h)
        }
        // The components are independent: each reads its own values and the frozen ones.
        for (const f of active[a]) u[f] += part * gain[f]
      }
    }
    for (const { a, f, through } of blown) vel[a][f] = through
  }

  // ---- temperature, turbulence

  const T = new Float64Array(N).fill(setup.initialTemperatureC)
  const change = new Float64Array(N)
  /** Kinematic viscosity, the air's own and the eddies', m2/s. */
  const nu = new Float64Array(N)
  const turbulent = options.viscosityM2s === undefined
  /** Turbulent kinetic energy (m2/s2) and its dissipation (m2/s3). */
  const tke = new Float64Array(N).fill(1e-4)
  const eps = new Float64Array(N).fill(1e-5)
  const tkeChange = new Float64Array(N)
  const epsChange = new Float64Array(N)
  nu.fill(0)
  for (const c of cells) nu[c] = options.viscosityM2s ?? AIR.nu + (KE.cmu * tke[c] ** 2) / eps[c]

  // What each supply blows in: k from the intensity, epsilon from a tenth of the opening's smaller side.
  const inflow = openings.map(({ o }) => {
    const speed = o.flowM3s / ((o.widthMm * o.heightMm) / 1e6)
    const k = Math.max(1e-8, 1.5 * ((options.inletIntensity ?? 0.1) * speed) ** 2)
    return { k, e: k ** 1.5 / (Math.min(o.widthMm, o.heightMm) / 10000) }
  })

  // The faces between cells of air, with what stays the same through the substeps of one step.
  const faceCount = active[0].length + active[1].length + active[2].length
  const flow = {
    face: new Int32Array(faceCount),
    low: new Int32Array(faceCount),
    up: new Int32Array(faceCount),
    down: new Int32Array(faceCount),
    far: new Int32Array(faceCount),
    speed: new Float64Array(faceCount),
    spread: new Float64Array(faceCount),
  }
  // ---- surfaces: every face of a cell against a solid, those of openings left out

  const hc = setup.surfaceWm2K ?? 0
  const walls = setup.surfaces ?? []
  /** How fast the surfaces bring a cell to their temperature, 1/s, and that temperature. */
  const exchange = new Float64Array(N)
  const beyond = new Float64Array(N)
  const zoneWK = new Float64Array(zones)
  // With nothing that cools, no air can be colder than the coldest it starts or comes in as, and the
  // same above with nothing that warms.
  const coldest = new Float64Array(zones).fill(setup.initialTemperatureC)
  const warmest = new Float64Array(zones).fill(setup.initialTemperatureC)
  const bound = (zone: number, t: number) => {
    coldest[zone] = Math.min(coldest[zone], t)
    warmest[zone] = Math.max(warmest[zone], t)
  }
  for (const { o, zone } of supplies) {
    if (o.sensibleW === undefined) bound(zone, o.temperatureC)
    else if (o.sensibleW) bound(zone, o.sensibleW < 0 ? COIL_MIN_C : COIL_MAX_C)
  }
  for (const s of setup.heat) if (s.watts < 0) coldest.fill(-Infinity)
  for (const s of setup.heat) if (s.watts > 0) warmest.fill(Infinity)
  if (hc > 0 || walls.length) {
    const open = new Set(openings.flatMap(({ faces }) => faces.map((face) => `${face.a}:${face.f}`)))
    /** The wall given that a vertical face at a point lies along, or null. */
    const wallAt = (x: number, y: number, a: number) => {
      let best: (typeof walls)[number] | null = null
      let least = 1.5 * hmm
      for (const w of walls) {
        const length = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y)
        // Along the face, not across it (a staircase's faces are up to 45 degrees off their wall).
        if (!length || Math.abs(a === 0 ? w.b.x - w.a.x : w.b.y - w.a.y) / length > 0.75) continue
        const away = distToSegment({ x, y }, w.a, w.b)
        if (away < least) [best, least] = [w, away]
      }
      return best
    }
    for (const c of cells) {
      const i = c % NX
      const j = Math.floor(c / NX) % NY
      for (let a = 0; a < 3; a++)
        for (const way of [-1, 1]) {
          const n = c + way * stride[a]
          const f = way < 0 ? c : n
          if (fluid[n] || open.has(`${a}:${f}`) || (options.planarY && a === 1)) continue
          const wall = a < 2 && walls.length ? wallAt(originMm.x + (i - 0.5 + (a === 0 ? way / 2 : 0)) * hmm, originMm.y + (j - 0.5 + (a === 1 ? way / 2 : 0)) * hmm, a) : null
          const u = wall ? wall.uWm2K : hc
          if (!(u > 0)) continue
          const behind = wall ? wall.outsideC : setup.initialTemperatureC
          exchange[c] += u / (RHO_CP * h)
          beyond[c] += (u / (RHO_CP * h)) * behind
          zoneWK[zoneOf[c]] += u * h * h
          bound(zoneOf[c], behind)
        }
      if (exchange[c]) beyond[c] /= exchange[c]
    }
  }
  /** Cells against a wall, floor or ceiling, where epsilon is set by the distance to it. */
  const atWall = (() => {
    const open = new Set(openings.flatMap(({ faces }) => faces.map((face) => `${face.a}:${face.f}`)))
    return cells.filter((c) => stride.some((d, a) => !(options.planarY && a === 1) && ((!fluid[c - d] && !open.has(`${a}:${c}`)) || (!fluid[c + d] && !open.has(`${a}:${c + d}`)))))
  })()
  /** Cells a fan stirs: k and epsilon there are at least what its blades leave behind. */
  const stirred = setup.fans.flatMap((fan, n) => {
    const k = 1.5 * (0.1 * fan.speedMs) ** 2
    return [...new Set(fans[n].map(({ f }) => f))].filter((c) => fluid[c]).map((c) => ({ c, k, e: k ** 1.5 / (fan.radiusMm / 10000) }))
  })

  /** Heat the surfaces give each zone's air, W. */
  const fromSurfaces = () => {
    const sum = new Float64Array(zones)
    for (const c of cells) sum[zoneOf[c]] += exchange[c] * (beyond[c] - T[c])
    return sum.map((v) => v * RHO_CP * h * h * h)
  }

  // ---- what a unit blows: what it draws in, warmed or cooled by its sensible output

  const supplyC = openings.map(({ o }) => o.temperatureC)
  /** Whether a supply's temperature moves with the room's: then its flow cannot set the room's level. */
  const follows = openings.map(() => false)
  const drawsFrom = openings.map(({ o, zone }) => {
    const out = returns.filter((x) => x.zone === zone)
    const own = out.filter((x) => x.o.id === o.returnId)
    return (own.length ? own : out).flatMap((x) => x.faces.map((face) => face.cell))
  })
  const setSupplies = () =>
    openings.forEach(({ o, zone }, n) => {
      if (o.kind !== 'supply' || o.sensibleW === undefined) return
      let from = drawsFrom[n]
      if (!from.length) from = Array.from(cells).filter((c) => zoneOf[c] === zone)
      const drawn = from.reduce((sum, c) => sum + T[c], 0) / from.length
      const wanted = o.flowM3s > 0 ? drawn + o.sensibleW / (RHO_CP * o.flowM3s) : drawn
      const held = o.sensibleW < 0 ? Math.max(wanted, Math.min(drawn, COIL_MIN_C)) : Math.min(wanted, Math.max(drawn, COIL_MAX_C))
      supplyC[n] = held
      follows[n] = held === wanted
    })
  setSupplies()

  const prandtl = options.prandtl ?? AIR.prt
  /** Cells against a wall held at a temperature, with that temperature. */
  const held: [number, number][] = []
  if (options.xWallTemperaturesC)
    for (const c of cells)
      for (const way of [0, 1]) if (!fluid[c + (way ? 1 : -1)]) held.push([c, options.xWallTemperaturesC[way]])

  /** The fastest any cell gives itself away, carried and diffused together, 1/s. */
  const turnover = (pr: number) => {
    let most = 0
    const spreading = 1 / (2 * pr * h * h)
    for (const c of cells) {
      const own = nu[c]
      // A solid has no viscosity: the cell's own stands for it.
      const spread = 6 * own + (nu[c - sx] || own) + (nu[c + sx] || own) + (nu[c - sy] || own) + (nu[c + sy] || own) + (nu[c - sz] || own) + (nu[c + sz] || own)
      const out = Math.max(0, -vel[0][c]) + Math.max(0, vel[0][c + sx]) + Math.max(0, -vel[1][c]) + Math.max(0, vel[1][c + sy]) + Math.max(0, -vel[2][c]) + Math.max(0, vel[2][c + sz])
      const rate = out / h + spread * spreading
      if (rate > most) most = rate
    }
    return most
  }
  /** Substeps so that no cell gives away more than all of itself in one. */
  const substeps = (dt: number, rate: number) => Math.max(1, Math.ceil(rate * dt - 1e-9))

  /** Temperature, and k and epsilon where the flow is turbulent, carried and diffused over `dt`. */
  const transport = (dt: number, reference: Float64Array) => {
    setSupplies()
    const steps = substeps(dt, turnover(prandtl))
    const part = dt / steps
    let n = 0
    for (let a = 0; a < 3; a++) {
      const d = stride[a]
      const v = vel[a]
      for (const f of active[a]) {
        const speed = v[f]
        const up = speed > 0 ? f - d : f
        const far = speed > 0 ? up - d : up + d
        flow.face[n] = f
        flow.low[n] = f - d
        flow.up[n] = up
        flow.down[n] = speed > 0 ? f : f - d
        // With no air two cells upwind, the face takes the upwind value (first order).
        flow.far[n] = fluid[far] ? far : up
        flow.speed[n] = speed
        flow.spread[n] = (nu[f] + nu[f - d]) / (2 * h)
        n++
      }
    }
    // Carried as differences from the space's mean, so that what is left of the divergence makes no heat.
    for (const c of cells) T[c] -= reference[zoneOf[c]]
    const { face, low, up, down, far, speed, spread } = flow
    /** What a face carries of one quantity; van Leer, none of the correction at an extremum. */
    const limited = (from: number, to: number, behind: number, keep: number) => {
      const jump = to - from
      const before = from - behind
      return before * jump > 0 ? from + ((before * jump) / (before + jump)) * keep : from
    }
    for (let step = 0; step < steps; step++) {
      change.fill(0)
      if (turbulent) {
        tkeChange.fill(0)
        epsChange.fill(0)
      }
      // One pass over the faces for all that the air carries.
      for (let i = 0; i < n; i++) {
        const u = speed[i]
        const f = face[i]
        const l = low[i]
        const a = up[i]
        const b = down[i]
        const c = far[i]
        const keep = 1 - (Math.abs(u) * part) / h
        const spreads = spread[i]
        const heatFlux = (u * limited(T[a], T[b], T[c], keep) - (spreads / prandtl) * (T[f] - T[l])) / h
        change[f] += heatFlux
        change[l] -= heatFlux
        if (!turbulent) continue
        const tkeFlux = (u * limited(tke[a], tke[b], tke[c], keep) - spreads * (tke[f] - tke[l])) / h
        tkeChange[f] += tkeFlux
        tkeChange[l] -= tkeFlux
        const epsFlux = (u * limited(eps[a], eps[b], eps[c], keep) - (spreads / KE.sigmaE) * (eps[f] - eps[l])) / h
        epsChange[f] += epsFlux
        epsChange[l] -= epsFlux
      }
      openings.forEach(({ o, faces }, index) => {
        const supply = o.kind === 'supply'
        for (const one of faces) {
          const into = (one.s * vel[one.a][one.f]) / h
          const c = one.cell
          change[c] += into * (supply ? supplyC[index] - reference[zoneOf[c]] : T[c])
          if (!turbulent) continue
          tkeChange[c] += into * (supply ? inflow[index].k : tke[c])
          epsChange[c] += into * (supply ? inflow[index].e : eps[c])
        }
      })
      // Half a cell from the wall to the middle of the air.
      for (const [c, wall] of held) change[c] += (2 * nu[c] * (wall - reference[zoneOf[c]] - T[c])) / (prandtl * h * h)
      for (const c of cells) T[c] += part * (change[c] + source[c] + exchange[c] * (beyond[c] - reference[zoneOf[c]] - T[c]))
      if (turbulent)
        for (const c of cells) {
          tke[c] = Math.max(1e-8, tke[c] + part * tkeChange[c])
          eps[c] = Math.max(1e-10, eps[c] + part * epsChange[c])
        }
    }
    for (const c of cells) T[c] = Math.min(150, Math.max(-50, T[c] + reference[zoneOf[c]]))
  }

  // ---- k-epsilon: what the flow and buoyancy make of the eddies over a step, and the viscosity they give

  /** The velocity at the cells' middles, for the strain. */
  const middle = [new Float64Array(N), new Float64Array(N), new Float64Array(N)]
  const [mu, mv, mw] = middle
  const turbulence = (dt: number) => {
    for (let a = 0; a < 3; a++) {
      const v = vel[a]
      const d = stride[a]
      for (const c of cells) middle[a][c] = (v[c] + v[c + d]) / 2
    }
    /** The difference over two cells along `d`; a solid neighbour holds half the cell's own value, as the walls' slip does. */
    const across = (m: Float64Array, c: number, d: number) => ((fluid[c + d] ? m[c + d] : m[c] / 2) - (fluid[c - d] ? m[c - d] : m[c] / 2)) / (2 * h)
    for (const c of cells) {
      const xx = (vel[0][c + sx] - vel[0][c]) / h
      const yy = (vel[1][c + sy] - vel[1][c]) / h
      const zz = (vel[2][c + sz] - vel[2][c]) / h
      const xy = across(mu, c, sy) + across(mv, c, sx)
      const xz = across(mu, c, sz) + across(mw, c, sx)
      const yz = across(mv, c, sz) + across(mw, c, sy)
      /** The strain rate squared, 2 Sij Sij. */
      const strain = 2 * (xx * xx + yy * yy + zz * zz) + xy * xy + xz * xz + yz * yz
      const k = tke[c]
      const e = eps[c]
      const eddy = nu[c] - AIR.nu
      const made = eddy * strain
      // Warm over cold damps the eddies, cold over warm feeds them.
      const rise = ((fluid[c + sz] ? T[c + sz] : T[c]) - (fluid[c - sz] ? T[c - sz] : T[c])) / (2 * h)
      const lift = (-AIR.g * AIR.beta * eddy * rise) / AIR.prt
      const gain = made + Math.max(0, lift)
      tke[c] = Math.max(1e-8, (k + dt * gain) / (1 + (dt * (e + Math.max(0, -lift))) / k))
      eps[c] = Math.max(1e-10, (e + (dt * KE.c1 * e * gain) / k) / (1 + (dt * KE.c2 * e) / k))
      // Kept in `change` until every cell is done, for the viscosity below.
      change[c] = strain
    }
    for (const c of atWall) eps[c] = Math.max(1e-10, (KE.cmu ** 0.75 * tke[c] ** 1.5) / ((KE.kappa * h) / 2))
    for (const { c, k, e } of stirred)
      if (tke[c] < k) {
        tke[c] = k
        eps[c] = Math.max(eps[c], e)
      }
    for (const c of cells) {
      // Menter's bound: the shear stress is no more than a1 k, which keeps a jet from spreading too fast.
      const bound = (KE.a1 * tke[c]) / Math.max(1e-9, Math.sqrt(change[c]))
      nu[c] = AIR.nu + Math.min(1, bound, (KE.cmu * tke[c] * tke[c]) / eps[c])
    }
  }

  /** Heat carried out of each zone by its returns less what its supplies bring, W. */
  const carried = () => {
    const sum = new Float64Array(zones)
    openings.forEach(({ o, faces, zone }, n) => {
      for (const face of faces) sum[zone] -= face.s * vel[face.a][face.f] * h * h * (o.kind === 'supply' ? supplyC[n] : T[face.cell])
    })
    return sum.map((v) => v * RHO_CP)
  }
  const total = (a: Float64Array) => a.reduce((sum, v) => sum + v, 0)
  /** The mean of one value over each zone. */
  const zoneMeans = (a: ArrayLike<number>) => {
    const sum = new Float64Array(zones)
    for (const c of cells) sum[zoneOf[c]] += a[c]
    return sum.map((v, zone) => v / zoneCells[zone])
  }

  // ---- one step

  let time = 0
  let changed = 1
  let settled = false
  let maxSpeed = 0
  const sum = [new Float64Array(N), new Float64Array(N), new Float64Array(N), new Float64Array(N)]
  const last = [new Float64Array(N), new Float64Array(N), new Float64Array(N), new Float64Array(N)]
  let windowTime = 0
  let windows = 0

  const closeWindow = (imbalanceK: number, warming: boolean) => {
    let dv = 0
    let vv = 0
    let dT = 0
    const meanNow = zoneMeans(sum[3]).map((v) => v / windowTime)
    const meanThen = zoneMeans(last[3])
    for (const c of cells) {
      for (let a = 0; a < 3; a++) {
        const now = sum[a][c] / windowTime
        dv += (now - last[a][c]) ** 2
        vv += now ** 2
        last[a][c] = now
        sum[a][c] = 0
      }
      // The shape of the temperature, not its level: a closed room with heat warms for ever.
      const now = sum[3][c] / windowTime
      dT += (now - meanNow[zoneOf[c]] - (last[3][c] - meanThen[zoneOf[c]])) ** 2
      last[3][c] = now
      sum[3][c] = 0
    }
    windowTime = 0
    if (++windows < 2) return
    changed = Math.max(Math.sqrt(dv / Math.max(vv, 0.02 ** 2 * cells.length)), Math.sqrt(dT / cells.length) / 2)
    settled = !warming && changed < 0.12 && time >= 30 && Math.abs(imbalanceK) < 0.25
  }

  const step = (): FlowStep => {
    let speed = fastest
    for (let a = 0; a < 3; a++) for (const f of active[a]) speed = Math.max(speed, Math.abs(vel[a][f]))
    let lowest = Infinity
    let highest = -Infinity
    for (const c of cells) {
      const t = T[c]
      if (t < lowest) lowest = t
      if (t > highest) highest = t
    }
    const mean = zoneMeans(T)
    const buoyant = Math.sqrt(h / (AIR.g * AIR.beta * Math.max(1, highest - lowest)))
    // The air crosses at most one cell a step, so that pressure and buoyancy keep up with it.
    // And short enough that no cell is emptied, so that one pass of each usually does.
    const rate = turnover(1)
    const dt = Math.min(0.3, h / Math.max(speed, 0.01), buoyant, 0.95 / rate)

    carry(dt, substeps(dt, rate))
    for (const f of active[2]) vel[2][f] += dt * AIR.g * AIR.beta * ((T[f] + T[f - sz]) / 2 - mean[zoneOf[f]])
    const pull = 1 - Math.exp(-dt / 0.2)
    for (const faces of fans) for (const { a, f, target } of faces) vel[a][f] += pull * (target - vel[a][f])
    for (let a = 0; a < 3; a++) for (const [f, along] of jet[a]) if (type[a][f] === 1) vel[a][f] = along
    project(speed, dt)
    setGhosts()

    transport(dt, mean)
    if (turbulent) turbulence(dt)
    time += dt

    // The room's air would take many minutes to reach its level of temperature. That level is one
    // number added everywhere in a zone, which changes no flow, so it is brought there faster from
    // the heat that does not yet balance.
    let imbalanceK = 0
    let warming = false
    const surfaces = fromSurfaces()
    const out = carried()
    const shift = new Float64Array(zones)
    for (let zone = 0; zone < zones; zone++) {
      // What a change of level changes: the surfaces', and the heat of air blown at a set temperature.
      let stiff = zoneWK[zone]
      let unit = 0
      openings.forEach(({ o, zone: own }, n) => {
        if (own !== zone || o.kind !== 'supply') return
        if (follows[n]) unit += o.sensibleW ?? 0
        else stiff += RHO_CP * o.flowM3s
      })
      if (stiff > 0) {
        const off = (zoneHeatW[zone] + surfaces[zone] - out[zone]) / stiff
        shift[zone] = off * Math.min(0.5, dt / 8)
        imbalanceK = Math.max(imbalanceK, Math.abs(off))
      } else if (zoneHeatW[zone] !== 0 || unit !== 0) warming = true
    }
    for (const c of cells) {
      const zone = zoneOf[c]
      if (shift[zone]) T[c] = Math.min(warmest[zone], Math.max(coldest[zone], T[c] + shift[zone]))
    }

    maxSpeed = 0
    for (const c of cells) {
      const u = (vel[0][c] + vel[0][c + sx]) / 2
      const v = (vel[1][c] + vel[1][c + sy]) / 2
      const w = (vel[2][c] + vel[2][c + sz]) / 2
      // Not Math.hypot, which costs several times as much over every cell.
      maxSpeed = Math.max(maxSpeed, u * u + v * v + w * w)
      sum[0][c] += u * dt
      sum[1][c] += v * dt
      sum[2][c] += w * dt
      sum[3][c] += T[c] * dt
    }
    maxSpeed = Math.sqrt(maxSpeed)
    windowTime += dt
    if (windowTime >= WINDOW_S) closeWindow(imbalanceK, warming)
    return { timeS: time, dtS: dt, maxSpeedMs: maxSpeed, change: changed, settled }
  }

  // ---- the age of the air: seconds since a supply, carried and diffused on the flow as it is

  const age = new Float64Array(N)
  /** Zones that a supply blows into: the others have no time since one. */
  const fresh = Array.from(zoneQ, (q) => q > 0)
  let ageAt = -Infinity
  const solveAge = () => {
    ageAt = time
    const volume = Float64Array.from(zoneCells, (n) => n * h * h * h)
    for (const c of cells) if (!age[c] && fresh[zoneOf[c]]) age[c] = volume[zoneOf[c]] / zoneQ[zoneOf[c]]
    // The flow stands still while this is solved: what each cell takes from its six neighbours, once.
    const from = new Int32Array(6 * cells.length)
    const share = new Float64Array(6 * cells.length)
    const bottom = new Float64Array(cells.length)
    for (let m = 0; m < cells.length; m++) {
      const c = cells[m]
      for (let side = 0; side < 6; side++) {
        const a = side >> 1
        const d = stride[a]
        const high = side & 1
        const n = high ? c + d : c - d
        const f = high ? c + d : c
        const into = (high ? -1 : 1) * vel[a][f] * h * h
        const open = type[a][f] === 1
        const spread = open ? ((nu[c] + nu[n]) / (2 * AIR.prt)) * h : 0
        from[6 * m + side] = open ? n : c
        // What comes through a supply is new, of age nothing: it counts below and adds nothing above.
        share[6 * m + side] = open ? Math.max(0, into) + spread : 0
        bottom[m] += Math.max(0, into) + spread
      }
    }
    for (let sweep = 0; sweep < 400; sweep++) {
      let moved = 0
      let most = 0
      for (let m = 0; m < cells.length; m++) {
        const n = sweep % 2 ? cells.length - 1 - m : m
        const c = cells[n]
        if (!fresh[zoneOf[c]] || !(bottom[n] > 0)) continue
        let top = h * h * h
        for (let side = 6 * n; side < 6 * n + 6; side++) top += share[side] * age[from[side]]
        const next = top / bottom[n]
        moved = Math.max(moved, Math.abs(next - age[c]))
        most = Math.max(most, next)
        age[c] = next
      }
      // What leaves a space carries its volume in age (age times flow out is the volume of the air):
      // kept to, which is what sweeping alone is slowest to find.
      const leaving = new Float64Array(zones)
      for (const { o, faces, zone } of openings) if (o.kind === 'return') for (const face of faces) leaving[zone] += -face.s * vel[face.a][face.f] * h * h * age[face.cell]
      for (const c of cells) {
        const zone = zoneOf[c]
        if (leaving[zone] > 0) age[c] *= clamp(volume[zone] / leaving[zone], 0.5, 2)
      }
      if (moved <= 1e-3 * most) break
    }
  }

  const field = (): FlowField => {
    const n = nx * ny * nz
    const solid = new Uint8Array(n)
    const velocity = new Float32Array(3 * n)
    const temperature = new Float32Array(n)
    const zone = new Int16Array(n).fill(-1)
    const stepped = pressureDt > 0
    const supplied = fresh.some(Boolean)
    const settledEnough = settled || time >= AGE_AFTER_S
    if (supplied && settledEnough && time - ageAt >= AGE_EVERY_S) solveAge()
    const aged = ageAt > -Infinity
    const p = stepped ? new Float32Array(n) : undefined
    const level = stepped ? zoneMeans(pressure) : undefined
    const k2 = turbulent && stepped ? new Float32Array(n) : undefined
    const since = aged ? new Float32Array(n).fill(NaN) : undefined
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const c = at(i + 1, j + 1, k + 1)
          const out = i + nx * (j + ny * k)
          temperature[out] = fluid[c] ? T[c] : setup.initialTemperatureC
          if (!fluid[c]) {
            solid[out] = 1
            continue
          }
          zone[out] = zoneOf[c]
          for (let a = 0; a < 3; a++) velocity[3 * out + a] = (vel[a][c] + vel[a][c + stride[a]]) / 2
          // The solve is for p' = p dt / (rho h).
          if (p) p[out] = ((pressure[c] - level![zoneOf[c]]) * AIR.rho * h) / pressureDt
          if (k2) k2[out] = tke[c]
          if (since && fresh[zoneOf[c]]) since[out] = age[c]
        }
    const notYet = 'The flow has not run yet'
    const info: NonNullable<FlowField['info']> = {
      velocity: { status: 'solved' },
      temperature: { status: 'solved' },
      pressure: p ? { status: 'solved', reason: "Relative to the mean of the space; not validated" } : { status: 'unavailable', reason: notYet },
      turbulence: k2 ? { status: 'solved', reason: 'Modelled (k-epsilon)' } : { status: 'unavailable', reason: turbulent ? notYet : 'No turbulence model is in use' },
      age: since
        ? { status: 'solved', reason: 'Time since a supply or unit blew it, on the flow as it is now; not the age of fresh air' }
        : { status: 'unavailable', reason: supplied ? 'Worked out once the flow has settled' : 'No supply or unit blows air, so there is no time since one' },
      humidity: { status: 'unavailable', reason: 'There is no moisture model' },
    }
    return { nx, ny, nz, cellMm: hmm, originMm: { ...originMm }, solid, velocity, temperature, timeS: time, zone, info, ...(p ? { pressure: p } : {}), ...(k2 ? { turbulence: k2 } : {}), ...(since ? { age: since } : {}) }
  }

  const diagnostics = (): FlowDiagnostics => {
    let maxDivergence = 0
    for (const c of cells) maxDivergence = Math.max(maxDivergence, Math.abs(divergence(c)))
    let inflowM3s = 0
    let outflowM3s = 0
    const open = new Set<string>()
    for (const { o, faces } of openings)
      for (const face of faces) {
        open.add(`${face.a}:${face.f}`)
        const into = face.s * vel[face.a][face.f] * h * h
        if (o.kind === 'supply') inflowM3s += into
        else outflowM3s -= into
      }
    let wallLeakM3s = 0
    for (let a = 0; a < 3; a++) for (let f = 0; f < N; f++) if (type[a][f] === 2 && !open.has(`${a}:${f}`)) wallLeakM3s += Math.abs(vel[a][f]) * h * h
    const blowing = Object.fromEntries(openings.flatMap(({ o }, n) => (o.kind === 'supply' && o.sensibleW !== undefined ? [[o.id, supplyC[n]] as const] : [])))
    return { maxDivergence, inflowM3s, outflowM3s, wallLeakM3s, carriedW: total(carried()), surfaceW: total(fromSurfaces()), pressureIterations, supplyC: blowing }
  }

  const assumptions = [
    'Preview for seeing how air is likely to move; not an engineering calculation, and no room of yours has been measured against it',
    `Cubic cells of ${hmm} mm (${cells.length} of air): walls, openings and devices are rounded to them, and detail smaller than a cell is lost`,
    ...(axes.some((o) => o.a !== 2 && Math.min(Math.abs(o.n[0]), Math.abs(o.n[1])) > 0.1 * Math.hypot(o.n[0], o.n[1])) ? ['A wall off the grid is cut into steps: the jet of a vent on it is approximate, in speed and direction'] : []),
    'A supply blows through whole cells: it has the flow and the momentum of the real opening but not its shape, so close to a narrow slot the jet is wider and slower; louvres and swirl are not modelled',
    'Turbulence is the k-epsilon model with partial slip at the walls; supplies blow in with 10% turbulence',
    hc > 0 ? `Walls, floor and ceiling stay at ${setup.initialTemperatureC} C and pass ${hc} W/m²K to the air, alike all over (an outside wall or a window is not told apart)` : 'Walls, floor and ceiling pass no heat',
    ...(walls.some((w) => w.uWm2K !== hc || w.outsideC !== setup.initialTemperatureC) ? ['Where a wall has its own U-value, it passes heat by it to the temperature given behind it; windows in it are not told apart, and walls store no heat'] : []),
    home
      ? `One storey: ${zones} ${zones === 1 ? 'space' : 'separate spaces'} of air. Open doorways pass air, shut doors are wall; windows and outside doors are shut and nothing leaks`
      : 'Doors and windows are shut and nothing leaks',
    'No sun, radiation, moisture, people or furniture unless given as heat',
    ...(supplies.some((x) => x.o.sensibleW !== undefined) ? [`A rated unit blows what it draws in, warmed or cooled by its sensible output, but not below ${COIL_MIN_C} C nor above ${COIL_MAX_C} C; no thermostat: it runs all the time`] : []),
    ...shut,
    ...(left.length ? [`Left out, with no place in the air: ${left.join(', ')}`] : []),
    'Air properties are constant; buoyancy is Boussinesq',
    'The time shown is not a true history: the room temperature is brought to its balance faster than the air would take',
    ...(totalQ === 0 && zoneHeatW.some((w) => w !== 0) && total(zoneWK) === 0 ? ['No air is supplied or returned, so heat stays in the room and its temperature keeps changing'] : []),
  ]

  return { step, field, assumptions, diagnostics, added }
}

// ---------------------------------------------------------------- reading a field

/**
 * `sampleField` for a loop that runs every frame: nothing is allocated. Leaves the velocity and the
 * temperature at the point in `out` (x, y, z, °C) and says whether the point is in the air; `out` is
 * zeros where it is not.
 */
export function sampleFieldInto(field: FlowField, x: number, y: number, z: number, out: Float64Array): boolean {
  const { nx, ny, nz, cellMm, originMm, solid } = field
  out[0] = out[1] = out[2] = out[3] = 0
  const gx = (x - originMm.x) / cellMm
  const gy = (y - originMm.y) / cellMm
  const gz = (z - originMm.z) / cellMm
  if (!(gx >= 0 && gx <= nx && gy >= 0 && gy <= ny && gz >= 0 && gz <= nz)) return false
  if (solid[Math.min(nx - 1, gx | 0) + nx * (Math.min(ny - 1, gy | 0) + ny * Math.min(nz - 1, gz | 0))]) return false
  // Between the cell centres round the point, held at the outermost ones.
  const bx = Math.max(0, Math.min(nx - 1, gx - 0.5))
  const by = Math.max(0, Math.min(ny - 1, gy - 0.5))
  const bz = Math.max(0, Math.min(nz - 1, gz - 0.5))
  const i0 = Math.max(0, Math.min(nx - 2, bx | 0))
  const j0 = Math.max(0, Math.min(ny - 2, by | 0))
  const k0 = Math.max(0, Math.min(nz - 2, bz | 0))
  const fx = bx - i0
  const fy = by - j0
  const fz = bz - k0
  let total = 0
  for (let corner = 0; corner < 8; corner++) {
    const i = Math.min(nx - 1, i0 + (corner & 1))
    const j = Math.min(ny - 1, j0 + ((corner >> 1) & 1))
    const k = Math.min(nz - 1, k0 + ((corner >> 2) & 1))
    const c = i + nx * (j + ny * k)
    const weight = (corner & 1 ? fx : 1 - fx) * (corner & 2 ? fy : 1 - fy) * (corner & 4 ? fz : 1 - fz)
    if (solid[c] || weight <= 0) continue
    total += weight
    out[0] += weight * field.velocity[3 * c]
    out[1] += weight * field.velocity[3 * c + 1]
    out[2] += weight * field.velocity[3 * c + 2]
    out[3] += weight * field.temperature[c]
  }
  if (total > 0) for (let n = 0; n < 4; n++) out[n] /= total
  return true
}

/** The velocity and temperature at a point, between the centres of the cells of air round it. `inside` is false in a solid or outside the grid. */
export function sampleField(field: FlowField, pMm: P3): { velocity: P3; temperatureC: number; inside: boolean } {
  const out = new Float64Array(4)
  const inside = sampleFieldInto(field, pMm.x, pMm.y, pMm.z, out)
  return { velocity: { x: out[0], y: out[1], z: out[2] }, temperatureC: out[3], inside }
}

// ---------------------------------------------------------------- the room of a drawing

type Parametric = NodeOf<'parametric'>

const DEFAULT_SUPPLY_CFM = 100
const DEFAULT_UNIT_CFM = 300
const DEFAULT_COOL_C = 13
const DEFAULT_ROOM_C = 24
const DEFAULT_FAN_MS = 1.5
const DEFAULT_SURFACE_WM2K = 3
/** Of a unit's rated cooling, the part taken from the air's temperature; the rest dries it (assumed). */
const SENSIBLE_SHARE = 0.75
/** About the most cells of air of a room and of a storey. */
const ROOM_CELLS = 25_000
const HOME_CELLS = 40_000
const AC_KINDS = new Set(['arch.aircon', 'tech.windowac', 'tech.portableac'])
/** Width, depth, height (mm) when the drawing and the registry say none. */
const SIZES: Record<string, [number, number, number]> = {
  'arch.aircon': [800, 220, 290],
  'tech.windowac': [600, 500, 400],
  'tech.portableac': [450, 400, 750],
  'tech.supplyvent': [350, 250, 20],
  'tech.returnvent': [500, 350, 20],
  'tech.ceilingfan': [1300, 1300, 300],
  'tech.heater': [500, 250, 500],
  'tech.server': [450, 700, 88],
  'arch.radiator': [1000, 100, 600],
  'arch.towelradiator': [500, 120, 1200],
  'elec.radiator': [1000, 120, 500],
}
/** Heaters that are taken to give heat when the drawing states no watts. */
const DEFAULT_WATTS: Record<string, number> = { 'tech.heater': 1500, 'arch.radiator': 1000, 'arch.towelradiator': 500, 'elec.radiator': 1000 }

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
const clamp = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v))

/** The nearest wall of the room within half a metre of a point: the point on it, and its normal into the room. */
function wallBeside(ring: Vec2[], p: Vec2, inRoom: (p: Vec2) => boolean): { x: number; y: number; nx: number; ny: number } | null {
  let best: { x: number; y: number; nx: number; ny: number } | null = null
  let nearest = 500
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i], ring[(i + 1) % ring.length]]
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (length < 300) continue
    const [ax, ay] = [(b.x - a.x) / length, (b.y - a.y) / length]
    const along = clamp((p.x - a.x) * ax + (p.y - a.y) * ay, 0, length)
    const x = a.x + ax * along
    const y = a.y + ay * along
    const away = Math.hypot(p.x - x, p.y - y)
    if (away >= nearest) continue
    let [nx, ny] = [-ay, ax]
    if (!inRoom({ x: x + nx * 20, y: y + ny * 20 })) [nx, ny] = [-nx, -ny]
    best = { x, y, nx, ny }
    nearest = away
  }
  return best
}

/** A space of a plan: the floor `roomAt` finds, under the name of the room in it. */
interface Space {
  id: string
  name: string
  region: Region
}

/** The space a point is in; of spaces inside one another, the smallest. */
const spaceAt = (spaces: Space[], p: Vec2): Space | undefined =>
  spaces.filter((s) => pointInPolygon(p, s.region.outline) && !s.region.holes.some((hole) => pointInPolygon(p, hole))).sort((a, b) => a.region.area - b.region.area)[0]

/** Every enclosed space of a plan, those open to the sky and the hollows between walls left out. */
function spacesOf(doc: Document, planId: string): Space[] {
  const nodes = leavesOf(doc, planId)
  const regions = roomRegions(doc, planId)
  const named = new Map<Region, NodeOf<'room'>>()
  const outdoor = new Set<Region>()
  for (const node of nodes) {
    if (node.type !== 'room') continue
    const region = roomAt(doc, planId, node)
    if (!region) continue
    if (node.open) outdoor.add(region)
    else if (!named.has(region)) named.set(region, node)
  }
  let unnamed = 0
  return regions.flatMap((region, i) => {
    if (outdoor.has(region)) return []
    const room = named.get(region)
    const around = region.outline.reduce((sum, a, n) => sum + Math.hypot(region.outline[(n + 1) % region.outline.length].x - a.x, region.outline[(n + 1) % region.outline.length].y - a.y), 0)
    // A slot narrower than 150 mm, or under half a square metre, is the hollow of a wall, not a room.
    if (!room && (region.area < 0.5e6 || (2 * region.area) / around < 150)) return []
    if (!room) unnamed++
    return [{ id: room?.id ?? `space-${i + 1}`, name: room ? (room.name ?? room.id) : `Unnamed space ${unnamed}`, region }]
  })
}

/** The doors and wall openings between the spaces of a plan, and how many lead outside them. */
function doorwaysOf(doc: Document, planId: string, spaces: Space[], registry: Registry): { doorways: NonNullable<FlowSetup['doorways']>; outside: number } {
  const leaves = leavesOf(doc, planId)
  /** The walls each opening is cut into: its own, and those laid against it. */
  const cut = new Map<string, NodeOf<'wall'>[]>()
  for (const wall of leaves) {
    if (wall.type !== 'wall' || isRailing(wall)) continue
    for (const { node } of wallOpenings(doc, wall, registry)) cut.set(node.id, [...(cut.get(node.id) ?? []), wall])
  }
  const doorways: NonNullable<FlowSetup['doorways']> = []
  let outside = 0
  for (const node of leaves) {
    if (node.type !== 'parametric' || (node.kind !== 'arch.door' && node.kind !== 'arch.wallopening')) continue
    const span = openingSpan(node, registry)
    const walls = cut.get(node.id)
    const kind = registry.parametric.get(node.kind)
    if (!span || !walls || !kind) continue
    const [p, q] = span
    const width = Math.hypot(q.x - p.x, q.y - p.y)
    if (width < 1) continue
    const props: Record<string, unknown> = registry.resolveProps(kind, node.props)
    const n = { x: -(q.y - p.y) / width, y: (q.x - p.x) / width }
    const c = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }
    // Across all the walls it goes through, from one outer face to the other.
    const faces = walls.flatMap((wall) => {
      const course = courseOf(wall)
      const { along } = course.project(c)
      const { left, right } = wallSides(wall)
      return [-left, right].map((across) => {
        const face = course.offset(along, across)
        return (face.x - c.x) * n.x + (face.y - c.y) * n.y
      })
    })
    const [low, high] = [Math.min(...faces), Math.max(...faces)]
    const off = (low + high) / 2
    const a = { x: p.x + n.x * off, y: p.y + n.y * off }
    const b = { x: q.x + n.x * off, y: q.y + n.y * off }
    const wallMm = high - low
    const [one, two] = [1, -1].map((side) => spaceAt(spaces, { x: c.x + n.x * (off + side * (wallMm / 2 + 60)), y: c.y + n.y * (off + side * (wallMm / 2 + 60)) }))
    if (!one || !two) {
      if (one || two) outside++
      continue
    }
    const bare = node.kind === 'arch.wallopening' || props.type === 'Opening only'
    const name = node.name ?? (one === two ? `${one.name}: ${bare ? 'opening' : 'door'}` : `${one.name} / ${two.name} ${bare ? 'opening' : 'door'}`)
    doorways.push({ id: node.id, name, a, b, sillMm: Math.max(0, Number(props.sillHeight) || 0), heightMm: positive(props.height) ?? 2040, wallMm, open: bare })
  }
  return { doorways: doorways.sort((a, b) => (a.id < b.id ? -1 : 1)), outside }
}

/** The stretches of the spaces' walls with no other space behind them, on the face towards the room. */
function outerWalls(spaces: Space[], all: Space[]): { a: Vec2; b: Vec2 }[] {
  const out: { a: Vec2; b: Vec2 }[] = []
  for (const { region } of spaces) {
    const ring = region.outline
    for (let i = 0; i < ring.length; i++) {
      const [a, b] = [ring[i], ring[(i + 1) % ring.length]]
      const length = Math.hypot(b.x - a.x, b.y - a.y)
      if (length < 1) continue
      const [ux, uy] = [(b.x - a.x) / length, (b.y - a.y) / length]
      let [nx, ny] = [-uy, ux]
      // Away from the room.
      if (pointInPolygon({ x: (a.x + b.x) / 2 + nx * 5, y: (a.y + b.y) / 2 + ny * 5 }, ring)) [nx, ny] = [-nx, -ny]
      const pieces = Math.min(200, Math.max(1, Math.ceil(length / 200)))
      let from: number | null = null
      for (let n = 0; n <= pieces; n++) {
        let outer = false
        if (n < pieces) {
          const s = ((n + 0.5) * length) / pieces
          outer = true
          // Also a little to each side: straight on, the way may run along a partition that meets the wall.
          for (const at of [s, Math.max(0, s - 250), Math.min(length, s + 250)])
            for (let d = 20; d <= 800 && outer; d += 40) if (spaceAt(all, { x: a.x + ux * at + nx * d, y: a.y + uy * at + ny * d })) outer = false
        }
        if (outer) from ??= n
        else if (from !== null) {
          const [s, t] = [(from * length) / pieces, (n * length) / pieces]
          out.push({ a: { x: a.x + ux * s, y: a.y + uy * s }, b: { x: a.x + ux * t, y: a.y + uy * t } })
          from = null
        }
      }
    }
  }
  return out
}

/**
 * What the flow is worked out from, of the room at a point of the plan `planId`, or of its whole
 * storey (`'home'`): the setup, the equipment in it, and in `notes` every figure that was assumed.
 * Give the registry so that sizes are read as the objects are drawn, and doors are found. Everything
 * is on; a unit cools. The setup's `surfaces` are the outer walls, holding no more than the figures
 * assumed for every surface, for a scenario to give them their own.
 */
export const readFlowModel: ReadFlowModel = (doc, planId, target, registry) => {
  const home = target === 'home'
  const spaces = spacesOf(doc, planId)
  let taken: Space[]
  if (target === 'home') {
    taken = spaces
    if (!taken.length) return { ok: false, error: 'No closed room on this plan' }
  } else {
    const region = roomAt(doc, planId, target)
    if (!region) return { ok: false, error: 'No closed room at this point' }
    taken = [spaces.find((s) => s.region === region) ?? { id: 'space', name: 'Room', region }]
  }
  const notes: string[] = []
  const plan = doc.nodes[planId]
  const H = Math.round(clamp(plan?.type === 'level' ? levelCeiling(plan) : storeyHeight(doc, planId), 1800, 12000))
  notes.push(`Ceiling height ${H} mm, from the ${plan?.type === 'level' ? 'level' : 'walls of the plan'}${home ? ', the same in every room' : ''}`)

  const openings: FlowOpening[] = []
  const fans: FlowFan[] = []
  const heat: FlowHeat[] = []
  const devices: FlowDevice[] = []
  const nodes = leavesOf(doc, planId)
    .filter((n): n is Parametric => n.type === 'parametric')
    .sort((a, b) => (a.id < b.id ? -1 : 1))
  const propsOf = (node: Parametric): Record<string, unknown> => {
    const kind = registry?.parametric.get(node.kind)
    return kind ? registry!.resolveProps(kind, node.props) : node.props
  }
  // A central unit's air comes through the vents: its airflow is shared by those that state none.
  const airhandler = nodes.filter((n) => n.kind === 'tech.airhandler').reduce((sum, n) => sum + (positive(propsOf(n).airflowCfm) ?? 0), 0)
  const supplyVents = nodes.filter((n) => n.kind === 'tech.supplyvent').map((n) => positive(propsOf(n).airflowCfm))
  const silent = supplyVents.filter((v) => v === null).length
  const spare = airhandler - supplyVents.reduce<number>((sum, v) => sum + (v ?? 0), 0)
  const shareCfm = silent && spare > 0 ? Math.round(spare / silent) : null

  for (const node of nodes) {
    const kind = registry?.parametric.get(node.kind)
    const props = propsOf(node)
    const fallback = SIZES[node.kind] ?? [400, 400, 400]
    const w = positive(props.w) ?? positive(props.width) ?? positive(props.length) ?? fallback[0]
    const d = positive(props.d) ?? positive(props.depth) ?? fallback[1]
    const tall = positive(props.height) ?? fallback[2]
    const unit = AC_KINDS.has(node.kind)
    const stated = positive(props.watts)
    const vent = node.kind === 'tech.supplyvent' || node.kind === 'tech.returnvent'
    const isFan = node.kind === 'tech.ceilingfan'
    const central = node.kind === 'tech.airhandler'
    const server = node.kind === 'tech.server'
    const cfm = positive(props.airflowCfm)
    const btuh = positive(props.capacityBtuh)
    /** A heater with a fan in it, which blows. */
    const forced = node.kind === 'tech.heater' && cfm !== null
    const watts = unit || central ? null : (stated ?? DEFAULT_WATTS[node.kind] ?? null)
    if (!unit && !vent && !isFan && !central && !server && watts === null) continue

    // Where its middle is on the plan: the built-ins are drawn from a corner, the HomeOS symbols from
    // their middle, and those on a wall from the middle of their back.
    const builtIn = node.kind.startsWith('arch.') || node.kind === 'elec.radiator'
    const onWall = kind?.mount?.on === 'wall' || node.kind === 'tech.windowac' || node.kind === 'arch.aircon'
    const local = (x: number, y: number) => applyTransform({ x: builtIn ? w / 2 + x : x, y }, node)
    const depth = node.kind === 'elec.radiator' ? 120 : d
    const centre = local(0, builtIn || onWall ? depth / 2 : 0)
    const space = spaceAt(taken, centre)
    const name = node.name ?? kind?.label ?? node.kind
    const device = (role: FlowDevice['role'], over: Partial<FlowDevice>, basis: FlowDevice['basis']) =>
      devices.push({ id: node.id, name, kind: node.kind, role, on: true, ...(typeof props.haEntity === 'string' && props.haEntity ? { haEntity: props.haEntity } : {}), ...(space && space.id !== 'space' ? { roomId: space.id } : {}), ...over, basis: { on: 'assumed', ...basis } })
    if (central) {
      // Wherever it stands, it is the home's: it puts no air or heat into the room it is in.
      device('central', { mode: 'cooling', ...(cfm ? { airflowCfm: cfm } : {}), ...(btuh ? { capacityBtuh: btuh } : {}), ...(stated ? { watts: stated } : {}) }, { mode: 'assumed', ...(cfm ? { airflowCfm: 'drawing' } : {}), ...(btuh ? { capacityBtuh: 'drawing' } : {}), ...(stated ? { watts: 'drawing' } : {}) })
      notes.push(`${name}: its air comes through the drawn vents; it adds no heat to the room it stands in`)
      continue
    }
    if (!space) continue
    const origin = applyTransform({ x: 0, y: 0 }, node)
    const front = applyTransform({ x: 0, y: 1 }, node)
    const out = { x: front.x - origin.x, y: front.y - origin.y }
    const side = applyTransform({ x: 1, y: 0 }, node)
    /** True when its width runs down the plan rather than across it. */
    const turned = Math.abs(side.y - origin.y) > Math.abs(side.x - origin.x)

    if (vent) {
      const supply = node.kind === 'tech.supplyvent'
      const z = clamp(node.z ?? H, 0, H)
      const rate = cfm ?? (supply ? shareCfm : null) ?? DEFAULT_SUPPLY_CFM
      const flow = clamp(rate * M3S_PER_CFM, 0, 5)
      const opening: FlowOpening = { id: node.id, name, kind: supply ? 'supply' : 'return', centreMm: { x: centre.x, y: centre.y, z }, widthMm: clamp(turned ? d : w, 50, 10000), heightMm: clamp(turned ? w : d, 50, 10000), normal: { x: 0, y: 0, z: -1 }, flowM3s: supply ? flow : 0, temperatureC: supply ? DEFAULT_COOL_C : DEFAULT_ROOM_C, deviceId: node.id }
      // Its height says what it is on: the floor, the ceiling, or else a wall close beside it.
      const atFloor = z <= 150
      const inRoom = (p: Vec2) => pointInPolygon(p, space.region.outline) && !space.region.holes.some((hole) => pointInPolygon(p, hole))
      const wall = !atFloor && z < H - 150 ? wallBeside(space.region.outline, centre, inRoom) : null
      let where: string
      if (wall) {
        opening.centreMm = { x: wall.x, y: wall.y, z: clamp(z, d / 2, H - d / 2) }
        opening.widthMm = clamp(w, 50, 10000)
        opening.heightMm = clamp(d, 50, 10000)
        opening.normal = { x: wall.nx, y: wall.ny, z: 0 }
        where = `on the wall beside it, ${supply ? 'blowing level into the room' : 'facing into the room'}`
      } else if (atFloor || (z < H - 150 && z < H / 2)) {
        opening.normal = { x: 0, y: 0, z: 1 }
        where = `${atFloor ? 'in the floor' : `${Math.round(z)} mm up, away from the walls`}, ${supply ? 'blowing straight up' : 'facing up'}`
      } else where = `${z < H - 150 ? `${Math.round(z)} mm up, away from the walls` : 'in the ceiling'}, ${supply ? 'blowing straight down' : 'facing down'}`
      openings.push(opening)
      device(supply ? 'supply' : 'return', supply ? { airflowCfm: rate, mode: 'cooling' } : cfm ? { airflowCfm: cfm } : {}, supply ? { airflowCfm: cfm ? 'drawing' : shareCfm ? 'derived' : 'assumed', mode: 'assumed' } : cfm ? { airflowCfm: 'drawing' } : {})
      if (supply) notes.push(`${name}: ${rate} CFM${cfm ? '' : shareCfm ? " (the central unit's, shared equally)" : ' (assumed)'} at ${DEFAULT_COOL_C} C (assumed), ${where}`)
      else notes.push(`${name}: returns its share of the supplied air, ${where}`)
    } else if (unit) {
      const bottom = clamp(node.z ?? (node.kind === 'arch.aircon' ? 2000 : node.kind === 'tech.windowac' ? 1200 - tall / 2 : 0), 0, Math.max(0, H - tall))
      const rate = cfm ?? DEFAULT_UNIT_CFM
      const flow = clamp(rate * M3S_PER_CFM, 0, 5)
      const mouth = local(0, onWall ? d : d / 2)
      const normal = { x: out.x * Math.cos(Math.PI / 6), y: out.y * Math.cos(Math.PI / 6), z: -Math.sin(Math.PI / 6) }
      // A free-standing unit blows out and up from its front.
      if (!onWall) normal.z = -normal.z
      const sensible = btuh ? -Math.round(btuh * W_PER_BTUH * SENSIBLE_SHARE) : null
      openings.push({ id: node.id, name, kind: 'supply', centreMm: { x: mouth.x, y: mouth.y, z: bottom + tall * (onWall ? 0.12 : 0.75) }, widthMm: clamp(w * 0.85, 100, 3000), heightMm: clamp(tall * 0.2, 60, 600), normal, flowM3s: flow, temperatureC: DEFAULT_COOL_C, deviceId: node.id, returnId: `${node.id}:return`, ...(sensible ? { sensibleW: sensible } : {}) })
      openings.push({ id: `${node.id}:return`, name: `${name} intake`, kind: 'return', centreMm: { x: centre.x, y: centre.y, z: bottom + tall }, widthMm: clamp(turned ? d : w, 100, 3000), heightMm: clamp(turned ? w : d, 100, 3000), normal: { x: 0, y: 0, z: 1 }, flowM3s: 0, temperatureC: DEFAULT_ROOM_C, deviceId: node.id })
      device('ac', { mode: 'cooling', airflowCfm: rate, tiltDeg: onWall ? 30 : -30, ...(btuh ? { capacityBtuh: btuh } : {}), ...(stated ? { watts: stated } : {}) }, { mode: 'assumed', airflowCfm: cfm ? 'drawing' : 'assumed', ...(btuh ? { capacityBtuh: 'drawing' } : {}), ...(stated ? { watts: 'drawing' } : {}) })
      notes.push(`${name}: cooling, ${rate} CFM${cfm ? '' : ' (assumed)'} ${sensible ? `taking ${-sensible} W of sensible heat (${SENSIBLE_SHARE * 100}% of its ${btuh} BTU/h, assumed)` : `at ${DEFAULT_COOL_C} C (assumed)`}, ${onWall ? '30 degrees below' : '30 degrees above'} level, drawing in at its top`)
    } else if (isFan) {
      const radius = clamp((positive(props.w) ?? 1300) / 2, 100, 2000)
      const speed = cfm ? clamp((cfm * M3S_PER_CFM) / (Math.PI * (radius / 1000) ** 2), 0, 8) : DEFAULT_FAN_MS
      const z = clamp(node.z !== undefined ? node.z + 150 : H - 150, 100, H - 100)
      fans.push({ id: node.id, name, centreMm: { x: centre.x, y: centre.y, z }, radiusMm: radius, direction: { x: 0, y: 0, z: -1 }, speedMs: speed, deviceId: node.id })
      device('fan', { direction: 'down', ...(cfm ? { airflowCfm: cfm } : {}), ...(stated ? { watts: stated } : {}) }, { direction: 'assumed', ...(cfm ? { airflowCfm: 'drawing' } : {}), ...(stated ? { watts: 'drawing' } : {}) })
      notes.push(`${name}: blows down at ${speed.toFixed(1)} m/s${cfm ? `, from ${cfm} CFM` : ' (assumed)'}`)
    } else if (forced) {
      const bottom = clamp(node.z ?? 0, 0, Math.max(0, H - tall))
      const power = btuh ? Math.round(btuh * W_PER_BTUH) : (stated ?? DEFAULT_WATTS[node.kind])
      const mouth = local(0, onWall ? d : d / 2)
      openings.push({ id: node.id, name, kind: 'supply', centreMm: { x: mouth.x, y: mouth.y, z: bottom + tall * 0.3 }, widthMm: clamp(w * 0.8, 100, 3000), heightMm: clamp(tall * 0.3, 60, 600), normal: { x: out.x, y: out.y, z: 0 }, flowM3s: clamp(cfm * M3S_PER_CFM, 0, 5), temperatureC: DEFAULT_ROOM_C, sensibleW: clamp(power, 0, 1e5), returnId: `${node.id}:return`, deviceId: node.id })
      openings.push({ id: `${node.id}:return`, name: `${name} intake`, kind: 'return', centreMm: { x: centre.x, y: centre.y, z: bottom + tall }, widthMm: clamp(turned ? d : w, 100, 3000), heightMm: clamp(turned ? w : d, 100, 3000), normal: { x: 0, y: 0, z: 1 }, flowM3s: 0, temperatureC: DEFAULT_ROOM_C, deviceId: node.id })
      device('heater', { mode: 'heating', airflowCfm: cfm, ...(btuh ? { capacityBtuh: btuh } : {}), watts: stated ?? DEFAULT_WATTS[node.kind] }, { mode: 'configured', airflowCfm: 'drawing', ...(btuh ? { capacityBtuh: 'drawing' } : {}), watts: stated ? 'drawing' : 'assumed' })
      notes.push(`${name}: blows ${cfm} CFM from its front with ${power} W of heat${btuh || stated ? '' : ' (assumed)'}, drawing in at its top`)
    } else {
      const bottom = clamp(node.z ?? kind?.mount?.height ?? (node.kind === 'arch.radiator' ? 100 : 0), 0, Math.max(0, H - 100))
      heat.push({ id: node.id, name, centreMm: { x: centre.x, y: centre.y, z: bottom + tall / 2 }, sizeMm: { x: clamp(turned ? depth : w, 0, 10000), y: clamp(turned ? w : depth, 0, 10000), z: clamp(tall, 0, H) }, watts: clamp(watts ?? 0, 0, 20000), deviceId: node.id })
      device(node.kind in DEFAULT_WATTS ? 'heater' : 'heat', watts === null ? {} : { watts }, watts === null ? {} : { watts: stated ? 'drawing' : 'assumed' })
      notes.push(watts === null ? `${name}: states no watts, so gives no heat` : `${name}: ${watts} W of heat${stated ? '' : ' (assumed)'}`)
    }
  }

  // In one room a supply with no return is given one; in a storey the solver does it for each space
  // the air cannot leave, which depends on the doors.
  if (!home && openings.some((o) => o.kind === 'supply') && !openings.some((o) => o.kind === 'return')) {
    // Low on the wall furthest from the supply, so that the air has a way out.
    const supply = openings.find((o) => o.kind === 'supply')!.centreMm
    const ring = taken[0].region.outline
    const inRoom = (p: Vec2) => spaceAt(taken, p) !== undefined
    let best: { x: number; y: number; nx: number; ny: number; length: number; far: number } | null = null
    for (let i = 0; i < ring.length; i++) {
      const [a, b] = [ring[i], ring[(i + 1) % ring.length]]
      const length = Math.hypot(b.x - a.x, b.y - a.y)
      if (length < 300) continue
      const x = (a.x + b.x) / 2
      const y = (a.y + b.y) / 2
      let [ux, uy] = [-(b.y - a.y) / length, (b.x - a.x) / length]
      if (!inRoom({ x: x + ux * 20, y: y + uy * 20 })) [ux, uy] = [-ux, -uy]
      const far = Math.hypot(x - supply.x, y - supply.y)
      if (!best || far > best.far) best = { x, y, nx: ux, ny: uy, length, far }
    }
    if (best) {
      openings.push({ id: 'assumed-return', name: 'Assumed return', kind: 'return', centreMm: { x: best.x, y: best.y, z: 300 }, widthMm: Math.min(600, best.length), heightMm: 400, normal: { x: best.nx, y: best.ny, z: 0 }, flowM3s: 0, temperatureC: DEFAULT_ROOM_C })
      notes.push('No return vent is drawn: one of 600 x 400 mm is assumed low on the wall furthest from the supply')
    }
  }
  if (!openings.some((o) => o.kind === 'supply') && !fans.length && !heat.some((x) => x.watts)) notes.push(`Nothing ${home ? 'on this plan' : 'in this room'} moves or heats the air: add a supply vent, an air conditioner, a fan or a heater`)

  const ring = (points: Vec2[]) => points.map((p) => ({ x: p.x, y: p.y }))
  const xs = taken.flatMap((s) => s.region.outline.map((p) => p.x))
  const ys = taken.flatMap((s) => s.region.outline.map((p) => p.y))
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const setup: FlowSetup = {
    outline: home ? [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] : ring(taken[0].region.outline),
    holes: home ? [] : taken[0].region.holes.map(ring),
    heightMm: H,
    cellMm: 125,
    openings: openings.slice(0, home ? 128 : 32),
    fans: fans.slice(0, home ? 32 : 16),
    heat: heat.slice(0, home ? 128 : 64),
    initialTemperatureC: DEFAULT_ROOM_C,
    surfaceWm2K: DEFAULT_SURFACE_WM2K,
    surfaces: outerWalls(taken, spaces).slice(0, 4000).map((s) => ({ ...s, uWm2K: DEFAULT_SURFACE_WM2K, outsideC: DEFAULT_ROOM_C })),
  }
  if (home) {
    setup.rooms = taken.map((s) => ({ id: s.id, name: s.name, outline: ring(s.region.outline), holes: s.region.holes.map(ring) }))
    if (registry) {
      const { doorways, outside } = doorwaysOf(doc, planId, spaces, registry)
      setup.doorways = doorways
      const shut = doorways.filter((d) => !d.open).length
      if (shut) notes.push(`${shut} inside ${shut === 1 ? 'door is' : 'doors are'} taken as shut: open them to let air between the rooms`)
      if (outside) notes.push(`${outside} outside ${outside === 1 ? 'door is' : 'doors are'} shut: no wind or outdoor air is worked out`)
    } else notes.push('Doors are not read without the object registry: every room is shut off')
  }
  // Coarser for a larger room or storey, so that it still runs quickly.
  const volume = home ? taken.reduce((sum, s) => sum + s.region.area, 0) * H : (x1 - x0) * (y1 - y0) * H
  const most = home ? HOME_CELLS : ROOM_CELLS
  while (setup.cellMm < 1000 && (volume / setup.cellMm ** 3 > most || ((x1 - x0) * (y1 - y0) * H) / setup.cellMm ** 3 > 0.9 * FLOW_MAX_CELLS)) setup.cellMm += 25
  notes.push(`Walls, floor and ceiling stay at ${DEFAULT_ROOM_C} C and pass ${DEFAULT_SURFACE_WM2K} W/m²K to the air (assumed)`)
  notes.push(`Cells of ${setup.cellMm} mm; room air starts at ${DEFAULT_ROOM_C} C`)
  const errors = validateFlowSetup(setup)
  return errors.length ? { ok: false, error: errors.join('; ') } : { ok: true, model: { setup, devices, notes } }
}

/**
 * The setup of the room at `point` on the plan `planId`, from what is drawn in it (`readFlowModel`),
 * without the outer walls apart: every surface then stays at the air's first temperature.
 */
export function flowSetupFromDocument(doc: Document, planId: string, point: Vec2, registry?: Registry): { ok: true; setup: FlowSetup; notes: string[] } | { ok: false; error: string } {
  const read = readFlowModel(doc, planId, point, registry)
  if (!read.ok) return read
  const { surfaces: _, ...setup } = read.model.setup
  return { ok: true, setup, notes: read.model.notes }
}

// ---------------------------------------------------------------- an OpenFOAM result

/**
 * The fields of a solved case of `buildOpenFoamCase(input)` (its last written `U` and `T` files) on
 * a uniform grid. Coordinates are the room's, as in cfd.ts: from its left and top faces and the
 * floor (add the room's `originMm` to place it on the plan). Throws for a file that does not fit.
 */
export function flowFieldFromOpenFoam(input: CfdRoomInput, U: string, T: string): FlowField {
  const { mesh } = buildOpenFoamCase(input)
  const velocity = parseFoamField(U, mesh.cells)
  const temperature = parseFoamField(T, mesh.cells)
  if (velocity[0].length !== 3 || temperature[0].length !== 1) throw new Error('U must hold vectors and T scalars')
  const lengths = [input.widthMm, input.depthMm, input.heightMm]
  let cellMm = mesh.cellSizeMm
  const counts = () => lengths.map((v) => Math.max(1, Math.round(v / cellMm)))
  while (counts().reduce((a, b) => a * b) > FLOW_MAX_CELLS) cellMm += 10
  const [nx, ny, nz] = counts()
  const centres = [mesh.x, mesh.y, mesh.z].map((edges) => edges.slice(1).map((v, i) => ((v + edges[i]) / 2) * 1000))
  /** The two cells of the case round a position along one axis, and the share of the second. */
  const between = (axis: number, p: number): [number, number, number] => {
    const c = centres[axis]
    let i = 0
    while (i < c.length - 2 && c[i + 1] <= p) i++
    const j = Math.min(c.length - 1, i + 1)
    return [i, j, j === i ? 0 : clamp((p - c[i]) / (c[j] - c[i]), 0, 1)]
  }
  // The case's y runs up the plan.
  const along = [
    Array.from({ length: nx }, (_, i) => between(0, (i + 0.5) * cellMm)),
    Array.from({ length: ny }, (_, j) => between(1, input.depthMm - (j + 0.5) * cellMm)),
    Array.from({ length: nz }, (_, k) => between(2, (k + 0.5) * cellMm)),
  ]
  const [mx, my] = [centres[0].length, centres[1].length]
  const out: FlowField = { nx, ny, nz, cellMm, originMm: { x: 0, y: 0, z: 0 }, solid: new Uint8Array(nx * ny * nz), velocity: new Float32Array(3 * nx * ny * nz), temperature: new Float32Array(nx * ny * nz), timeS: 0 }
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const n = i + nx * (j + ny * k)
        const axes = [along[0][i], along[1][j], along[2][k]]
        const v = [0, 0, 0]
        let t = 0
        for (let corner = 0; corner < 8; corner++) {
          const high = [corner & 1, (corner >> 1) & 1, (corner >> 2) & 1]
          const [a, b, c] = high.map((h, d) => axes[d][h])
          const weight = high.reduce((w, h, d) => w * (h ? axes[d][2] : 1 - axes[d][2]), 1)
          const source = a + mx * (b + my * c)
          for (let d = 0; d < 3; d++) v[d] += weight * velocity[source][d]
          t += weight * temperature[source][0]
        }
        out.velocity.set([v[0], -v[1], v[2]], 3 * n)
        out.temperature[n] = t - 273.15
      }
  return out
}
