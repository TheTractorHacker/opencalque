import type { FlowSetup } from '@opencalque/homeos/flow-types'
import { inPolygon } from './setup'

/*
 * The air space as the walls are drawn: in plan, the rooms and the open doorways; up and down, floor
 * to ceiling, or sill to head in a doorway. The solver's cells are coarser than a wall (a cell whose
 * middle is in a room reaches up to half a cell into it), so what is drawn of the air is held to this
 * too, or particles and colours stand inside the walls and show through them.
 */

type P2 = { x: number; y: number }

interface Space {
  ring: P2[]
  holes: P2[][]
  lowMm: number
  highMm: number
}

/** How far a doorway's air reaches past its wall's faces, so that it meets the rooms' without a seam. */
const LAP_MM = 30

function spacesOf(setup: FlowSetup): { rooms: Space[]; doorways: Space[] } {
  const H = setup.heightMm
  const rooms = (setup.rooms?.length ? setup.rooms : [{ outline: setup.outline, holes: setup.holes }]).map((r) => ({ ring: r.outline, holes: r.holes, lowMm: 0, highMm: H }))
  const doorways = (setup.doorways ?? []).flatMap((d) => {
    const length = Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y)
    if (!d.open || length < 1) return []
    const reach = d.wallMm / 2 + LAP_MM
    const n = { x: (-(d.b.y - d.a.y) / length) * reach, y: ((d.b.x - d.a.x) / length) * reach }
    const ring = [{ x: d.a.x + n.x, y: d.a.y + n.y }, { x: d.b.x + n.x, y: d.b.y + n.y }, { x: d.b.x - n.x, y: d.b.y - n.y }, { x: d.a.x - n.x, y: d.a.y - n.y }]
    return [{ ring, holes: [], lowMm: d.sillMm, highMm: Math.min(H, d.sillMm + d.heightMm) }]
  })
  return { rooms, doorways }
}

/** Whether a point (plan mm, height mm) is in air, by the walls as they are: exact, for checking what is drawn. */
export function airTest(setup: FlowSetup): (x: number, y: number, z: number) => boolean {
  const { rooms, doorways } = spacesOf(setup)
  const all = [...rooms, ...doorways]
  return (x, y, z) => all.some((s) => z >= s.lowMm && z <= s.highMm && inPolygon({ x, y }, s.ring) && !s.holes.some((hole) => inPolygon({ x, y }, hole)))
}

/** The same as a grid over a field, for the shaders: for each pixel the lowest and highest air, metres above the field's floor. */
export interface AirPlan {
  nx: number
  ny: number
  /** Side of a pixel, m. */
  pitch: number
  /** Two a pixel: low and high. Low above high where there is wall. */
  data: Float32Array<ArrayBuffer>
}

export function airPlan(setup: FlowSetup, field: { nx: number; ny: number; cellMm: number; originMm: { x: number; y: number; z: number } }): AirPlan {
  const wide = field.nx * field.cellMm
  const deep = field.ny * field.cellMm
  const pitchMm = Math.max(10, Math.ceil(Math.max(wide, deep) / 1536))
  const [nx, ny] = [Math.ceil(wide / pitchMm), Math.ceil(deep / pitchMm)]
  const data = new Float32Array(nx * ny * 2)
  for (let i = 0; i < nx * ny; i++) data.set([1e6, -1e6], i * 2)
  /** The room a pixel is of, from 1; 0 for none. */
  const room = new Uint16Array(nx * ny)
  const o = field.originMm
  const fill = (space: Space, id: number) => {
    const rings = [space.ring, ...space.holes]
    const ys = space.ring.map((p) => p.y)
    const rows = [Math.max(0, Math.floor((Math.min(...ys) - o.y) / pitchMm)), Math.min(ny - 1, Math.ceil((Math.max(...ys) - o.y) / pitchMm))]
    for (let j = rows[0]; j <= rows[1]; j++) {
      const y = o.y + (j + 0.5) * pitchMm
      const cuts = rings
        .flatMap((ring) => ring.flatMap((a, k) => {
          const b = ring[(k + 1) % ring.length]
          return a.y > y !== b.y > y ? [a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x)] : []
        }))
        .sort((a, b) => a - b)
      for (let c = 0; c + 1 < cuts.length; c += 2) {
        const from = Math.max(0, Math.ceil((cuts[c] - o.x) / pitchMm - 0.5))
        const to = Math.min(nx - 1, Math.floor((cuts[c + 1] - o.x) / pitchMm - 0.5))
        for (let i = from; i <= to; i++) {
          const at = i + nx * j
          if (id) room[at] = id
          data[at * 2] = Math.min(data[at * 2], (space.lowMm - o.z) / 1000)
          data[at * 2 + 1] = Math.max(data[at * 2 + 1], (space.highMm - o.z) / 1000)
        }
      }
    }
  }
  const { rooms, doorways } = spacesOf(setup)
  rooms.forEach((r, i) => fill(r, i + 1))
  // Two rooms that share a line leave no seam between them: a pixel between pixels of two rooms is air.
  for (let j = 1; j < ny - 1; j++)
    for (let i = 1; i < nx - 1; i++) {
      const at = i + nx * j
      if (room[at]) continue
      const pair = [1, nx].find((step) => room[at - step] && room[at + step] && room[at - step] !== room[at + step])
      if (pair) data.set([data[(at - pair) * 2], data[(at - pair) * 2 + 1]], at * 2)
    }
  for (const d of doorways) fill(d, 0)
  return { nx, ny, pitch: pitchMm / 1000, data }
}

/** Whether a point (metres from the field's corner) is in a wall, the floor or the ceiling. */
export function walledIn({ nx, ny, pitch, data }: AirPlan, x: number, y: number, z: number): boolean {
  const [i, j] = [Math.floor(x / pitch), Math.floor(y / pitch)]
  if (i < 0 || j < 0 || i >= nx || j >= ny) return true
  const at = (i + nx * j) * 2
  return z < data[at] || z > data[at + 1]
}
