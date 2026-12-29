import { courseOf, isRailing, leavesOf, openingSpan, roomRegions, wallOpenings, wallPolygons, wallSides, applyTransform, levelAbove, type Document, type Node, type NodeOf, type Registry, type Region, type Vec2 } from '@opencalque/core'
import { FAN_KINDS } from './fans'
import type { FlowDoorLeaf, FlowShell, FlowSlab } from './flow-types'

/*
 * The building as it is drawn, for the airflow picture: walls at their thickness, the floor under
 * them all, and the doors and windows as they are set. The solver reads none of it: its air is the
 * rooms and the open doorways.
 */

/* Two rules the estimate and the airflow preview both go by, so that they cannot differ. */

/** What a server is taken to draw, all given off as heat, when its drawing states no watts (assumed, no product's). */
export const ASSUMED_SERVER_W = 200

/** What is placed whose watts are no internal heat gain: coolers, heating, vents and fans. */
const NO_GAIN = new Set(['arch.aircon', 'tech.windowac', 'tech.portableac', 'tech.airhandler', 'tech.supplyvent', 'tech.returnvent', 'tech.ceilingfan', 'tech.heater', 'arch.radiator', 'arch.towelradiator', 'elec.radiator', 'arch.fireplace', ...Object.keys(FAN_KINDS)])

/** The heat a drawn thing gives the room it stands in while it runs, W; null when it gives none that is known. */
export function drawnHeatW(kind: string, watts: unknown): number | null {
  if (NO_GAIN.has(kind)) return null
  if (typeof watts === 'number' && Number.isFinite(watts) && watts > 0) return watts
  return kind === 'tech.server' ? ASSUMED_SERVER_W : null
}

/** Whether no level above has an enclosed space: an empty or roof-only level is no cover. */
export function underSky(doc: Document, level: NodeOf<'level'>): boolean {
  for (let above = levelAbove(doc, level); above; above = levelAbove(doc, above)) if (roomRegions(doc, above.id).length) return false
  return true
}

const ring = (points: Vec2[]): Vec2[] => points.map((p) => ({ x: p.x, y: p.y }))

/**
 * The stretch a door or window takes across the walls it goes through: `a` to `b` along the middle
 * of them all, from one outer face to the other `wallMm` apart, `n` the unit normal of the stretch.
 */
export function openingAcross(node: Node, walls: NodeOf<'wall'>[], registry: Registry): { a: Vec2; b: Vec2; wallMm: number; n: Vec2 } | null {
  const span = openingSpan(node, registry)
  if (!span) return null
  const [p, q] = span
  const width = Math.hypot(q.x - p.x, q.y - p.y)
  if (width < 1) return null
  const n = { x: -(q.y - p.y) / width, y: (q.x - p.x) / width }
  const c = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }
  const faces = walls.flatMap((wall) => {
    const course = courseOf(wall)
    const { along } = course.project(c)
    const { left, right } = wallSides(wall)
    return [-left, right].map((across) => {
      const face = course.offset(along, across)
      return (face.x - c.x) * n.x + (face.y - c.y) * n.y
    })
  })
  const [low, high] = [Math.min(...faces), Math.max(...faces)]
  const off = (low + high) / 2
  return { a: { x: p.x + n.x * off, y: p.y + n.y * off }, b: { x: q.x + n.x * off, y: q.y + n.y * off }, wallMm: high - low, n }
}

/** The walls each door or window of a plan is cut into: its own, and those laid against it. */
export function cutWalls(doc: Document, planId: string, registry: Registry): Map<string, NodeOf<'wall'>[]> {
  const cut = new Map<string, NodeOf<'wall'>[]>()
  for (const wall of leavesOf(doc, planId)) {
    if (wall.type !== 'wall' || isRailing(wall)) continue
    for (const { node } of wallOpenings(doc, wall, registry)) cut.set(node.id, [...(cut.get(node.id) ?? []), wall])
  }
  return cut
}

/** How a door's leaf is drawn open. */
function leafOf(node: NodeOf<'parametric'>, props: Record<string, unknown>): Pick<FlowDoorLeaf, 'leaf' | 'hinge' | 'angleDeg' | 'swing'> {
  const zero = applyTransform({ x: 0, y: 0 }, node)
  const tip = applyTransform({ x: 0, y: props.flip ? -1 : 1 }, node)
  const length = Math.hypot(tip.x - zero.x, tip.y - zero.y) || 1
  const type = String(props.type ?? 'Single')
  const leaf = node.kind !== 'arch.door' || type === 'Opening only' ? 'none' : type === 'Single' ? 'hinged' : type === 'Double' ? 'double' : 'sliding'
  return { leaf, hinge: props.hinge === 'Right' ? 'b' : 'a', angleDeg: Math.max(5, Math.min(180, Number(props.angle) || 90)), swing: { x: (tip.x - zero.x) / length, y: (tip.y - zero.y) / length } }
}

/** The footprint of the wall between `from` and `to` (mm along it), a bent wall's in short straight steps. */
function across(wall: NodeOf<'wall'>, from: number, to: number): Vec2[] {
  const course = courseOf(wall)
  const { left, right } = wallSides(wall)
  const steps = wall.bulge ? Math.max(2, Math.min(24, Math.ceil((to - from) / 250))) : 1
  const at = Array.from({ length: steps + 1 }, (_, i) => from + ((to - from) * i) / steps)
  return [...at.map((t) => course.offset(t, -left)), ...at.reverse().map((t) => course.offset(t, right))]
}

/** Whether a footprint stands on or by a ring. */
function beside(piece: Vec2[], outline: Vec2[], reachMm: number): boolean {
  const points = piece.flatMap((p, i) => {
    const q = piece[(i + 1) % piece.length]
    const steps = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 250))
    return Array.from({ length: steps }, (_, k) => ({ x: p.x + ((q.x - p.x) * k) / steps, y: p.y + ((q.y - p.y) * k) / steps }))
  })
  return outline.some((a, i) => {
    const b = outline[(i + 1) % outline.length]
    const length = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1
    return points.some((p) => {
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / length))
      return Math.hypot(p.x - a.x - (b.x - a.x) * t, p.y - a.y - (b.y - a.y) * t) <= reachMm
    })
  })
}

/** The most pieces of wall and floors read, so that a great drawing stays drawable. */
const MOST = 3000

/**
 * The shell of a plan, its walls `heightMm` high as the air is solved (one height for all). With
 * `room`, only what stands by that one room. `outdoors` are the regions under the open sky, which
 * get no floor.
 */
export function flowShell(doc: Document, planId: string, registry: Registry, heightMm: number, { room, outdoors }: { room?: Region; outdoors: Set<Region> }): FlowShell {
  const leaves = leavesOf(doc, planId)
  const near = (piece: Vec2[]) => !room || beside(piece, room.outline, 120)
  const walls: FlowSlab[] = []
  const floors: Vec2[][] = (room ? [room] : roomRegions(doc, planId).filter((r) => !outdoors.has(r))).map((r) => ring(r.outline))
  const slab = (outline: Vec2[], bottom: number, top: number) => {
    if (outline.length > 2 && top - bottom > 1) walls.push({ outline: ring(outline), bottom, top })
  }
  const taken = new Set<string>()
  for (const wall of leaves) {
    if (wall.type !== 'wall' || isRailing(wall) || walls.length >= MOST) continue
    for (const piece of wallPolygons(wall, doc, registry)) if (near(piece)) slab(piece, 0, heightMm)
    for (const { node, from, to } of wallOpenings(doc, wall, registry)) {
      const kind = registry.parametric.get(node.kind)
      if (!kind) continue
      const props: Record<string, unknown> = registry.resolveProps(kind, node.props)
      const sill = Math.max(0, Math.min(heightMm, Number(kind.sill ? props[kind.sill] : 0) || 0))
      const tall = Number(props.height) > 0 ? Number(props.height) : heightMm - sill
      const under = across(wall, from, to)
      if (!near(under)) continue
      taken.add(node.id)
      // Under it and over it the wall stands.
      slab(under, 0, sill)
      slab(under, Math.min(heightMm, sill + tall), heightMm)
      floors.push(ring(under))
    }
  }
  const cut = cutWalls(doc, planId, registry)
  const doors: FlowShell['doors'] = []
  const windows: FlowShell['windows'] = []
  for (const node of leaves) {
    if (node.type !== 'parametric' || !taken.has(node.id)) continue
    const kind = registry.parametric.get(node.kind)!
    const stretch = openingAcross(node, cut.get(node.id) ?? [], registry)
    if (!stretch) continue
    const props: Record<string, unknown> = registry.resolveProps(kind, node.props)
    const sillMm = Math.max(0, Number(kind.sill ? props[kind.sill] : 0) || 0)
    const { a, b, wallMm } = stretch
    if (node.kind === 'arch.door' || node.kind === 'arch.wallopening') doors.push({ id: node.id, name: node.name ?? '', a, b, wallMm, sillMm, heightMm: Number(props.height) > 0 ? Number(props.height) : 2040, ...leafOf(node, props) })
    else if (node.kind === 'arch.window') windows.push({ a, b, wallMm, sillMm, heightMm: Number(props.height) > 0 ? Number(props.height) : 1200 })
  }
  return { walls: walls.slice(0, MOST), floors: floors.slice(0, MOST), doors: doors.slice(0, 300), windows: windows.slice(0, 600) }
}
