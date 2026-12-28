/**
 * Smart home and device inventory: every technology, electrical, HVAC and appliance object placed on
 * a page (inside component placements too), its room, its record, what controls what, warnings,
 * redacted exports and UniFi list matching. Pure: no Node, no DOM. The document is never changed
 * here; changes are returned as operations for `applyOps`.
 *
 * Assumptions, also listed in every JSON export (`ASSUMPTIONS`):
 * a device's room is the smallest room around its middle (for a kind with no box of its own, its
 * insertion point, 25 mm in front of its back for a wall-mounted one); a control link says what controls what, not how, so its medium is only
 * inferred from the protocol fields; a field not written in the drawing stays missing, except
 * choices with a kind default, which are listed in `assumed`.
 */
import {
  applyOps,
  applyTransform,
  childrenOf,
  inverseTransform,
  isGroupLike,
  isVisible,
  levelsOn,
  pagesOf,
  portsOf,
  primitiveBounds,
  roomAt,
  unionBounds,
  type Document,
  type Node,
  type NodeOf,
  type Op,
  type Registry,
  type Transform,
  type Vec2,
} from '@opencalque/core'

export const PRIVATE_FIELDS = ['haEntity', 'unifiId', 'ipAddress', 'macAddress', 'serialNumber', 'network', 'notes'] as const
export type PrivateField = (typeof PRIVATE_FIELDS)[number]

/** Architectural kinds that are HVAC or appliances. Fitted hobs, sinks and dishwashers are parts of base units and are not listed. */
export const ARCH_DEVICE_KINDS: readonly string[] = [
  'arch.aircon',
  'arch.heatpump',
  'arch.boiler',
  'arch.waterheater',
  'arch.radiator',
  'arch.towelradiator',
  'arch.washer',
  'arch.dryer',
  'arch.fridge',
  'arch.fridge.american',
  'arch.freezer',
  'arch.hood',
  'arch.fireplace',
]

export const isInventoryKind = (kind: string): boolean => kind.startsWith('tech.') || kind.startsWith('elec.') || ARCH_DEVICE_KINDS.includes(kind)

export const ASSUMPTIONS: readonly string[] = [
  'A room is found from the walls around the middle of the object (of its own box, when its kind has one; else 25 mm in front of the back of a wall-mounted one); it is not stored.',
  'Control relations come from control links. The wired or wireless medium is inferred from protocol fields only; no hub or bridge path is assumed.',
  'Choices not written in the drawing (status, protocol, power, verification) show the kind default and are listed in "assumed".',
  'Numeric ratings are listed only when written in the drawing and above 0. Nothing is calculated from them.',
  'Components that are not placed on a page are not listed.',
]

const TEXT_FIELDS = ['assetId', 'manufacturer', 'model'] as const
const CHOICE_FIELDS = ['status', 'verification', 'protocol', 'power'] as const
const SPEC_FIELDS = ['capacityBtuh', 'airflowCfm', 'watts', 'va', 'kwh', 'poeBudget', 'amps', 'volts', 'ports', 'outlets', 'units'] as const

/** As deep as core counts components inside components. */
const MAX_DEPTH = 8
/** Nested placements multiply: past this many objects the walk stops and says so. */
const MAX_DEVICES = 20_000
const PROBE = 25

export interface RoomRef {
  /** Unique per placement: instance ids and the room's id. */
  key: string
  id: string
  name: string
}

export interface InventoryDevice {
  /** Unique per placement: the ids of the instances it is placed through, then its node id, joined by "/". */
  key: string
  nodeId: string
  /** The object's own name, '' when it has none. */
  name: string
  kind: string
  kindLabel: string
  page: { id: string; name: string }
  level: { id: string; name: string } | null
  /** The names of the components it is inside, outermost first. */
  components: string[]
  /** Where its insertion point is on the plan, in mm (a corner of it, for some kinds). */
  position: Vec2
  room: RoomRef | null
  /** 'unnamed': walls close a space around it but no room is named there. */
  roomStatus: 'room' | 'unnamed' | 'none'
  hidden: boolean
  assetId?: string
  manufacturer?: string
  model?: string
  status?: string
  verification?: string
  protocol?: string
  power?: string
  /** Choice fields above that come from the kind's default, not from the drawing. */
  assumed: string[]
  specs: Record<string, number>
  /** Never exported unless asked for. */
  private: Partial<Record<PrivateField, string>>
}

export type Medium = 'wired' | 'wireless' | 'mixed' | 'unknown'
export type Cardinality = 'one-to-one' | 'one-to-many' | 'many-to-one' | 'many-to-many'

export interface ControlRelation {
  linkId: string
  /** Device keys. */
  from: string
  to: string
  /** Inferred from the protocol fields of both ends (or, for a remote control, its kind); 'unknown' when an end says nothing. */
  medium: Medium
  /** The medium rests on a protocol that is a kind default, not written in the drawing. */
  assumed: boolean
  cardinality: Cardinality
}

export interface Controls {
  relations: ControlRelation[]
  byController: { controller: string; targets: string[] }[]
  byTarget: { target: string; controllers: string[] }[]
  /** Controllers (they have a control output) that control nothing. */
  idle: string[]
  /** Devices whose control input is required by their kind and that nothing controls. */
  uncontrolled: string[]
}

export interface InventoryWarning {
  code: 'duplicate-asset-id' | 'duplicate-ip' | 'duplicate-mac' | 'invalid-ip' | 'invalid-mac' | 'no-room' | 'truncated'
  /** Never contains a private value. */
  message: string
  devices: string[]
}

export interface Inventory {
  devices: InventoryDevice[]
  controls: Controls
  warnings: InventoryWarning[]
}

/** A MAC address as 12 lower-case hex digits joined by ":", or null when it is not one. */
export function normalizeMac(value: string): string | null {
  const text = value.trim().toLowerCase()
  if (!/^([0-9a-f]{2}([:-])(?:[0-9a-f]{2}\2){4}[0-9a-f]{2}|[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}|[0-9a-f]{12})$/.test(text)) return null
  return text.replace(/[^0-9a-f]/g, '').match(/../g)!.join(':')
}

/** An IPv4 address without leading zeros, or a lower-case IPv6 one (checked loosely, not expanded), or null. */
export function normalizeIp(value: string): string | null {
  const text = value.trim().toLowerCase()
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) {
    const parts = text.split('.').map(Number)
    return parts.every((n) => n <= 255) ? parts.join('.') : null
  }
  const halves = text.split('::')
  const groups = text.split(':').filter((g) => g !== '')
  const hex = groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))
  return text.includes(':') && !text.includes(':::') && hex && (halves.length === 2 ? groups.length < 8 : halves.length === 1 && groups.length === 8 && !text.startsWith(':') && !text.endsWith(':')) ? text : null
}

/** One spelling of a valid address, to compare by: an IPv6 one with all its eight groups written. */
function ipKey(value: string): string | null {
  const ip = normalizeIp(value)
  if (ip === null || !ip.includes(':')) return ip
  const [head, tail] = ip.split('::').map((half) => half.split(':').filter((g) => g !== ''))
  const all = tail ? [...head, ...Array<string>(8 - head.length - tail.length).fill('0'), ...tail] : head
  return all.map((g) => parseInt(g, 16).toString(16)).join(':')
}

const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : undefined)

interface Placement {
  instance: string
  transform: Transform
}
interface Frame {
  /** Innermost last. */
  chain: Placement[]
  components: string[]
  hidden: boolean
}

const toPlan = (p: Vec2, chain: Placement[]): Vec2 => chain.reduceRight((q, step) => applyTransform(q, step.transform), p)
const toLocal = (p: Vec2, chain: Placement[]): Vec2 => chain.reduce((q, step) => inverseTransform(q, step.transform), p)
const prefix = (chain: Placement[]) => chain.map((step) => `${step.instance}/`).join('')

/** What a page, level or component holds, with groups opened up; a hidden group hides what it holds. */
const inside = (doc: Document, id: string, hidden = false): { node: Node; hidden: boolean }[] =>
  childrenOf(doc, id).flatMap((node) => (isGroupLike(node) ? inside(doc, node.id, hidden || !isVisible(doc, node)) : [{ node, hidden }]))

interface Found {
  node: NodeOf<'parametric'>
  frame: Frame
}
/** A component where it is placed, whose walls may close a space. */
interface Space {
  root: string
  chain: Placement[]
}
interface PlacedRoom extends Space {
  node: NodeOf<'room'>
}
interface PlacedLink {
  node: NodeOf<'link'>
  chain: Placement[]
}

/**
 * The point of an object, in its own coordinates, that says which room it is in: the middle of its
 * box; for a kind with none, its insertion point, moved to the middle along X when it is drawn from
 * one end, and into the room when it hangs on a wall. What a kind draws reaches far past the object
 * (a camera's view), so its whole drawing is not used.
 */
function probeOf(registry: Registry, node: NodeOf<'parametric'>): Vec2 {
  const kind = registry.parametric.get(node.kind)
  if (!kind) return { x: 0, y: 0 }
  const y = kind.mount?.on === 'wall' ? PROBE : 0
  try {
    const props = registry.resolveProps(kind, node.props)
    const box = kind.box?.bounds(props)
    if (box) return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 }
    const drawn = kind.build(props, {}).reduce<ReturnType<typeof primitiveBounds> | null>((sum, p) => unionBounds(sum, primitiveBounds(p)), null)
    return { x: drawn && drawn.minX >= 0 ? (drawn.minX + drawn.maxX) / 2 : 0, y }
  } catch {
    return { x: 0, y }
  }
}

/** The room around a plan point: the smallest among those whose space holds it, on the plan or in components placed on it. */
function findRoom(doc: Document, plan: string, point: Vec2, rooms: PlacedRoom[], placed: Space[]): { room: RoomRef | null; status: InventoryDevice['roomStatus'] } {
  let best: { room: PlacedRoom; area: number } | null = null
  for (const room of rooms) {
    const region = roomAt(doc, room.root, room.node)
    if (!region || roomAt(doc, room.root, toLocal(point, room.chain)) !== region) continue
    const scale = room.chain.reduce((k, { transform: t }) => k * (t.scale ?? 1) ** 2 * (t.scaleX ?? 1) * (t.scaleY ?? 1), 1)
    const area = region.area * scale
    if (!best || area < best.area) best = { room, area }
  }
  if (best) return { room: { key: prefix(best.room.chain) + best.room.node.id, id: best.room.node.id, name: best.room.node.name ?? '' }, status: 'room' }
  const closed = roomAt(doc, plan, point) || placed.some((space) => roomAt(doc, space.root, toLocal(point, space.chain)))
  return { room: null, status: closed ? 'unnamed' : 'none' }
}

function record(doc: Document, registry: Registry, found: Found, where: Pick<InventoryDevice, 'page' | 'level' | 'room' | 'roomStatus'>): InventoryDevice {
  const { node, frame } = found
  const kind = registry.parametric.get(node.kind)
  const device: InventoryDevice = {
    key: prefix(frame.chain) + node.id,
    nodeId: node.id,
    name: node.name ?? '',
    kind: node.kind,
    kindLabel: kind?.label ?? node.kind,
    ...where,
    components: frame.components,
    position: toPlan({ x: node.x, y: node.y }, frame.chain),
    hidden: frame.hidden || !isVisible(doc, node),
    assumed: [],
    specs: {},
    private: {},
  }
  for (const key of TEXT_FIELDS) {
    const value = textOf(node.props[key])
    if (value !== undefined) device[key] = value
  }
  for (const key of CHOICE_FIELDS) {
    const written = textOf(node.props[key])
    const fallback = textOf(kind?.params.find((p) => p.key === key)?.default)
    if (written !== undefined) device[key] = written
    else if (fallback !== undefined) {
      device[key] = fallback
      device.assumed.push(key)
    }
  }
  for (const key of SPEC_FIELDS) {
    const value = node.props[key]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) device.specs[key] = value
  }
  for (const key of PRIVATE_FIELDS) {
    const value = textOf(node.props[key])
    if (value !== undefined) device.private[key] = value
  }
  return device
}

/** Every device on the pages of a drawing, with rooms, control relations and warnings. Hidden ones are listed and flagged. */
export function buildInventory(doc: Document, registry: Registry): Inventory {
  const devices: InventoryDevice[] = []
  const links: PlacedLink[] = []
  let truncated = false

  for (const page of pagesOf(doc)) {
    const levels = levelsOn(doc, page.id)
    for (const level of [null, ...levels]) {
      const plan = level?.id ?? page.id
      const found: Found[] = []
      const rooms: PlacedRoom[] = []
      const placed: Space[] = []
      let walked = 0
      const visit = (nodes: { node: Node; hidden: boolean }[], root: string, frame: Frame) => {
        for (const { node, hidden } of nodes) {
          if (++walked > MAX_DEVICES * 10 || devices.length + found.length >= MAX_DEVICES) {
            truncated = true
            return
          }
          if (node.type === 'room') rooms.push({ node, root, chain: frame.chain })
          else if (node.type === 'link') links.push({ node, chain: frame.chain })
          else if (node.type === 'parametric' && isInventoryKind(node.kind)) found.push({ node, frame: hidden ? { ...frame, hidden } : frame })
          else if (node.type === 'instance' && node.of === undefined) {
            const component = doc.nodes[node.component]
            if (component?.type !== 'component') continue
            if (frame.chain.length >= MAX_DEPTH) {
              truncated = true
              continue
            }
            const transform = { x: node.x, y: node.y, rotation: node.rotation, flipX: node.flipX, scale: node.scale, scaleX: node.scaleX, scaleY: node.scaleY }
            const chain = [...frame.chain, { instance: node.id, transform }]
            placed.push({ root: component.id, chain })
            visit(inside(doc, component.id), component.id, {
              chain,
              components: [...frame.components, component.name ?? ''],
              hidden: frame.hidden || hidden || !isVisible(doc, node),
            })
          }
        }
      }
      visit(inside(doc, plan), plan, { chain: [], components: [], hidden: level !== null && !isVisible(doc, level) })

      for (const one of found) {
        const { node, frame } = one
        const origin = { x: node.x, y: node.y }
        const wall = registry.parametric.get(node.kind)?.mount?.on === 'wall'
        const probe = applyTransform(probeOf(registry, node), { x: node.x, y: node.y, rotation: node.rotation, flipX: node.flipX })
        let where = findRoom(doc, plan, toPlan(probe, frame.chain), rooms, placed)
        if (wall && where.status === 'none') where = findRoom(doc, plan, toPlan(origin, frame.chain), rooms, placed)
        devices.push(record(doc, registry, one, { page: { id: page.id, name: page.name ?? '' }, level: level ? { id: level.id, name: level.name ?? '' } : null, room: where.room, roomStatus: where.status }))
      }
    }
  }

  return { devices, controls: controlsOf(doc, registry, devices, links), warnings: warningsOf(devices, truncated) }
}

const WIRELESS = new Set(['wi-fi', 'zigbee', 'z-wave', 'thread', 'bluetooth', 'rf'])

/** How a device talks, when its record says so. Matter runs over several media: unknown. */
function mediumOf(device: InventoryDevice): 'wired' | 'wireless' | null {
  if (device.kind === 'elec.remote') return 'wireless'
  const protocol = device.protocol?.toLowerCase()
  return protocol === 'wired' ? 'wired' : protocol && WIRELESS.has(protocol) ? 'wireless' : null
}

function controlsOf(doc: Document, registry: Registry, devices: InventoryDevice[], links: PlacedLink[]): Controls {
  const byKey = new Map(devices.map((d) => [d.key, d]))
  const relations: ControlRelation[] = []
  const targets = new Map<string, Set<string>>()
  const controllers = new Map<string, Set<string>>()
  for (const { node, chain } of links) {
    if ((node.role ?? 'control') !== 'control') continue
    const from = byKey.get(prefix(chain) + node.from)
    const to = byKey.get(prefix(chain) + node.to)
    if (!from || !to) continue
    const [a, b] = [mediumOf(from), mediumOf(to)]
    // A remote control has no wire to what it controls. Otherwise one silent end leaves the path unknown:
    // a Wi-Fi relay switches its lamp by a wire.
    const remote = from.kind === 'elec.remote'
    const medium: Medium = a && b ? (a === b ? a : 'mixed') : remote ? 'wireless' : 'unknown'
    const assumed = medium !== 'unknown' && [from, to].some((d) => d.kind !== 'elec.remote' && mediumOf(d) !== null && d.assumed.includes('protocol'))
    relations.push({ linkId: node.id, from: from.key, to: to.key, medium, assumed, cardinality: 'one-to-one' })
    targets.set(from.key, (targets.get(from.key) ?? new Set()).add(to.key))
    controllers.set(to.key, (controllers.get(to.key) ?? new Set()).add(from.key))
  }
  for (const r of relations) {
    const many = targets.get(r.from)!.size > 1
    const shared = controllers.get(r.to)!.size > 1
    r.cardinality = many ? (shared ? 'many-to-many' : 'one-to-many') : shared ? 'many-to-one' : 'one-to-one'
  }
  const ports = (d: InventoryDevice) => portsOf(doc.nodes[d.nodeId], registry).filter((port) => port.carries === 'control')
  return {
    relations,
    byController: [...targets].map(([controller, set]) => ({ controller, targets: [...set] })),
    byTarget: [...controllers].map(([target, set]) => ({ target, controllers: [...set] })),
    idle: devices.filter((d) => !targets.has(d.key) && ports(d).some((p) => p.way === 'out')).map((d) => d.key),
    uncontrolled: devices.filter((d) => !controllers.has(d.key) && ports(d).some((p) => p.way === 'in' && p.required)).map((d) => d.key),
  }
}

function warningsOf(devices: InventoryDevice[], truncated: boolean): InventoryWarning[] {
  const warnings: InventoryWarning[] = []
  const duplicates = (code: InventoryWarning['code'], what: string, value: (d: InventoryDevice) => string | null | undefined, show: boolean) => {
    const groups = new Map<string, string[]>()
    for (const d of devices) {
      const v = value(d)
      if (v) groups.set(v, [...(groups.get(v) ?? []), d.key])
    }
    for (const [v, keys] of groups) if (keys.length > 1) warnings.push({ code, message: `${keys.length} devices have the same ${what}${show ? ` "${v}"` : ''}.`, devices: keys })
  }
  duplicates('duplicate-asset-id', 'asset ID (compared ignoring case)', (d) => d.assetId?.toLowerCase(), true)
  duplicates('duplicate-ip', 'IP address', (d) => d.private.ipAddress && ipKey(d.private.ipAddress), false)
  duplicates('duplicate-mac', 'MAC address', (d) => d.private.macAddress && normalizeMac(d.private.macAddress), false)
  for (const d of devices) {
    if (d.private.ipAddress && !normalizeIp(d.private.ipAddress)) warnings.push({ code: 'invalid-ip', message: 'The IP address is not a valid one.', devices: [d.key] })
    if (d.private.macAddress && !normalizeMac(d.private.macAddress)) warnings.push({ code: 'invalid-mac', message: 'The MAC address is not a valid one.', devices: [d.key] })
    if (d.roomStatus !== 'room') warnings.push({ code: 'no-room', message: d.roomStatus === 'unnamed' ? 'The space around this device has no named room.' : 'This device is in no room.', devices: [d.key] })
  }
  if (truncated) warnings.push({ code: 'truncated', message: 'The drawing nests or places too many objects: the inventory is incomplete.', devices: [] })
  return warnings
}

export type ScheduleBy = 'room' | 'type' | 'protocol' | 'power' | 'status'

export interface ScheduleGroup {
  key: string
  /** 'No room' or 'Not set' for what is missing. */
  label: string
  count: number
  devices: InventoryDevice[]
}

/** The devices grouped, groups by label, what is missing last. Rooms of one name on different plans are apart. */
export function schedule(inventory: Inventory, by: ScheduleBy): ScheduleGroup[] {
  const groups = new Map<string, ScheduleGroup & { missing: boolean }>()
  for (const d of inventory.devices) {
    let key: string
    let label: string | undefined
    if (by === 'room') {
      key = d.room ? `${d.level?.id ?? d.page.id}/${d.room.key}` : ''
      label = d.room ? [d.page.name, d.level?.name, d.room.name || 'Unnamed room'].filter(Boolean).join(' / ') : undefined
    } else if (by === 'type') {
      key = d.kind
      label = d.kindLabel
    } else {
      label = d[by]
      key = label ?? ''
    }
    let group = groups.get(key)
    if (!group) groups.set(key, (group = { key, label: label ?? (by === 'room' ? 'No room' : 'Not set'), count: 0, devices: [], missing: label === undefined }))
    group.count++
    group.devices.push(d)
  }
  return [...groups.values()]
    .sort((a, b) => Number(a.missing) - Number(b.missing) || a.label.localeCompare(b.label, 'en', { numeric: true }) || a.key.localeCompare(b.key))
    .map(({ missing: _, ...group }) => group)
}

export interface ExportOptions {
  /** Writes haEntity, unifiId, ipAddress, macAddress, serialNumber, network and notes. Off by default. */
  includePrivate?: boolean
}

/**
 * One CSV cell, always quoted (a spreadsheet set to another separator cannot split it). A text a
 * spreadsheet would read as a formula gets a leading apostrophe.
 */
export function csvCell(value: string | number | boolean | undefined | null): string {
  if (value === undefined || value === null) return '""'
  let text = String(value)
  if (typeof value === 'string' && /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

/** A device as it is written out, private fields only when asked for. */
function exported(d: InventoryDevice, includePrivate: boolean): Omit<InventoryDevice, 'private'> & { private?: InventoryDevice['private'] } {
  const { private: secret, ...rest } = d
  return includePrivate ? { ...rest, private: { ...secret } } : rest
}

/** One row per device. A missing value is an empty cell. */
export function exportCsv(inventory: Inventory, options: ExportOptions = {}): string {
  const columns: [string, (d: InventoryDevice) => string | number | boolean | undefined][] = [
    ['key', (d) => d.key],
    ['name', (d) => d.name],
    ['kind', (d) => d.kind],
    ['type', (d) => d.kindLabel],
    ['page', (d) => d.page.name],
    ['level', (d) => d.level?.name],
    ['room', (d) => d.room?.name],
    ['roomStatus', (d) => d.roomStatus],
    ['component', (d) => d.components.join(' / ')],
    ...TEXT_FIELDS.map((key): (typeof columns)[number] => [key, (d) => d[key]]),
    ...CHOICE_FIELDS.map((key): (typeof columns)[number] => [key, (d) => d[key]]),
    ['assumed', (d) => d.assumed.join(' ')],
    ['specs', (d) => Object.entries(d.specs).map(([k, v]) => `${k}=${v}`).join(' ')],
    ['hidden', (d) => d.hidden],
    ...(options.includePrivate === true ? PRIVATE_FIELDS.map((key): (typeof columns)[number] => [key, (d) => d.private[key]]) : []),
  ]
  const rows = [columns.map(([title]) => csvCell(title)), ...inventory.devices.map((d) => columns.map(([, value]) => csvCell(value(d))))]
  return rows.map((row) => row.join(',')).join('\r\n') + '\r\n'
}

export function exportJson(inventory: Inventory, options: ExportOptions = {}): string {
  const includePrivate = options.includePrivate === true
  return JSON.stringify(
    {
      privateFieldsIncluded: includePrivate,
      assumptions: ASSUMPTIONS,
      devices: inventory.devices.map((d) => exported(d, includePrivate)),
      controls: inventory.controls,
      warnings: inventory.warnings,
    },
    null,
    2,
  )
}

/**
 * A copy of a drawing for a client, and the operations that make it: the private fields are taken
 * off every parametric object (in components, placed or not), off any node carrying them as unknown
 * properties, and off saved tool settings; a cable run loses its notes and its test's. Names, texts, tables, `meta` and pictures are not looked at.
 */
export function redactDocument(doc: Document): { doc: Document; ops: Op[] } {
  const ops: Op[] = []
  const has = (object: object) => PRIVATE_FIELDS.some((key) => key in object)
  const without = (props: Record<string, unknown>) => Object.fromEntries(Object.entries(props).filter(([key]) => !(PRIVATE_FIELDS as readonly string[]).includes(key)))
  for (const node of Object.values(doc.nodes)) {
    const patch: Record<string, unknown> = Object.fromEntries(PRIVATE_FIELDS.filter((key) => key in node).map((key) => [key, null]))
    if (node.type === 'parametric' && has(node.props)) patch.props = without(node.props)
    if (node.type === 'polyline' && node.cable && (node.cable.notes !== undefined || node.cable.testResult?.notes !== undefined)) {
      const { notes: _, testResult, ...cable } = node.cable
      patch.cable = { ...cable, ...(testResult ? { testResult: { result: testResult.result, ...(testResult.date === undefined ? {} : { date: testResult.date }) } } : {}) }
    }
    if (Object.keys(patch).length > 0) ops.push({ op: 'update_node', id: node.id, patch })
  }
  for (const preset of Object.values(doc.presets ?? {})) {
    if (preset.props && has(preset.props)) ops.push({ op: 'update_preset', id: preset.id, patch: { props: without(preset.props) } })
  }
  return { doc: applyOps(doc, ops), ops }
}

export interface NetworkRecord {
  /** Its place in the list, from 0. */
  row: number
  name?: string
  macAddress?: string
  ipAddress?: string
  unifiId?: string
  model?: string
  serialNumber?: string
}

const MAX_IMPORT_CHARS = 5_000_000
const MAX_IMPORT_ROWS = 5000
const MAX_VALUE = 200

/** Column names, lower-cased with everything but letters and digits taken out. The first that has a value wins. */
const ALIASES: Record<Exclude<keyof NetworkRecord, 'row'>, string[]> = {
  name: ['name', 'devicename', 'alias', 'displayname', 'hostname'],
  macAddress: ['mac', 'macaddress'],
  ipAddress: ['ip', 'ipaddress', 'fixedip'],
  unifiId: ['unifiid', 'id'],
  model: ['model', 'modelname'],
  serialNumber: ['serial', 'serialnumber'],
}

const UNIFI_ID = /^([0-9a-f]{24}|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i

/** The rows of a CSV text, with quoted cells. */
function csvRows(text: string, separator: string): string[][] {
  const rows: string[][] = [[]]
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') cell += text[++i]
      else quoted = false
    } else if (c === '"' && cell === '') quoted = true
    else if (c === separator) {
      rows[rows.length - 1].push(cell)
      cell = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      rows[rows.length - 1].push(cell)
      cell = ''
      rows.push([])
    } else cell += c
  }
  if (quoted) throw new Error('The CSV file ends inside a quoted value.')
  rows[rows.length - 1].push(cell)
  return rows.filter((row) => row.some((value) => value.trim() !== ''))
}

/**
 * Reads a device list the user exported: a JSON array (or `{ "data": [...] }` or `{ "devices": [...] }`)
 * or a CSV with a header row (comma, semicolon or tab). Unreadable input throws; a bad value is left
 * out of its row and said in `errors`.
 */
export function parseNetworkList(text: string): { records: NetworkRecord[]; errors: string[] } {
  if (text.length > MAX_IMPORT_CHARS) throw new Error('The list is too large (over 5 MB).')
  const source = text.replace(/^\uFEFF/, '').trim()
  if (source === '') throw new Error('The list is empty.')
  let raw: unknown[]
  if (source.startsWith('[') || source.startsWith('{')) {
    const json: unknown = JSON.parse(source)
    const list = Array.isArray(json) ? json : ((json as { data?: unknown }).data ?? (json as { devices?: unknown }).devices)
    if (!Array.isArray(list)) throw new Error('The JSON holds no list of devices.')
    raw = list
  } else {
    const header = source.split(/\r?\n/, 1)[0]
    const separator = [',', ';', '\t'].reduce((best, s) => (header.split(s).length > header.split(best).length ? s : best))
    const [titles, ...rows] = csvRows(source, separator)
    raw = rows.map((row) => Object.fromEntries(titles.map((title, i) => [title, row[i] ?? ''])))
  }
  if (raw.length > MAX_IMPORT_ROWS) throw new Error(`The list has more than ${MAX_IMPORT_ROWS} rows.`)
  const records: NetworkRecord[] = []
  const errors: string[] = []
  raw.forEach((entry, row) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return void errors.push(`Row ${row + 1}: not a device.`)
    // Columns that normalise to one name: the first with a value, never an empty one over a full one.
    const fields = new Map<string, string>()
    for (const [key, raw] of Object.entries(entry)) {
      const column = key.toLowerCase().replace(/[^a-z0-9]/g, '')
      const value = textOf(raw)
      // A bare "id" is often a row number: taken only when it has the shape of a UniFi one.
      if (value !== undefined && !fields.has(column) && (column !== 'id' || UNIFI_ID.test(value))) fields.set(column, value)
    }
    const record: NetworkRecord = { row }
    for (const [field, names] of Object.entries(ALIASES) as [keyof typeof ALIASES, string[]][]) {
      const value = names.map((name) => fields.get(name)).find((v) => v !== undefined)
      if (value === undefined) continue
      const checked = value.length > MAX_VALUE ? null : field === 'macAddress' ? normalizeMac(value) : field === 'ipAddress' ? normalizeIp(value) : value
      if (checked === null) errors.push(`Row ${row + 1}: ${field} is not valid and was left out.`)
      else record[field] = checked
    }
    if (record.name === undefined && record.macAddress === undefined) errors.push(`Row ${row + 1}: no name and no MAC address, nothing to match it by.`)
    else records.push(record)
  })
  return { records, errors }
}

const IMPORT_FIELDS = ['macAddress', 'ipAddress', 'unifiId', 'model', 'serialNumber'] as const
type ImportField = (typeof IMPORT_FIELDS)[number]

export interface NetworkMatch {
  /** What the caller passes back to confirm it. */
  id: string
  row: number
  deviceKey: string
  nodeId: string
  by: 'mac' | 'name'
  /**
   * 'ready': one row, one device. 'ambiguous': several rows or devices match, or rows share a MAC address. 'conflict': the names
   * match but the MAC addresses differ. 'shared': the device is in a component placed several
   * times, so writing to it would write to every placement. Only 'ready' can be confirmed.
   */
  state: 'ready' | 'ambiguous' | 'conflict' | 'shared'
  /** `from` is what the drawing has now, '' for nothing. */
  changes: { field: ImportField; from: string; to: string }[]
  /** The object's name and MAC address when proposed: what it was told by. */
  seen: { name: string; macAddress: string }
}

export interface NetworkMatches {
  matches: NetworkMatch[]
  /** Rows that match no placed device. Nothing is placed for them. */
  unmatchedRows: number[]
}

const sameName = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()

/** Proposes which placed device each row is: by MAC address first, else by the device's exact name (ignoring case and spacing). */
export function matchNetworkDevices(doc: Document, registry: Registry, records: NetworkRecord[]): NetworkMatches {
  const { devices } = buildInventory(doc, registry)
  const placements = new Map<string, number>()
  const byMac = new Map<string, InventoryDevice[]>()
  const byName = new Map<string, InventoryDevice[]>()
  const push = (map: Map<string, InventoryDevice[]>, key: string, d: InventoryDevice) => map.set(key, [...(map.get(key) ?? []), d])
  for (const d of devices) {
    placements.set(d.nodeId, (placements.get(d.nodeId) ?? 0) + 1)
    const mac = d.private.macAddress && normalizeMac(d.private.macAddress)
    if (mac) push(byMac, mac, d)
    if (d.name.trim()) push(byName, sameName(d.name), d)
  }
  const matches: NetworkMatch[] = []
  const unmatchedRows: number[] = []
  for (const record of records) {
    const macHits = record.macAddress ? byMac.get(record.macAddress) : undefined
    const by = macHits ? 'mac' : 'name'
    const hits = macHits ?? (record.name ? byName.get(sameName(record.name)) : undefined)
    if (!hits) {
      unmatchedRows.push(record.row)
      continue
    }
    for (const d of hits) {
      const mac = d.private.macAddress && normalizeMac(d.private.macAddress)
      const changes = IMPORT_FIELDS.flatMap((field) => {
        const to = record[field]
        const from = (field === 'model' ? d.model : d.private[field]) ?? ''
        const same = field === 'macAddress' ? normalizeMac(from) === to : field === 'ipAddress' ? to !== undefined && ipKey(from) === ipKey(to) : from === to
        return to === undefined || same ? [] : [{ field, from, to }]
      })
      const state = placements.get(d.nodeId)! > 1 ? 'shared' : hits.length > 1 ? 'ambiguous' : by === 'name' && mac && record.macAddress ? 'conflict' : 'ready'
      matches.push({ id: `${record.row}:${d.key}`, row: record.row, deviceKey: d.key, nodeId: d.nodeId, by, state, changes, seen: { name: d.name, macAddress: d.private.macAddress ?? '' } })
    }
  }
  const rowsOfDevice = new Map<string, number>()
  for (const m of matches) rowsOfDevice.set(m.deviceKey, (rowsOfDevice.get(m.deviceKey) ?? 0) + 1)
  const macs = records.flatMap((r) => (r.macAddress ? [r.macAddress] : []))
  const repeated = new Set(records.filter((r) => r.macAddress && macs.indexOf(r.macAddress) !== macs.lastIndexOf(r.macAddress)).map((r) => r.row))
  for (const m of matches) if (m.state === 'ready' && (rowsOfDevice.get(m.deviceKey)! > 1 || repeated.has(m.row))) m.state = 'ambiguous'
  return { matches, unmatchedRows }
}

/**
 * The operations that write the confirmed matches into the drawing, and no others. Empty fields are
 * filled; a value already there is replaced only with `overwrite`. No object is ever added or moved.
 * Throws when an id is not a ready match, two matches write one object, or the drawing changed since.
 */
export function networkMatchOps(doc: Document, matches: NetworkMatch[], confirmed: string[], options: { overwrite?: boolean } = {}): Op[] {
  const ops: Op[] = []
  const written = new Set<string>()
  for (const id of new Set(confirmed)) {
    const match = matches.find((m) => m.id === id)
    if (!match) throw new Error(`"${id}" is not one of the matches.`)
    if (match.state !== 'ready') throw new Error(`Match "${id}" is ${match.state} and cannot be applied.`)
    if (written.has(match.nodeId)) throw new Error(`Two confirmed matches write the same object (${match.nodeId}).`)
    written.add(match.nodeId)
    const node = doc.nodes[match.nodeId]
    if (node?.type !== 'parametric') throw new Error(`The object of match "${id}" is no longer in the drawing.`)
    if ((node.name ?? '') !== match.seen.name || (textOf(node.props.macAddress) ?? '') !== match.seen.macAddress) throw new Error(`The drawing changed since match "${id}" was proposed.`)
    const props = { ...node.props }
    let changed = false
    for (const { field, from, to } of match.changes) {
      if ((textOf(node.props[field]) ?? '') !== from) throw new Error(`The drawing changed since match "${id}" was proposed.`)
      if (from !== '' && !options.overwrite) continue
      props[field] = to
      changed = true
    }
    if (changed) ops.push({ op: 'update_node', id: node.id, patch: { props } })
  }
  return ops
}
