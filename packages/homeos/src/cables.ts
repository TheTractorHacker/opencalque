/**
 * Cable runs: polyline nodes that carry a `cable` property (see `CableSchema` in core). Lengths,
 * schedules, totals, port occupancy, warnings, CSV and the operations that make and change runs.
 * Pure: no Node or DOM. All lengths are millimetres; other units appear only in formatted output.
 *
 * Length rules, per individual cable:
 * - horizontal: the plan length of the polyline (of the drawn curve, for a smooth one);
 * - vertical: where both ends of a segment have a Z, the 3D length of the segment less its plan
 *   length, plus every explicit drop. A segment next to a drop whose Z also changes is counted
 *   flat, so that a vertical is never counted twice. With no Z and no drop anywhere, the vertical
 *   is unknown (null) and the estimate is a lower bound (`partial`);
 * - routed (estimate) = horizontal + vertical;
 * - purchase = (measured, else routed + service loop) × (1 + waste %), times the cables of the bundle;
 * - measured (as-built) replaces the estimate as the purchase basis and already holds its slack.
 * Nothing missing is taken as zero in a total: an unresolved length stays null and is counted apart.
 */
import { guardFormula } from './csv'
import {
  applyOps,
  childrenOf,
  curveOf,
  layersOf,
  newId,
  pageOf,
  roomAt,
  rootOf,
  type Cable,
  type Document,
  type NodeOf,
  type Op,
  type Vec2,
} from '@opencalque/core'

export type { Cable }

export const CABLE_TYPES = ['Cat5e', 'Cat6', 'Cat6A', 'fiber', 'coax', 'alarm', 'audio', 'custom'] as const
export const CABLE_STATUSES = ['planned', 'installed', 'tested', 'failed', 'retired'] as const
export const CABLE_PATHWAYS = ['accessible', 'attic', 'ceiling', 'wall', 'unknown'] as const
export const CABLE_TEST_RESULTS = ['pass', 'fail', 'not-tested'] as const
export const COPPER_ETHERNET: readonly string[] = ['Cat5e', 'Cat6', 'Cat6A']
/** Advisory only: the permanent link of copper Ethernet is commonly limited to 90 m. */
export const COPPER_ADVISORY_MM = 90_000

/**
 * How far the plan's lengths can be trusted. Read from `options.scale`, else `meta.homeos.scale` of
 * the run, its level or its page; else `unverified` when the plan holds a picture it may have been
 * traced from, else `drawn`. `unknown` and `unscaled` give no estimated length.
 */
export type ScaleStatus = 'drawn' | 'calibrated' | 'approximate' | 'unverified' | 'unscaled' | 'unknown'
const SCALES: readonly string[] = ['drawn', 'calibrated', 'approximate', 'unverified', 'unscaled', 'unknown']

export interface CableOptions {
  /** Overrides what the drawing says of its scale. */
  scale?: ScaleStatus
  /** What a kind of object is called, for a device with no name and no asset ID; else the last part of its kind. */
  kindName?: (kind: string) => string
}

export type WarningCode =
  | 'missing-endpoint'
  | 'endpoint-deleted'
  | 'endpoint-other-level'
  | 'endpoint-other-page'
  | 'duplicate-id'
  | 'unresolved-length'
  | 'scale-unverified'
  | 'z-mismatch'
  | 'z-incomplete'
  | 'z-on-curve'
  | 'drop-invalid'
  | 'drop-overlaps-z'
  | 'copper-length'
  | 'port-double-use'
  | 'port-out-of-range'
  | 'bundle-ports'
  | 'invalid-value'
  | 'run-in-component'
  | 'run-in-view'

export interface CableWarning {
  code: WarningCode
  severity: 'warning' | 'advisory'
  message: string
  /** Which of its code's sentences it is, and what that says, for an interface to say it in another language. Lengths are mm. */
  variant?: string
  values?: Record<string, string | number>
  /** The run's node id. */
  runId: string
  cableId: string
}

export interface CableLength {
  /** Plan length of one cable, or null when the scale gives none. */
  horizontalMm: number | null
  /** What heights and drops add, or null when the scale gives none or nothing says of any height. */
  verticalMm: number | null
  /** Estimated routed length of one cable. */
  routedMm: number | null
  /** True when some height is missing, so that the estimate is a lower bound. */
  partial: boolean
  measuredMm: number | null
  /** Null when none is set (none is then applied). */
  serviceLoopMm: number | null
  wastePercent: number | null
  /** What the purchase quantity is worked from. */
  basis: 'measured' | 'estimated' | null
  purchasePerCableMm: number | null
  /** For the whole bundle. Null for a retired cable, or when no length is resolved. */
  purchaseMm: number | null
  scale: ScaleStatus
}

export interface CableRun {
  id: string
  node: NodeOf<'polyline'>
  cable: Cable
  count: number
  /** The page, level or component it is drawn on. */
  rootId: string
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const round = (v: number, decimals: number) => Math.round(v * 10 ** decimals) / 10 ** decimals
const countOf = (cable: Cable) => (Number.isInteger(cable.count) && cable.count! >= 1 && cable.count! <= 1000 ? cable.count! : 1)
const idKey = (id: string) => id.trim().toLowerCase()
/** The node with this id: not what every object inherits, for an id such as "constructor". */
const nodeAt = (doc: Document, id: string) => (Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined)
/** Views: what is drawn in one is a note over a picture of the plan, not part of the building. */
const VIEWS: readonly string[] = ['elevation', 'planview', 'mosaic']
const inView = (doc: Document, parentId: string | null): boolean => {
  let node = parentId === null ? undefined : nodeAt(doc, parentId)
  for (let hops = 0; node && hops < 1000; hops++) {
    if (VIEWS.includes(node.type)) return true
    node = node.parent === null ? undefined : nodeAt(doc, node.parent)
  }
  return false
}
/** Whether a plan holds a picture, in it or in its groups. */
const holdsImage = (doc: Document, id: string, depth = 0): boolean =>
  childrenOf(doc, id).some((node) => node.type === 'image' || (node.type === 'group' && depth < 100 && holdsImage(doc, node.id, depth + 1)))

/** The layer of the HomeOS planning layers that runs go on, when the drawing has it. */
export const CABLE_LAYER = 'Network & Ethernet'

/**
 * Whether a cable can end on this object: a device, that is one of the HomeOS technology symbols or
 * of the built-in electrical ones (a network socket, a television socket, an intercom). Not a
 * conduit, which a cable goes through. Furniture, doors and the like are routed past.
 */
export const isCableDevice = (node: { type: string; kind?: string }): boolean => node.type === 'parametric' && !!node.kind && /^(tech|elec)\./.test(node.kind) && node.kind !== 'tech.conduit'

/** Every cable run of the drawing, ordered by cable ID. */
export function cableRuns(doc: Document): CableRun[] {
  const runs: CableRun[] = []
  for (const node of Object.values(doc.nodes)) {
    if (node.type !== 'polyline' || !node.cable) continue
    runs.push({ id: node.id, node, cable: node.cable, count: countOf(node.cable), rootId: rootOf(doc, node.id)?.id ?? '' })
  }
  return runs.sort((a, b) => a.cable.id.localeCompare(b.cable.id, 'en', { numeric: true }) || a.id.localeCompare(b.id))
}

function declaredScale(meta: Record<string, unknown> | undefined): ScaleStatus | undefined {
  const scale = (meta?.homeos as { scale?: unknown } | undefined)?.scale
  if (scale === undefined || scale === null) return undefined
  // A declaration this version does not know is not a reason to trust the plan.
  return typeof scale === 'string' && SCALES.includes(scale) ? (scale as ScaleStatus) : 'unknown'
}

export function scaleStatus(doc: Document, run: CableRun, options: CableOptions = {}): ScaleStatus {
  if (options.scale !== undefined) {
    if (!SCALES.includes(options.scale)) throw new Error(`"${options.scale}" is not a scale status (${SCALES.join(', ')}).`)
    return options.scale
  }
  const root = doc.nodes[run.rootId]
  const page = pageOf(doc, run.id)
  const declared = declaredScale(run.node.meta) ?? declaredScale(root?.meta) ?? declaredScale(page?.meta)
  if (declared) return declared
  const traced = root !== undefined && holdsImage(doc, root.id)
  return traced ? 'unverified' : 'drawn'
}

type Said = Pick<CableWarning, 'code' | 'message' | 'variant' | 'values'>

interface Measured {
  length: CableLength
  issues: Said[]
}

function measure(doc: Document, run: CableRun, options: CableOptions): Measured {
  const { node, cable } = run
  const issues: Measured['issues'] = []
  const say = (code: WarningCode, message: string, values?: Said['values'], variant?: string) => issues.push({ code, message, values, variant })
  const smooth = !!node.smooth
  const points: Vec2[] = smooth ? curveOf(node.points, node.closed, node.smooth) : node.points
  let z = cable.z
  if (z && z.some(finite)) {
    if (smooth) {
      say('z-on-curve', 'Heights are not applied to a curved route: give vertical runs as drops.')
      z = undefined
    } else if (z.length !== node.points.length) {
      say('z-mismatch', `${z.length} heights for ${node.points.length} points: the heights are ignored.`, { heights: z.length, points: node.points.length })
      z = undefined
    }
  } else z = undefined

  const drops: { at: number; length: number }[] = []
  for (const drop of cable.drops ?? []) {
    if (Number.isInteger(drop.at) && drop.at >= 0 && drop.at < node.points.length && finite(drop.length) && drop.length >= 0) drops.push(drop)
    else say('drop-invalid', `A drop at point ${drop.at} of length ${drop.length} is not usable and is not counted.`, { point: drop.at + 1 })
  }
  const dropped = new Set(drops.filter((d) => d.length > 0).map((d) => d.at))

  let horizontal = 0
  let vertical = 0
  let partial = issues.some((i) => i.code === 'z-on-curve' || i.code === 'z-mismatch' || i.code === 'drop-invalid')
  let missing = false
  let overlap = false
  // Whether anything at all says how much the route goes up or down.
  let heights = drops.length > 0
  const segments = node.closed ? points.length : points.length - 1
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % points.length
    const plan = Math.hypot(points[j].x - points[i].x, points[j].y - points[i].y)
    horizontal += plan
    if (!z) continue
    const a = z[i]
    const b = z[j]
    if (!finite(a) || !finite(b)) missing = true
    else if (a !== b && (dropped.has(i) || dropped.has(j))) overlap = true
    else {
      heights = true
      vertical += Math.hypot(plan, b - a) - plan
    }
  }
  if (missing) {
    partial = true
    say('z-incomplete', 'Some heights are missing: the vertical there is not counted, and the length is a lower bound.')
  }
  if (overlap || !heights) partial = true
  if (overlap) say('drop-overlaps-z', 'A segment next to a drop also changes height: it is counted flat, so that the drop is not counted twice. Check it.')
  for (const drop of drops) vertical += drop.length

  const scale = scaleStatus(doc, run, options)
  const scaled = scale !== 'unknown' && scale !== 'unscaled'
  const resolved = scaled && finite(horizontal + vertical) && horizontal + vertical > 0
  const routed = resolved ? horizontal + vertical : null
  const measured = finite(cable.measuredLength) && cable.measuredLength > 0 ? cable.measuredLength : null
  const loop = finite(cable.serviceLoop) && cable.serviceLoop >= 0 ? cable.serviceLoop : null
  const waste = finite(cable.waste) && cable.waste >= 0 ? cable.waste : null
  if (!scaled) say('unresolved-length', `The plan's scale is ${scale}: no length can be estimated from it${measured === null ? '' : '; the measured length is used'}.`, {}, measured === null ? 'scale' : 'measured')
  else if (!resolved && measured === null) say('unresolved-length', 'The route has no length.')
  if (scaled && (scale === 'unverified' || scale === 'approximate'))
    say('scale-unverified', scale === 'approximate' ? "The plan's scale is approximate: lengths are rough." : 'The plan holds a picture and does not say it is calibrated: check its scale before relying on lengths.', {}, scale)
  const base = measured ?? (routed === null ? null : routed + (loop ?? 0))
  const per = base === null ? null : base * (1 + (waste ?? 0) / 100)
  return {
    issues,
    length: {
      horizontalMm: scaled ? horizontal : null,
      verticalMm: scaled && heights ? vertical : null,
      routedMm: routed,
      partial,
      measuredMm: measured,
      serviceLoopMm: loop,
      wastePercent: waste,
      basis: measured !== null ? 'measured' : base === null ? null : 'estimated',
      purchasePerCableMm: per,
      purchaseMm: per === null || cable.status === 'retired' ? null : per * run.count,
      scale,
    },
  }
}

export function cableLength(doc: Document, run: CableRun, options: CableOptions = {}): CableLength {
  return measure(doc, run, options).length
}

/** The individual ports a port label names: "5-8" four, "1,3" two, any other label itself. */
export function portsOf(label: string | undefined): string[] {
  const text = label?.trim()
  if (!text) return []
  const ports = text
    .split(',')
    .flatMap((part) => {
      const range = /^\s*(\d{1,4})\s*-\s*(\d{1,4})\s*$/.exec(part)
      if (range) {
        const [a, b] = [Number(range[1]), Number(range[2])]
        if (b >= a && b - a < 1000) return Array.from({ length: b - a + 1 }, (_, i) => String(a + i))
      }
      const one = part.trim()
      return one ? [/^\d+$/.test(one) ? String(Number(one)) : one.toLowerCase()] : []
    })
  return [...new Set(ports)]
}

const propsOf = (doc: Document, id: string): Record<string, unknown> | undefined => {
  const node = nodeAt(doc, id)
  return node?.type === 'parametric' ? node.props : undefined
}

/** How an object is named in schedules: its name, else its asset ID, else its kind. */
export function endpointName(doc: Document, id: string, options: CableOptions = {}): string {
  const node = nodeAt(doc, id)
  if (!node) return '(deleted)'
  const asset = propsOf(doc, id)?.assetId
  return node.name || (typeof asset === 'string' && asset) || (node.type === 'parametric' ? (options.kindName?.(node.kind) ?? node.kind.split('.').pop()!) : node.type)
}

const rootLabel = (doc: Document, rootId: string): string => {
  const root = doc.nodes[rootId]
  if (!root) return '(unknown)'
  if (root.type !== 'level') return root.name || root.id
  const page = root.parent === null ? undefined : doc.nodes[root.parent]
  return `${page?.name || root.parent} / ${root.name || root.id}`
}

/** The room an object stands in, by the name of the room node there, or null. */
export function roomOfNode(doc: Document, id: string): string | null {
  const room = roomNode(doc, id)
  return room ? room.name || room.id : null
}

function roomNode(doc: Document, id: string): NodeOf<'room'> | null {
  const node = nodeAt(doc, id)
  const root = rootOf(doc, id)
  if (!node || !root || (node.type !== 'parametric' && node.type !== 'instance')) return null
  // A fixture on a wall has its origin on the wall's face, and faces +Y: look a little in front first.
  const turn = ((node.rotation ?? 0) * Math.PI) / 180
  const ahead = { x: node.x - 100 * Math.sin(turn), y: node.y + 100 * Math.cos(turn) }
  const rooms = childrenOf(doc, root.id).filter((n): n is NodeOf<'room'> => n.type === 'room')
  if (rooms.length === 0) return null
  for (const at of [ahead, { x: node.x, y: node.y }]) {
    const region = roomAt(doc, root.id, at)
    if (!region) continue
    const room = rooms.find((r) => roomAt(doc, root.id, r) === region)
    if (room) return room
  }
  return null
}

/** The rack an object is, or stands in the footprint of (on the same plan). */
export function rackOfNode(doc: Document, id: string): string | null {
  const node = nodeAt(doc, id)
  if (node?.type !== 'parametric') return null
  if (node.kind === 'tech.rack') return node.id
  const root = rootOf(doc, id)?.id
  for (const rack of Object.values(doc.nodes)) {
    if (rack.type !== 'parametric' || rack.kind !== 'tech.rack' || rootOf(doc, rack.id)?.id !== root) continue
    const turn = (-(rack.rotation ?? 0) * Math.PI) / 180
    const [dx, dy] = [node.x - rack.x, node.y - rack.y]
    const x = dx * Math.cos(turn) - dy * Math.sin(turn)
    const y = dx * Math.sin(turn) + dy * Math.cos(turn)
    const width = finite(rack.props.w) ? rack.props.w : 600
    const depth = finite(rack.props.d) ? rack.props.d : 800
    if (Math.abs(x) <= width / 2 && Math.abs(y) <= depth / 2) return rack.id
  }
  return null
}

export interface ScheduleRow {
  runId: string
  cableId: string
  label: string
  type: string | null
  customType: string | null
  count: number
  status: string | null
  pathway: string | null
  colour: string | null
  from: string | null
  fromPort: string | null
  fromRoom: string | null
  to: string | null
  toPort: string | null
  toRoom: string | null
  floor: string
  rootId: string
  racks: string[]
  vlan: number | null
  switchPort: string | null
  installDate: string | null
  testResult: string | null
  notes: string | null
  length: CableLength
}

export const DEFAULT_LABEL_FORMAT = '{id}'

/**
 * A cable's label from a format with the fields {id}, {type}, {from}, {fromPort}, {to}, {toPort},
 * {fromRoom}, {toRoom}, {floor}, {colour} and {count}. A field with no value is written "?"; an
 * unknown one is left as written.
 */
export function cableLabel(row: Omit<ScheduleRow, 'label'>, format = DEFAULT_LABEL_FORMAT): string {
  const fields: Record<string, string | number | null> = {
    id: row.cableId,
    type: row.type === 'custom' && row.customType ? row.customType : row.type,
    from: row.from,
    fromPort: row.fromPort,
    to: row.to,
    toPort: row.toPort,
    fromRoom: row.fromRoom,
    toRoom: row.toRoom,
    floor: row.floor,
    colour: row.colour,
    count: row.count,
  }
  return format.replace(/\{(\w+)\}/g, (whole, key: string) => (Object.hasOwn(fields, key) ? String(fields[key] ?? '?') : whole))
}

/** One row for each route (not for each cable of a bundle). */
export function cableSchedule(doc: Document, options: CableOptions & { labelFormat?: string } = {}): ScheduleRow[] {
  return cableRuns(doc).map((run) => {
    const { cable } = run
    const name = (end: Cable['from']) => (end ? endpointName(doc, end.node, options) : null)
    const room = (end: Cable['from']) => (end ? roomOfNode(doc, end.node) : null)
    const racks = [cable.from, cable.to].flatMap((end) => (end ? (rackOfNode(doc, end.node) ?? []) : []))
    const port = cable.switchPort
    const row: Omit<ScheduleRow, 'label'> = {
      runId: run.id,
      cableId: cable.id,
      type: cable.type ?? null,
      customType: cable.customType ?? null,
      count: run.count,
      status: cable.status ?? null,
      pathway: cable.pathway ?? null,
      colour: cable.colour ?? null,
      from: name(cable.from),
      fromPort: cable.from?.port ?? null,
      fromRoom: room(cable.from),
      to: name(cable.to),
      toPort: cable.to?.port ?? null,
      toRoom: room(cable.to),
      floor: rootLabel(doc, run.rootId),
      rootId: run.rootId,
      racks: [...new Set(racks)],
      vlan: cable.vlan ?? null,
      switchPort: port ? [endpointName(doc, port.node, options), port.port].filter(Boolean).join(' ') : null,
      installDate: cable.installDate ?? null,
      testResult: cable.testResult?.result ?? null,
      notes: cable.notes ?? null,
      length: cableLength(doc, run, options),
    }
    return { ...row, label: cableLabel(row, options.labelFormat) }
  })
}

export interface CableTotal {
  key: string
  label: string
  routes: number
  cables: number
  /** Sum over the cables with an estimate; null when none has one. */
  estimatedMm: number | null
  measuredMm: number | null
  /** Retired cables are not bought. */
  purchaseMm: number | null
  /** Cables with neither an estimated nor a measured length: missing from the sums. */
  unresolvedCables: number
  /** Cables whose estimate is a lower bound, some height being unknown: `estimatedMm` is then one too. */
  partialCables: number
}

export interface CableTotals {
  all: CableTotal
  byType: CableTotal[]
  byStatus: CableTotal[]
  byFloor: CableTotal[]
  /** A run counts once in each room it ends in, so these need not add up to `all`. */
  byRoom: CableTotal[]
  /** As `byRoom`, for racks. Runs that end in none are not listed. */
  byRack: CableTotal[]
}

export function cableTotals(doc: Document, options: CableOptions = {}): CableTotals {
  const rows = cableSchedule(doc, options)
  const empty = (key: string, label: string): CableTotal => ({ key, label, routes: 0, cables: 0, estimatedMm: null, measuredMm: null, purchaseMm: null, unresolvedCables: 0, partialCables: 0 })
  const add = (total: CableTotal, row: ScheduleRow) => {
    const { length, count } = row
    total.routes += 1
    total.cables += count
    if (length.routedMm !== null) total.estimatedMm = (total.estimatedMm ?? 0) + length.routedMm * count
    if (length.measuredMm !== null) total.measuredMm = (total.measuredMm ?? 0) + length.measuredMm * count
    if (length.purchaseMm !== null) total.purchaseMm = (total.purchaseMm ?? 0) + length.purchaseMm
    if (length.routedMm === null && length.measuredMm === null) total.unresolvedCables += count
    if (length.routedMm !== null && length.partial) total.partialCables += count
  }
  const group = (keys: (row: ScheduleRow) => [string, string][]) => {
    const groups = new Map<string, CableTotal>()
    for (const row of rows)
      for (const [key, label] of new Map(keys(row))) {
        let total = groups.get(key)
        if (!total) groups.set(key, (total = empty(key, label)))
        add(total, row)
      }
    return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true }))
  }
  const all = empty('all', 'All cables')
  for (const row of rows) add(all, row)
  return {
    all,
    byType: group((r) => {
      const type = r.type === 'custom' && r.customType ? `custom: ${r.customType}` : (r.type ?? 'unspecified')
      return [[type, type]]
    }),
    byStatus: group((r) => [[r.status ?? 'unspecified', r.status ?? 'unspecified']]),
    byFloor: group((r) => [[r.rootId, r.floor]]),
    byRoom: group((r) => {
      const run = doc.nodes[r.runId] as NodeOf<'polyline'>
      return [run.cable!.from, run.cable!.to].map((end): [string, string] => {
        const room = end ? roomNode(doc, end.node) : null
        if (room === null) return ['', 'No room']
        return [room.id, `${rootLabel(doc, rootOf(doc, room.id)!.id)}: ${room.name || room.id}`]
      })
    }),
    byRack: group((r) => r.racks.map((id) => [id, endpointName(doc, id, options)])),
  }
}

export interface PortUse {
  port: string
  cableId: string
  runId: string
}

export interface PanelReport {
  nodeId: string
  name: string
  ports: number
  /** True when the panel says no number of ports and the symbol's 24 is taken. */
  portsAssumed: boolean
  occupied: PortUse[]
  unassigned: number[]
  /** Cables that end on the panel without saying which port. */
  withoutPort: string[]
}

/** Every port each cable claims on an object, at its ends or as its switch port. Retired cables claim none. */
function portUses(runs: CableRun[]): (PortUse & { node: string })[] {
  return runs.flatMap((run) =>
    run.cable.status === 'retired'
      ? []
      : [run.cable.from, run.cable.to, run.cable.switchPort].flatMap((end) => (end ? portsOf(end.port).map((port) => ({ node: end.node, port, cableId: run.cable.id, runId: run.id })) : [])),
  )
}

/** Occupancy of every patch panel (`tech.patchpanel`). */
export function patchPanelReport(doc: Document, options: CableOptions = {}): PanelReport[] {
  const runs = cableRuns(doc)
  const uses = portUses(runs)
  return Object.values(doc.nodes).flatMap((node) => {
    if (node.type !== 'parametric' || node.kind !== 'tech.patchpanel') return []
    const set = node.props.ports
    const valid = Number.isInteger(set) && (set as number) >= 1 && (set as number) <= 1000
    const ports = valid ? (set as number) : 24
    const occupied = uses
      .filter((u) => u.node === node.id)
      .map(({ port, cableId, runId }) => ({ port, cableId, runId }))
      .sort((a, b) => a.port.localeCompare(b.port, 'en', { numeric: true }))
    const taken = new Set(occupied.map((u) => u.port))
    const withoutPort = runs
      .filter((r) => r.cable.status !== 'retired' && [r.cable.from, r.cable.to].some((end) => end?.node === node.id && portsOf(end.port).length === 0))
      .map((r) => r.cable.id)
    return [{ nodeId: node.id, name: endpointName(doc, node.id, options), ports, portsAssumed: !valid, occupied, unassigned: Array.from({ length: ports }, (_, i) => i + 1).filter((p) => !taken.has(String(p))), withoutPort }]
  })
}

const validDate = (text: string) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text)

/** Everything wrong or uncertain about the runs. */
export function cableWarnings(doc: Document, options: CableOptions = {}): CableWarning[] {
  const runs = cableRuns(doc)
  const out: CableWarning[] = []
  const add = (run: { id: string; cable: Cable }, code: WarningCode, message: string, values?: Said['values'], variant?: string, severity: CableWarning['severity'] = 'warning') =>
    out.push({ code, severity, message: `${run.cable.id}: ${message}`, values, variant, runId: run.id, cableId: run.cable.id })

  const byId = new Map<string, number>()
  for (const run of runs) byId.set(idKey(run.cable.id), (byId.get(idKey(run.cable.id)) ?? 0) + 1)

  for (const run of runs) {
    const { cable } = run
    if (byId.get(idKey(cable.id))! > 1) add(run, 'duplicate-id', 'More than one run has this cable ID.')
    if (doc.nodes[run.rootId]?.type === 'component') add(run, 'run-in-component', 'It is drawn inside a component: it is counted once, not once for each placement.')
    if (inView(doc, run.node.parent)) add(run, 'run-in-view', 'It is drawn in a view, whose lines are not the building: its length and place are not to be relied on.')
    for (const side of ['from', 'to'] as const) {
      const end = cable[side]
      if (!end) add(run, 'missing-endpoint', `No "${side}" end is set.`, {}, side)
      else if (!nodeAt(doc, end.node)) add(run, 'endpoint-deleted', `The object at its "${side}" end is no longer in the drawing.`, {}, side)
      else if (pageOf(doc, end.node)?.id !== pageOf(doc, run.id)?.id) add(run, 'endpoint-other-page', `Its "${side}" end is on another page.`, {}, side)
      else if (rootOf(doc, end.node)?.id !== run.rootId) add(run, 'endpoint-other-level', `Its "${side}" end is on another level: the height between floors must be given in a drop or a height.`, {}, side)
    }
    if (cable.switchPort && !nodeAt(doc, cable.switchPort.node)) add(run, 'endpoint-deleted', 'The switch of its switch port is no longer in the drawing.', {}, 'switch')
    const known = (value: string | undefined, list: readonly string[], what: string) => {
      if (value !== undefined && !list.includes(value)) add(run, 'invalid-value', `"${value}" is not a known ${what}.`, { value })
    }
    known(cable.type, CABLE_TYPES, 'cable type')
    known(cable.status, CABLE_STATUSES, 'status')
    known(cable.pathway, CABLE_PATHWAYS, 'pathway')
    known(cable.testResult?.result, CABLE_TEST_RESULTS, 'test result')
    for (const date of [cable.installDate, cable.testResult?.date]) if (date !== undefined && !validDate(date)) add(run, 'invalid-value', `"${date}" is not a date written YYYY-MM-DD.`, { value: date }, 'date')
    const { issues, length } = measure(doc, run, options)
    for (const issue of issues) add(run, issue.code, issue.message, issue.values, issue.variant)
    const long = length.measuredMm ?? (length.routedMm === null ? null : length.routedMm + (length.serviceLoopMm ?? 0))
    if (long !== null && long > COPPER_ADVISORY_MM && COPPER_ETHERNET.includes(cable.type ?? ''))
      add(run, 'copper-length', `${round(long / 1000, 1)} m is over the 90 m usually allowed for a copper Ethernet link (advisory, not a test).`, { length: long, most: COPPER_ADVISORY_MM }, undefined, 'advisory')
    if (run.count > 1) {
      for (const end of [cable.from, cable.to]) {
        const n = portsOf(end?.port).length
        if (n > 0 && n !== run.count) add(run, 'bundle-ports', `A bundle of ${run.count} cables names ${n} port(s) at one end.`, { count: run.count, ports: n })
      }
    }
  }

  const claims = new Map<string, Map<string, PortUse>>()
  const panels = new Map(patchPanelReport(doc, options).map((p) => [p.nodeId, p]))
  for (const use of portUses(runs)) {
    const key = JSON.stringify([use.node, use.port])
    let by = claims.get(key)
    if (!by) claims.set(key, (by = new Map()))
    by.set(use.runId, use)
    const panel = panels.get(use.node)
    if (panel && !(/^\d+$/.test(use.port) && Number(use.port) >= 1 && Number(use.port) <= panel.ports))
      add({ id: use.runId, cable: (doc.nodes[use.runId] as NodeOf<'polyline'>).cable! }, 'port-out-of-range', `${panel.name} has no port "${use.port}" (1 to ${panel.ports}).`, { device: panel.name, node: use.node, port: use.port, ports: panel.ports })
  }
  for (const [key, by] of claims) {
    if (by.size < 2) continue
    const [node, port] = JSON.parse(key) as [string, string]
    const ids = [...by.values()].map((u) => u.cableId).join(', ')
    for (const use of by.values())
      add({ id: use.runId, cable: (doc.nodes[use.runId] as NodeOf<'polyline'>).cable! }, 'port-double-use', `Port ${port} of ${endpointName(doc, node, options)} is claimed by ${ids}.`, { device: endpointName(doc, node, options), node, port, cables: ids })
  }
  return out
}

/** The ID after the highest one with this prefix, so that the number of a removed middle cable is not reused. */
export function nextCableId(doc: Document, prefix = 'C', width = 3): string {
  let max = 0
  for (const run of cableRuns(doc)) {
    const id = run.cable.id.trim()
    if (!id.toLowerCase().startsWith(prefix.toLowerCase())) continue
    const rest = id.slice(prefix.length).replace(/^-/, '')
    if (/^\d{1,12}$/.test(rest)) max = Math.max(max, Number(rest))
  }
  return prefix + String(max + 1).padStart(Math.min(Math.max(width, 1), 12), '0')
}

/**
 * Refuses what a new or changed run may not hold. The schema checks ranges; this checks meaning.
 * Only what `changed` names is checked: what a drawing already holds (a newer type, an ID repeated
 * by copying, heights of a route since cut) is reported by `cableWarnings` and stops no other change.
 */
function checkRun(doc: Document, cable: Cable, points: Vec2[], self: string | null, changed: (key: keyof Cable | 'points') => boolean): void {
  const fail = (why: string) => {
    throw new Error(`Cable ${cable.id ?? '(no ID)'}: ${why}`)
  }
  if (typeof cable.id !== 'string' || !cable.id.trim()) fail('a cable ID is needed.')
  if (changed('id') && cableRuns(doc).some((r) => r.id !== self && idKey(r.cable.id) === idKey(cable.id))) fail('this cable ID is already used.')
  if (changed('points') && (points.length < 2 || !points.every((p) => finite(p.x) && finite(p.y)))) fail('a route needs at least two points with finite coordinates.')
  const known = (key: keyof Cable, value: string | undefined, list: readonly string[], what: string) => {
    if (changed(key) && value !== undefined && !list.includes(value)) fail(`"${value}" is not a ${what} (${list.join(', ')}).`)
  }
  known('type', cable.type, CABLE_TYPES, 'cable type')
  known('status', cable.status, CABLE_STATUSES, 'status')
  known('pathway', cable.pathway, CABLE_PATHWAYS, 'pathway')
  known('testResult', cable.testResult?.result, CABLE_TEST_RESULTS, 'test result')
  if (changed('installDate') && cable.installDate !== undefined && !validDate(cable.installDate)) fail('the install date must be a date written YYYY-MM-DD.')
  if (changed('testResult') && cable.testResult?.date !== undefined && !validDate(cable.testResult.date)) fail('the test date must be a date written YYYY-MM-DD.')
  if ((changed('z') || changed('points')) && cable.z && cable.z.length !== points.length) fail(`${cable.z.length} heights for ${points.length} points.`)
  if ((changed('drops') || changed('points')) && cable.drops?.some((d) => d.at >= points.length)) fail('a drop is at a point the route does not have.')
}

export interface NewCableRun {
  /** A page, level or group. */
  parent: string
  points: Vec2[]
  /** Its `id` defaults to `nextCableId`. */
  cable: Omit<Cable, 'id'> & { id?: string }
  layer?: string
  name?: string
}

/** The operations that draw a new cable run; `id` is the node's. Throws on invalid input. */
export function createCableRunOps(doc: Document, input: NewCableRun): { ops: Op[]; id: string; cableId: string } {
  const cable: Cable = { ...input.cable, id: (input.cable.id ?? nextCableId(doc)).trim() }
  if (inView(doc, input.parent)) throw new Error(`Cable ${cable.id}: a run goes on a page, level or group of the plan, not in a view.`)
  checkRun(doc, cable, input.points, null, () => true)
  for (const end of [cable.from, cable.to, cable.switchPort]) if (end && !nodeAt(doc, end.node)) throw new Error(`Cable ${cable.id}: there is no object "${end.node}".`)
  const id = newId('cable')
  // What a component holds is on no layer.
  const layer = rootOf(doc, input.parent)?.type === 'component' ? undefined : (input.layer ?? layersOf(doc)[0]?.id)
  const ops: Op[] = [{ op: 'add_node', node: { type: 'polyline', id, parent: input.parent, ...(layer === undefined ? {} : { layer }), points: input.points, cable, ...(input.name ? { name: input.name } : {}) } }]
  applyOps(doc, ops)
  return { ops, id, cableId: cable.id }
}

/**
 * The operations that change a run: its points, and properties of its cable, where null removes one.
 * A polyline that is not yet a run becomes one. Changing the number of points of a route with heights
 * or drops needs them given again. Ends already disconnected may stay so.
 */
export function updateCableRunOps(doc: Document, runId: string, change: { points?: Vec2[]; cable?: { [K in keyof Cable]?: Cable[K] | null } }): { ops: Op[] } {
  const node = nodeAt(doc, runId)
  if (node?.type !== 'polyline') throw new Error(`"${runId}" is not a polyline`)
  if (!node.cable && !change.cable) {
    const ops: Op[] = change.points ? [{ op: 'update_node', id: runId, patch: { points: change.points } }] : []
    applyOps(doc, ops)
    return { ops }
  }
  if (!node.cable && inView(doc, node.parent)) throw new Error(`"${runId}" is drawn in a view: a run goes on the plan.`)
  const merged: Record<string, unknown> = { ...node.cable }
  for (const [key, value] of Object.entries(change.cable ?? {})) {
    if (value === null) delete merged[key]
    else if (value !== undefined) merged[key] = value
  }
  if (merged.id === undefined && !node.cable) merged.id = nextCableId(doc)
  if (typeof merged.id === 'string') merged.id = change.cable?.id === undefined ? merged.id : merged.id.trim()
  const cable = merged as Cable
  const points = change.points ?? node.points
  if (points.length !== node.points.length && node.cable?.drops?.length && change.cable?.drops === undefined)
    throw new Error(`Cable ${cable.id}: the route's points changed in number; give its drops again.`)
  // What is sent back as it was is no change.
  const differs = (next: unknown, held: unknown) => JSON.stringify(next) !== JSON.stringify(held)
  checkRun(doc, cable, points, runId, (key) => !node.cable || (key === 'points' ? differs(points, node.points) : differs(cable[key], node.cable[key])))
  for (const end of [change.cable?.from, change.cable?.to, change.cable?.switchPort]) if (end && !nodeAt(doc, end.node)) throw new Error(`Cable ${cable.id}: there is no object "${end.node}".`)
  const ops: Op[] = [{ op: 'update_node', id: runId, patch: { cable, ...(change.points ? { points: change.points } : {}) } }]
  applyOps(doc, ops)
  return { ops }
}

export interface CsvOptions extends CableOptions {
  /** The unit lengths are written in; the drawing stays in millimetres. 'm' when left out. */
  unit?: 'ft' | 'm'
  /** Decimal places of lengths, 1 when left out. */
  decimals?: number
  labelFormat?: string
  /** Writes the notes of the runs, which are private as a client copy of the drawing treats them. Off by default. */
  includePrivate?: boolean
}

const MM_PER = { ft: 304.8, m: 1000 }

/** The schedule as CSV (RFC 4180). A value that is not known is left empty. */
export function cableScheduleCsv(doc: Document, options: CsvOptions = {}): string {
  const unit = options.unit ?? 'm'
  if (!Object.hasOwn(MM_PER, unit)) throw new Error(`"${unit}" is not a unit of the schedule (ft, m).`)
  const decimals = finite(options.decimals) ? Math.min(Math.max(Math.trunc(options.decimals), 0), 6) : 1
  const len = (mm: number | null) => (mm === null ? '' : (mm / MM_PER[unit]).toFixed(decimals))
  const columns: [string, (r: ScheduleRow) => string | number | null][] = [
    ['Cable ID', (r) => r.cableId],
    ['Label', (r) => r.label],
    ['Type', (r) => r.type],
    ['Custom type', (r) => r.customType],
    ['Cables', (r) => r.count],
    ['Status', (r) => r.status],
    ['Pathway', (r) => r.pathway],
    ['Colour', (r) => r.colour],
    ['Floor', (r) => r.floor],
    ['From', (r) => r.from],
    ['From port', (r) => r.fromPort],
    ['From room', (r) => r.fromRoom],
    ['To', (r) => r.to],
    ['To port', (r) => r.toPort],
    ['To room', (r) => r.toRoom],
    [`Horizontal each (${unit})`, (r) => len(r.length.horizontalMm)],
    [`Vertical each (${unit})`, (r) => len(r.length.verticalMm)],
    [`Estimated routed each (${unit})`, (r) => len(r.length.routedMm)],
    ['Estimate is lower bound', (r) => (r.length.partial ? 'yes' : '')],
    [`Measured as-built each (${unit})`, (r) => len(r.length.measuredMm)],
    [`Service loop each (${unit})`, (r) => len(r.length.serviceLoopMm)],
    ['Waste (%)', (r) => r.length.wastePercent],
    [`Purchase total (${unit})`, (r) => len(r.length.purchaseMm)],
    ['Purchase basis', (r) => r.length.basis],
    ['Plan scale', (r) => r.length.scale],
    ['VLAN', (r) => r.vlan],
    ['Switch port', (r) => r.switchPort],
    ['Install date', (r) => r.installDate],
    ['Test result', (r) => r.testResult],
    ...(options.includePrivate === true ? [['Notes', (r: ScheduleRow) => r.notes] as (typeof columns)[number]] : []),
  ]
  const cell = (value: string | number | null) => {
    let text = value === null ? '' : String(value)
    if (typeof value === 'string') text = guardFormula(text)
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  const rows = cableSchedule(doc, options)
  return [columns.map(([title]) => cell(title)), ...rows.map((row) => columns.map(([, value]) => cell(value(row))))].map((line) => line.join(',')).join('\r\n') + '\r\n'
}
