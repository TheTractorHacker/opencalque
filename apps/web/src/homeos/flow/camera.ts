import type { FlowSetup } from '@opencalque/homeos/airflow'
import * as THREE from 'three'

/* Where the eye stands to take in a room of any shape. */

export type Preset = 'iso' | 'top' | 'front' | 'side'

/** The direction from the middle of the room to the eye, as an azimuth from the plan's bottom and a height, in radians. */
export interface Look {
  azimuth: number
  elevation: number
}

const towards = ({ azimuth, elevation }: Look) => new THREE.Vector3(Math.sin(azimuth) * Math.cos(elevation), Math.sin(elevation), Math.cos(azimuth) * Math.cos(elevation))

/** The middle of the room's area, by the shoelace sum. */
function centroid(ring: { x: number; y: number }[]) {
  let area = 0
  let x = 0
  let y = 0
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]
    const cross = a.x * b.y - b.x * a.y
    area += cross
    x += (a.x + b.x) * cross
    y += (a.y + b.y) * cross
  })
  return area ? { x: x / (3 * area), y: y / (3 * area) } : ring[0]
}

/**
 * The eye of the view from a corner: from the side a notch of the room is cut out of, so that its
 * walls hide nothing, and facing as many of the openings as can be.
 */
export function isoLook(setup: FlowSetup): Look {
  const xs = setup.outline.map((p) => p.x)
  const ys = setup.outline.map((p) => p.y)
  const [w, d] = [Math.max(...xs) - Math.min(...xs) || 1, Math.max(...ys) - Math.min(...ys) || 1]
  const c = centroid(setup.outline)
  const notch = { x: ((Math.max(...xs) + Math.min(...xs)) / 2 - c.x) / w, y: ((Math.max(...ys) + Math.min(...ys)) / 2 - c.y) / d }
  let best = 35
  let score = -Infinity
  for (const degrees of [35, -35, 55, -55, 145, -145, 125, -125]) {
    const a = (degrees * Math.PI) / 180
    const [x, y] = [Math.sin(a), Math.cos(a)]
    let now = (notch.x * x + notch.y * y) * 30
    for (const o of setup.openings) now += Math.max(-0.3, o.normal.x * x + o.normal.y * y) * (o.kind === 'supply' ? 1 : 0.6)
    // The longer side lies across the picture.
    now += (w >= d ? Math.abs(y) : Math.abs(x)) * 1.2 + (y > 0 ? 0.3 : 0)
    if (now > score) [score, best] = [now, degrees]
  }
  return { azimuth: (best * Math.PI) / 180, elevation: 0.6 }
}

export const lookOf = (preset: Preset, setup: FlowSetup): Look => (preset === 'top' ? { azimuth: 0, elevation: Math.PI / 2 - 0.002 } : preset === 'front' ? { azimuth: 0, elevation: 0.05 } : preset === 'side' ? { azimuth: Math.PI / 2, elevation: 0.05 } : isoLook(setup))

/**
 * The point to look at and how far off to stand, for all the corners to be in the picture, within
 * `margin` of its half width and height, and in the middle of it.
 */
export function fitRoom(corners: THREE.Vector3[], look: Look, fov: number, aspect: number, margin: { x: number; y: number }): { target: THREE.Vector3; distance: number } {
  const back = towards(look)
  const right = new THREE.Vector3(0, 1, 0).cross(back).normalize()
  const up = back.clone().cross(right)
  const tanY = Math.tan((fov * Math.PI) / 360)
  const tanX = tanY * aspect
  const target = corners.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(corners.length || 1)
  const rel = new THREE.Vector3()
  let distance = 1
  for (let pass = 0; pass < 6; pass++) {
    distance = 0.5
    for (const p of corners) {
      rel.subVectors(p, target)
      distance = Math.max(distance, rel.dot(back) + Math.abs(rel.dot(right)) / (tanX * margin.x), rel.dot(back) + Math.abs(rel.dot(up)) / (tanY * margin.y))
    }
    let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity]
    for (const p of corners) {
      rel.subVectors(p, target)
      const depth = distance - rel.dot(back)
      const [x, y] = [rel.dot(right) / (depth * tanX), rel.dot(up) / (depth * tanY)]
      ;[minX, maxX, minY, maxY] = [Math.min(minX, x), Math.max(maxX, x), Math.min(minY, y), Math.max(maxY, y)]
    }
    target.addScaledVector(right, ((minX + maxX) / 2) * tanX * distance).addScaledVector(up, ((minY + maxY) / 2) * tanY * distance)
  }
  return { target, distance }
}
