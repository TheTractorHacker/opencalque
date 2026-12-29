import { isIdle } from '@opencalque/homeos/airflow'
import type { FlowBody, FlowDoorLeaf, FlowFan, FlowHeat, FlowOpening, FlowSetup, FlowShell, FlowSlab } from '@opencalque/homeos/flow-types'
import * as THREE from 'three'
import { sweepYawDeg } from '@opencalque/homeos/fans'
import { inPolygon } from './setup'

/*
 * The room and what stands in it. The plan's (x, y) and the height above the floor are three.js's
 * (x, height, y), in metres from the middle of the room. Walls stand at their thickness on a floor
 * that runs under them all. Those between the eye and a room are cut down, the rest of them left as
 * glass; or all of them are glass, or all stand. Doors are drawn open or shut, and can be pressed.
 */

export const SUPPLY = 0x4fc3f7
export const RETURN = 0xf06292
export const FAN = 0xb39ddb
export const HEAT = 0xff8a50
export const CASE = 0xc9d3e3

/** What the slabs of a body look like, by their finish; one of none is its case. */
const FINISHES: Record<string, number> = { dark: 0x3a4252, metal: 0x93a1b5, glass: 0x9fd4ee, light: 0xfff0b8 }

/** The corners of the triangles of a slab, its underside and top level or sloped, in plan millimetres and height. */
export function slabCorners({ outline, bottom, top, bottoms, tops }: FlowSlab): { x: number; y: number; z: number }[] {
  const n = outline.length
  if (n < 3) return []
  const under = outline.map((p, i) => ({ x: p.x, y: p.y, z: bottoms?.[i] ?? bottom }))
  const over = outline.map((p, i) => ({ x: p.x, y: p.y, z: tops?.[i] ?? top }))
  const sides = outline.flatMap((_, i) => {
    const j = (i + 1) % n
    return [under[i], under[j], over[j], under[i], over[j], over[i]]
  })
  const faces = THREE.ShapeUtils.triangulateShape(outline.map((p) => new THREE.Vector2(p.x, p.y)), [])
  return [...sides, ...faces.flatMap((face) => face.map((i) => over[i])), ...faces.flatMap((face) => face.map((i) => under[i]))]
}

export interface Label {
  text: string
  colour: number
  at: THREE.Vector3
}

export interface RoomOptions {
  walls: 'auto' | 'clear' | 'solid'
  showFloor: boolean
  showCeiling: boolean
  /** Device ids not drawn. */
  hidden: string[]
  /** Of a whole home: the one room drawn, and what stands in it. */
  isolatedRoom: string | null
}

const SHOWN: RoomOptions = { walls: 'auto', showFloor: true, showCeiling: false, hidden: [], isolatedRoom: null }

type Doorway = NonNullable<FlowSetup['doorways']>[number]

/** A piece of a wall: from `from` to `to` (mm along it), from `low` to `high` above the floor. */
export interface Panel {
  from: number
  to: number
  low: number
  high: number
}

/**
 * The pieces of the wall face from `a` to `b` that stand, the open doorways in it cut out: a doorway
 * belongs to a face when it runs along it within its wall's thickness.
 */
export function wallPanels(a: P2, b: P2, heightMm: number, doorways: Doorway[]): Panel[] {
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  const along = { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
  const holes = doorways
    .filter((d) => d.open)
    .flatMap((d) => {
      const at = [d.a, d.b].map((p) => ({ t: (p.x - a.x) * along.x + (p.y - a.y) * along.y, off: Math.abs((p.x - a.x) * -along.y + (p.y - a.y) * along.x) }))
      if (at.some((p) => p.off > d.wallMm / 2 + 60)) return []
      const from = Math.max(0, Math.min(at[0].t, at[1].t))
      const to = Math.min(length, Math.max(at[0].t, at[1].t))
      return to - from > 1 ? [{ from, to, sill: Math.max(0, d.sillMm), top: Math.min(heightMm, d.sillMm + d.heightMm) }] : []
    })
    .sort((x, y) => x.from - y.from)
  const panels: Panel[] = []
  let done = 0
  for (const hole of holes) {
    if (hole.from > done) panels.push({ from: done, to: hole.from, low: 0, high: heightMm })
    const from = Math.max(done, hole.from)
    if (hole.to <= from) continue
    if (hole.sill > 0) panels.push({ from, to: hole.to, low: 0, high: hole.sill })
    if (hole.top < heightMm) panels.push({ from, to: hole.to, low: hole.top, high: heightMm })
    done = hole.to
  }
  if (done < length) panels.push({ from: done, to: length, low: 0, high: heightMm })
  return panels
}

/** The head of an oscillating fan: turned about its upright, over `deg` degrees. */
export interface Swing {
  head: THREE.Object3D
  deg: number
}

/** Turns the heads of the oscillating fans to where they are `timeS` into their sweeping. */
export function swingHeads(swings: Swing[], timeS: number): void {
  for (const { head, deg } of swings) head.rotation.y = -(sweepYawDeg(deg, timeS) * Math.PI) / 180
}

export interface Room {
  group: THREE.Group
  rotors: THREE.Object3D[]
  swings: Swing[]
  labels: Label[]
  /** What of each door a press finds, whether it is drawn open, and where it is named. */
  doors: { id: string; name: string; open: boolean; hit: THREE.Object3D; at: THREE.Vector3 }[]
  /** Called as the eye moves; `above` when it looks down so steeply that no wall is in the way. */
  face: (eye: THREE.Vector3, above?: boolean) => void
}

/** How far the floor's pieces are lapped over their edges, each way, mm. */
const LAP_MM = 10
/** How high a wall in the way of the eye is left, mm. */
export const CUT_MM = 350
/** The thickness of the walls made up for a setup that carries none, mm. */
const MADE_MM = 100
export const DOOR_SHUT = 0xd9b074
export const DOOR_OPEN = 0x5fd6b0

/** The outlines and holes of what is drawn: a whole home's rooms (or the one isolated), else the one room. */
export function shownRooms(setup: FlowSetup, isolatedRoom: string | null): { id: string; outline: P2[]; holes: P2[][] }[] {
  if (!setup.rooms?.length) return [{ id: '', outline: setup.outline, holes: setup.holes }]
  const one = setup.rooms.filter((r) => r.id === isolatedRoom)
  return one.length ? one : setup.rooms
}

type P2 = { x: number; y: number }

/**
 * The shell of a setup: the one read from the drawing, else (the sample room, a solved case) walls
 * made up outside each outline, open doorways cut through, and the floor the outlines and walls
 * stand on.
 */
export function shellOf(setup: FlowSetup): FlowShell {
  if (setup.shell) return setup.shell
  const walls: FlowSlab[] = []
  const floors: P2[][] = []
  for (const room of shownRooms(setup, null)) {
    floors.push(room.outline)
    for (const ring of [room.outline, ...room.holes]) {
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length]
        const length = Math.hypot(b.x - a.x, b.y - a.y)
        if (length < 1) return
        const u = { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
        let n = { x: -u.y, y: u.x }
        const mid = { x: (a.x + b.x) / 2 + n.x, y: (a.y + b.y) / 2 + n.y }
        // Outwards: away from the room's air.
        if (inPolygon(mid, room.outline) && !room.holes.some((hole) => inPolygon(mid, hole))) n = { x: -n.x, y: -n.y }
        for (const p of wallPanels(a, b, setup.heightMm, setup.doorways ?? [])) {
          const at = (t: number, off: number) => ({ x: a.x + u.x * t + n.x * off, y: a.y + u.y * t + n.y * off })
          // The corners are closed by running each end on by the thickness.
          const [from, to] = [p.from <= 0 ? -MADE_MM : p.from, p.to >= length ? length + MADE_MM : p.to]
          const outline = [at(from, 0), at(to, 0), at(to, MADE_MM), at(from, MADE_MM)]
          walls.push({ outline, bottom: p.low, top: p.high })
          if (p.low === 0) floors.push(outline)
        }
      })
    }
  }
  const doors = (setup.doorways ?? []).map((d): FlowDoorLeaf => {
    const length = Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y) || 1
    return { id: d.id, name: d.name, a: d.a, b: d.b, wallMm: d.wallMm, sillMm: d.sillMm, heightMm: d.heightMm, leaf: 'hinged', hinge: 'a', angleDeg: 90, swing: { x: -(d.b.y - d.a.y) / length, y: (d.b.x - d.a.x) / length } }
  })
  return { walls, floors, doors, windows: [] }
}

/** A piece of wall as the eye meets it: the way across it, and whether a room lies to each side. */
export interface Facing {
  centre: P2
  normal: P2
  front: boolean
  back: boolean
  /** From the middle of the rooms shown to the piece. */
  out: P2
}

export function facingOf(outline: P2[], rooms: { outline: P2[]; holes: P2[][] }[]): Facing {
  const centre = { x: outline.reduce((sum, p) => sum + p.x, 0) / outline.length, y: outline.reduce((sum, p) => sum + p.y, 0) / outline.length }
  let long = { x: 1, y: 0 }
  let most = 0
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length]
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (length > most) [most, long] = [length, { x: (b.x - a.x) / length, y: (b.y - a.y) / length }]
  })
  const normal = { x: -long.y, y: long.x }
  const spread = (axis: P2) => outline.map((p) => (p.x - centre.x) * axis.x + (p.y - centre.y) * axis.y)
  const across = spread(normal)
  const along = spread(long)
  const room = (side: 1 | -1) => {
    const off = (side > 0 ? Math.max(...across) : Math.min(...across)) + side * 120
    return [0.15, 0.5, 0.85].some((share) => {
      const t = Math.min(...along) + (Math.max(...along) - Math.min(...along)) * share
      const p = { x: centre.x + long.x * t + normal.x * off, y: centre.y + long.y * t + normal.y * off }
      return rooms.some((r) => inPolygon(p, r.outline) && !r.holes.some((h) => inPolygon(p, h)))
    })
  }
  const corners = rooms.flatMap((r) => r.outline)
  const middle = { x: (Math.min(...corners.map((p) => p.x)) + Math.max(...corners.map((p) => p.x))) / 2, y: (Math.min(...corners.map((p) => p.y)) + Math.max(...corners.map((p) => p.y))) / 2 }
  return { centre, normal, front: room(1), back: room(-1), out: { x: centre.x - middle.x, y: centre.y - middle.y } }
}

/**
 * Whether a wall stands between an eye (in plan mm) and a room. A piece with no room to either side
 * (the stub of a neighbour's wall, a corner) is in the way when it is on the eye's side of them.
 */
export function inTheWay({ centre, normal, front, back, out }: Facing, eye: P2): boolean {
  if (!front && !back) return out.x * (eye.x - centre.x + out.x) + out.y * (eye.y - centre.y + out.y) > 0
  return (eye.x - centre.x) * normal.x + (eye.y - centre.y) * normal.y > 0 ? back : front
}

/** The stretches of a line across the room at `at` of one axis, between its walls. */
export function across(rings: P2[][], axis: 'x' | 'y', at: number): [number, number][] {
  const other = axis === 'x' ? 'y' : 'x'
  const cuts = rings
    .flatMap((ring) => ring.flatMap((a, i) => {
      const b = ring[(i + 1) % ring.length]
      return a[axis] > at !== b[axis] > at ? [a[other] + ((at - a[axis]) / (b[axis] - a[axis])) * (b[other] - a[other])] : []
    }))
    .sort((a, b) => a - b)
  return Array.from({ length: cuts.length >> 1 }, (_, i) => [cuts[i * 2], cuts[i * 2 + 1]])
}

const lit = (colour: number, glow = 0.25) => new THREE.MeshLambertMaterial({ color: colour, emissive: colour, emissiveIntensity: glow, side: THREE.DoubleSide })

export function buildRoom(setup: FlowSetup, centre: P2, options: RoomOptions = SHOWN): Room {
  const group = new THREE.Group()
  const rotors: THREE.Object3D[] = []
  const swings: Swing[] = []
  const labels: Label[] = []
  const H = setup.heightMm / 1000
  const world = (p: { x: number; y: number; z?: number }) => new THREE.Vector3((p.x - centre.x) / 1000, (p.z ?? 0) / 1000, (p.y - centre.y) / 1000)
  const rooms = shownRooms(setup, options.isolatedRoom)
  const isolated = !!setup.rooms?.some((r) => r.id === options.isolatedRoom)
  /** Whether a point of the plan is in what is drawn; a little outside counts, for what hangs on a wall. */
  const near = (p: P2) => !isolated || [[0, 0], [60, 0], [-60, 0], [0, 60], [0, -60]].some(([x, y]) => rooms.some((r) => inPolygon({ x: p.x + x, y: p.y + y }, r.outline)))
  const lines = (points: THREE.Vector3[], colour: number, opacity = 1) => new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: colour, transparent: opacity < 1, opacity }))
  const flat = (ring: P2[]) => ring.map((p) => new THREE.Vector2((p.x - centre.x) / 1000, (p.y - centre.y) / 1000))

  const see = options.walls
  const shell = shellOf(setup)
  /** Whether a footprint is by what is drawn. */
  const by = (ring: P2[]) => !isolated || ring.some((p, i) => {
    const q = ring[(i + 1) % ring.length]
    return [0, 0.25, 0.5, 0.75].some((t) => near({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }))
  })

  for (const room of rooms) {
    if (options.showCeiling) {
      const shape = new THREE.Shape(flat(room.outline))
      shape.holes = room.holes.map((hole) => new THREE.Path(flat(hole)))
      // A shape lies in x, y: turned a quarter about x, its y is the plan's, which is z here.
      const ceiling = new THREE.Mesh(new THREE.ShapeGeometry(shape).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x55688c, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }))
      ceiling.position.y = H
      ceiling.name = 'ceiling'
      ceiling.renderOrder = 6
      group.add(ceiling)
    }
    if (!options.showFloor) continue
    const rings = [room.outline, ...room.holes]
    // A grid of half metres, from the room's left and top.
    const grid: THREE.Vector3[] = []
    for (const axis of ['x', 'y'] as const) {
      const values = room.outline.map((p) => p[axis])
      for (let at = Math.min(...values) + 500; at < Math.max(...values) - 1; at += 500) {
        for (const [from, to] of across(rings, axis, at)) grid.push(world(axis === 'x' ? { x: at, y: from } : { x: from, y: at }), world(axis === 'x' ? { x: at, y: to } : { x: to, y: at }))
      }
    }
    group.add(lines(grid, 0x3a4a66))
  }

  // Seen from underneath it is pulled toward the eye (`face`): it covers what lies only just above it.
  const paint = new THREE.MeshBasicMaterial({ color: 0x232e45, side: THREE.DoubleSide, polygonOffsetFactor: -4, polygonOffsetUnits: -8 })
  if (options.showFloor) {
    // One floor under rooms and walls alike, solid from both sides: nothing shows through between rooms.
    for (const ring of [...shell.floors, ...shell.walls.flatMap((w) => (w.bottom > 0 ? [] : [w.outline]))]) {
      if (ring.length < 3 || !by(ring)) continue
      const floor = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(flat(ring))).rotateX(Math.PI / 2), paint)
      floor.position.y = -0.004
      floor.name = 'floor'
      // A strip over each edge too: two pieces that only meet can leave a row of pixels open between them.
      const laps = ring.flatMap((p, i) => {
        const q = ring[(i + 1) % ring.length]
        const length = Math.hypot(q.x - p.x, q.y - p.y) || 1
        const n = { x: (-(q.y - p.y) / length) * LAP_MM, y: ((q.x - p.x) / length) * LAP_MM }
        const [a, b, c, d] = [[p, 1], [q, 1], [q, -1], [p, -1]].map(([at, side]) => world({ x: (at as P2).x + n.x * (side as number), y: (at as P2).y + n.y * (side as number), z: -4 }))
        return [a, b, c, a, c, d]
      })
      const lap = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints(laps), paint)
      lap.name = 'floor'
      group.add(floor, lap)
    }
  }

  const solid = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })
  const glass = new THREE.MeshBasicMaterial({ color: 0x8fa3c0, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false })
  const edge = new THREE.LineBasicMaterial({ color: 0x9db1d6, transparent: true, opacity: 0.55 })
  const faint = new THREE.LineBasicMaterial({ color: 0x8296b8, transparent: true, opacity: 0.14 })
  const [dim, light, cap] = [new THREE.Color(0x2b3752), new THREE.Color(0x465779), new THREE.Color(0x7d90b4)]
  /** A wall's stretch between two heights: its faces, shaded by the way they look so that corners read, and its edges. */
  const prism = (slab: FlowSlab, bottom: number, top: number, material: THREE.Material, line: THREE.LineBasicMaterial): THREE.Group => {
    const made = new THREE.Group()
    const geometry = new THREE.BufferGeometry().setFromPoints(slabCorners({ outline: slab.outline, bottom, top }).map(world))
    geometry.computeVertexNormals()
    const normals = geometry.getAttribute('normal')
    const shades: number[] = []
    for (let i = 0; i < normals.count; i++) {
      const c = Math.abs(normals.getY(i)) > 0.5 ? cap : dim.clone().lerp(light, Math.abs(normals.getX(i) * 0.8 + normals.getZ(i) * 0.3))
      shades.push(c.r, c.g, c.b)
    }
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(shades, 3))
    const mesh = new THREE.Mesh(geometry, material)
    // Glass is drawn before the air it is seen over.
    if (material === glass) mesh.renderOrder = -1
    made.add(mesh, new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), line))
    return made
  }
  const walls: { facing: Facing; full: THREE.Object3D[]; cut: THREE.Object3D[] }[] = []
  for (const slab of shell.walls) {
    if (!by(slab.outline)) continue
    const full = see === 'clear' ? [] : [prism(slab, slab.bottom, slab.top, solid, edge)]
    const cut: THREE.Object3D[] = []
    if (see !== 'solid') {
      // In the way of the eye (or with every wall clear): its foot, and the rest of it as glass.
      const high = see === 'clear' ? 30 : CUT_MM
      if (slab.bottom < high) cut.push(prism(slab, slab.bottom, Math.min(slab.top, high), solid, edge))
      if (slab.top > high) cut.push(prism(slab, Math.max(slab.bottom, high), slab.top, glass, faint))
    }
    group.add(...full, ...cut)
    for (const part of cut) part.visible = !full.length
    walls.push({ facing: facingOf(slab.outline, rooms), full, cut })
  }

  for (const pane of shell.windows) {
    const length = Math.hypot(pane.b.x - pane.a.x, pane.b.y - pane.a.y)
    if (length < 1 || !by([pane.a, pane.b])) continue
    const [b0, b1, t0, t1] = [pane.sillMm, pane.sillMm, pane.sillMm + pane.heightMm, pane.sillMm + pane.heightMm].map((z, i) => world({ ...(i % 2 ? pane.b : pane.a), z: Math.min(z, setup.heightMm) }))
    const sheet = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints([b0, b1, t1, b0, t1, t0]), new THREE.MeshBasicMaterial({ color: 0x9fd4ee, transparent: true, opacity: 0.14, side: THREE.DoubleSide, depthWrite: false }))
    sheet.renderOrder = -1
    group.add(sheet, lines([b0, t0, t0, t1, t1, b1, b1, b0], 0x9fd4ee, 0.55))
  }

  const doors: Room['doors'] = []
  /** Which doorways between rooms are open; a door that is none leads outside, and is shut unless it is a bare opening. */
  const passing = new Map((setup.doorways ?? []).map((d) => [d.id, d.open]))
  for (const door of shell.doors) {
    const length = Math.hypot(door.b.x - door.a.x, door.b.y - door.a.y)
    if (length < 1 || !by([door.a, door.b])) continue
    const open = passing.get(door.id) ?? door.leaf === 'none'
    const u = { x: (door.b.x - door.a.x) / length, y: (door.b.y - door.a.y) / length }
    const colour = open ? DOOR_OPEN : DOOR_SHUT
    const top = Math.min(setup.heightMm, door.sillMm + door.heightMm)
    const tall = (top - door.sillMm) / 1000
    const paint = new THREE.MeshBasicMaterial({ color: colour, side: THREE.DoubleSide })
    const dark = new THREE.LineBasicMaterial({ color: 0x2a2116 })
    /** A leaf `wide` mm from `from` towards `way`, standing between the sill and the head. */
    const leaf = (from: P2, way: P2, wide: number) => {
      const box = new THREE.BoxGeometry((wide - 16) / 1000, tall - 0.012, 0.04)
      const made = new THREE.Mesh(box, paint)
      made.position.copy(world({ x: from.x + (way.x * wide) / 2, y: from.y + (way.y * wide) / 2, z: (door.sillMm + top) / 2 }))
      made.rotation.y = -Math.atan2(way.y, way.x)
      const rim = new THREE.LineSegments(new THREE.EdgesGeometry(box), dark)
      made.add(rim)
      group.add(made)
    }
    /** A point of the opening: `along` mm from `a`, `off` mm towards the side the leaf opens to. */
    const at = (along: number, off: number) => ({ x: door.a.x + u.x * along + door.swing.x * off, y: door.a.y + u.y * along + door.swing.y * off })
    const face = door.wallMm / 2
    // The frame, and the threshold across it while it is shut.
    for (const off of [-face, face]) {
      const [b0, b1, t0, t1] = [at(0, off), at(length, off), at(0, off), at(length, off)].map((p, i) => world({ ...p, z: i < 2 ? door.sillMm + 3 : top }))
      group.add(lines([b0, t0, t0, t1, t1, b1, ...(open ? [] : [b1, b0])], colour))
    }
    const hinged = door.leaf === 'hinged' || door.leaf === 'double'
    if (hinged) {
      const leaves = door.leaf === 'double' ? (['a', 'b'] as const) : ([door.hinge] as const)
      const wide = length / leaves.length
      for (const end of leaves) {
        const hinge = at(end === 'a' ? 0 : length, open ? face : face - 25)
        const closed = end === 'a' ? u : { x: -u.x, y: -u.y }
        const turn = open ? (door.angleDeg * Math.PI) / 180 : 0
        const swung = (angle: number): P2 => ({ x: closed.x * Math.cos(angle) + door.swing.x * Math.sin(angle), y: closed.y * Math.cos(angle) + door.swing.y * Math.sin(angle) })
        leaf(hinge, swung(turn), wide)
        if (!open) continue
        // The way it went, on the floor.
        const arc = Array.from({ length: 19 }, (_, i) => {
          const way = swung((turn * i) / 18)
          return world({ x: hinge.x + way.x * wide, y: hinge.y + way.y * wide, z: 6 })
        })
        group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(arc), new THREE.LineBasicMaterial({ color: colour })))
      }
    } else if (door.leaf === 'sliding') {
      // Slid along its wall when open, clear of most of the opening.
      leaf(at(open ? length * 0.86 : 0, face + 25), u, length)
    }
    const box = new THREE.Mesh(new THREE.BoxGeometry(length / 1000, tall, (door.wallMm + 60) / 1000), new THREE.MeshBasicMaterial({ visible: false }))
    const middle = world({ ...at(length / 2, 0), z: (door.sillMm + top) / 2 })
    box.position.copy(middle)
    box.rotation.y = -Math.atan2(u.y, u.x)
    box.name = 'door'
    box.userData.door = door.id
    group.add(box)
    const name = door.name || setup.doorways?.find((d) => d.id === door.id)?.name || ''
    doors.push({ id: door.id, name, open, hit: box, at: world({ ...at(length / 2, 0), z: top }) })
  }

  const device = (id: string, at: { x: number; y: number }) => !options.hidden.includes(id) && near(at)

  /** A slab facing +z, at an opening's place, turned as it is. */
  const facing = (o: Pick<FlowOpening, 'centreMm' | 'normal'>) => {
    const holder = new THREE.Group()
    const n = new THREE.Vector3(o.normal.x, o.normal.z, o.normal.y).normalize()
    holder.position.copy(world(o.centreMm))
    // A tilted jet leaves a grille that is upright: the face goes by the wall, the louvres by the tilt.
    const wall = Math.hypot(o.normal.x, o.normal.y) > 0.3 ? new THREE.Vector3(o.normal.x, 0, o.normal.y).normalize() : n
    holder.lookAt(holder.position.clone().add(wall))
    return { holder, tilt: Math.abs(wall.y) < 0.5 ? Math.asin(Math.max(-1, Math.min(1, n.y))) : 0 }
  }
  const slab = (w: number, h: number, d: number, material: THREE.Material, x = 0, y = 0, z = 0) => {
    const made = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material)
    made.position.set(x, y, z)
    return made
  }

  const bodies = setup.bodies ?? []
  /** Devices drawn as they look, whose openings then are only marked on them. */
  const shaped = new Set(bodies.map((b) => b.id))
  const named = new Set<string>()

  const units = new Set(setup.openings.flatMap((o) => (o.id.endsWith(':return') ? [o.id.slice(0, -':return'.length)] : [])))
  for (const o of setup.openings) {
    const owner = o.deviceId ?? o.id.replace(/:return$/, '')
    if (!device(owner, o.centreMm) || isIdle(setup, o)) continue
    // The exhaust of equipment gives off heat: warm.
    const colour = o.kind === 'return' ? RETURN : o.gear ? HEAT : SUPPLY
    const { holder } = facing(o)
    const [w, h] = [o.widthMm / 1000, o.heightMm / 1000]
    const rim = Math.min(o.gear ? 0.008 : 0.03, Math.min(w, h) * 0.12)
    const frame = lit(colour)
    const on = shaped.has(owner)
    const out = on ? 0.006 : 0
    if (!on) holder.add(slab(w, h, 0.008, lit(new THREE.Color(colour).multiplyScalar(0.4).getHex(), 0.3), 0, 0, 0.004))
    const deep = on ? 0.008 : 0.035
    for (const side of [-1, 1]) holder.add(slab(w + rim, rim, deep, frame, 0, (side * h) / 2, deep / 2 + out), slab(rim, h + rim, deep, frame, (side * w) / 2, 0, deep / 2 + out))
    // The way the jet leaves, as the grille sees it: up or down, and to the side.
    const jet = new THREE.Vector3(o.normal.x, o.normal.z, o.normal.y).applyQuaternion(holder.quaternion.clone().invert())
    const tilt = Math.atan2(jet.y, jet.z)
    const yaw = Math.atan2(jet.x, jet.z)
    const short = Math.min(w, h)
    const count = o.gear ? 0 : Math.max(2, Math.min(6, Math.round(short / 0.07)))
    for (let i = 1; i < count; i++) {
      const at = (i / count - 0.5) * short
      // Louvres across a supply, a grid of bars across a return.
      if (o.kind === 'supply') {
        const louvre = w >= h ? slab(w - rim, 0.012, 0.045, frame, 0, at, 0.022 + out) : slab(0.012, h - rim, 0.045, frame, at, 0, 0.022 + out)
        if (w >= h) louvre.rotation.x = -tilt
        else louvre.rotation.y = yaw
        holder.add(louvre)
      } else if (!on) holder.add(w >= h ? slab(w - rim, 0.008, 0.01, frame, 0, at, 0.015) : slab(0.008, h - rim, 0.01, frame, at, 0, 0.015))
    }
    // The vanes behind the louvres, turned to the side.
    if (o.kind === 'supply' && !o.gear && w >= h && Math.abs(yaw) > 0.02)
      for (let i = 1; i < 5; i++) {
        const vane = slab(0.008, h - rim, 0.04, frame, (i / 5 - 0.5) * w, 0, 0.022 + out)
        vane.rotation.y = yaw
        holder.add(vane)
      }
    if (o.kind === 'return' && !on) for (let i = 1; i < 5; i++) holder.add(w >= h ? slab(0.008, h - rim, 0.01, frame, (i / 5 - 0.5) * w, 0, 0.016) : slab(w - rim, 0.008, 0.01, frame, 0, (i / 5 - 0.5) * h, 0.016))
    group.add(holder)
    if (o.kind === 'supply' && o.flowM3s > 0) {
      // An arrow along the jet.
      const from = world(o.centreMm)
      const way = new THREE.Vector3(o.normal.x, o.normal.z, o.normal.y).normalize()
      const to = from.clone().addScaledVector(way, 0.25)
      const across = new THREE.Vector3().crossVectors(way, Math.abs(way.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize()
      group.add(lines([from, to, ...[-1, 1].flatMap((s) => [to, to.clone().addScaledVector(way, -0.06).addScaledVector(across, s * 0.035)])], colour, 0.8))
    }
    // The casing of an air conditioner not drawn as it looks: from the wall behind its mouth up to its intake.
    if (units.has(o.id) && !on) {
      const intake = setup.openings.find((r) => r.id === `${o.id}:return`)!
      const out = new THREE.Vector2(o.normal.x, o.normal.y).normalize()
      const reach = Math.hypot(o.centreMm.x - intake.centreMm.x, o.centreMm.y - intake.centreMm.y) * 2
      const tall = Math.abs(intake.centreMm.z - o.centreMm.z) / 0.88
      const casing = new THREE.BoxGeometry(intake.widthMm >= intake.heightMm && Math.abs(out.y) > 0.5 ? intake.widthMm / 1000 : reach / 1000, tall / 1000, Math.abs(out.y) > 0.5 ? reach / 1000 : intake.heightMm / 1000)
      const at = world({ x: intake.centreMm.x, y: intake.centreMm.y, z: intake.centreMm.z - tall / 2 })
      const body = new THREE.Mesh(casing, new THREE.MeshLambertMaterial({ color: 0xc9d3e3, transparent: true, opacity: 0.42, depthWrite: false }))
      const outline = new THREE.LineSegments(new THREE.EdgesGeometry(casing), new THREE.LineBasicMaterial({ color: 0xdbe4f2 }))
      body.position.copy(at)
      outline.position.copy(at)
      group.add(body, outline)
    }
    // An intake of a unit is part of it, and has no name of its own.
    if (!o.id.endsWith(':return')) {
      named.add(owner)
      labels.push({ text: o.name, colour, at: world(o.centreMm) })
    }
  }

  for (const body of bodies) if (device(body.id, body.centreMm)) addBody(body)
  function addBody(body: FlowBody) {
    const byFinish = new Map<string, THREE.Vector3[]>()
    for (const part of body.solids) {
      const points = byFinish.get(part.finish ?? '') ?? []
      if (!points.length) byFinish.set(part.finish ?? '', points)
      for (const corner of slabCorners(part)) points.push(world(corner))
    }
    for (const [finish, points] of byFinish) {
      const geometry = new THREE.BufferGeometry().setFromPoints(points)
      geometry.computeVertexNormals()
      const clear = finish === 'glass'
      group.add(new THREE.Mesh(geometry, new THREE.MeshLambertMaterial({ color: FINISHES[finish] ?? CASE, side: THREE.DoubleSide, transparent: clear, opacity: clear ? 0.3 : 1, depthWrite: !clear })))
      group.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), new THREE.LineBasicMaterial({ color: 0x1b2333, transparent: true, opacity: 0.5 })))
    }
    if (body.outdoors) {
      // Its hot air leaving the building.
      const from = world(body.outdoors.centreMm)
      const way = new THREE.Vector3(body.outdoors.direction.x, body.outdoors.direction.z, body.outdoors.direction.y).normalize()
      const across = new THREE.Vector3().crossVectors(way, new THREE.Vector3(0, 1, 0)).normalize()
      const points = [-0.12, 0, 0.12].flatMap((s) => {
        const start = from.clone().addScaledVector(across, s)
        const end = start.clone().addScaledVector(way, 0.35)
        return [start, end, ...[-1, 1].flatMap((k) => [end, end.clone().addScaledVector(way, -0.07).addScaledVector(across, k * 0.04)])]
      })
      group.add(lines(points, HEAT))
    }
    if (!named.has(body.id)) labels.push({ text: body.name, colour: CASE, at: world({ x: body.centreMm.x, y: body.centreMm.y, z: Math.max(...body.solids.map((s) => s.top)) }) })
  }

  for (const fan of setup.fans) if (device(fan.deviceId ?? fan.id, fan.centreMm)) (fan.style ? addRoomFan : addFan)(fan)

  /** A rotor of `count` blades `radius` long, its axis z. */
  function rotorOf(radius: number, count: number, material: THREE.Material, deep = 0.09): THREE.Group {
    const rotor = new THREE.Group()
    const blade = new THREE.Shape()
    blade.moveTo(radius * 0.14, -radius * 0.05)
    blade.bezierCurveTo(radius * 0.4, -radius * 0.17, radius * 0.95, -radius * 0.17, radius, 0)
    blade.bezierCurveTo(radius * 0.95, radius * 0.13, radius * 0.4, radius * 0.1, radius * 0.14, radius * 0.05)
    const flat = new THREE.ShapeGeometry(blade, 16)
    for (let i = 0; i < count; i++) {
      const turn = new THREE.Group()
      turn.rotation.z = (i * Math.PI * 2) / count
      const made = new THREE.Mesh(flat, material)
      made.rotation.x = 0.22
      // A room fan's blades are broad.
      if (count < 4) made.scale.y = 1.9
      turn.add(made)
      rotor.add(turn)
    }
    rotor.add(new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.17, radius * 0.17, deep, 24).rotateX(Math.PI / 2), material))
    return rotor
  }

  /**
   * A pedestal, desk, tower or box fan: what it stands on, and its head, which turns about the
   * upright through `centreMm` when it oscillates. Its blades turn while it is on; off, it is grey.
   */
  function addRoomFan(fan: FlowFan) {
    const at = world(fan.centreMm)
    const foot = (fan.footMm ?? 0) / 1000
    const radius = fan.radiusMm / 1000
    const colour = fan.off ? 0x6b7488 : FAN
    const metal = lit(colour, fan.off ? 0.1 : 0.3)
    const body = new THREE.MeshLambertMaterial({ color: fan.off ? 0x596276 : CASE })
    const wire = new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: fan.off ? 0.35 : 0.65 })
    const level = new THREE.Vector3(fan.direction.x, 0, fan.direction.y).normalize()
    const axis = new THREE.Vector3(fan.direction.x, fan.direction.z, fan.direction.y).normalize()
    const post = (r: number, from: number, to: number, x = at.x, z = at.z, material: THREE.Material = body) => {
      if (to - from < 0.005) return
      const made = new THREE.Mesh(new THREE.CylinderGeometry(r, r, to - from, 24), material)
      made.position.set(x, (from + to) / 2, z)
      group.add(made)
    }

    // The head, in two: turned about the upright (`head`), and tipped to blow along its direction.
    const head = new THREE.Group()
    head.position.copy(at)
    const tipped = new THREE.Group()
    // Turned about the upright and then tipped, so that its own across stays level however it faces.
    tipped.rotation.set(-Math.asin(axis.y), Math.atan2(level.x, level.z), 0, 'YXZ')
    head.add(tipped)
    group.add(head)

    /** How far in front of the pivot its face is. */
    let face = radius * 0.3
    if (fan.style === 'tower') {
      const tall = (fan.tallMm ?? 600) / 1000
      // Its column, from its foot to a little over its slot; the slot is what turns.
      const top = at.y + tall * 0.6
      const wide = radius * 1.7
      post(wide * 1.3, foot, foot + 0.03)
      const column = new THREE.Mesh(new THREE.CylinderGeometry(wide, wide, top - foot - 0.03, 32), body)
      column.position.y = (top + foot + 0.03) / 2 - at.y
      head.add(column)
      face = wide + 0.004
      tipped.add(slab(radius * 2, tall, 0.006, new THREE.MeshBasicMaterial({ color: 0x1b2333 }), 0, 0, face - 0.002))
      const bars = Math.round(tall / 0.035)
      for (let i = 0; i <= bars; i++) tipped.add(slab(radius * 2, 0.006, 0.006, metal, 0, (i / bars - 0.5) * tall, face + 0.002))
    } else {
      const guard = radius * (fan.style === 'box' ? 1.16 : 1.12)
      const deep = fan.style === 'box' ? 0.13 : radius * 0.5
      if (fan.style === 'box') {
        const frame = guard * 1.02
        for (const side of [-1, 1]) tipped.add(slab(frame * 2, 0.035, deep, body, 0, side * frame, 0), slab(0.035, frame * 2, deep, body, side * frame, 0, 0))
        for (let i = -3; i <= 3; i++) tipped.add(slab(frame * 2, 0.005, 0.005, wire, 0, (i / 3.6) * frame, deep / 2))
        for (const side of [-1, 1]) {
          const x = at.x - level.z * side * radius * 0.85
          const z = at.z + level.x * side * radius * 0.85
          const stand = slab(0.05, 0.03, 0.22, body, x, foot + 0.015, z)
          stand.rotation.y = Math.atan2(level.x, level.z)
          group.add(stand)
        }
        face = deep / 2
      } else {
        for (const [r, z] of [[guard, 0], [guard * 0.66, deep * 0.28], [guard * 0.66, -deep * 0.28]]) {
          const ring = new THREE.Mesh(new THREE.TorusGeometry(r, r === guard ? 0.007 : 0.003, 8, 48), wire)
          ring.position.z = z
          tipped.add(ring)
        }
        const spokes = Array.from({ length: 16 }, (_, i) => {
          const [c, s] = [Math.cos((i * Math.PI) / 8), Math.sin((i * Math.PI) / 8)]
          return [new THREE.Vector3(c * radius * 0.2, s * radius * 0.2, deep * 0.34), new THREE.Vector3(c * guard, s * guard, 0)]
        })
        tipped.add(lines(spokes.flat(), colour, 0.55))
        const motor = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.3, radius * 0.24, radius * 0.55, 24).rotateX(Math.PI / 2), body)
        motor.position.z = -radius * 0.45
        tipped.add(motor)
        face = deep * 0.34
        // The pole stands back from the head's middle, under the motor.
        const back = guard * (fan.style === 'desk' ? 0.32 : 0.36)
        const [x, z] = [at.x - level.x * back, at.z - level.z * back]
        const join = at.y - guard * 0.3
        post(guard * (fan.style === 'desk' ? 0.62 : 0.8), foot, foot + 0.03, at.x, at.z)
        post(fan.style === 'desk' ? 0.024 : 0.017, foot + 0.03, join, x, z)
      }
      const rotor = rotorOf(radius * 0.92, fan.style === 'box' ? 5 : 3, metal, 0.05)
      tipped.add(rotor)
      if (!fan.off) rotors.push(rotor)
    }

    if (!fan.off) {
      // The way it blows: an arrow out of its face, turning with its head.
      const from = face + 0.04
      const to = from + 0.24
      tipped.add(lines([new THREE.Vector3(0, 0, from), new THREE.Vector3(0, 0, to), ...[-1, 1].flatMap((s) => [new THREE.Vector3(0, 0, to), new THREE.Vector3(s * 0.035, 0, to - 0.06)])], FAN, 0.9))
      if (fan.sweepDeg) {
        swings.push({ head, deg: fan.sweepDeg })
        // The arc it sweeps, dashed, level with its middle.
        const reach = Math.max(radius * 2, 0.35)
        const heading = Math.atan2(fan.direction.y, fan.direction.x)
        const arc = Array.from({ length: 33 }, (_, i) => {
          const a = heading + ((i / 32 - 0.5) * fan.sweepDeg! * Math.PI) / 180
          return new THREE.Vector3(at.x + Math.cos(a) * reach, at.y, at.z + Math.sin(a) * reach)
        })
        const dashed = new THREE.Line(new THREE.BufferGeometry().setFromPoints(arc), new THREE.LineDashedMaterial({ color: FAN, dashSize: 0.05, gapSize: 0.035, transparent: true, opacity: 0.7 }))
        dashed.computeLineDistances()
        group.add(dashed)
      }
    }
    labels.push({ text: fan.name, colour, at: at.clone().setY(at.y + (fan.tallMm ? fan.tallMm / 2000 : radius * 1.15)) })
  }

  function addFan(fan: FlowFan) {
    const at = world(fan.centreMm)
    const axis = new THREE.Vector3(fan.direction.x, fan.direction.z, fan.direction.y).normalize()
    const radius = fan.radiusMm / 1000
    const metal = lit(FAN, 0.3)
    // Built flat in x, y, its axis z, then turned to blow along its direction.
    const holder = new THREE.Group()
    holder.position.copy(at)
    holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis)
    holder.add(new THREE.Mesh(new THREE.TorusGeometry(radius * 1.04, 0.008, 8, 64), new THREE.MeshBasicMaterial({ color: FAN, transparent: true, opacity: 0.4 })))
    const rotor = rotorOf(radius, 4, metal)
    holder.add(rotor)
    rotors.push(rotor)
    group.add(holder)
    // Hung from the ceiling when it blows down.
    if (axis.y < -0.9 && H - at.y > 0.05) {
      const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, H - at.y, 8), metal)
      rod.position.set(at.x, (H + at.y) / 2, at.z)
      group.add(rod)
    }
    labels.push({ text: fan.name, colour: FAN, at })
  }

  // What is drawn as it looks has no fins of its own, and the air behind a condenser is only air.
  for (const heat of setup.heat) if (device(heat.deviceId ?? heat.id, heat.centreMm) && !shaped.has(heat.deviceId ?? heat.id)) addHeat(heat)
  function addHeat(heat: FlowHeat) {
    const [w, d, h] = [heat.sizeMm.x / 1000, heat.sizeMm.y / 1000, heat.sizeMm.z / 1000]
    const holder = new THREE.Group()
    holder.position.copy(world(heat.centreMm))
    const warm = lit(HEAT, 0.35)
    // Fins side by side along the longer side.
    const long = Math.max(w, d)
    const fins = Math.max(3, Math.min(14, Math.round(long / 0.08)))
    for (let i = 0; i < fins; i++) {
      const at = ((i + 0.5) / fins - 0.5) * long
      holder.add(w >= d ? slab((long / fins) * 0.55, h, d, warm, at, 0, 0) : slab(w, h, (long / fins) * 0.55, warm, 0, 0, at))
    }
    const box = new THREE.BoxGeometry(w, h, d)
    holder.add(new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: HEAT, transparent: true, opacity: 0.6 })))
    box.dispose()
    group.add(holder)
    labels.push({ text: heat.name, colour: HEAT, at: world({ x: heat.centreMm.x, y: heat.centreMm.y, z: heat.centreMm.z + heat.sizeMm.z / 2 }) })
  }

  const face = (eye: THREE.Vector3, above = false) => {
    paint.polygonOffset = eye.y < 0
    if (see !== 'auto') return
    const from = { x: eye.x * 1000 + centre.x, y: eye.z * 1000 + centre.y }
    for (const wall of walls) {
      const down = !above && inTheWay(wall.facing, from)
      for (const part of wall.full) part.visible = !down
      for (const part of wall.cut) part.visible = down
    }
  }
  return { group, rotors, swings, labels, doors, face }
}
