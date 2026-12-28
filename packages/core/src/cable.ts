import { dist, type Vec2 } from './geometry'
import type { Primitive } from './primitives'
import type { Op } from './ops'
import type { Cable, Document, Node, NodeOf } from './schema'

/*
 * What becomes of a cable run's data when its polyline is cut or copied: nothing of it is lost
 * without a trace and nothing is counted twice. Joining is in join.ts.
 */

/** A vertex this near a cut, along the route, is the cut. */
const AT = 1e-3

/**
 * The kind of line each cable type is drawn with when the run has no dash of its own, in screen
 * pixels as every dash: runs are told apart by their line, not by a colour alone, and from the
 * plain lines of the plan by never being solid. An unsaid or custom type is short even dashes.
 */
export const CABLE_DASHES: Record<string, number[]> = {
  Cat5e: [6, 4],
  Cat6: [12, 5],
  Cat6A: [12, 3, 4, 3],
  fiber: [9, 3, 1.5, 3],
  coax: [1.5, 3.5],
  alarm: [9, 3, 1.5, 3, 1.5, 3],
  audio: [18, 4, 6, 4],
  custom: [3, 3],
}
export const cableDash = (type: string | undefined): number[] => (type && Object.hasOwn(CABLE_DASHES, type) ? CABLE_DASHES[type] : CABLE_DASHES.custom)

/** How tall a run's label is, in mm of the drawing, and how far it stands off the line. */
const LABEL = 120
const OFF = 60

/**
 * A run's label: its ID, its type as it is stored, and how many cables when more than one. It is
 * written along the longest stretch of `points`, over it, reading left to right or upwards.
 */
export function cableLabelPrims(cable: Cable, points: Vec2[]): Primitive[] {
  let at = -1
  let longest = 0
  for (let i = 0; i + 1 < points.length; i++) {
    const length = dist(points[i], points[i + 1])
    if (length > longest) [at, longest] = [i, length]
  }
  if (at < 0) return []
  const [a, b] = [points[at], points[at + 1]]
  let angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI
  if (angle >= 90) angle -= 180
  else if (angle < -90) angle += 180
  const turn = (angle * Math.PI) / 180
  const type = cable.type === 'custom' ? cable.customType : cable.type
  const text = [cable.id, type, cable.count && cable.count > 1 ? `×${cable.count}` : ''].filter(Boolean).join(' ')
  return [{ kind: 'text', x: (a.x + b.x) / 2 + Math.sin(turn) * OFF, y: (a.y + b.y) / 2 - Math.cos(turn) * OFF, rotation: angle, text, size: LABEL, align: 'center' }]
}

const key = (id: string) => id.trim().toLowerCase()

/** `id` when no run has it, else the one after the highest numbered alike ("C007", or "Office-2"). */
function freeId(taken: Set<string>, id: string): string {
  if (!taken.has(key(id))) return id
  const found = /^(.*?)(\d{1,12})$/.exec(id.trim())
  const prefix = (found ? found[1] : `${id.trim()}-`).slice(0, 52)
  let n = 1
  for (const other of taken) {
    const rest = other.startsWith(prefix.toLowerCase()) ? other.slice(prefix.length) : ''
    if (/^\d{1,12}$/.test(rest)) n = Math.max(n, Number(rest))
  }
  return prefix + String(n + 1).padStart(found?.[2].length ?? 1, '0')
}

const cableIds = (doc: Document): Set<string> => new Set(Object.values(doc.nodes).flatMap((n) => (n.type === 'polyline' && n.cable ? [key(n.cable.id)] : [])))

/**
 * The operations that add copies (`ops`), their cable runs made cables of their own. A copy whose
 * ID the drawing already has gets the next free one, is planned again, without the measured length,
 * test and install date of the cable it was copied from, and claims no port on an object that was
 * not copied with it. A run whose ID is free (cut and pasted, or brought from elsewhere) stays
 * as it is. Ends go to the copies of their objects where those were copied (`copies`).
 */
export function copiedCableOps(target: Document, ops: Op[], copies: Map<string, string>): Op[] {
  let taken: Set<string> | undefined
  return ops.map((op) => {
    if (op.op !== 'add_node' || op.node.type !== 'polyline' || !op.node.cable) return op
    taken ??= cableIds(target)
    const cable: Cable = { ...op.node.cable }
    cable.id = freeId(taken, cable.id)
    taken.add(key(cable.id))
    const renamed = cable.id !== op.node.cable.id
    for (const side of ['from', 'to', 'switchPort'] as const) {
      const end = cable[side]
      if (!end) continue
      const copy = copies.get(end.node)
      if (copy) cable[side] = { ...end, node: copy }
      else if (renamed) cable[side] = { node: end.node }
    }
    if (renamed) {
      delete cable.measuredLength
      delete cable.testResult
      delete cable.installDate
      if (cable.status === 'installed' || cable.status === 'tested' || cable.status === 'failed') cable.status = 'planned'
    }
    return { ...op, node: { ...op.node, cable } }
  })
}

type Run = NodeOf<'polyline'>

/** Whether the node is a cable run whose as-built facts (a measured length, a test) are of the whole cable, and so cannot be shared out between two parts. */
export const isAsBuiltRun = (node: Node): boolean => node.type === 'polyline' && !!node.cable && (node.cable.measuredLength !== undefined || !!node.cable.testResult)

/** Whether a run's heights cannot follow a cut: on a curve, whose points are made anew, or not one for each point. */
const heightsStuck = (node: Run): boolean => {
  const z = node.cable?.z
  return !!z && z.some((h) => h !== null) && (!!node.smooth || z.length !== node.points.length)
}

/** Whether a run may be cut short at an end (`parts` 1) or into two (`parts` 2) without losing any of its data. */
export const canCutRun = (node: Node, parts: 1 | 2): boolean => node.type !== 'polyline' || !node.cable || (!heightsStuck(node) && (parts === 1 || !isAsBuiltRun(node)))

/** One side of a cut route: its points, and the heights and drops that go with them. */
export interface RunPart {
  points: Vec2[]
  z?: (number | null)[]
  drops?: NonNullable<Cable['drops']>
}

/**
 * The stretch of a straight run before (`'head'`) or after (`'tail'`) the distance `s` along it.
 * At a point of the route, the head takes every point there (a riser, two points one over the
 * other) and the tail starts on the last of them, or, with `whole`, on the first: what a trim
 * does, the two parts not being neighbours. A drop goes with its point, never to both of the
 * parts a split makes.
 */
export function straightPart(node: Run, s: number, side: 'head' | 'tail', whole = false): RunPart {
  const { points } = node
  const along = [0]
  for (let i = 1; i < points.length; i++) along.push(along[i - 1] + dist(points[i - 1], points[i]))
  let last = 0
  while (last + 1 < points.length && along[last + 1] <= s + AT) last++
  const onPoint = Math.abs(along[last] - s) <= AT
  const f = onPoint ? 0 : (s - along[last]) / (along[last + 1] - along[last])
  const round = (v: number) => Math.round(v * 1000) / 1000
  const cut = onPoint ? points[last] : { x: round(points[last].x + (points[last + 1].x - points[last].x) * f), y: round(points[last].y + (points[last + 1].y - points[last].y) * f) }
  const heights = node.cable?.z?.length === points.length ? node.cable.z : undefined
  const a = heights?.[last] ?? null
  const b = heights?.[last + 1] ?? null
  const cutZ = onPoint ? a : a === null || b === null ? null : round(a + (b - a) * f)
  const drops = node.cable?.drops
  if (side === 'head') {
    return {
      points: [...points.slice(0, last + 1), ...(onPoint ? [] : [cut])],
      ...(heights ? { z: [...heights.slice(0, last + 1), ...(onPoint ? [] : [cutZ])] } : {}),
      ...(drops ? { drops: drops.filter((d) => d.at <= last) } : {}),
    }
  }
  let from = onPoint ? last : last + 1
  if (onPoint && whole) while (from > 0 && along[from - 1] >= s - AT) from--
  const shift = onPoint ? 0 : 1
  return {
    points: [...(onPoint ? [] : [cut]), ...points.slice(from)],
    ...(heights ? { z: [...(onPoint ? [] : [cutZ]), ...heights.slice(from)] } : {}),
    // A split leaves the drop on the point of the cut with the head; a trim's tail keeps the ones of its own points.
    ...(drops ? { drops: drops.filter((d) => (onPoint && !whole ? d.at > from : d.at >= from)).map((d) => ({ ...d, at: d.at - from + shift })) } : {}),
  }
}

/** A part's points, heights and drops as the patch of the run that keeps the cable. */
export const partPatch = (cable: Cable, part: RunPart) => {
  const { z, drops, ...rest } = cable
  return { points: part.points, cable: { ...rest, ...(part.z ? { z: part.z } : z ? { z } : {}), ...(part.drops?.length ? { drops: part.drops } : {}) } }
}

/**
 * The cables of the two parts of a run split in two. The head keeps the ID, the slack left on the
 * cable and its notes; the tail is given a new ID. Each end goes with the part on its side.
 */
export function splitCables(doc: Document, node: Run, head: RunPart, tail: RunPart): [Cable, Cable] {
  const cable = node.cable!
  const { z: _z, drops: _drops, from, to, ...shared } = cable
  const at = (id: string | undefined): Vec2 | null => {
    const end = id === undefined ? undefined : doc.nodes[id]
    return end && 'x' in end && 'y' in end ? { x: end.x, y: end.y } : null
  }
  // "from" is at the first point, unless the objects themselves say the route was drawn from "to".
  const [first, final] = [node.points[0], node.points[node.points.length - 1]]
  const lean = (p: Vec2 | null) => (p ? dist(p, first) - dist(p, final) : 0)
  const backwards = lean(at(from?.node)) - lean(at(to?.node)) > AT
  const own = (part: RunPart) => ({ ...(part.z ? { z: part.z } : {}), ...(part.drops?.length ? { drops: part.drops } : {}) })
  const [near, far] = backwards ? [to, from] : [from, to]
  const [nearKey, farKey] = backwards ? (['to', 'from'] as const) : (['from', 'to'] as const)
  const { notes: _n, serviceLoop: _s, switchPort: _p, ...second } = shared
  return [
    { ...shared, ...(near ? { [nearKey]: near } : {}), ...own(head) },
    { ...second, id: freeId(cableIds(doc), cable.id), ...(far ? { [farKey]: far } : {}), ...own(tail) },
  ]
}
