/**
 * Figures taken from a solved airflow field, and the differences between two of them. Everything is
 * of the preview's model, not a measurement. Pure.
 */
import { pointInPolygon } from '@opencalque/core'
import { isIdle, sampleField, type FlowDiagnostics } from './airflow'
import { metricsOf, type Metrics, type Pair } from './calibration'
import { FLOW_RHO_CP } from './flow-scenario'
import type { FlowField, FlowMetrics, FlowOpening, FlowSetup, FlowThresholds, P3 } from './flow-types'

type Room = NonNullable<FlowSetup['rooms']>[number]

const inRoom = (p: { x: number; y: number }, room: Room) => pointInPolygon(p, room.outline) && !room.holes.some((h) => pointInPolygon(p, h))

/**
 * The whole of what was solved first (`roomId` null), then each room of a whole home. A room with no
 * cell of air is left out. Temperatures and mean speed are of all its air; stagnant and draughty are
 * shares of the air of the occupied zone. Floor to ceiling is the mean of the top layer of cells less
 * that of the bottom one: positive is warmer above.
 */
export function flowMetrics(field: FlowField, setup: FlowSetup, th: FlowThresholds, diag?: FlowDiagnostics): FlowMetrics[] {
  const scopes: (Room | null)[] = [null, ...(setup.rooms ?? [])]
  return scopes.flatMap((room) => {
    const found = ofScope(field, setup, th, room, diag)
    return found ? [found] : []
  })
}

function ofScope(field: FlowField, setup: FlowSetup, th: FlowThresholds, room: Room | null, diag?: FlowDiagnostics): FlowMetrics | null {
  const { nx, ny, nz, cellMm, originMm, solid, velocity, temperature, age } = field
  let n = 0
  let sum = 0
  let min = Infinity
  let max = -Infinity
  let speedSum = 0
  let occupied = 0
  let stagnant = 0
  let draughty = 0
  let ageSum = 0
  let aged = 0
  const layers = Array.from({ length: nz }, () => ({ sum: 0, n: 0 }))
  // The columns of cells inside the room.
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      if (room && !inRoom({ x: originMm.x + (i + 0.5) * cellMm, y: originMm.y + (j + 0.5) * cellMm }, room)) continue
      for (let k = 0; k < nz; k++) {
        const c = i + nx * (j + ny * k)
        if (solid[c]) continue
        const t = temperature[c]
        const speed = Math.hypot(velocity[3 * c], velocity[3 * c + 1], velocity[3 * c + 2])
        n++
        sum += t
        min = Math.min(min, t)
        max = Math.max(max, t)
        speedSum += speed
        layers[k].sum += t
        layers[k].n++
        if (originMm.z + (k + 0.5) * cellMm <= th.occupiedMm) {
          occupied++
          if (speed < th.stagnantMs) stagnant++
          else if (speed > th.draughtMs) draughty++
        }
        if (age && Number.isFinite(age[c])) {
          ageSum += age[c]
          aged++
        }
      }
    }
  if (!n) return null

  const filled = layers.filter((l) => l.n)
  const [low, high] = [filled[0], filled[filled.length - 1]]
  const here = (p: P3) => !room || inRoom(p, room)

  // Where an opening is asked about: a cell into the room from its face.
  const ahead = (o: FlowOpening): P3 => ({ x: o.centreMm.x + o.normal.x * cellMm * 0.75, y: o.centreMm.y + o.normal.y * cellMm * 0.75, z: o.centreMm.z + o.normal.z * cellMm * 0.75 })
  const returns = setup.openings.filter((o) => o.kind === 'return' && !o.gear).map((o) => sampleField(field, ahead(o))).filter((s) => s.inside)
  const returnC = returns.length ? returns.reduce((s, r) => s + r.temperatureC, 0) / returns.length : null
  let supplyOutputW: number | null = null
  for (const o of setup.openings) {
    // Equipment puts out no unit's heat or cold: what it gives off counts as a heat source.
    if (o.kind !== 'supply' || o.gear || !here(ahead(o))) continue
    // A unit held at the solver's supply temperature limit puts out less than it was asked for.
    const at = o.sensibleW === undefined ? o.temperatureC : diag?.supplyC?.[o.id]
    const held = o.sensibleW !== undefined && at !== undefined && (at <= 8.01 || at >= 54.99)
    const worked = returnC === null || at === undefined ? null : FLOW_RHO_CP * o.flowM3s * (at - returnC)
    const watts = o.sensibleW === undefined ? worked : held ? (worked ?? o.sensibleW) : o.sensibleW
    if (watts !== null) supplyOutputW = (supplyOutputW ?? 0) + watts
  }

  return {
    roomId: room?.id ?? null,
    meanC: sum / n,
    minC: min,
    maxC: max,
    floorCeilingDeltaC: filled.length > 1 ? high.sum / high.n - low.sum / low.n : null,
    meanSpeedMs: speedSum / n,
    stagnantPct: occupied ? (100 * stagnant) / occupied : 0,
    draughtPct: occupied ? (100 * draughty) / occupied : 0,
    meanAgeS: aged ? ageSum / aged : null,
    agedPct: (100 * aged) / n,
    supplyOutputW,
    // The solver gives the surfaces' heat for the whole only.
    surfaceW: room ? null : (diag?.surfaceW ?? null),
    leakW: room || !setup.leak ? null : (diag?.leakW ?? null),
    heatSourcesW:
      setup.heat.filter((h) => here(h.centreMm)).reduce((s, h) => s + h.watts, 0) +
      setup.openings.filter((o) => o.kind === 'supply' && o.gear && !isIdle(setup, o) && here(ahead(o))).reduce((s, o) => s + (o.sensibleW ?? 0), 0),
  }
}

/** The warmest mean room less the coldest; null with fewer than two rooms. */
export function roomSpreadC(metrics: readonly FlowMetrics[]): number | null {
  const means = metrics.filter((m) => m.roomId !== null).map((m) => m.meanC)
  return means.length > 1 ? Math.max(...means) - Math.min(...means) : null
}

export interface FlowDifference {
  /** `b` less `a` in each cell, °C and m/s; NaN where either has no air. */
  temperature: Float32Array
  speed: Float32Array
}

/** Cell by cell, `b` less `a`; null when they are not on the same grid. */
export function flowDifference(a: FlowField, b: FlowField): FlowDifference | null {
  const same = a.nx === b.nx && a.ny === b.ny && a.nz === b.nz && a.cellMm === b.cellMm && a.originMm.x === b.originMm.x && a.originMm.y === b.originMm.y && a.originMm.z === b.originMm.z
  if (!same) return null
  const cells = a.nx * a.ny * a.nz
  const out: FlowDifference = { temperature: new Float32Array(cells), speed: new Float32Array(cells) }
  const speed = (f: FlowField, c: number) => Math.hypot(f.velocity[3 * c], f.velocity[3 * c + 1], f.velocity[3 * c + 2])
  for (let c = 0; c < cells; c++) {
    const air = !a.solid[c] && !b.solid[c]
    out.temperature[c] = air ? b.temperature[c] - a.temperature[c] : NaN
    out.speed[c] = air ? speed(b, c) - speed(a, c) : NaN
  }
  return out
}

export type FlowMetricKey = Exclude<keyof FlowMetrics, 'roomId' | 'agedPct'>

export interface FlowMetricsChange {
  roomId: string | null
  /** `b` less `a`; null where either has no figure. */
  delta: Record<FlowMetricKey, number | null>
}

const KEYS: FlowMetricKey[] = ['meanC', 'minC', 'maxC', 'floorCeilingDeltaC', 'meanSpeedMs', 'stagnantPct', 'draughtPct', 'meanAgeS', 'supplyOutputW', 'surfaceW', 'heatSourcesW']

/** The rooms both have, with how each figure differs. An estimate from the model, never a saving promised. */
export function compareFlowMetrics(a: readonly FlowMetrics[], b: readonly FlowMetrics[]): FlowMetricsChange[] {
  return a.flatMap((one) => {
    const other = b.find((m) => m.roomId === one.roomId)
    if (!other) return []
    const delta = Object.fromEntries(
      KEYS.map((k) => {
        const [x, y] = [one[k], other[k]]
        return [k, x === null || y === null ? null : y - x]
      }),
    ) as FlowMetricsChange['delta']
    return [{ roomId: one.roomId, delta }]
  })
}

/** A temperature reading placed in the model. */
export interface FlowMeasuredPoint {
  id: string
  name: string
  /** Where the sensor is, plan mm and height; a height not known must be chosen by the person. */
  positionMm: P3
  measuredC: number
  /** UTC ms. */
  at: number
}

export interface FlowMeasuredRow extends FlowMeasuredPoint {
  /** Null when the point is in no cell of air. */
  simulatedC: number | null
}

/**
 * Sensors against the field at their places (bias = simulated less measured). Where a reading also
 * set the starting temperature of the model, the two are not independent.
 */
export function compareMeasured(field: FlowField, points: readonly FlowMeasuredPoint[]): { rows: FlowMeasuredRow[]; metrics: Metrics | null } {
  const rows = points.map((p) => {
    const s = sampleField(field, p.positionMm)
    return { ...p, simulatedC: s.inside ? s.temperatureC : null }
  })
  const pairs = rows.flatMap((r): Pair[] => (r.simulatedC === null ? [] : [{ time: r.at, room: r.id, measured: r.measuredC, predicted: r.simulatedC, residual: r.simulatedC - r.measuredC }]))
  return { rows, metrics: metricsOf(pairs) }
}
