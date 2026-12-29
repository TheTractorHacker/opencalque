/**
 * Room fans (pedestal, desk, tower, box) as the airflow preview takes them: what is assumed of
 * them, where their push is laid on the air, and how an oscillating head turns for show.
 *
 * The solver does not turn a head in time. It settles to a steady state, and a sweep of a few
 * seconds is not one: an oscillating fan's push is **averaged over its arc** and laid on the air
 * all the while. The window turns the head and what leaves it, to say that the fan sweeps; the
 * air shown is the average, not the air at any one moment.
 */
import type { FlowFan, P3 } from './flow-types'

export type FanStyle = 'pedestal' | 'desk' | 'tower' | 'box'

export const FAN_KINDS: Record<string, FanStyle> = { 'tech.fan.pedestal': 'pedestal', 'tech.fan.desk': 'desk', 'tech.fan.tower': 'tower', 'tech.fan.box': 'box' }

/** Its airflow at each speed, per cent of that at full speed. Assumed: fans rarely state it. */
export const FAN_SPEED_PCT = { Low: 55, Medium: 75, High: 100 } as const
export type FanSpeed = keyof typeof FAN_SPEED_PCT

/** CFM at full speed of a fan that states none. Assumed, of the usual run of such fans, not any product's figure. */
export const ASSUMED_FAN_CFM: Record<FanStyle, number> = { pedestal: 1800, desk: 800, tower: 450, box: 2000 }

/** Seconds a head takes to sweep there and back, at an even speed: assumed, and only for showing it. */
export const SWEEP_PERIOD_S = 12

/** The area of its outlet, m²: its blades' disc, or a tower's slot (`radiusMm` half its width). */
export const outletM2 = (fan: Pick<FlowFan, 'radiusMm' | 'tallMm'>): number => (fan.tallMm ? (2 * fan.radiusMm * fan.tallMm) / 1e6 : Math.PI * (fan.radiusMm / 1000) ** 2)

/** Degrees an oscillating head is turned from its middle, `timeS` into its sweeping. */
export function sweepYawDeg(sweepDeg: number, timeS: number): number {
  const phase = (((timeS / SWEEP_PERIOD_S) % 1) + 1) % 1
  const wave = phase < 0.25 ? 4 * phase : phase < 0.75 ? 2 - 4 * phase : 4 * phase - 4
  return (wave * sweepDeg) / 2 || 0
}

/** A direction turned about the vertical, plan +X towards +Y. */
export function turned(direction: P3, deg: number): P3 {
  const [c, s] = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)]
  return { x: direction.x * c - direction.y * s, y: direction.x * s + direction.y * c, z: direction.z }
}

/** How far from its pivot the push of a sweeping fan is laid, and what is born of it, mm. */
export const sweepReachMm = (fan: Pick<FlowFan, 'radiusMm'>, cellMm: number): number => Math.max(2 * fan.radiusMm, 2 * cellMm)

/**
 * Where and how a room fan pushes the air, on cells of `cellMm`.
 *
 * Still, it is the outlet itself, a slab a cell and a half through. Sweeping, it is a piece of a
 * cylinder round the pivot as wide as the arc: the same momentum (air's density times speed squared
 * times area) spread over that much more area, so that much slower, and pointing outwards from the
 * pivot. Either way the area is what the solver corrects its cells to (`areaM2`).
 */
export function fanPush(fan: FlowFan, cellMm: number): { at(p: P3): P3 | null; areaM2: number; reachMm: number } {
  const d = fan.direction
  const r = fan.radiusMm
  const thick = cellMm * 0.75
  const tall = Math.max(fan.tallMm ? fan.tallMm / 2 : r, thick)
  const sweep = ((fan.sweepDeg ?? 0) * Math.PI) / 180
  if (!sweep) {
    return {
      areaM2: outletM2(fan),
      reachMm: Math.hypot(Math.max(r, thick), tall) + thick,
      at(p) {
        const along = p.x * d.x + p.y * d.y + p.z * d.z
        if (Math.abs(along) > thick) return null
        const [x, y, z] = [p.x - along * d.x, p.y - along * d.y, p.z - along * d.z]
        const inside = fan.tallMm ? Math.hypot(x, y) <= Math.max(r, thick) && Math.abs(z) <= tall : Math.hypot(x, y, z) <= Math.max(r, thick)
        return inside ? { x: fan.speedMs * d.x, y: fan.speedMs * d.y, z: fan.speedMs * d.z } : null
      },
    }
  }
  const radius = sweepReachMm(fan, cellMm)
  const wide = 2 * r
  const arc = radius * sweep
  const speed = fan.speedMs * Math.sqrt(wide / (wide + arc))
  const level = Math.hypot(d.x, d.y) || 1
  const half = sweep / 2
  const edge = half + Math.asin(Math.min(1, r / radius))
  return {
    // Of a disc, the height of the rectangle as wide with the same area.
    areaM2: ((wide + arc) * (fan.tallMm ?? (Math.PI * r) / 2)) / 1e6,
    reachMm: Math.hypot(radius + thick, (radius * Math.abs(d.z)) / level + tall) + thick,
    at(p) {
      const rho = Math.hypot(p.x, p.y)
      if (Math.abs(rho - radius) > thick || Math.abs(p.z - (rho * d.z) / level) > tall) return null
      const off = Math.atan2(d.x * p.y - d.y * p.x, d.x * p.x + d.y * p.y)
      if (Math.abs(off) > edge) return null
      const way = turned(d, (Math.min(half, Math.max(-half, off)) * 180) / Math.PI)
      return { x: speed * way.x, y: speed * way.y, z: speed * way.z }
    },
  }
}
