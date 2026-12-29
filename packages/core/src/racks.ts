import { rootOf } from './document'
import { applyTransform, inverseTransform, type Vec2 } from './geometry'
import { applyOps, type Op } from './ops'
import type { Registry } from './registry'
import type { Document, NodeOf } from './schema'

/*
 * Equipment in racks. As with doors in walls, nothing ties a device to its rack but where it is: a
 * device whose kind fits a rack (`ParametricKind.racked`) is in the rack (`ParametricKind.rack`)
 * whose footprint its middle lies in, at the unit its `racked.at` parameter says (1 the lowest, 0
 * not racked). Its height above the floor (`z`) is written from that unit by `rackFollowOps`, which
 * `applyEdit` runs: a device put or dragged into a rack takes the lowest free units, a rack moved or
 * turned takes its devices along, and one dragged out goes down to the floor.
 */

/** One rack unit (EIA-310), in mm. */
export const RACK_UNIT = 44.45
/** How far behind the front of a rack the front of what is in it sits, in mm: a drawing convention. */
export const RACK_INSET = 50
/** The most units a rack is taken to have: a file may say any number. */
const MOST_UNITS = 100

type Item = NodeOf<'parametric'>

/** A rack's units and footprint, its parameters resolved; null when the object is no rack. */
export const rackSpec = (node: Item, registry: Registry) => {
  const kind = registry.parametric.get(node.kind)
  if (!kind?.rack) return null
  const spec = kind.rack(registry.resolveProps(kind, node.props))
  const units = Math.min(MOST_UNITS, Math.floor(spec.units))
  return units >= 1 && spec.width > 0 && spec.depth > 0 ? { ...spec, units } : null
}

/** How many units a device takes, the unit it starts at (0: none) and how deep it is; null when its kind fits no rack. */
export function rackSlot(node: Item, registry: Registry): { u: number; size: number; depth: number } | null {
  const kind = registry.parametric.get(node.kind)
  if (!kind?.racked) return null
  const props = registry.resolveProps(kind, node.props)
  const whole = (v: unknown, least: number) => (Number.isFinite(Number(v)) ? Math.max(least, Math.min(MOST_UNITS, Math.floor(Number(v)))) : least)
  return { u: whole(props[kind.racked.at], 0), size: whole(props[kind.racked.units], 1), depth: kind.racked.depth ? Math.max(0, Number(props[kind.racked.depth]) || 0) : 0 }
}

/** How high above the floor the underside of unit `u` of a rack is, in mm. */
export function rackUnitZ(rack: Item, registry: Registry, u: number): number {
  return Math.round(((rack.z ?? 0) + (rackSpec(rack, registry)?.bottom ?? 0) + (u - 1) * RACK_UNIT) * 100) / 100
}

const racksOn = (doc: Document, root: string | undefined, registry: Registry): Item[] =>
  Object.values(doc.nodes).filter((n): n is Item => n.type === 'parametric' && !!registry.parametric.get(n.kind)?.rack && rootOf(doc, n.id)?.id === root)

/** Whether a device is just where `rack` would put it at its unit: across, back, turned and up. */
function sitsIn(device: Item, rack: Item, registry: Registry): boolean {
  if (device.z === undefined) return false
  const put = inRack(device, rack, registry, rackSlot(device, registry)!.u) as { x: number; y: number; rotation: number; z: number }
  return Math.abs(put.x - device.x) < 0.5 && Math.abs(put.y - device.y) < 0.5 && Math.abs(put.z - device.z) < 0.5 && put.rotation === (device.rotation ?? 0)
}

/**
 * The rack a device stands in the footprint of, whatever its unit; null for none. Where two
 * overlap (a rack duplicated or pasted close to itself), the one that has it just where it would
 * put it, so that neither takes the other's gear; failing that, the nearest.
 */
export function rackAt(doc: Document, device: Item, registry: Registry): Item | null {
  if (!rackSlot(device, registry)) return null
  let best: Item | null = null
  let nearest = Infinity
  for (const rack of racksOn(doc, rootOf(doc, device.id)?.id, registry)) {
    const spec = rackSpec(rack, registry)
    const local = inverseTransform({ x: device.x, y: device.y }, rack)
    if (!spec || Math.abs(local.x) > spec.width / 2 || Math.abs(local.y) > spec.depth / 2) continue
    const away = sitsIn(device, rack, registry) ? -1 : Math.hypot(local.x, local.y)
    if (away < nearest) [best, nearest] = [rack, away]
  }
  return best
}

/**
 * Whether a device is mounted: it has a unit, and the height `rackFollowOps` writes with it. Read
 * from the device alone, so that what is drawn of it needs nothing else.
 */
export const isRacked = (node: Item, registry: Registry): boolean => node.z !== undefined && (rackSlot(node, registry)?.u ?? 0) >= 1

/** What is racked in a rack, the lowest first. */
export function rackContents(doc: Document, rack: Item, registry: Registry): { node: Item; u: number; size: number }[] {
  return Object.values(doc.nodes)
    .flatMap((node) => {
      if (node.type !== 'parametric') return []
      const slot = rackSlot(node, registry)
      return slot && slot.u >= 1 && rackAt(doc, node, registry)?.id === rack.id ? [{ node, u: slot.u, size: slot.size }] : []
    })
    .sort((a, b) => a.u - b.u || (a.node.id < b.node.id ? -1 : 1))
}

/** The lowest unit `size` free units start at in a rack, leaving out the devices in `but`; null when it has no room. */
export function freeRackUnit(doc: Document, rack: Item, registry: Registry, size: number, but: ReadonlySet<string> = new Set()): number | null {
  const units = rackSpec(rack, registry)?.units ?? 0
  const taken = rackContents(doc, rack, registry).filter((c) => !but.has(c.node.id))
  for (let u = 1; u + size - 1 <= units; u++) if (!taken.some((c) => u < c.u + c.size && c.u < u + size)) return u
  return null
}

/** What else is racked in the units `u` to `u + size - 1` of a rack, leaving out `node`: what `node` would overlap there. */
export function rackClashes(doc: Document, rack: Item, registry: Registry, node: string | null, u: number, size: number): Item[] {
  return rackContents(doc, rack, registry)
    .filter((c) => c.node.id !== node && u < c.u + c.size && c.u < u + size)
    .map((c) => c.node)
}

/**
 * The nearest unit above (`way` 1) or below (-1) the one a racked device starts at where it fits,
 * clear of the others; null when there is none that way.
 */
export function nextRackUnit(doc: Document, rack: Item, registry: Registry, device: Item, way: 1 | -1): number | null {
  const units = rackSpec(rack, registry)?.units ?? 0
  const slot = rackSlot(device, registry)
  if (!slot) return null
  for (let u = slot.u + way; u >= 1 && u + slot.size - 1 <= units; u += way) if (rackClashes(doc, rack, registry, device.id, u, slot.size).length === 0) return u
  return null
}

/** The rack of the page or component of `parentId` whose footprint `p` lies in, the nearest where two overlap; null for none. */
export function rackUnderPoint(doc: Document, parentId: string, p: Vec2, registry: Registry): Item | null {
  let best: Item | null = null
  let nearest = Infinity
  for (const rack of racksOn(doc, rootOf(doc, parentId)?.id, registry)) {
    const spec = rackSpec(rack, registry)
    const local = inverseTransform(p, rack)
    if (!spec || Math.abs(local.x) > spec.width / 2 || Math.abs(local.y) > spec.depth / 2) continue
    const away = Math.hypot(local.x, local.y)
    if (away < nearest) [best, nearest] = [rack, away]
  }
  return best
}

/** The patch that puts a device in a rack from unit `u`: centred across it, its front behind the rack's, turned as the rack is. */
function inRack(device: Item, rack: Item, registry: Registry, u: number): Record<string, unknown> {
  const spec = rackSpec(rack, registry)!
  const slot = rackSlot(device, registry)!
  const at = registry.parametric.get(device.kind)!.racked!.at
  const top = spec.units - slot.size + 1
  const unit = top < 1 || u < 1 ? 0 : Math.min(top, u)
  const y = slot.depth > 0 && slot.depth < spec.depth - 2 * RACK_INSET ? spec.depth / 2 - RACK_INSET - slot.depth / 2 : 0
  const p: Vec2 = applyTransform({ x: 0, y }, rack)
  // With no room for it at all, it lies on the top of the rack.
  const z = unit ? rackUnitZ(rack, registry, unit) : rackUnitZ(rack, registry, spec.units + 1)
  return { x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100, rotation: rack.rotation ?? 0, z, props: { ...device.props, [at]: unit } }
}

/** `patch` without what already is so; null when nothing is left. */
function differs(node: Item, patch: Record<string, unknown>): Record<string, unknown> | null {
  const out = Object.entries(patch).filter(([key, value]) => {
    const was = (node as unknown as Record<string, unknown>)[key]
    if (key === 'props') return JSON.stringify(was) !== JSON.stringify(value)
    if (key === 'rotation') return ((was as number | undefined) ?? 0) !== value
    return value === null ? was !== undefined : was !== value
  })
  return out.length ? Object.fromEntries(out) : null
}

/** The operations that keep racked devices in their racks after `ops` made `after` of `before`. */
export function rackFollowOps(before: Document, after: Document, ops: Op[], registry: Registry): Op[] {
  const changed = new Set<string>()
  const removed: Item[] = []
  for (const op of ops) {
    if (op.op === 'update_node') changed.add(op.id)
    else if (op.op === 'add_node' && typeof op.node.id === 'string') changed.add(op.node.id)
    else if (op.op === 'remove_node') {
      const was = before.nodes[op.id]
      if (was?.type === 'parametric' && registry.parametric.get(was.kind)?.rack) removed.push(was)
    }
  }
  const touched = [...changed].flatMap((id) => {
    const node = after.nodes[id]
    return node?.type === 'parametric' && (registry.parametric.get(node.kind)?.rack || registry.parametric.get(node.kind)?.racked) ? [node] : []
  })
  if (touched.length === 0 && removed.length === 0) return []

  const out: Op[] = []
  let doc = after
  const patch = (node: Item, change: Record<string, unknown>) => {
    const left = differs(node, change)
    if (!left) return
    const op: Op = { op: 'update_node', id: node.id, patch: left }
    out.push(op)
    doc = applyOps(doc, [op])
  }
  const down = (node: Item) => patch(node, { z: null, props: { ...node.props, [registry.parametric.get(node.kind)!.racked!.at]: 0 } })

  // A rack taken out leaves what it held on the floor.
  for (const rack of removed) {
    for (const { node } of rackContents(before, rack, registry)) if (doc.nodes[node.id] === node) down(node)
  }
  // A rack moved, turned or resized takes along what it held, where the edit did not move that itself.
  for (const rack of touched) {
    const was = before.nodes[rack.id]
    if (was?.type !== 'parametric' || was === rack || !registry.parametric.get(rack.kind)?.rack || !rackSpec(rack, registry)) continue
    for (const { node, u, size } of rackContents(before, was, registry)) {
      if (changed.has(node.id) || doc.nodes[node.id] !== node) continue
      const fits = u + size - 1 <= rackSpec(rack, registry)!.units
      patch(node, inRack(node, rack, registry, fits ? u : (freeRackUnit(doc, rack, registry, size, new Set([node.id])) ?? 0)))
    }
  }
  // Devices added, moved, or given another unit.
  const pending = new Set(touched.filter((node) => registry.parametric.get(node.kind)?.racked).map((node) => node.id))
  for (const id of [...pending]) {
    const node = doc.nodes[id] as Item
    const old = before.nodes[id]
    pending.delete(id)
    const slot = rackSlot(node, registry)!
    const oldSlot = old?.type === 'parametric' ? rackSlot(old, registry) : null
    const moved = old?.type !== 'parametric' || old.x !== node.x || old.y !== node.y
    const asked = !!oldSlot && (oldSlot.u !== slot.u || oldSlot.size !== slot.size)
    if (!moved && !asked) continue
    const rack = rackAt(doc, node, registry)
    if (!rack) {
      // Dragged out of the rack that held it, it goes down to the floor.
      if (old?.type === 'parametric' && oldSlot && oldSlot.u >= 1 && rackAt(before, old, registry)) down(node)
      continue
    }
    if (asked && slot.u < 1) {
      patch(node, { z: null })
      continue
    }
    let u = slot.u
    if (!asked) {
      // Put there, it keeps its unit where that is free, else takes the lowest that is.
      const others = new Set([...pending, id])
      const taken = rackContents(doc, rack, registry).filter((c) => !others.has(c.node.id))
      const free = u >= 1 && u + slot.size - 1 <= rackSpec(rack, registry)!.units && !taken.some((c) => u < c.u + c.size && c.u < u + slot.size)
      if (!free) u = freeRackUnit(doc, rack, registry, slot.size, others) ?? 0
    }
    patch(node, u >= 1 ? inRack(node, rack, registry, u) : { z: rackUnitZ(rack, registry, rackSpec(rack, registry)!.units + 1), props: { ...node.props, [registry.parametric.get(node.kind)!.racked!.at]: 0 } })
  }
  return out
}
