import { boundsContainPoint, boundsOf, dist, isVisible, leavesOf, newId, nodePrimitives, rootOf, type Bounds, type Cable, type Document, type Node, type NodeInput, type NodeOf, type Vec2 } from '@opencalque/core'
import { CABLE_LAYER, createCableRunOps, isCableDevice, nextCableId } from '@opencalque/homeos/cables'
import { registry } from '../../extensions'
import { t } from '../../i18n'
import { usePrefs } from '../../prefs'
import { apply, cancel, layerHere, preview, useStore } from '../../store'
import { formatLength } from '../../units'
import { toast } from '../../windows'
import { labelOf } from '../../ui'
import { heldAxis, lineEnd, snap, type Target } from '../aim'
import { SAME_POINT, SNAP_REACH, type GestureOf, type Keys } from '../gesture'
import { get, reset, syncStep, type Canvas, type Move, type Press } from '../runtime'
import { constrain, sizes } from '../shapes'

/*
 * The cable run tool: a polyline that is a cable, from a device to a device or to a free end. A
 * click on a device starts or ends the run on it; other clicks are the points it goes by, held and
 * snapped as a line's are. Enter ends it where it is, Esc gives it up. Alt takes a point as it is,
 * so that a run can be routed over a device.
 */

/** A device's box on the plan, without its words and its dashed lines (a camera's field of view). */
const boxes = new WeakMap<Node, Bounds | null>()
function boxOf(doc: Document, node: Node): Bounds | null {
  let box = boxes.get(node)
  if (box === undefined) boxes.set(node, (box = boundsOf(nodePrimitives(node, { doc, registry, depth: 0 }).filter((p) => p.kind !== 'text' && !p.dash?.length))))
  return box
}

/** The device of what is edited under the pointer, the smallest when several are: a patch panel in a rack before the rack. */
export function deviceAt(world: Vec2): NodeOf<'parametric'> | null {
  const { doc, scope, view } = get()
  const reach = SNAP_REACH / view.zoom
  let found: NodeOf<'parametric'> | null = null
  let smallest = Infinity
  for (const node of leavesOf(doc, scope)) {
    if (node.type !== 'parametric' || !isCableDevice(node) || node.locked || !isVisible(doc, node)) continue
    const box = boxOf(doc, node)
    if (!box || !boundsContainPoint(box, world, reach)) continue
    const area = (box.maxX - box.minX) * (box.maxY - box.minY)
    if (area < smallest) [found, smallest] = [node, area]
  }
  return found
}

const anchor = (node: NodeOf<'parametric'>): Vec2 => ({ x: node.x, y: node.y })

/** The layer of the HomeOS planning layers for runs when the drawing has it, else the layer drawn on. */
function cableLayer(parent: string): string | undefined {
  const s = get()
  if (rootOf(s.doc, parent)?.type === 'component') return undefined
  return Object.values(s.doc.layers).find((layer) => layer.name.trim().toLowerCase() === CABLE_LAYER.toLowerCase())?.id ?? layerHere(s).layer
}

/** Where the next point goes: on a device under the pointer, else where a line's next point would. */
function aim(c: Canvas, g: GestureOf<'cable'>, world: Vec2, e: Keys): Target & { device: NodeOf<'parametric'> | null } {
  const last = g.points[g.points.length - 1]
  const device = e.altKey ? null : deviceAt(world)
  if (device && !(g.points.length === 1 && device.id === g.from)) return { p: anchor(device), marker: { p: anchor(device), kind: 'point' }, device }
  const target = lineEnd(c, world, e, [g.id], last)
  const p = constrain('cable', last, target.p)
  return { ...(p === target.p ? target : { p, marker: null }), device: null }
}

/**
 * The points up to `end`. Held square (Ortho or Shift), a device off the line of the last point is
 * reached by a corner, along the longer way first.
 */
function route(points: Vec2[], end: Vec2, square: boolean): Vec2[] {
  const last = points[points.length - 1]
  const [dx, dy] = [Math.abs(end.x - last.x), Math.abs(end.y - last.y)]
  if (!square || dx < 1 || dy < 1) return [...points, end]
  return [...points, dx >= dy ? { x: end.x, y: last.y } : { x: last.x, y: end.y }, end]
}

const squared = (from: Vec2, to: Vec2, e: Keys) => e.shiftKey || !!heldAxis(from, to)

function cableOf(g: GestureOf<'cable'>, to: string | undefined): Cable {
  return { id: g.cableId, type: usePrefs.getState().cableType, status: 'planned', ...(g.from ? { from: { node: g.from } } : {}), ...(to ? { to: { node: to } } : {}) }
}

/** Ends the run, on the device `to` when given, with its points as they stand or `points`. Nothing is added for a run of one point. */
export function finishCable(c: Canvas, g: GestureOf<'cable'>, to?: string, points: Vec2[] = g.points): void {
  cancel()
  if (points.length >= 2) {
    const { doc } = get()
    try {
      const made = createCableRunOps(doc, { parent: g.parent, layer: cableLayer(g.parent), points, cable: { ...cableOf(g, to), id: nextCableId(doc) } })
      if (apply(made.ops)) toast(t('Cable {id} added.', { id: made.cableId }))
    } catch (error) {
      toast((error as Error).message)
    }
  }
  c.gesture = { kind: 'idle' }
  c.setOverlay({})
  useStore.setState({ drawLocks: {}, axisLock: null, drawLive: null, status: '' })
  syncStep(c)
}

export const cableDown: Press = (c, e, at, world) => {
  const s = get()
  const g = c.gesture
  if (g.kind !== 'cable') {
    const parent = s.scope
    if (s.openPlan || ['elevation', 'planview', 'mosaic'].includes(s.doc.nodes[parent]?.type ?? '')) return toast(t('A cable run goes on the plan, not in a view.'))
    const device = e.altKey ? null : deviceAt(world)
    c.lastClick = at
    c.gesture = { kind: 'cable', id: newId(), parent, cableId: nextCableId(s.doc), points: [device ? anchor(device) : snap(c, world, e, []).p], from: device?.id }
    return
  }
  const { p, device } = aim(c, g, world, e)
  const last = g.points[g.points.length - 1]
  if (device) {
    // Back on the device it starts at, after going somewhere: a loop, which is not a cable. Only another ends it.
    if (device.id === g.from) return
    return finishCable(c, g, device.id, dist(p, last) < 1e-6 ? g.points : route(g.points, p, squared(last, world, e)))
  }
  const typed = s.drawLocks.a !== undefined || s.drawLocks.b !== undefined
  // The last point clicked again ends the run there, its end free.
  const near = !typed && (dist(world, last) * s.view.zoom < SAME_POINT || (c.lastClick !== null && dist(at, c.lastClick) < SAME_POINT))
  c.lastClick = at
  if (near || dist(p, last) < 1e-6) {
    if (g.points.length >= 2) finishCable(c, g)
    return
  }
  g.points.push(p)
  useStore.setState({ drawLocks: {}, axisLock: null })
}

/** The run being drawn follows the pointer, labelled as it will be. */
export const cableMove: Move<'cable'> = (c, g, e, _at, world, out) => {
  const last = g.points[g.points.length - 1]
  const { p, marker, link, device } = aim(c, g, world, e)
  out.marker = marker
  out.link = link
  const lock = device ? null : heldAxis(last, world)
  if (lock) out.guide = { at: last, angle: lock === 'x' ? 0 : Math.PI / 2 }
  const points = device && dist(p, last) >= 1e-6 ? route(g.points, p, squared(last, world, e)) : dist(p, last) < 1e-6 ? g.points : [...g.points, p]
  const layer = cableLayer(g.parent)
  const node: NodeInput = { id: g.id, type: 'polyline', parent: g.parent, ...(layer === undefined ? {} : { layer }), points, cable: cableOf(g, device?.id) }
  if (points.length >= 2) out.previewed = preview([{ op: 'add_node', node }])
  else cancel()
  out.status = device ? t('End on {name}', { name: labelOf(get().doc, device) }) : t('Length {value}', { value: formatLength(dist(last, p)) })
  Object.assign(out, sizes('cable', last, p))
}

/** Before the first click: the device the run would start on is marked. */
export const cableHover: Move<'idle'> = (c, _g, e, _at, world, out) => {
  const device = e.altKey ? null : deviceAt(world)
  out.marker = device ? { p: anchor(device), kind: 'point' } : snap(c, world, e, []).marker
  if (device) out.status = t('Start on {name}', { name: labelOf(get().doc, device) })
}

/** Enter: the run ends at its last point clicked, or is dropped when it has only one. */
export const endCable = (c: Canvas, g: GestureOf<'cable'>): void => (g.points.length >= 2 ? finishCable(c, g) : reset(c))
