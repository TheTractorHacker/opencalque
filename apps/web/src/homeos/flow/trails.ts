import { isIdle, sampleFieldInto, type FlowField, type FlowOpening, type FlowSetup } from '@opencalque/homeos/airflow'
import { sweepReachMm, turned } from '@opencalque/homeos/fans'
import type { ColourBy } from './colors'
import { clearWay } from './layers/particleCpu'

/*
 * Flow trajectories from what moves the air, and the range of values the colours span. Plan
 * millimetres throughout. Nothing here draws; the particles are `layers/particles.ts`.
 */

type P3 = FlowOpening['centreMm']

export function fluidCells(field: FlowField): number[] {
  const cells: number[] = []
  for (let i = 0; i < field.solid.length; i++) if (!field.solid[i]) cells.push(i)
  return cells
}

/** A point on the face of an opening, a little way into the room. */
export function atOpening(o: FlowOpening, u: number, v: number, intoMm: number): P3 {
  // Over its grille, whichever way its louvres send the air.
  const n = o.louvres?.facing ?? o.normal
  // Across the opening and up it; on a floor or ceiling, along the plan's x and y.
  const flat = Math.hypot(n.x, n.y)
  const across = flat > 0.1 ? { x: -n.y / flat, y: n.x / flat, z: 0 } : { x: 1, y: 0, z: 0 }
  const up = flat > 0.1 ? { x: 0, y: 0, z: 1 } : { x: 0, y: 1, z: 0 }
  const a = (u - 0.5) * o.widthMm
  const b = (v - 0.5) * o.heightMm
  return { x: o.centreMm.x + across.x * a + up.x * b + n.x * intoMm, y: o.centreMm.y + across.y * a + up.y * b + n.y * intoMm, z: o.centreMm.z + across.z * a + up.z * b + n.z * intoMm }
}

/* Flow trajectories: long lines that follow the air from where it is moved. */

export interface Seed {
  at: P3
  /** 1 follows the air on from the point, -1 traces back to where it came from. */
  way: 1 | -1
}

export type Quality = 'low' | 'standard' | 'high'

/** How many trajectories, and how many points each may have, for a quality. */
export const DETAIL = {
  low: { supply: 24, fan: 12, heat: 6, back: 6, points: 160 },
  standard: { supply: 40, fan: 20, heat: 8, back: 8, points: 220 },
  high: { supply: 88, fan: 40, heat: 16, back: 16, points: 260 },
} satisfies Record<Quality, Record<string, number>>

/** Points spread over a rectangle, more across its longer side. */
function grid(count: number, wide: number, high: number): [number, number][] {
  const across = Math.max(1, Math.min(count, Math.round(Math.sqrt((count * wide) / Math.max(1, high)))))
  const up = Math.max(1, Math.round(count / across))
  return Array.from({ length: across * up }, (_, i) => [((i % across) + 0.5) / across, (Math.floor(i / across) + 0.5) / up])
}

/**
 * Where the trajectories start: over each supply's face, over each fan, above each heat source,
 * and backwards from each return. The same setup gives the same seeds, so that a line of one state
 * of the air is the same line in the next.
 */
export function seedsOf(setup: Pick<FlowSetup, 'openings' | 'fans' | 'heat'>, cellMm: number, quality: Quality = 'standard'): Seed[] {
  const detail = DETAIL[quality]
  const supplies = setup.openings.filter((o) => o.kind === 'supply' && o.flowM3s > 0)
  const returns = setup.openings.filter((o) => o.kind === 'return' && !isIdle(setup, o))
  const face = (o: FlowOpening, count: number, way: 1 | -1) => grid(count, o.widthMm, o.heightMm).map(([u, v]): Seed => ({ at: atOpening(o, 0.08 + 0.84 * u, 0.08 + 0.84 * v, cellMm * 0.55), way }))
  const seeds = supplies.flatMap((o) => face(o, Math.max(8, Math.round(detail.supply / supplies.length)), 1))
  for (const fan of setup.fans) {
    if (fan.off) continue
    // A sweeping fan's lines start over its whole arc, out where its push is laid.
    const out = fan.sweepDeg ? sweepReachMm(fan, cellMm) : cellMm * 0.6
    for (let i = 0; i < detail.fan; i++) {
      const d = fan.sweepDeg ? turned(fan.direction, ((i + 0.5) / detail.fan - 0.5) * fan.sweepDeg) : fan.direction
      const flat = Math.hypot(d.x, d.y)
      const a = flat > 0.1 ? { x: -d.y / flat, y: d.x / flat, z: 0 } : { x: 1, y: 0, z: 0 }
      const b = { x: d.y * a.z - d.z * a.y, y: d.z * a.x - d.x * a.z, z: d.x * a.y - d.y * a.x }
      // A sunflower's spread: even over the disc; a tower's slot by a grid's.
      const r = fan.radiusMm * 0.9 * Math.sqrt((i + 0.5) / detail.fan)
      const turn = i * 2.39996
      const [u, v] = fan.tallMm ? [fan.radiusMm * 0.9 * Math.cos(turn), fan.tallMm * 0.9 * (((i * 0.618034) % 1) - 0.5)] : [Math.cos(turn) * r, Math.sin(turn) * r]
      seeds.push({ at: { x: fan.centreMm.x + a.x * u + b.x * v + d.x * out, y: fan.centreMm.y + a.y * u + b.y * v + d.y * out, z: fan.centreMm.z + a.z * u + b.z * v + d.z * out }, way: 1 })
    }
  }
  for (const heat of setup.heat) {
    for (const [u, v] of grid(detail.heat, heat.sizeMm.x, heat.sizeMm.y)) seeds.push({ at: { x: heat.centreMm.x + (u - 0.5) * heat.sizeMm.x, y: heat.centreMm.y + (v - 0.5) * heat.sizeMm.y, z: heat.centreMm.z + heat.sizeMm.z / 2 + cellMm * 0.6 }, way: 1 })
  }
  return [...seeds, ...returns.flatMap((o) => face(o, detail.back, -1))]
}

/** A line of `n` points, the same number for every line: past its end the last point is repeated, unseen. */
export interface Trace {
  /** How many of the points are the line's own. */
  length: number
  /** `n * 3`, in plan millimetres, in the order the air goes. */
  points: Float32Array
  speed: Float32Array
  temperature: Float32Array
  /** Seconds the air takes from the line's first point; still air counts as `SLOWEST`. */
  time: Float32Array
  /** How strongly each point is drawn, 0 to 1. */
  alpha: Float32Array
}

/** m/s: the pulses along a line go at the local speed of the air, and never slower than this. */
export const SLOWEST = 0.1

/** Whether a point is where an opening takes the air in (or gives it out). */
function atFace(o: FlowOpening, x: number, y: number, z: number, cellMm: number): boolean {
  const n = o.louvres?.facing ?? o.normal
  const [dx, dy, dz] = [x - o.centreMm.x, y - o.centreMm.y, z - o.centreMm.z]
  const off = dx * n.x + dy * n.y + dz * n.z
  if (off > cellMm * 0.6 || off < -cellMm) return false
  const half = Math.hypot(o.widthMm, o.heightMm) / 2 + cellMm * 0.25
  return dx * dx + dy * dy + dz * dz - off * off < half * half
}

/**
 * Follows the air from a seed in steps of equal length, by fourth order Runge-Kutta, until it
 * leaves by an opening, comes to rest, or the line is `n` points long. A step that would end in a
 * wall slides along it.
 */
export function trace(field: FlowField, seed: Seed, n: number, ends: FlowOpening[], stepMm = field.cellMm * 0.4, walled: (x: number, y: number, z: number) => boolean = () => false): Trace {
  const out: Trace = { length: 0, points: new Float32Array(n * 3), speed: new Float32Array(n), temperature: new Float32Array(n), time: new Float32Array(n), alpha: new Float32Array(n) }
  const here = new Float64Array(4)
  const k = new Float64Array(4)
  const { way } = seed
  let { x, y, z } = seed.at
  /** The way the air goes at a point, as a unit vector into `k`; false where it does not. */
  const heading = (px: number, py: number, pz: number) => {
    if (!sampleFieldInto(field, px, py, pz, k)) return false
    const speed = Math.hypot(k[0], k[1], k[2])
    if (speed < 0.02) return false
    for (let c = 0; c < 3; c++) k[c] *= way / speed
    return true
  }
  let count = 0
  let arrived = false
  const inCells = (px: number, py: number, pz: number): [number, number, number] => [(px - field.originMm.x) / field.cellMm, (py - field.originMm.y) / field.cellMm, (pz - field.originMm.z) / field.cellMm]
  /** Whether a step from where the line is lies in air all the way. */
  // The walls as drawn, in metres from the field's corner, looked at half way and at the step's end.
  const inWall = (px: number, py: number, pz: number) => walled((px - field.originMm.x) / 1000, (py - field.originMm.y) / 1000, (pz - field.originMm.z) / 1000)
  const open = (a: number, b: number, c: number) => clearWay(field, inCells(x, y, z), inCells(x + a, y + b, z + c)) && !inWall(x + a / 2, y + b / 2, z + c / 2) && !inWall(x + a, y + b, z + c)
  const goal = ends.filter((o) => o.kind === (way === 1 ? 'return' : 'supply'))
  while (count < n && sampleFieldInto(field, x, y, z, here)) {
    const speed = Math.hypot(here[0], here[1], here[2])
    out.points[count * 3] = x
    out.points[count * 3 + 1] = y
    out.points[count * 3 + 2] = z
    out.speed[count] = speed
    out.temperature[count] = here[3]
    count++
    if (speed < 0.02) break
    if (count > 3 && goal.some((o) => atFace(o, x, y, z, field.cellMm))) {
      arrived = true
      break
    }
    const [ax, ay, az] = [(here[0] * way) / speed, (here[1] * way) / speed, (here[2] * way) / speed]
    let [sx, sy, sz] = [ax, ay, az]
    let [mx, my, mz] = [ax, ay, az]
    // The two middle slopes and the far one; a slope that lies in a wall is taken as the one before.
    for (const [share, weight] of [[0.5, 2], [0.5, 2], [1, 1]]) {
      if (heading(x + mx * stepMm * share, y + my * stepMm * share, z + mz * stepMm * share)) [mx, my, mz] = [k[0], k[1], k[2]]
      sx += mx * weight
      sy += my * weight
      sz += mz * weight
    }
    let [dx, dy, dz] = [(sx / 6) * stepMm, (sy / 6) * stepMm, (sz / 6) * stepMm]
    if (!open(dx, dy, dz)) {
      const slid = [[0, dy, dz], [dx, 0, dz], [dx, dy, 0]].filter(([a, b, c]) => open(a, b, c)).sort((a, b) => Math.hypot(...b) - Math.hypot(...a))[0]
      if (!slid || Math.hypot(...slid) < stepMm * 0.2) break
      ;[dx, dy, dz] = slid
    }
    x += dx
    y += dy
    z += dz
  }
  out.length = count
  if (way === -1) {
    for (let i = 0, j = count - 1; i < j; i++, j--) {
      for (let c = 0; c < 3; c++) [out.points[i * 3 + c], out.points[j * 3 + c]] = [out.points[j * 3 + c], out.points[i * 3 + c]]
      ;[out.speed[i], out.speed[j]] = [out.speed[j], out.speed[i]]
      ;[out.temperature[i], out.temperature[j]] = [out.temperature[j], out.temperature[i]]
    }
  }
  for (let i = 1; i < count; i++) {
    const length = Math.hypot(out.points[i * 3] - out.points[i * 3 - 3], out.points[i * 3 + 1] - out.points[i * 3 - 2], out.points[i * 3 + 2] - out.points[i * 3 - 1])
    out.time[i] = out.time[i - 1] + length / 1000 / Math.max(SLOWEST, (out.speed[i] + out.speed[i - 1]) / 2)
  }
  // Whole where it starts at an opening or ends at one; thinned out towards a loose end.
  for (let i = 0; i < count; i++) {
    const fromStart = way === 1 ? Math.min(1, (i + 1) / 3) : Math.min(1, i / (count * 0.45))
    const toEnd = way === -1 || arrived ? Math.min(1, (count - i) / 3) : Math.min(1, (count - 1 - i) / (count * 0.35))
    out.alpha[i] = count > 2 ? fromStart * toEnd : 0
  }
  for (let i = count; i < n; i++) {
    const last = Math.max(0, count - 1)
    for (let c = 0; c < 3; c++) out.points[i * 3 + c] = count ? out.points[last * 3 + c] : [seed.at.x, seed.at.y, seed.at.z][c]
    out.speed[i] = out.speed[last]
    out.temperature[i] = out.temperature[last]
    out.time[i] = out.time[last]
  }
  return out
}

/** Whether the field holds a quantity; one it does not is shown as not there, never made up. */
export function available(field: FlowField, by: ColourBy): boolean {
  return by === 'speed' || by === 'temperature' || (by === 'pressure' ? !!field.pressure : !!field.age)
}

const sorted = new WeakMap<FlowField, Partial<Record<ColourBy, Float32Array>>>()

/**
 * A quantity of every cell of air, least first; cells without a value (never reached, say) are left
 * out. Worked out once for a field: the scales and the legend ask for it at every change.
 */
function valuesOf(field: FlowField, by: ColourBy): Float32Array {
  if (!available(field, by)) return new Float32Array(0)
  const known = sorted.get(field) ?? {}
  sorted.set(field, known)
  if (known[by]) return known[by]
  const { solid, velocity: v } = field
  const scalar = by === 'temperature' ? field.temperature : by === 'pressure' ? field.pressure : field.age
  const values = new Float32Array(solid.length)
  let n = 0
  for (let i = 0; i < solid.length; i++) {
    if (solid[i]) continue
    const value = by === 'speed' ? Math.sqrt(v[i * 3] * v[i * 3] + v[i * 3 + 1] * v[i * 3 + 1] + v[i * 3 + 2] * v[i * 3 + 2]) : scalar![i]
    if (Number.isFinite(value)) values[n++] = value
  }
  return (known[by] = values.subarray(0, n).sort())
}

/**
 * The values the colours span, rounded outwards: for speed and age, from none to what all but the
 * greatest hundredth reach; for temperature, from the coldest hundredth to the warmest, a degree at
 * least; for pressure, as far below the mean as above it. The few cells beyond (on a heater, say)
 * take the colour of the end.
 */
export function rangeOf(field: FlowField, by: ColourBy): [number, number] {
  const values = valuesOf(field, by)
  if (!values.length) return [0, 1]
  const at = (share: number) => values[Math.floor((values.length - 1) * share)]
  if (by === 'speed') return [0, Math.max(0.2, Math.ceil(at(0.99) * 10) / 10)]
  if (by === 'age') return [0, Math.max(10, Math.ceil(at(0.99) / 10) * 10)]
  if (by === 'pressure') {
    const most = Math.max(0.01, Math.ceil(Math.max(Math.abs(at(0.01)), Math.abs(at(0.99))) * 100 - 1e-4) / 100)
    return [-most, most]
  }
  const low = Math.floor(at(0.01))
  return [low, Math.max(low + 1, Math.ceil(at(0.99)))]
}

/** Whether any air lies below the low end of `range`, and above its high end, by more than rounding shows. */
export function beyondRange(field: FlowField, by: ColourBy, [low, high]: [number, number]): [boolean, boolean] {
  const slack = by === 'temperature' ? 0.5 : (high - low) * 0.03
  const values = valuesOf(field, by)
  return [values.length > 0 && values[0] < low - slack, values.length > 0 && values[values.length - 1] > high + slack]
}
