import { add, applyTransform, inverseTransform, scale, type Vec2 } from '../geometry'
import type { Op } from '../ops'
import type { Registry } from '../registry'
import { roomAt } from '../rooms'
import type { Document, NodeOf } from '../schema'
import { courseOf, distToBody, middleAcross, tidy, type Wall } from './course'
import { faceFrame, isEndFace, mountAt, mountedOn, mountOf, type MountFace, type Mounting } from './mount'
import { hostWall, openingSpan, wallOpenings } from './openings'
import { wallIndex, wallsOver } from './spatial'

/*
 * Units that go through a wall (`ParametricKind.through`: a window air conditioner). Mounted on the
 * face of a wall as anything fixed on it is, their body reaches back through it. Put in front of a
 * window, one sits on its sill, within it, and goes along when the window is moved; nothing ties
 * the two but where they are. 3D cuts the wall and the window round it (`massing`).
 */

type Item = NodeOf<'parametric'>

/** The window a unit is in: the wall it is on, and the stretch and heights of the window. */
export interface UnitWindow {
  window: Item
  wall: Wall
  mounting: Mounting
  /** Along the wall's line from `a`, in mm. */
  from: number
  to: number
  sill: number
  height: number
}

const stretchOf = (wall: Wall, window: Item, registry: Registry): [number, number] | null => {
  const span = openingSpan(window, registry)
  if (!span) return null
  const course = courseOf(wall)
  const [p, q] = span.map((point) => course.project(point).along)
  return [Math.min(p, q), Math.max(p, q)]
}

/** The window a unit that goes through walls is in front of, along the wall it is on; null for none. */
export function windowOfUnit(doc: Document, unit: Item, registry: Registry): UnitWindow | null {
  if (!registry.parametric.get(unit.kind)?.through) return null
  const mounting = mountedOn(doc, unit, registry)
  if (!mounting || isEndFace(mounting.face)) return null
  for (const { node } of wallOpenings(doc, mounting.wall, registry)) {
    const kind = registry.parametric.get(node.kind)
    const stretch = stretchOf(mounting.wall, node, registry)
    if (!kind?.sill || !stretch || mounting.along < stretch[0] || mounting.along > stretch[1]) continue
    const props = registry.resolveProps(kind, node.props)
    return { window: node, wall: mounting.wall, mounting, from: stretch[0], to: stretch[1], sill: Math.max(0, Number(props[kind.sill]) || 0), height: Number(props.height) || 0 }
  }
  return null
}

/**
 * Where a unit goes through walls goes when `p` (the pointer) is in front of a window, within its
 * stretch and `reach` mm of its wall: at the pointer along it, not at a step of the grid, which zoomed
 * out is wider than the window and would carry the unit past it. Null when `p` is at no window.
 */
export function windowPlaceAt(doc: Document, parentId: string, registry: Registry, unit: { kind: string; props: Record<string, unknown>; flipX?: boolean }, p: Vec2, reach: number): { x: number; y: number; rotation: number } | null {
  const mount = mountOf({ type: 'parametric', ...unit } as Item, registry)
  if (!mount || !registry.parametric.get(unit.kind)?.through) return null
  let best: { wall: Wall; along: number; face: MountFace } | null = null
  let nearest = reach
  for (const wall of wallsOver(wallIndex(doc, parentId), p, reach)) {
    const away = distToBody(p, wall)
    if (away > nearest) continue
    const { along, across } = courseOf(wall).project(p)
    const inFront = wallOpenings(doc, wall, registry).some(({ node }) => {
      const stretch = registry.parametric.get(node.kind)?.sill ? stretchOf(wall, node, registry) : null
      return !!stretch && along >= stretch[0] && along <= stretch[1]
    })
    if (inFront) [best, nearest] = [{ wall, along, face: across >= middleAcross(wall) ? 'right' : 'left' }, away]
  }
  return best && mountAt(unit, mount, best.wall, best.face, Math.round(best.along), 0)
}

/**
 * The height (`z`) a unit in a window has to take to stand on its sill, when it does not: one drawn
 * before units were seated, or raised by hand. Null when it is on it, or in no window.
 */
export function offSill(doc: Document, unit: Item, registry: Registry): number | null {
  const found = windowOfUnit(doc, unit, registry)
  if (!found) return null
  const z = onSill(unit, registry, found.sill)
  return Math.abs((unit.z ?? mountOf(unit, registry)?.height ?? 0) - z) > 1 ? z : null
}

/** The height a unit's `z` takes to stand on a sill: to its centre or its underside, as its kind measures. */
function onSill(unit: Item, registry: Registry, sill: number): number {
  const kind = registry.parametric.get(unit.kind)!
  const tall = kind.height?.(registry.resolveProps(kind, unit.props)) ?? 0
  return tidy(sill + (mountOf(unit, registry)?.measured === 'bottom' ? 0 : tall / 2))
}

/** How far out of a face of a wall, in mm, the room on that side is looked for. */
const INTO_ROOM = 50

/**
 * The side of a wall that is indoors at `along`: the one with a space the walls close in front of
 * it, when the other has none. Null when both sides are rooms, or neither.
 */
function indoorFace(doc: Document, wall: Wall, along: number): MountFace | null {
  const [left, right] = (['left', 'right'] as const).map((face) => {
    const { at, out } = faceFrame(wall, face, along)
    return roomAt(doc, wall.parent, add(at, scale(out, INTO_ROOM))) !== null
  })
  return left === right ? null : left ? 'left' : 'right'
}

const centreOf = (window: Item, registry: Registry): Vec2 => {
  const span = openingSpan(window, registry)!
  return { x: (span[0].x + span[1].x) / 2, y: (span[0].y + span[1].y) / 2 }
}

const sillOf = (window: Item, registry: Registry): number => {
  const kind = registry.parametric.get(window.kind)!
  return Math.max(0, Number(registry.resolveProps(kind, window.props)[kind.sill!]) || 0)
}

/**
 * The operations that seat units in windows they are put in front of. A unit that comes into a
 * window faces indoors (`indoorFace`); slid or turned over within it, it stays on the side it is put.
 */
export function throughFollowOps(before: Document, after: Document, ops: Op[], registry: Registry): Op[] {
  const out: Op[] = []
  const changed = new Set<string>()
  for (const op of ops) {
    if (op.op === 'update_node') changed.add(op.id)
    else if (op.op === 'add_node' && typeof op.node.id === 'string') changed.add(op.node.id)
  }
  for (const id of changed) {
    const now = after.nodes[id]
    const old = before.nodes[id]
    if (now?.type !== 'parametric') continue
    const kind = registry.parametric.get(now.kind)
    if (!kind?.through || (old?.type === 'parametric' && old.x === now.x && old.y === now.y)) continue
    // Put or slid in front of a window: on its sill, within it where it is wide enough.
    const found = windowOfUnit(after, now, registry)
    if (!found) {
      // Taken out of its window and off every wall, it goes down to the floor rather than hang in the air.
      if (old?.type === 'parametric' && !mountedOn(after, now, registry) && windowOfUnit(before, old, registry)) {
        const z = onSill(now, registry, 0)
        if (z !== now.z) out.push({ op: 'update_node', id, patch: { z } })
      }
      continue
    }
    const half = (Number(kind.through(registry.resolveProps(kind, now.props)).width) || 0) / 2
    const along = found.to - found.from >= 2 * half ? Math.max(found.from + half, Math.min(found.to - half, found.mounting.along)) : (found.from + found.to) / 2
    const entering = old?.type !== 'parametric' || windowOfUnit(before, old, registry)?.window.id !== found.window.id
    const face = (entering ? indoorFace(after, found.wall, along) : null) ?? found.mounting.face
    const at = mountAt(now, mountOf(now, registry)!, found.wall, face, along, found.mounting.off)
    const z = onSill(now, registry, found.sill)
    if (Math.hypot(at.x - now.x, at.y - now.y) > 0.01 || z !== now.z) out.push({ op: 'update_node', id, patch: { x: at.x, y: at.y, rotation: at.rotation, z } })
  }
  return out
}

/**
 * The operations that keep each unit that was in a window in it, where the edit did not move the
 * unit itself: the window slid, carried with its wall, moved to another wall or given another sill.
 * `followed` is the drawing once the windows and what is fixed on walls have followed their walls.
 */
export function windowFollowOps(before: Document, followed: Document, ops: Op[], registry: Registry): Op[] {
  const changed = new Set(ops.flatMap((op) => (op.op === 'update_node' ? [op.id] : op.op === 'add_node' && typeof op.node.id === 'string' ? [op.node.id] : [])))
  const out: Op[] = []
  for (const unit of Object.values(before.nodes)) {
    if (unit.type !== 'parametric' || changed.has(unit.id) || !registry.parametric.get(unit.kind)?.through) continue
    const now = followed.nodes[unit.id]
    if (now?.type !== 'parametric') continue
    const held = windowOfUnit(before, unit, registry)
    if (!held) continue
    const window = followed.nodes[held.window.id]
    if (window?.type !== 'parametric' || !openingSpan(window, registry)) continue
    // Neither the window nor the unit touched: nothing to do.
    if (window === held.window && now === unit) continue
    const centre = centreOf(window, registry)
    const wall = hostWall(followed, window, registry)
    const on = mountedOn(followed, now, registry)
    let place: { x: number; y: number; rotation: number }
    if (wall && on?.wall.id !== wall.id) {
      // Taken to another wall: on it, indoors.
      const along = courseOf(wall).project(centre).along
      const face = indoorFace(followed, wall, along) ?? (isEndFace(held.mounting.face) ? 'right' : held.mounting.face)
      place = mountAt(now, mountOf(now, registry)!, wall, face, along, held.mounting.off)
    } else {
      // Along its own X, as far from the window's middle as it was.
      const off = inverseTransform(centre, now).x - inverseTransform(centreOf(held.window, registry), unit).x
      const at = applyTransform({ x: off, y: 0 }, now)
      place = { x: tidy(at.x), y: tidy(at.y), rotation: now.rotation ?? 0 }
    }
    const rise = sillOf(window, registry) - held.sill
    const patch: Record<string, unknown> = {}
    if (Math.hypot(place.x - now.x, place.y - now.y) > 0.01) Object.assign(patch, { x: place.x, y: place.y })
    if (place.rotation !== (now.rotation ?? 0)) patch.rotation = place.rotation
    if (rise !== 0) patch.z = tidy(Math.max(0, (unit.z ?? onSill(unit, registry, held.sill)) + rise))
    if (Object.keys(patch).length > 0) out.push({ op: 'update_node', id: unit.id, patch })
  }
  return out
}

/** The operation that turns a unit that goes through walls over to the other side of its wall; none when it is on no side of one. */
export function flipThroughOps(doc: Document, unit: Item, registry: Registry): Op[] {
  if (!registry.parametric.get(unit.kind)?.through) return []
  const on = mountedOn(doc, unit, registry)
  if (!on || isEndFace(on.face)) return []
  const at = mountAt(unit, mountOf(unit, registry)!, on.wall, on.face === 'left' ? 'right' : 'left', on.along, on.off)
  return [{ op: 'update_node', id: unit.id, patch: { x: at.x, y: at.y, rotation: at.rotation } }]
}
