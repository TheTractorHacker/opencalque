import type { FlowFan, FlowHeat, FlowOpening, FlowSetup } from '@opencalque/homeos/flow-types'
import * as THREE from 'three'
import { inPolygon } from './setup'

/*
 * The room and what stands in it. The plan's (x, y) and the height above the floor are three.js's
 * (x, height, y), in metres from the middle of the room. The walls whose inner face the eye sees
 * are drawn solid, those between the eye and the room as little more than their edges; or all of
 * them clear, or all solid. Of a whole home every room's walls are drawn, open doorways cut through.
 */

export const SUPPLY = 0x4fc3f7
export const RETURN = 0xf06292
export const FAN = 0xb39ddb
export const HEAT = 0xff8a50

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

export interface Room {
  group: THREE.Group
  rotors: THREE.Object3D[]
  labels: Label[]
  /** Called as the eye moves. */
  face: (eye: THREE.Vector3) => void
}

/** The outlines and holes of what is drawn: a whole home's rooms (or the one isolated), else the one room. */
export function shownRooms(setup: FlowSetup, isolatedRoom: string | null): { id: string; outline: P2[]; holes: P2[][] }[] {
  if (!setup.rooms?.length) return [{ id: '', outline: setup.outline, holes: setup.holes }]
  const one = setup.rooms.filter((r) => r.id === isolatedRoom)
  return one.length ? one : setup.rooms
}

type P2 = { x: number; y: number }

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
  const labels: Label[] = []
  const H = setup.heightMm / 1000
  const world = (p: { x: number; y: number; z?: number }) => new THREE.Vector3((p.x - centre.x) / 1000, (p.z ?? 0) / 1000, (p.y - centre.y) / 1000)
  const rooms = shownRooms(setup, options.isolatedRoom)
  const isolated = !!setup.rooms?.some((r) => r.id === options.isolatedRoom)
  /** Whether a point of the plan is in what is drawn; a little outside counts, for what hangs on a wall. */
  const near = (p: P2) => !isolated || [[0, 0], [60, 0], [-60, 0], [0, 60], [0, -60]].some(([x, y]) => rooms.some((r) => inPolygon({ x: p.x + x, y: p.y + y }, r.outline)))
  const lines = (points: THREE.Vector3[], colour: number, opacity = 1) => new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: colour, transparent: opacity < 1, opacity }))
  const flat = (ring: P2[]) => ring.map((p) => new THREE.Vector2((p.x - centre.x) / 1000, (p.y - centre.y) / 1000))

  const walls: { normal: THREE.Vector3; point: THREE.Vector3; edge: THREE.LineBasicMaterial }[] = []
  const see = options.walls
  // Solid walls hide what is behind them; the others are seen through.
  const back = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: see !== 'solid', opacity: see === 'clear' ? 0.1 : see === 'solid' ? 1 : 0.62, depthWrite: see === 'solid', side: see === 'solid' ? THREE.DoubleSide : THREE.FrontSide })
  const front = new THREE.MeshBasicMaterial({ color: 0x8fa3c0, transparent: true, opacity: see === 'solid' ? 0 : 0.025, depthWrite: false, side: THREE.BackSide })
  const low = new THREE.Color(0x222d40)
  const high = new THREE.Color(0x3a4a66)

  for (const room of rooms) {
    const shape = new THREE.Shape(flat(room.outline))
    shape.holes = room.holes.map((hole) => new THREE.Path(flat(hole)))
    // A shape lies in x, y: turned a quarter about x, its y is the plan's, which is z here.
    const sheet = new THREE.ShapeGeometry(shape).rotateX(Math.PI / 2)
    if (options.showFloor) {
      const floor = new THREE.Mesh(sheet, new THREE.MeshBasicMaterial({ color: 0x1d2737, side: THREE.DoubleSide }))
      floor.position.y = -0.004
      group.add(floor)
    }
    if (options.showCeiling) {
      const ceiling = new THREE.Mesh(options.showFloor ? sheet.clone() : sheet, new THREE.MeshBasicMaterial({ color: 0x55688c, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false }))
      ceiling.position.y = H
      ceiling.name = 'ceiling'
      ceiling.renderOrder = 6
      group.add(ceiling)
    }
    if (!options.showFloor && !options.showCeiling) sheet.dispose()

    const rings = [room.outline, ...room.holes]
    // A grid of half metres, from the room's left and top.
    const grid: THREE.Vector3[] = []
    for (const axis of ['x', 'y'] as const) {
      const values = room.outline.map((p) => p[axis])
      for (let at = Math.min(...values) + 500; at < Math.max(...values) - 1; at += 500) {
        for (const [from, to] of across(rings, axis, at)) grid.push(world(axis === 'x' ? { x: at, y: from } : { x: from, y: at }), world(axis === 'x' ? { x: at, y: to } : { x: to, y: at }))
      }
    }
    if (options.showFloor) group.add(lines(grid, 0x33425a))

    for (const ring of rings) {
      ring.forEach((from, i) => {
        const to = ring[(i + 1) % ring.length]
        const length = Math.hypot(to.x - from.x, to.y - from.y)
        if (length < 1) return
        let n = { x: -(to.y - from.y) / length, y: (to.x - from.x) / length }
        const mid = { x: (from.x + to.x) / 2 + n.x, y: (from.y + to.y) / 2 + n.y }
        const inside = inPolygon(mid, room.outline) && !room.holes.some((hole) => inPolygon(mid, hole))
        // Wound so that the front of each wall is the face the room sees.
        const [a, b] = inside ? [from, to] : [to, from]
        if (!inside) n = { x: -n.x, y: -n.y }
        const panels = wallPanels(a, b, setup.heightMm, setup.doorways ?? [])
        const point = (t: number, z: number) => world({ x: a.x + ((b.x - a.x) * t) / length, y: a.y + ((b.y - a.y) * t) / length, z })
        const corners: THREE.Vector3[] = []
        const shades: number[] = []
        for (const p of panels) {
          const quad = [point(p.from, p.low), point(p.to, p.low), point(p.to, p.high), point(p.from, p.low), point(p.to, p.high), point(p.from, p.high)]
          corners.push(...quad)
          for (const q of quad) {
            const c = low.clone().lerp(high, q.y / H)
            shades.push(c.r, c.g, c.b)
          }
        }
        const geometry = new THREE.BufferGeometry().setFromPoints(corners)
        geometry.setAttribute('color', new THREE.Float32BufferAttribute(shades, 3))
        const solid = new THREE.Mesh(geometry, back)
        const clear = new THREE.Mesh(geometry, front)
        solid.renderOrder = clear.renderOrder = -1
        const edge = new THREE.LineBasicMaterial({ color: 0x8296b8, transparent: true, opacity: 0.3 })
        const top = panels.filter((p) => p.high === setup.heightMm).flatMap((p) => [point(p.from, p.high), point(p.to, p.high)])
        const floor = panels.filter((p) => p.low === 0).flatMap((p) => [point(p.from, 0), point(p.to, 0)])
        group.add(solid, clear, new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([...top, point(0, 0), point(0, setup.heightMm), point(length, 0), point(length, setup.heightMm)]), edge), lines(floor, 0x66799a))
        walls.push({ normal: new THREE.Vector3(n.x, 0, n.y), point: point(0, 0), edge })
      })
    }
  }

  // Doorways: a frame round each, and the leaf in it when it is shut.
  for (const door of setup.doorways ?? []) {
    const mid = { x: (door.a.x + door.b.x) / 2, y: (door.a.y + door.b.y) / 2 }
    const length = Math.hypot(door.b.x - door.a.x, door.b.y - door.a.y)
    if (length < 1) continue
    const n = { x: -(door.b.y - door.a.y) / length, y: (door.b.x - door.a.x) / length }
    const reach = door.wallMm / 2 + 120
    if (isolated && !near({ x: mid.x + n.x * reach, y: mid.y + n.y * reach }) && !near({ x: mid.x - n.x * reach, y: mid.y - n.y * reach })) continue
    const at = (p: P2, z: number) => world({ x: p.x, y: p.y, z })
    const [b0, b1, t0, t1] = [at(door.a, door.sillMm), at(door.b, door.sillMm), at(door.a, door.sillMm + door.heightMm), at(door.b, door.sillMm + door.heightMm)]
    group.add(lines([b0, t0, t0, t1, t1, b1, b1, b0], door.open ? 0x7fe0c0 : 0xd9b074))
    if (door.open) continue
    const leaf = new THREE.Mesh(new THREE.BufferGeometry().setFromPoints([b0, b1, t1, b0, t1, t0]), new THREE.MeshBasicMaterial({ color: 0xd9b074, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false }))
    leaf.renderOrder = -1
    group.add(leaf)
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

  const units = new Set(setup.openings.flatMap((o) => (o.id.endsWith(':return') ? [o.id.slice(0, -':return'.length)] : [])))
  for (const o of setup.openings) {
    const owner = o.deviceId ?? o.id.replace(/:return$/, '')
    if (!device(owner, o.centreMm)) continue
    const colour = o.kind === 'supply' ? SUPPLY : RETURN
    const { holder, tilt } = facing(o)
    const [w, h] = [o.widthMm / 1000, o.heightMm / 1000]
    const rim = Math.min(0.03, Math.min(w, h) * 0.12)
    const frame = lit(colour)
    holder.add(slab(w, h, 0.008, lit(new THREE.Color(colour).multiplyScalar(0.4).getHex(), 0.3), 0, 0, 0.004))
    for (const side of [-1, 1]) holder.add(slab(w + rim, rim, 0.035, frame, 0, (side * h) / 2, 0.018), slab(rim, h + rim, 0.035, frame, (side * w) / 2, 0, 0.018))
    const short = Math.min(w, h)
    const count = Math.max(2, Math.min(6, Math.round(short / 0.07)))
    for (let i = 1; i < count; i++) {
      const at = (i / count - 0.5) * short
      // Louvres across a supply, a grid of bars across a return.
      if (o.kind === 'supply') {
        const louvre = w >= h ? slab(w - rim, 0.012, 0.045, frame, 0, at, 0.022) : slab(0.012, h - rim, 0.045, frame, at, 0, 0.022)
        if (w >= h) louvre.rotation.x = -tilt
        holder.add(louvre)
      } else holder.add(w >= h ? slab(w - rim, 0.008, 0.01, frame, 0, at, 0.015) : slab(0.008, h - rim, 0.01, frame, at, 0, 0.015))
    }
    if (o.kind === 'return') for (let i = 1; i < 5; i++) holder.add(w >= h ? slab(0.008, h - rim, 0.01, frame, (i / 5 - 0.5) * w, 0, 0.016) : slab(w - rim, 0.008, 0.01, frame, 0, (i / 5 - 0.5) * h, 0.016))
    group.add(holder)
    // The casing of an air conditioner: from the wall behind its mouth up to its intake.
    if (units.has(o.id)) {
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
    if (!o.id.endsWith(':return')) labels.push({ text: o.name, colour, at: world(o.centreMm) })
  }

  for (const fan of setup.fans) if (device(fan.deviceId ?? fan.id, fan.centreMm)) addFan(fan)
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
    const rotor = new THREE.Group()
    const blade = new THREE.Shape()
    blade.moveTo(radius * 0.14, -radius * 0.05)
    blade.bezierCurveTo(radius * 0.4, -radius * 0.17, radius * 0.95, -radius * 0.17, radius, 0)
    blade.bezierCurveTo(radius * 0.95, radius * 0.13, radius * 0.4, radius * 0.1, radius * 0.14, radius * 0.05)
    const flat = new THREE.ShapeGeometry(blade, 16)
    for (let i = 0; i < 4; i++) {
      const turn = new THREE.Group()
      turn.rotation.z = (i * Math.PI) / 2
      const made = new THREE.Mesh(flat, metal)
      made.rotation.x = 0.22
      turn.add(made)
      rotor.add(turn)
    }
    rotor.add(new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.17, radius * 0.17, 0.09, 24).rotateX(Math.PI / 2), metal))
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

  for (const heat of setup.heat) if (device(heat.deviceId ?? heat.id, heat.centreMm)) addHeat(heat)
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

  const toEye = new THREE.Vector3()
  const face = (eye: THREE.Vector3) => {
    for (const wall of walls) wall.edge.opacity = see === 'solid' || toEye.subVectors(eye, wall.point).dot(wall.normal) > 0 ? 0.85 : 0.2
  }
  return { group, rotors, labels, face }
}
