import { sampleFieldInto } from '@opencalque/homeos/airflow'
import type { FlowField, FlowSetup } from '@opencalque/homeos/flow-types'

/*
 * Where particles are born and where they leave the room, and their motion worked out on the
 * processor: what the card does in `particles.ts`, for a computer that cannot write to float
 * textures, and for the tests. Metres from the field's min corner, plan axes (x, y, z up).
 *
 * A particle's state is (x, y, z, born), `born` being the air's time it was born at: a point of its
 * trail is its own only when it carries the same `born`.
 */

export const ACROSS = 256
export const MAX_EMITTERS = 48
export const MAX_SINKS = 32
/** The share of particles born where air is moved from, when anything moves it; the rest anywhere. */
export const EMITTED = 0.25

type V = [number, number, number]

/** A rectangle (or a disc) air comes from: its middle, a little way out, and its half sides. */
export interface Emitter {
  c: V
  u: V
  v: V
  disc: boolean
  /** Cumulative share, the last being 1. */
  upTo: number
}

/** A return: air within `deep` of its face, inside its half sides, is gone. */
export interface Sink {
  c: V
  n: V
  u: V
  v: V
  deep: number
}

/** The half sides of an opening's face: across it and up it; on a floor or ceiling, along x and y. */
function sidesOf(normal: { x: number; y: number }, widthMm: number, heightMm: number): { u: V; v: V } {
  const flat = Math.hypot(normal.x, normal.y)
  const [w, h] = [widthMm / 2000, heightMm / 2000]
  return flat > 0.1 ? { u: [(-normal.y / flat) * w, (normal.x / flat) * w, 0], v: [0, 0, h] } : { u: [w, 0, 0], v: [0, h, 0] }
}

/**
 * Supplies (vents, air conditioners, forced heaters' outlets) by their flow, and fans by their
 * speed over their disc. Passive heat emits nothing: its air rises by the solver's buoyancy.
 */
export function emittersOf(setup: Pick<FlowSetup, 'openings' | 'fans'>, field: Pick<FlowField, 'cellMm' | 'originMm'>): Emitter[] {
  const into = field.cellMm * 0.6
  const at = (p: { x: number; y: number; z: number }, n: { x: number; y: number; z: number }): V => [
    (p.x + n.x * into - field.originMm.x) / 1000,
    (p.y + n.y * into - field.originMm.y) / 1000,
    (p.z + n.z * into - field.originMm.z) / 1000,
  ]
  const found = [
    ...setup.openings.filter((o) => o.kind === 'supply' && o.flowM3s > 0).map((o) => ({ c: at(o.centreMm, o.normal), ...sidesOf(o.normal, o.widthMm, o.heightMm), disc: false, flow: o.flowM3s })),
    ...setup.fans
      .filter((f) => f.speedMs > 0)
      .map((f) => {
        const d = f.direction
        const flat = Math.hypot(d.x, d.y)
        const a: V = flat > 0.1 ? [-d.y / flat, d.x / flat, 0] : [1, 0, 0]
        const b: V = [d.y * a[2] - d.z * a[1], d.z * a[0] - d.x * a[2], d.x * a[1] - d.y * a[0]]
        const r = (f.radiusMm / 1000) * 0.9
        return { c: at(f.centreMm, d), u: a.map((x) => x * r) as V, v: b.map((x) => x * r) as V, disc: true, flow: f.speedMs * Math.PI * (f.radiusMm / 1000) ** 2 }
      }),
  ].slice(0, MAX_EMITTERS)
  // By the root of the flow: a vent's thin jet is seen beside a fan that moves ten times its air.
  const total = found.reduce((sum, e) => sum + Math.sqrt(e.flow), 0)
  let upTo = 0
  return found.map(({ flow, ...e }) => ({ ...e, upTo: (upTo += Math.sqrt(flow) / total) }))
}

export function sinksOf(setup: Pick<FlowSetup, 'openings'>, field: Pick<FlowField, 'cellMm' | 'originMm'>): Sink[] {
  return setup.openings
    .filter((o) => o.kind === 'return')
    .slice(0, MAX_SINKS)
    .map((o) => ({
      c: [(o.centreMm.x - field.originMm.x) / 1000, (o.centreMm.y - field.originMm.y) / 1000, (o.centreMm.z - field.originMm.z) / 1000],
      n: [o.normal.x, o.normal.y, o.normal.z],
      ...sidesOf(o.normal, o.widthMm, o.heightMm),
      deep: (field.cellMm * 0.75) / 1000,
    }))
}

/** How many pieces a step is cut into, so that no piece is longer than half a cell. */
export function substepsFor(maxSpeedMs: number, dtS: number, cellMm: number): number {
  return Math.max(1, Math.min(8, Math.ceil((maxSpeedMs * dtS) / (cellMm / 2000))))
}

/**
 * Whether the straight way between two points, in cells from the field's corner, lies in air all
 * along: every cell it goes through is looked at, face to face. Looking only at where it ends would
 * let it pass between two solid cells that touch at an edge, which is how a slanting wall is made.
 */
export function clearWay(f: Pick<FlowField, 'nx' | 'ny' | 'nz' | 'solid'>, from: V, to: V): boolean {
  const size = [f.nx, f.ny, f.nz]
  const cell = from.map(Math.floor)
  const end = to.map(Math.floor)
  const next = from.map((a, n) => (end[n] === cell[n] ? Infinity : (Math.max(cell[n], cell[n] + Math.sign(end[n] - cell[n])) - a) / (to[n] - a)))
  const each = from.map((a, n) => 1 / Math.abs(to[n] - a))
  for (;;) {
    if (cell.some((c, n) => c < 0 || c >= size[n]) || f.solid[cell[0] + f.nx * (cell[1] + f.ny * cell[2])]) return false
    const n = next[0] <= next[1] && next[0] <= next[2] ? 0 : next[1] <= next[2] ? 1 : 2
    if (next[n] === Infinity) return true
    cell[n] += Math.sign(end[n] - cell[n])
    next[n] = cell[n] === end[n] ? Infinity : next[n] + each[n]
  }
}

/** Lives of 4 to 10 s, the same for one particle each time. */
const lifeOf = (p: number) => 4 + 6 * ((p * 0.618034) % 1)

export class ParticleCpu {
  readonly state: Float32Array
  /** `slots` copies of the state, one after another, as the history texture lays them out. */
  readonly history: Float32Array
  private emitters: Emitter[] = []
  private sinks: Sink[] = []
  private field: FlowField | null = null
  private cells: Float32Array = new Float32Array(0)
  private cellCount = 0
  private read = new Float64Array(4)
  /** The last velocity read. */
  private v: V = [0, 0, 0]

  constructor(
    readonly count: number,
    readonly rows: number,
    readonly slots: number,
    private random: () => number = Math.random,
  ) {
    this.state = new Float32Array(rows * ACROSS * 4)
    this.history = new Float32Array(rows * slots * ACROSS * 4).fill(-1e30)
  }

  setAir(field: FlowField, emitters: Emitter[], sinks: Sink[], cells: Float32Array, cellCount: number): void {
    this.field = field
    this.emitters = emitters
    this.sinks = sinks
    this.cells = cells
    this.cellCount = cellCount
  }

  /** Every particle anew, born at times spread over the past so that they do not all go out at once. */
  reset(time: number): void {
    this.history.fill(-1e30)
    for (let p = 0; p < this.count; p++) {
      // Spread through the air, not at the supplies: born there all at once, they would travel as one crowd.
      this.spawn(p, time, false)
      // Ages spread over the whole of each life, likewise.
      this.state[p * 4 + 3] = time - this.random() * lifeOf(p)
    }
  }

  private spawn(p: number, time: number, emit = true): void {
    const f = this.field!
    const h = f.cellMm / 1000
    const at = p * 4
    this.state[at + 3] = time
    if (emit && this.emitters.length && this.random() < EMITTED) {
      const pick = this.random()
      const e = this.emitters.find((x) => pick <= x.upTo) ?? this.emitters[this.emitters.length - 1]
      let a = this.random() * 2 - 1
      let b = this.random() * 2 - 1
      if (e.disc) {
        const r = Math.sqrt(this.random())
        const turn = this.random() * Math.PI * 2
        a = r * Math.cos(turn)
        b = r * Math.sin(turn)
      }
      const q: V = [e.c[0] + e.u[0] * a + e.v[0] * b, e.c[1] + e.u[1] * a + e.v[1] * b, e.c[2] + e.u[2] * a + e.v[2] * b]
      if (!this.solid(q[0], q[1], q[2])) return this.state.set(q, at)
    }
    const c = Math.floor(this.random() * this.cellCount) * 4
    for (let k = 0; k < 3; k++) this.state[at + k] = (this.cells[c + k] + 0.02 + 0.96 * this.random()) * h
  }

  /** Born within the step, not at its start: those born together do not travel as one sheet. */
  private enter(p: number, time: number, dt: number): void {
    this.spawn(p, time)
    const at = p * 4
    const [x, y, z] = [this.state[at], this.state[at + 1], this.state[at + 2]]
    if (!this.velocity(x, y, z)) return
    const longest = this.field!.cellMm / 2000
    let part = dt * this.random()
    const length = Math.hypot(...this.v) * part
    if (length > longest) part *= longest / length
    const q: V = [x + this.v[0] * part, y + this.v[1] * part, z + this.v[2] * part]
    if (this.open(x, y, z, q[0], q[1], q[2])) this.state.set(q, at)
  }

  /** As the state is kept, in single precision: what is looked at is what is stored. */
  private open(x: number, y: number, z: number, a: number, b: number, c: number): boolean {
    const h = this.field!.cellMm / 1000
    return clearWay(this.field!, [x / h, y / h, z / h], [Math.fround(a) / h, Math.fround(b) / h, Math.fround(c) / h])
  }

  private solid(x: number, y: number, z: number): boolean {
    const f = this.field!
    const h = f.cellMm / 1000
    const [i, j, k] = [Math.floor(x / h), Math.floor(y / h), Math.floor(z / h)]
    if (i < 0 || j < 0 || k < 0 || i >= f.nx || j >= f.ny || k >= f.nz) return true
    return !!f.solid[i + f.nx * (j + f.ny * k)]
  }

  private velocity(x: number, y: number, z: number): boolean {
    const f = this.field!
    const o = f.originMm
    const inside = sampleFieldInto(f, o.x + x * 1000, o.y + y * 1000, o.z + z * 1000, this.read)
    if (inside) for (let k = 0; k < 3; k++) this.v[k] = this.read[k]
    return inside
  }

  private gone(x: number, y: number, z: number): boolean {
    return this.sinks.some((s) => {
      const d = [x - s.c[0], y - s.c[1], z - s.c[2]]
      const off = d[0] * s.n[0] + d[1] * s.n[1] + d[2] * s.n[2]
      if (off > s.deep || off < -s.deep) return false
      return [s.u, s.v].every((side) => Math.abs(d[0] * side[0] + d[1] * side[1] + d[2] * side[2]) <= side[0] ** 2 + side[1] ** 2 + side[2] ** 2)
    })
  }

  /** Carries every particle `dt` seconds along the air, to the time `time`. */
  step(dt: number, time: number): void {
    const f = this.field
    if (!f || !this.cellCount) return
    let fastest = 0
    for (let c = 0; c < f.velocity.length; c += 3) fastest = Math.max(fastest, Math.abs(f.velocity[c]), Math.abs(f.velocity[c + 1]), Math.abs(f.velocity[c + 2]))
    const sub = substepsFor(fastest, dt, f.cellMm)
    const part = dt / sub
    const longest = f.cellMm / 2000
    const s = this.state
    for (let p = 0; p < this.count; p++) {
      const at = p * 4
      let [x, y, z] = [s[at], s[at + 1], s[at + 2]]
      if (time - s[at + 3] > lifeOf(p) || !this.velocity(x, y, z)) {
        this.enter(p, time, dt)
        continue
      }
      let left = false
      for (let n = 0; n < sub && !left; n++) {
        if (!this.velocity(x, y, z)) break
        const [ax, ay, az] = this.v
        // Half a step on, so that a particle goes round a swirl and not off it.
        this.velocity(x + ax * part * 0.5, y + ay * part * 0.5, z + az * part * 0.5)
        let [dx, dy, dz] = [this.v[0] * part, this.v[1] * part, this.v[2] * part]
        const length = Math.hypot(dx, dy, dz)
        if (length > longest) [dx, dy, dz] = [(dx * longest) / length, (dy * longest) / length, (dz * longest) / length]
        // Into a wall it does not go: it slides along it, or waits.
        for (const [a, b, c] of [[dx, dy, dz], [0, dy, dz], [dx, 0, dz], [dx, dy, 0], [dx, 0, 0], [0, dy, 0], [0, 0, dz]]) {
          if (!this.open(x, y, z, x + a, y + b, z + c)) continue
          x = Math.fround(x + a)
          y = Math.fround(y + b)
          z = Math.fround(z + c)
          break
        }
        left = this.gone(x, y, z)
      }
      if (left) this.enter(p, time, dt)
      else {
        s[at] = x
        s[at + 1] = y
        s[at + 2] = z
      }
    }
  }

  record(slot: number): void {
    this.history.set(this.state, slot * this.rows * ACROSS * 4)
  }
}
