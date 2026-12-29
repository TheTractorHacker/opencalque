import { aimJet, anglesOf, validateFlowSetup, type FlowFan, type FlowHeat, type FlowOpening, type FlowSetup } from '@opencalque/homeos/airflow'
import type { CfdOpening, CfdRoomInput, CfdWall } from '@opencalque/homeos/cfd'

/* Where the things of a flow setup stand, as a person says it (on a wall, on the ceiling), and what a new one starts as. */

type P2 = { x: number; y: number }
type P3 = FlowOpening['centreMm']

export interface Wall {
  a: P2
  /** Unit vector along it. */
  along: P2
  /** Unit vector into the room. */
  normal: P2
  lengthMm: number
  /** Which side of the room it is on, as the plan shows it. */
  side: 'top' | 'bottom' | 'left' | 'right' | 'angled'
}

export function inPolygon(p: P2, ring: P2[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]
    const b = ring[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

/** The walls of the room's outline, those shorter than 100 mm left out. */
export function wallsOf(outline: P2[]): Wall[] {
  return outline.flatMap((a, i): Wall[] => {
    const b = outline[(i + 1) % outline.length]
    const lengthMm = Math.hypot(b.x - a.x, b.y - a.y)
    if (lengthMm < 100) return []
    const along = { x: (b.x - a.x) / lengthMm, y: (b.y - a.y) / lengthMm }
    let normal = { x: -along.y, y: along.x }
    if (!inPolygon({ x: (a.x + b.x) / 2 + normal.x, y: (a.y + b.y) / 2 + normal.y }, outline)) normal = { x: along.y, y: -along.x }
    const side = normal.y > 0.9 ? 'top' : normal.y < -0.9 ? 'bottom' : normal.x > 0.9 ? 'left' : normal.x < -0.9 ? 'right' : 'angled'
    return [{ a, along, normal, lengthMm, side }]
  })
}

export function boundsOf(outline: P2[]) {
  const xs = outline.map((p) => p.x)
  const ys = outline.map((p) => p.y)
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }
}

/** A point on the floor inside the room, near its middle. */
export function insidePoint(setup: Pick<FlowSetup, 'outline' | 'holes'>): P2 {
  const b = boundsOf(setup.outline)
  const inside = (p: P2) => inPolygon(p, setup.outline) && !setup.holes.some((hole) => inPolygon(p, hole))
  for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75], [0.25, 0.25], [0.75, 0.75], [0.25, 0.75], [0.75, 0.25]]) {
    const p = { x: b.minX + fx * (b.maxX - b.minX), y: b.minY + fy * (b.maxY - b.minY) }
    if (inside(p)) return p
  }
  return setup.outline[0]
}

/** On the ceiling, on the floor, on a wall of `wallsOf` (by its index), or set apart from all of them. */
export type Surface = 'ceiling' | 'floor' | 'free' | number

export interface Placement {
  surface: Surface
  /** On a wall: from its first end to the centre. */
  alongMm: number
  /** How far the jet leaves below the horizontal, on a wall. */
  downDeg: number
}

export function placementOf(setup: FlowSetup, opening: Pick<FlowOpening, 'centreMm' | 'normal' | 'louvres'>): Placement {
  const { centreMm: c } = opening
  const downDeg = Math.round((Math.asin(Math.max(-1, Math.min(1, -opening.normal.z))) * 180) / Math.PI)
  // Where it is goes by the way its grille faces, not by where its louvres send the air.
  const n = opening.louvres?.facing ?? opening.normal
  if (n.z < -0.9) return { surface: 'ceiling', alongMm: 0, downDeg: 0 }
  if (n.z > 0.9) return { surface: 'floor', alongMm: 0, downDeg: 0 }
  const flat = Math.hypot(n.x, n.y)
  let best: Placement = { surface: 'free', alongMm: 0, downDeg }
  let nearest = 400
  wallsOf(setup.outline).forEach((wall, i) => {
    if ((n.x * wall.normal.x + n.y * wall.normal.y) / flat < 0.9) return
    const alongMm = (c.x - wall.a.x) * wall.along.x + (c.y - wall.a.y) * wall.along.y
    const off = Math.abs((c.x - wall.a.x) * wall.normal.x + (c.y - wall.a.y) * wall.normal.y)
    if (off < nearest && alongMm > -200 && alongMm < wall.lengthMm + 200) {
      nearest = off
      best = { surface: i, alongMm: Math.round(alongMm), downDeg }
    }
  })
  return best
}

/** The centre and the way it faces of an opening put somewhere else. */
export function place(setup: FlowSetup, opening: FlowOpening, change: Partial<Placement> & { upMm?: number; xMm?: number; yMm?: number }): FlowOpening {
  const now = placementOf(setup, opening)
  const next = { ...now, ...change }
  const c = opening.centreMm
  if (next.surface === 'free') return { ...opening, centreMm: { x: change.xMm ?? c.x, y: change.yMm ?? c.y, z: change.upMm ?? c.z } }
  if (next.surface === 'ceiling' || next.surface === 'floor') {
    const ceiling = next.surface === 'ceiling'
    const from = now.surface === next.surface ? c : insidePoint(setup)
    const { louvres: _, ...plain } = opening
    return { ...plain, centreMm: { x: change.xMm ?? from.x, y: change.yMm ?? from.y, z: ceiling ? setup.heightMm : 0 }, normal: { x: 0, y: 0, z: ceiling ? -1 : 1 } }
  }
  const walls = wallsOf(setup.outline)
  const wall = walls[next.surface] ?? walls[0]
  const half = Math.min(opening.widthMm, wall.lengthMm) / 2
  const wanted = change.alongMm ?? (now.surface === next.surface ? now.alongMm : wall.lengthMm / 2)
  const along = Math.max(half, Math.min(wall.lengthMm - half, wanted))
  const onWall = typeof now.surface === 'number'
  const upMm = change.upMm ?? (onWall ? c.z : Math.max(0, setup.heightMm - 300))
  const down = ((opening.kind === 'supply' ? next.downDeg : 0) * Math.PI) / 180
  const tidy = (v: number) => (Math.abs(v) < 1e-9 ? 0 : v)
  const centreMm = { x: Math.round(wall.a.x + wall.along.x * along), y: Math.round(wall.a.y + wall.along.y * along), z: Math.max(opening.heightMm / 2, Math.min(setup.heightMm - opening.heightMm / 2, upMm)) }
  if (opening.louvres) {
    // Its louvres go along, turned as they were to the wall it was on.
    const louvres = { facing: { x: tidy(wall.normal.x), y: tidy(wall.normal.y), z: 0 }, up: { x: 0, y: 0, z: 1 }, side: { x: tidy(wall.normal.y), y: tidy(-wall.normal.x), z: 0 } }
    return { ...opening, centreMm, louvres, normal: aimJet(louvres, opening.kind === 'supply' ? next.downDeg : 0, anglesOf(opening).panDeg) }
  }
  return { ...opening, centreMm, normal: { x: tidy(wall.normal.x * Math.cos(down)), y: tidy(wall.normal.y * Math.cos(down)), z: tidy(-Math.sin(down)) } }
}

/** A new height of the room: what hangs from the ceiling goes with it. */
export function withHeight(setup: FlowSetup, heightMm: number): FlowSetup {
  return { ...setup, heightMm, openings: setup.openings.map((o) => (o.normal.z < -0.9 ? { ...o, centreMm: { ...o.centreMm, z: heightMm } } : o)) }
}

const freshId = (kind: string, taken: { id: string }[]) => {
  let n = 1
  while (taken.some((item) => item.id === `${kind}-${n}`)) n++
  return { id: `${kind}-${n}`, n }
}

export function newOpening(setup: FlowSetup, kind: 'supply' | 'return', name: (n: number) => string): FlowOpening {
  const { id, n } = freshId(kind, setup.openings)
  const walls = wallsOf(setup.outline)
  const supply = kind === 'supply'
  const base: FlowOpening = { id, name: name(n), kind, centreMm: { ...insidePoint(setup), z: setup.heightMm }, widthMm: supply ? 400 : 500, heightMm: supply ? 150 : 300, normal: { x: 0, y: 0, z: -1 }, flowM3s: supply ? 0.08 : 0, temperatureC: supply ? 14 : setup.initialTemperatureC }
  if (!walls.length) return base
  return place(setup, base, { surface: supply ? 0 : Math.floor(walls.length / 2), upMm: supply ? setup.heightMm - 300 : 300 })
}

export function newFan(setup: FlowSetup, name: (n: number) => string): FlowFan {
  const { id, n } = freshId('fan', setup.fans)
  return { id, name: name(n), centreMm: { ...insidePoint(setup), z: Math.max(0, setup.heightMm - 350) }, radiusMm: 600, direction: { x: 0, y: 0, z: -1 }, speedMs: 1.5 }
}

export function newHeat(setup: FlowSetup, name: (n: number) => string): FlowHeat {
  const { id, n } = freshId('heat', setup.heat)
  return { id, name: name(n), centreMm: { ...insidePoint(setup), z: 450 }, sizeMm: { x: 500, y: 500, z: 900 }, watts: 150 }
}

export const DIRECTIONS = {
  down: { x: 0, y: 0, z: -1 },
  up: { x: 0, y: 0, z: 1 },
  top: { x: 0, y: -1, z: 0 },
  bottom: { x: 0, y: 1, z: 0 },
  left: { x: -1, y: 0, z: 0 },
  right: { x: 1, y: 0, z: 0 },
} satisfies Record<string, P3>

export const directionName = (d: P3): keyof typeof DIRECTIONS | 'custom' =>
  (Object.keys(DIRECTIONS) as (keyof typeof DIRECTIONS)[]).find((key) => d.x * DIRECTIONS[key].x + d.y * DIRECTIONS[key].y + d.z * DIRECTIONS[key].z > 0.99) ?? 'custom'

export const M3S = { cfm: 0.00047194745, 'L/s': 0.001, 'm3/h': 1 / 3600, 'm3/s': 1 }
export type FlowUnit = keyof typeof M3S

/** A room to try the animation with where the drawing has none: 5 x 4 m, a supply high on the left, a return low on the right, a heater. */
export function sampleRoom(names: { supply: string; return: string; heat: string }): FlowSetup {
  const empty: FlowSetup = { outline: [{ x: 0, y: 0 }, { x: 5000, y: 0 }, { x: 5000, y: 4000 }, { x: 0, y: 4000 }], holes: [], heightMm: 2600, cellMm: 200, openings: [], fans: [], heat: [], initialTemperatureC: 22, surfaceWm2K: 3 }
  const walls = wallsOf(empty.outline)
  const side = (s: Wall['side']) => walls.findIndex((w) => w.side === s)
  const supply = place(empty, newOpening(empty, 'supply', () => names.supply), { surface: side('left'), alongMm: 2000, upMm: 2300 })
  const back = place(empty, newOpening(empty, 'return', () => names.return), { surface: side('right'), alongMm: 2000, upMm: 300 })
  return { ...empty, openings: [{ ...supply, flowM3s: 0.12 }, back], heat: [{ ...newHeat(empty, () => names.heat), centreMm: { x: 3800, y: 1000, z: 450 }, watts: 600 }] }
}

/** The room of an OpenFOAM case as a setup to draw: its coordinates are from the room's left and top faces. */
export function setupFromCfd(input: CfdRoomInput, names: { supply: string; return: string }): FlowSetup {
  const { widthMm: W, depthMm: D, heightMm: H } = input
  const opening = (kind: 'supply' | 'return', o: CfdOpening, flowM3s: number, temperatureC: number): FlowOpening => {
    const mid = o.offsetMm + o.widthMm / 2
    const at: Record<CfdWall, [number, number, number, number]> = { left: [0, mid, 1, 0], right: [W, mid, -1, 0], top: [mid, 0, 0, 1], bottom: [mid, D, 0, -1] }
    const [x, y, nx, ny] = at[o.wall]
    return { id: kind, name: names[kind], kind, centreMm: { x, y, z: o.bottomMm + o.heightMm / 2 }, widthMm: o.widthMm, heightMm: o.heightMm, normal: { x: nx, y: ny, z: 0 }, flowM3s, temperatureC }
  }
  const flow = input.inlet.airflow.value * (M3S[input.inlet.airflow.unit] ?? 0)
  return {
    outline: [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: D }, { x: 0, y: D }],
    holes: [],
    heightMm: H,
    cellMm: input.cellSizeMm ?? 150,
    openings: [opening('supply', input.inlet, flow, input.inlet.temperatureC), opening('return', input.outlet, 0, input.inlet.temperatureC)],
    fans: [],
    heat: [],
    initialTemperatureC: input.inlet.temperatureC,
  }
}

/**
 * The cell size of a run of high quality: about three quarters of the setup's, not under 75 mm, and as
 * much larger as the solver's cap on the number of cells asks. The setup's own where none finer
 * can be run.
 */
export function fineCell(setup: FlowSetup): number {
  for (let cellMm = Math.max(75, Math.round((setup.cellMm * 3) / 20) * 5); cellMm < setup.cellMm; cellMm += 5) {
    if (!validateFlowSetup({ ...setup, cellMm }).length) return cellMm
  }
  return setup.cellMm
}
