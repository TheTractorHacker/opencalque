/**
 * Quick HVAC estimates per room from a drawing and a scenario: floor area, volume, air changes
 * from stated airflow, steady-state sensible heat loss and gain, and capacity against what is
 * placed. Deterministic; a figure that cannot be worked out is null, and a sum that leaves
 * something out says what (`excluded`) and is a lower bound. Airflow is never worked out from
 * capacity, nor capacity from the electrical draw of anything but a resistive space heater.
 */
import {
  applyTransform,
  floorArea,
  isRailing,
  leavesOf,
  levelCeiling,
  openingSpan,
  pointInPolygon,
  regionPerimeter,
  roomAt,
  roomRegions,
  rootOf,
  wallContains,
  type Document,
  type NodeOf,
  type Region,
  type Registry,
  type Vec2,
} from '@opencalque/core'
import {
  DEFAULTS,
  ENVELOPE_PRESETS,
  hashOf,
  inputItem,
  scenarioInputs,
  type HvacMode,
  type InputItem,
  type Scenario,
  type UValues,
} from './scenario'
import { ASSUMED_SERVER_W, drawnHeatW, underSky } from './shell'

export const ESTIMATE_LABEL = 'simplified estimate, not CFD and not a code-compliant sizing calculation'

export const BTUH_PER_WATT = 3.412
export const M3H_PER_CFM = 1.69901
/** Volumetric heat capacity of air, Wh/m³K. */
const AIR_WH_M3K = 0.33
/** Outline edges are classed exterior or interior in pieces at most this long, in mm. */
const SAMPLE = 100
/** Heating units that move no air, or whose airflow is not asked for. */
const NO_AIRFLOW = new Set(['arch.radiator', 'arch.towelradiator', 'arch.fireplace', 'elec.radiator', 'tech.heater'])

export const wattsToBtuh = (watts: number): number => watts * BTUH_PER_WATT

export type EquipmentRole = 'unit' | 'central' | 'supply-vent' | 'return-vent' | 'fan' | 'dehumidifier'

/** What of the drawing is HVAC equipment: the role it has and the mode its one capacity figure is for. */
const EQUIPMENT: Record<string, { role: EquipmentRole; mode?: HvacMode }> = {
  'tech.windowac': { role: 'unit', mode: 'cooling' },
  'tech.portableac': { role: 'unit', mode: 'cooling' },
  'tech.heater': { role: 'unit', mode: 'heating' },
  'arch.aircon': { role: 'unit', mode: 'both' },
  'arch.radiator': { role: 'unit', mode: 'heating' },
  'arch.towelradiator': { role: 'unit', mode: 'heating' },
  'arch.fireplace': { role: 'unit', mode: 'heating' },
  'elec.radiator': { role: 'unit', mode: 'heating' },
  'tech.airhandler': { role: 'central', mode: 'both' },
  'tech.supplyvent': { role: 'supply-vent' },
  'tech.returnvent': { role: 'return-vent' },
  'tech.ceilingfan': { role: 'fan' },
  'tech.dehumidifier': { role: 'dehumidifier' },
}

export interface Equipment {
  id: string
  kind: string
  name: string
  planId: string
  /** The room node it stands in; null when in none. */
  roomId: string | null
  role: EquipmentRole
  mode: HvacMode | null
  capacityBtuh: number | null
  capacitySource: 'drawing' | 'scenario' | 'estimate from electrical watts (resistive heat)' | null
  airflowCfm: number | null
  watts: number | null
  /** The electrical draw in BTU/h: heat equivalent of the power drawn, not cooling or heating capacity. */
  wattsAsBtuh: number | null
}

export interface Load {
  watts: number | null
  btuh: number | null
  /** False when something is left out: the figure is then a lower bound of what the model would give. */
  complete: boolean
  excluded: string[]
  /** In watts; null is not known. */
  components: Record<string, number | null>
}

export interface Capacity {
  requiredBtuh: number | null
  /** Sum of the known capacities placed. */
  installedBtuh: number
  installedComplete: boolean
  /** Required less installed, positive when short; null when it cannot be said. */
  shortfallBtuh: number | null
  verdict: 'short' | 'meets' | 'unknown'
  note: string
}

export interface RoomEstimate {
  roomId: string
  name: string
  planId: string
  enclosed: boolean
  floorAreaM2: number | null
  ceilingHeightMm: number | null
  ceilingHeightSource: 'scenario' | 'drawing' | 'default' | null
  volumeM3: number | null
  exteriorWallLengthM: number | null
  interiorWallLengthM: number | null
  /** Net of doors and windows. */
  exteriorWallAreaM2: number | null
  windowAreaM2: number | null
  exteriorDoorAreaM2: number | null
  /** From the airflow of supply vents and room units only; null when none is stated. */
  airChangesPerHour: number | null
  airChangesComplete: boolean
  supplyAirflowCfm: number | null
  returnAirflowCfm: number | null
  heatingLoss: Load
  coolingGain: Load
  heating: Capacity
  cooling: Capacity
  equipmentIds: string[]
  warnings: string[]
  /** Internal loads not given, without which the cooling load is too low. */
  missingLoads: ('people' | 'equipment' | 'lighting')[]
  /** Heat of what is drawn in the room, W, counted without being typed. */
  drawnW: { servers: number | null; assumedServers: number; other: number | null }
}

/** Units that serve the same rooms, and what is placed against what those rooms need. */
export interface ServiceArea {
  unitIds: string[]
  roomIds: string[]
  /** Null when none of the units is for it. */
  heating: Capacity | null
  cooling: Capacity | null
}

export interface EstimateResult {
  label: typeof ESTIMATE_LABEL
  scenarioName: string
  /** Fingerprint of the geometry and the inputs it was worked out from (`estimateHash`). */
  hash: string
  inputs: InputItem[]
  assumptions: string[]
  rooms: RoomEstimate[]
  equipment: Equipment[]
  service: ServiceArea[]
  totals: {
    floorAreaM2: number | null
    volumeM3: number | null
    heatingLoss: Load
    coolingGain: Load
    heating: Capacity
    cooling: Capacity
  }
  warnings: string[]
}

type Wall = NodeOf<'wall'>
type Parametric = NodeOf<'parametric'>

/** The pages and levels estimated: the scenario's (a page with its levels), else each that has a room. */
function planIds(doc: Document, scenario: Scenario): string[] {
  const isPlanNode = (id: string) => doc.nodes[id]?.type === 'page' || doc.nodes[id]?.type === 'level'
  if (scenario.planId) {
    const id = scenario.planId
    if (!isPlanNode(id)) return []
    return [id, ...Object.values(doc.nodes).filter((n) => n.type === 'level' && n.parent === id).map((n) => n.id).sort()]
  }
  // A room in a group is on the plan the group is on; one in a component is on no plan.
  const roots = Object.values(doc.nodes).flatMap((n) => (n.type === 'room' ? [rootOf(doc, n.parent)?.id ?? ''] : []))
  return [...new Set(roots.filter(isPlanNode))].sort()
}

const roomsOf = (doc: Document, planId: string): NodeOf<'room'>[] =>
  leavesOf(doc, planId)
    .filter((n): n is NodeOf<'room'> => n.type === 'room')
    .sort((a, b) => (a.id < b.id ? -1 : 1))

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)

const inRegion = (p: Vec2, r: Region) => pointInPolygon(p, r.outline) && !r.holes.some((h) => pointInPolygon(p, h))

/** A point in the middle of a placed object's plan, which for one against a wall is off the wall's face. */
function centreOf(node: Parametric, registry: Registry): Vec2 {
  const kind = registry.parametric.get(node.kind)
  if (!kind) return { x: node.x, y: node.y }
  const props = registry.resolveProps(kind, node.props)
  const width = positive(props.w) ?? positive(props.width) ?? positive(props.length) ?? 0
  const depth = positive(props.d) ?? positive(props.depth) ?? 0
  // The built-in electric radiator: from its corner, 120 mm deep.
  if (node.kind === 'elec.radiator') return applyTransform({ x: width / 2, y: 60 }, node)
  if (node.kind.startsWith('arch.')) return applyTransform({ x: width / 2, y: depth / 2 }, node)
  // The HomeOS symbols: centred across, and against a wall their back at Y 0.
  return applyTransform({ x: 0, y: kind.mount ? Math.max(depth / 2, 50) : 0 }, node)
}

/** The HVAC equipment placed on the plans estimated, with what the scenario says of it laid over. */
export function placedEquipment(doc: Document, registry: Registry, scenario: Scenario): Equipment[] {
  const out: Equipment[] = []
  for (const planId of planIds(doc, scenario)) {
    const rooms = roomsOf(doc, planId).map((room) => ({ room, region: roomAt(doc, planId, room) }))
    for (const node of leavesOf(doc, planId)) {
      if (node.type !== 'parametric') continue
      const spec = EQUIPMENT[node.kind]
      const kind = registry.parametric.get(node.kind)
      if (!spec) continue
      const props: Record<string, unknown> = kind ? registry.resolveProps(kind, node.props) : node.props
      const said = scenario.equipment?.[node.id]
      const watts = said?.watts ?? positive(props.watts)
      let capacityBtuh = said?.capacityBtuh ?? positive(props.capacityBtuh)
      let capacitySource: Equipment['capacitySource'] = said?.capacityBtuh !== undefined ? 'scenario' : capacityBtuh !== null ? 'drawing' : null
      if (capacityBtuh === null && node.kind === 'tech.heater' && watts !== null) {
        capacityBtuh = wattsToBtuh(watts)
        capacitySource = 'estimate from electrical watts (resistive heat)'
      }
      const point = centreOf(node, registry)
      const at = roomAt(doc, planId, point)
      const home = at && rooms.find((r) => r.region === at)
      out.push({
        id: node.id,
        kind: node.kind,
        name: node.name ?? kind?.label ?? node.kind,
        planId,
        roomId: home ? home.room.id : null,
        role: spec.role,
        mode: said?.mode ?? spec.mode ?? null,
        capacityBtuh: spec.mode ? capacityBtuh : null,
        capacitySource: spec.mode ? capacitySource : null,
        airflowCfm: said?.airflowCfm ?? positive(props.airflowCfm),
        watts,
        wattsAsBtuh: watts === null ? null : wattsToBtuh(watts),
      })
    }
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1))
}

interface Plan {
  id: string
  walls: Wall[]
  openings: { node: Parametric; centre: Vec2; along: Vec2; width: number; height: number | null; type: unknown; host: number }[]
  regions: Region[]
  /** Spaces open to the sky, which are outdoors. */
  outdoor: Set<Region>
  ceilingExposed: boolean
}

function readPlan(doc: Document, registry: Registry, planId: string): Plan {
  const leaves = leavesOf(doc, planId)
  const walls = leaves.filter((n): n is Wall => n.type === 'wall' && !isRailing(n) && n.thickness >= 1)
  const openings: Plan['openings'] = []
  for (const node of leaves) {
    if (node.type !== 'parametric') continue
    const span = openingSpan(node, registry)
    if (!span) continue
    const [p, q] = span
    const width = Math.hypot(q.x - p.x, q.y - p.y)
    if (width < 1) continue
    const centre = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }
    const along = { x: (q.x - p.x) / width, y: (q.y - p.y) / width }
    const props = registry.resolveProps(registry.parametric.get(node.kind)!, node.props)
    const host = walls.find((w) => wallContains(w, centre, 1))
    if (!host) continue
    openings.push({ node, centre, along, width, height: positive(props.height), type: props.type, host: host.thickness })
  }
  const outdoor = new Set<Region>()
  for (const room of roomsOf(doc, planId)) {
    const region = room.open ? roomAt(doc, planId, room) : null
    if (region) outdoor.add(region)
  }
  const plan = doc.nodes[planId]
  const ceilingExposed = plan?.type === 'level' ? underSky(doc, plan) : true
  return { id: planId, walls, openings, regions: roomRegions(doc, planId), outdoor, ceilingExposed }
}

/**
 * What lies across the walls from `p`, going `out`: another enclosed space (`room`), outdoors, or
 * no envelope at all (`self`): the room itself again, or the end of a partition that runs on.
 */
function facing(plan: Plan, own: Region, p: Vec2, out: Vec2): 'room' | 'outdoors' | 'self' {
  const first = { x: p.x + out.x * 2, y: p.y + out.y * 2 }
  const at = plan.walls.filter((w) => wallContains(w, first))
  const endOn = (w: Wall) => {
    const length = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y)
    return !w.bulge && length > w.thickness && Math.abs(((w.b.x - w.a.x) * out.x + (w.b.y - w.a.y) * out.y) / length) > 0.99
  }
  if (at.length && at.every(endOn)) return 'self'
  let free = 0
  // The thickness of the walls gone across, not along: what a partition is from one side to the other.
  const across = new Map<Wall, number>()
  for (let d = 2; d <= 3000; d += 10) {
    const q = { x: p.x + out.x * d, y: p.y + out.y * d }
    const inside = plan.walls.filter((w) => wallContains(w, q))
    if (inside.length) {
      for (const w of inside) if (!endOn(w)) across.set(w, w.thickness)
      free = 0
      continue
    }
    if (plan.regions.some((r) => r !== own && !plan.outdoor.has(r) && inRegion(q, r))) return 'room'
    // Back in the room through a partition; further off, the way ran along a wall past a corner.
    if (inRegion(q, own)) return d <= [...across.values()].reduce((sum, t) => sum + t, 0) + 60 ? 'self' : 'outdoors'
    // A hair between walls laid side by side is not outdoors.
    free += 10
    if (free > 60) return 'outdoors'
  }
  return 'outdoors'
}

/** The edges of a floor, round it and round what is in it, each with the unit vector that leads out of the room. */
function edgesOf(region: Region) {
  return [region.outline, ...region.holes].flatMap((ring, index) => {
    const area = ring.reduce((sum, a, i) => sum + (a.x * ring[(i + 1) % ring.length].y - ring[(i + 1) % ring.length].x * a.y), 0)
    // Out of the room is away from the outline, and into a hole.
    const turning = (area > 0 ? 1 : -1) * (index === 0 ? 1 : -1)
    return ring.flatMap((a, i) => {
      const b = ring[(i + 1) % ring.length]
      const length = Math.hypot(b.x - a.x, b.y - a.y)
      if (length < 1) return []
      const dir = { x: (b.x - a.x) / length, y: (b.y - a.y) / length }
      return [{ a, dir, length, out: { x: dir.y * turning, y: -dir.x * turning } }]
    })
  })
}

function envelopeOfRoom(plan: Plan, region: Region) {
  const edges = edgesOf(region)
  let exterior = 0
  let interior = 0
  for (const e of edges) {
    const n = Math.min(2000, Math.ceil(e.length / SAMPLE))
    for (let i = 0; i < n; i++) {
      const t = ((i + 0.5) * e.length) / n
      const across = facing(plan, region, { x: e.a.x + e.dir.x * t, y: e.a.y + e.dir.y * t }, e.out)
      if (across === 'room') interior += e.length / n
      else if (across === 'outdoors') exterior += e.length / n
    }
  }
  const openings: { opening: Plan['openings'][number]; exterior: boolean }[] = []
  for (const opening of plan.openings) {
    for (const e of edges) {
      const rel = { x: opening.centre.x - e.a.x, y: opening.centre.y - e.a.y }
      const t = rel.x * e.dir.x + rel.y * e.dir.y
      const d = rel.x * e.out.x + rel.y * e.out.y
      if (Math.abs(opening.along.x * e.dir.y - opening.along.y * e.dir.x) > 0.1 || t < 0 || t > e.length || d < 0 || d > opening.host + 25) continue
      const foot = { x: e.a.x + e.dir.x * t, y: e.a.y + e.dir.y * t }
      // Only walls between the face of the room and the opening: not one across another space.
      let clear = true
      for (let s = 2; s < d && clear; s += 10) clear = plan.walls.some((w) => wallContains(w, { x: foot.x + e.out.x * s, y: foot.y + e.out.y * s }, 1))
      if (!clear) continue
      openings.push({ opening, exterior: facing(plan, region, foot, e.out) === 'outdoors' })
      break
    }
  }
  return { exterior, interior, openings }
}

/** An opening with nothing in it to conduct heat through: only air. */
const isHole = (o: Plan['openings'][number]) => o.node.kind === 'arch.wallopening' || o.type === 'Opening only'

function resolved(scenario: Scenario) {
  const preset = ENVELOPE_PRESETS[scenario.envelope?.preset ?? DEFAULTS.preset]
  const u = (key: keyof UValues) => scenario.envelope?.[key] ?? preset[key]
  return {
    wallU: u('wallU'),
    windowU: u('windowU'),
    doorU: u('doorU'),
    roofU: u('roofU'),
    floorU: u('floorU'),
    heatingC: scenario.indoor?.heatingC ?? DEFAULTS.heatingC,
    coolingC: scenario.indoor?.coolingC ?? DEFAULTS.coolingC,
    ach: scenario.infiltrationAch ?? DEFAULTS.infiltrationAch,
    solar: scenario.solarWPerM2 ?? DEFAULTS.solarWPerM2,
    perPerson: scenario.sensibleWPerPerson ?? DEFAULTS.sensibleWPerPerson,
    floorExposed: scenario.envelope?.floorExposed ?? DEFAULTS.floorExposed,
    outdoorC: scenario.outdoor?.tempC,
  }
}

function ceilingOf(doc: Document, scenario: Scenario, room: NodeOf<'room'>): { mm: number; source: 'scenario' | 'drawing' | 'default' } {
  const said = scenario.ceilingHeights?.rooms?.[room.id]
  if (said !== undefined) return { mm: said, source: 'scenario' }
  const drawn = drawnCeiling(doc, room)
  if (drawn !== undefined) return { mm: drawn, source: 'drawing' }
  const all = scenario.ceilingHeights?.default
  if (all !== undefined) return { mm: all, source: 'scenario' }
  return { mm: DEFAULTS.ceilingHeightMm, source: 'default' }
}

function drawnCeiling(doc: Document, room: NodeOf<'room'>): number | undefined {
  if (typeof room.ceiling === 'number') return room.ceiling
  let parent = room.parent ? doc.nodes[room.parent] : undefined
  while (parent && parent.type === 'group') parent = parent.parent ? doc.nodes[parent.parent] : undefined
  if (parent?.type !== 'level') return undefined
  return room.ceiling === 'slab' ? parent.height : levelCeiling(parent)
}

function load(components: Record<string, number | null>, excluded: string[], computable: boolean): Load {
  if (!computable) return { watts: null, btuh: null, complete: false, excluded, components }
  const watts = Math.max(
    0,
    Object.values(components).reduce<number>((sum, v) => sum + (v ?? 0), 0),
  )
  return { watts, btuh: wattsToBtuh(watts), complete: excluded.length === 0, excluded, components }
}

/**
 * `ducted` is why a room's share of a central unit cannot be told, or null. A room (`scope`) counts
 * its own units only; the building counts central ones too.
 */
function capacity(mode: 'heating' | 'cooling', required: Load, items: Equipment[], ducted: string | null, scope: 'room' | 'building'): Capacity {
  const mine = items.filter((e) => (e.role === 'unit' || (scope === 'building' && e.role === 'central')) && (e.mode === mode || e.mode === 'both'))
  const installed = mine.reduce((sum, e) => sum + (e.capacityBtuh ?? 0), 0)
  const unknown = mine.filter((e) => e.capacityBtuh === null).length
  const installedComplete = unknown === 0 && ducted === null
  const base = { requiredBtuh: required.btuh, installedBtuh: installed, installedComplete }
  const no = (note: string): Capacity => ({ ...base, shortfallBtuh: null, verdict: 'unknown', note })
  if (required.btuh === null) return no('load not computed: an input is missing')
  const gap = required.btuh - installed
  if (gap <= 0) {
    if (!required.complete) return no(`load is a lower bound (left out: ${required.excluded.join(', ')}), so capacity cannot be judged enough`)
    const note = required.btuh === 0 ? `no ${mode} load at this outdoor temperature` : unknown ? 'known capacity alone covers the estimated load' : 'placed capacity covers the estimated load'
    return { ...base, shortfallBtuh: gap, verdict: 'meets', note }
  }
  if (ducted !== null) return no(ducted)
  if (unknown) return no(`${unknown} ${mode} unit(s) with no stated capacity`)
  const note = mine.length ? (required.complete ? 'placed capacity is below the estimated load' : 'short by at least this much') : `no ${mode} equipment placed`
  return { ...base, shortfallBtuh: gap, verdict: 'short', note }
}

/** The parts of the drawing the estimate reads, so that moving a chair or writing a note leaves it fresh. */
function geometryOf(doc: Document, registry: Registry, scenario: Scenario) {
  return planIds(doc, scenario).map((planId) => {
    const nodes = leavesOf(doc, planId)
      .flatMap((n): unknown[] => {
        if (n.type === 'wall') return [[n.id, n.type, n.a, n.b, n.thickness, n.bulge, n.justify, n.railing]]
        if (n.type === 'divider') return [[n.id, n.type, { ...n, order: undefined, name: undefined, layer: undefined, style: undefined }]]
        if (n.type === 'room') return [[n.id, n.type, n.x, n.y, n.ceiling, n.open, n.name]]
        if (n.type === 'slab') return [[n.id, n.type, { ...n, order: undefined, name: undefined, layer: undefined, style: undefined }]]
        if (n.type !== 'parametric') return []
        const kind = registry.parametric.get(n.kind)
        const props: Record<string, unknown> = kind ? registry.resolveProps(kind, n.props) : n.props
        if (!EQUIPMENT[n.kind] && !kind?.opening && drawnHeatW(n.kind, props.watts) === null) return []
        const read = ['w', 'd', 'width', 'depth', 'length', 'height', 'type', 'capacityBtuh', 'airflowCfm', 'watts'].map((k) => props[k])
        return [[n.id, n.kind, n.name, n.x, n.y, n.rotation, n.flipX, read]]
      })
      .map((entry) => hashOf(entry))
      .sort()
    const plan = doc.nodes[planId]
    const level = plan?.type === 'level' ? [plan.height, plan.ceiling, underSky(doc, plan)] : null
    return [planId, level, nodes]
  })
}

/** The fingerprint a result carries: of the geometry read and the inputs, not of the scenario's name. */
export function estimateHash(doc: Document, registry: Registry, scenario: Scenario): string {
  const { name: _, ...inputs } = scenario
  return hashOf({ geometry: geometryOf(doc, registry, scenario), inputs })
}

/** Whether a result no longer matches the drawing or the scenario. */
export const isStale = (result: Pick<EstimateResult, 'hash'>, doc: Document, registry: Registry, scenario: Scenario): boolean =>
  result.hash !== estimateHash(doc, registry, scenario)

/** Everything the wizard asks, with what is used now: the building's inputs, then each room, opening and unit. */
export function wizardInputs(doc: Document, registry: Registry, scenario: Scenario): InputItem[] {
  const items = scenarioInputs(scenario)
  const equipment = placedEquipment(doc, registry, scenario)
  const exposed = new Set<boolean>()
  for (const planId of planIds(doc, scenario)) {
    const plan = readPlan(doc, registry, planId)
    if (roomsOf(doc, planId).length) exposed.add(plan.ceilingExposed)
    for (const room of roomsOf(doc, planId)) {
      if (room.open) continue
      const label = room.name ?? room.id
      const drawn = drawnCeiling(doc, room)
      const said = scenario.ceilingHeights?.rooms?.[room.id]
      const all = drawn === undefined ? scenario.ceilingHeights?.default : undefined
      items.push(inputItem(scenario, `ceilingHeights.rooms.${room.id}`, `${label}: ceiling height`, 'mm', said ?? all, { drawing: drawn, default: DEFAULTS.ceilingHeightMm }))
      const loads = scenario.loads?.[room.id]
      const heat = drawnIn(doc, registry, scenario, planId, room)
      const assumed = loads?.serverW === undefined && heat.assumed ? ` (${heat.assumed} drawn server(s) state no watts: ${ASSUMED_SERVER_W} W each assumed)` : ''
      items.push(
        inputItem(scenario, `loads.${room.id}.people`, `${label}: people`, 'people', loads?.people),
        inputItem(scenario, `loads.${room.id}.lightingW`, `${label}: lighting`, 'W', loads?.lightingW),
        inputItem(scenario, `loads.${room.id}.equipmentW`, `${label}: equipment`, 'W', loads?.equipmentW),
        inputItem(scenario, `loads.${room.id}.serverW`, `${label}: servers${assumed}`, 'W', loads?.serverW, assumed ? { default: heat.servers ?? undefined } : { drawing: heat.servers ?? undefined }),
      )
    }
    for (const o of plan.openings.filter((one) => !isHole(one)))
      items.push(inputItem(scenario, `openings.${o.node.id}`, `${o.node.name ?? (o.node.kind === 'arch.window' ? 'Window' : 'Door')} ${o.node.id}: open or closed`, '', scenario.openings?.[o.node.id], { default: 'closed' }))
  }
  for (const e of equipment) {
    const said = scenario.equipment?.[e.id]
    if (e.mode && (e.role === 'unit' || e.role === 'central'))
    {
      const estimated = e.capacitySource === 'estimate from electrical watts (resistive heat)'
      const found = e.capacityBtuh ?? undefined
      items.push(inputItem(scenario, `equipment.${e.id}.capacityBtuh`, `${e.name}: capacity${estimated ? ' (estimated from watts)' : ''}`, 'BTU/h', said?.capacityBtuh, estimated ? { default: found } : { drawing: found }))
    }
    if (e.role !== 'dehumidifier' && !NO_AIRFLOW.has(e.kind))
      items.push(inputItem(scenario, `equipment.${e.id}.airflowCfm`, `${e.name}: airflow`, 'CFM', said?.airflowCfm, { drawing: e.airflowCfm ?? undefined }))
  }
  const everywhere = exposed.size > 1 ? 'top level only' : ([...exposed][0] ?? true)
  items.push(inputItem(scenario, 'envelope.ceilingExposed', 'Ceiling exposed to outdoors', '', scenario.envelope?.ceilingExposed, { default: everywhere }))
  return items
}

/** The inputs nothing is assumed for. */
export const missingInputs = (doc: Document, registry: Registry, scenario: Scenario): InputItem[] => wizardInputs(doc, registry, scenario).filter((i) => i.status === 'missing')

/**
 * The heat of what is drawn in a room, as the airflow preview gives it off (`drawnHeatW`): its
 * servers, and everything else that states watts. Null where there is none.
 */
function drawnIn(doc: Document, registry: Registry, scenario: Scenario, planId: string, room: NodeOf<'room'>): { servers: number | null; assumed: number; other: number | null } {
  const region = roomAt(doc, planId, room)
  let servers: number | null = null
  let other: number | null = null
  let assumed = 0
  for (const node of leavesOf(doc, planId)) {
    if (node.type !== 'parametric' || !region) continue
    const kind = registry.parametric.get(node.kind)
    const props: Record<string, unknown> = kind ? registry.resolveProps(kind, node.props) : node.props
    const stated = scenario.equipment?.[node.id]?.watts ?? positive(props.watts)
    const watts = drawnHeatW(node.kind, stated)
    if (watts === null || roomAt(doc, planId, centreOf(node, registry)) !== region) continue
    if (node.kind !== 'tech.server') other = (other ?? 0) + watts
    else {
      servers = (servers ?? 0) + watts
      if (stated === null) assumed++
    }
  }
  return { servers, assumed, other }
}

const unestimated = (room: NodeOf<'room'>, planId: string, why: string): RoomEstimate => {
  const none = () => load({}, [why], false)
  const cap = (): Capacity => ({ requiredBtuh: null, installedBtuh: 0, installedComplete: false, shortfallBtuh: null, verdict: 'unknown', note: why })
  return {
    roomId: room.id, name: room.name ?? room.id, planId, enclosed: false,
    floorAreaM2: null, ceilingHeightMm: null, ceilingHeightSource: null, volumeM3: null,
    exteriorWallLengthM: null, interiorWallLengthM: null, exteriorWallAreaM2: null, windowAreaM2: null, exteriorDoorAreaM2: null,
    airChangesPerHour: null, airChangesComplete: false, supplyAirflowCfm: null, returnAirflowCfm: null,
    heatingLoss: none(), coolingGain: none(), heating: cap(), cooling: cap(), equipmentIds: [], warnings: [why],
    missingLoads: [], drawnW: { servers: null, assumedServers: 0, other: null },
  }
}

function totalLoad(loads: Load[]): Load {
  const excluded = [...new Set(loads.flatMap((l) => l.excluded))].sort()
  const known = loads.length > 0 && loads.every((l) => l.watts !== null)
  const components: Record<string, number | null> = {}
  for (const l of loads) for (const [k, v] of Object.entries(l.components)) if (v !== null) components[k] = (components[k] ?? 0) + v
  const watts = known ? loads.reduce((sum, l) => sum + l.watts!, 0) : null
  return { watts, btuh: watts === null ? null : wattsToBtuh(watts), complete: known && loads.every((l) => l.complete), excluded, components }
}

/**
 * A room unit serves the room it stands in (air carried through open doors is not counted); the
 * central units together serve the rooms with a supply vent.
 */
function serviceAreas(rooms: RoomEstimate[], equipment: Equipment[]): ServiceArea[] {
  const areas = new Map<string, { units: Equipment[]; rooms: RoomEstimate[] }>()
  const vented = new Set(equipment.filter((e) => e.role === 'supply-vent').map((e) => e.roomId))
  for (const unit of equipment) {
    if (unit.role !== 'unit' && unit.role !== 'central') continue
    const key = unit.role === 'central' ? 'central' : (unit.roomId ?? unit.id)
    const area = areas.get(key) ?? { units: [], rooms: rooms.filter((r) => r.enclosed && (unit.role === 'central' ? vented.has(r.roomId) : r.roomId === unit.roomId)) }
    area.units.push(unit)
    areas.set(key, area)
  }
  return [...areas.values()].map(({ units, rooms: served }) => {
    const judged = (mode: 'heating' | 'cooling', loads: Load[]): Capacity | null => {
      if (!units.some((u) => u.mode === mode || u.mode === 'both')) return null
      const result = capacity(mode, totalLoad(loads), units, null, 'building')
      return served.length ? result : { ...result, note: 'serves no estimated room' }
    }
    return { unitIds: units.map((u) => u.id), roomIds: served.map((r) => r.roomId), heating: judged('heating', served.map((r) => r.heatingLoss)), cooling: judged('cooling', served.map((r) => r.coolingGain)) }
  })
}

/** Every room of the plans estimated, the building's totals, and what was assumed to get them. */
export function estimate(doc: Document, registry: Registry, scenario: Scenario): EstimateResult {
  const v = resolved(scenario)
  const equipment = placedEquipment(doc, registry, scenario)
  const rooms: RoomEstimate[] = []
  const warnings: string[] = []
  const counted = new Set<Region>()

  for (const planId of planIds(doc, scenario)) {
    const plan = readPlan(doc, registry, planId)
    const ceilingExposed = scenario.envelope?.ceilingExposed ?? plan.ceilingExposed
    for (const room of roomsOf(doc, planId)) {
      if (room.open) continue
      const region = roomAt(doc, planId, room)
      if (!region) {
        rooms.push(unestimated(room, planId, 'walls do not enclose this room'))
        continue
      }
      if (counted.has(region)) {
        warnings.push(`${room.name ?? room.id} shares its space with another room name: counted once${scenario.loads?.[room.id] ? ', and the loads given for it are not used' : ''}`)
        continue
      }
      counted.add(region)
      const own: string[] = []
      const areaM2 = floorArea(doc, planId, region) / 1e6
      const height = ceilingOf(doc, scenario, room)
      const volume = (areaM2 * height.mm) / 1000
      const { exterior, interior, openings } = envelopeOfRoom(plan, region)

      let windowArea = 0
      let doorArea = 0
      let holeArea = 0
      const excluded: string[] = []
      for (const { opening, exterior: outside } of openings) {
        if (!outside) continue
        const hole = isHole(opening)
        if (hole || scenario.openings?.[opening.node.id] === 'open') excluded.push(`airflow through open opening ${opening.node.id}`)
        if (opening.height === null) {
          excluded.push(`opening ${opening.node.id} has no height`)
          continue
        }
        const area = (opening.width * opening.height) / 1e6
        if (hole) holeArea += area
        else if (opening.node.kind === 'arch.window') windowArea += area
        else doorArea += area
      }
      const grossWall = (exterior * height.mm) / 1e6
      if (windowArea + doorArea + holeArea > grossWall) own.push('doors and windows are larger than the exterior wall: check heights')
      const wallArea = Math.max(0, grossWall - windowArea - doorArea - holeArea)

      const items = equipment.filter((e) => e.roomId === room.id)
      const supply = items.filter((e) => e.role === 'supply-vent' || (e.role === 'unit' && !NO_AIRFLOW.has(e.kind)))
      const flow = (list: Equipment[]) => (list.some((e) => e.airflowCfm !== null) ? list.reduce((sum, e) => sum + (e.airflowCfm ?? 0), 0) : null)
      const supplyCfm = flow(supply)
      const unstated = supply.filter((e) => e.airflowCfm === null).length
      if (supplyCfm !== null && unstated) own.push(`air changes are a lower bound: ${unstated} unit(s) or vent(s) state no airflow`)

      const conduction = (indoor: number, outdoor: number) => ({
        walls: v.wallU * wallArea * (indoor - outdoor),
        windows: v.windowU * windowArea * (indoor - outdoor),
        doors: v.doorU * doorArea * (indoor - outdoor),
        // A floor opening takes floor away, not the ceiling over it.
        ceiling: ceilingExposed ? v.roofU * (region.area / 1e6) * (indoor - outdoor) : 0,
        floor: v.floorExposed ? v.floorU * areaM2 * (indoor - outdoor) : 0,
        infiltration: AIR_WH_M3K * v.ach * volume * (indoor - outdoor),
      })

      const known = v.outdoorC !== undefined
      const lossExcluded = known ? excluded : [...excluded, 'outdoor temperature missing']
      const heatingLoss = load(known ? conduction(v.heatingC, v.outdoorC!) : {}, lossExcluded, known)

      const said = scenario.loads?.[room.id] ?? {}
      const heat = drawnIn(doc, registry, scenario, planId, room)
      if (said.serverW === undefined && heat.assumed) own.push(`${heat.assumed} server(s) state no watts: ${ASSUMED_SERVER_W} W each is assumed, as in the airflow preview`)
      const missingLoads = (['people', 'equipment', 'lighting'] as const).filter((k) => said[k === 'people' ? k : (`${k}W` as const)] === undefined)
      const gainExcluded = [...lossExcluded]
      const internal: Record<string, number | null> = {
        people: said.people === undefined ? null : said.people * v.perPerson,
        lighting: said.lightingW ?? null,
        equipment: said.equipmentW ?? null,
        servers: said.serverW ?? heat.servers,
        ...(heat.other === null ? {} : { drawn: heat.other }),
      }
      for (const key of ['people', 'lighting', 'equipment']) if (internal[key] === null) gainExcluded.push(`${key} load not given`)
      const gains = known ? Object.fromEntries(Object.entries(conduction(v.coolingC, v.outdoorC!)).map(([k, x]) => [k, x === 0 ? 0 : -x])) : {}
      const coolingGain = load(known ? { ...gains, ...internal, solar: v.solar * windowArea } : internal, gainExcluded, known)

      const ducted = (mode: 'heating' | 'cooling'): string | null => {
        if (items.some((e) => e.role === 'supply-vent')) return 'served by supply vents: the capacity of a central unit is not shared out between rooms'
        const central = equipment.some((e) => e.role === 'central' && (e.mode === mode || e.mode === 'both'))
        return central && !equipment.some((e) => e.role === 'supply-vent') ? 'a central unit is placed but no supply vents say which rooms it serves' : null
      }
      rooms.push({
        roomId: room.id,
        name: room.name ?? room.id,
        planId,
        enclosed: true,
        floorAreaM2: areaM2,
        ceilingHeightMm: height.mm,
        ceilingHeightSource: height.source,
        volumeM3: volume,
        exteriorWallLengthM: exterior / 1000,
        interiorWallLengthM: interior / 1000,
        exteriorWallAreaM2: wallArea,
        windowAreaM2: windowArea,
        exteriorDoorAreaM2: doorArea,
        airChangesPerHour: supplyCfm === null || volume <= 0 ? null : (supplyCfm * M3H_PER_CFM) / volume,
        airChangesComplete: supplyCfm !== null && unstated === 0,
        supplyAirflowCfm: supplyCfm,
        returnAirflowCfm: flow(items.filter((e) => e.role === 'return-vent')),
        heatingLoss,
        coolingGain,
        heating: capacity('heating', heatingLoss, items, ducted('heating'), 'room'),
        cooling: capacity('cooling', coolingGain, items, ducted('cooling'), 'room'),
        equipmentIds: items.map((e) => e.id),
        warnings: own,
        missingLoads,
        drawnW: { servers: heat.servers, assumedServers: heat.assumed, other: heat.other },
      })
    }
  }

  // Enclosed floor that no room names is in no load: the totals are then a lower bound.
  const unnamed = unnamedSpaces(doc, registry, scenario)

  if (!rooms.length) warnings.push('no rooms on the drawing: add a room inside walls to estimate it')
  const enclosed = rooms.filter((r) => r.enclosed)
  if (enclosed.length < rooms.length) warnings.push('rooms that are not enclosed are left out of the totals')
  const heatingLoss = totalLoad(enclosed.map((r) => r.heatingLoss))
  const coolingGain = totalLoad(enclosed.map((r) => r.coolingGain))
  const leftOut = [...(enclosed.length < rooms.length ? ['rooms that are not enclosed'] : []), ...(unnamed.count ? ['enclosed spaces with no room name'] : [])]
  if (unnamed.count) warnings.push(`${unnamed.count} enclosed space(s) with no room name (${unnamed.areaM2.toFixed(1)} m²) are left out of the totals, with any equipment in them: name each one, and set one that is outdoors to Open to the sky`)
  if (leftOut.length) {
    for (const l of [heatingLoss, coolingGain]) {
      l.complete = false
      l.excluded.push(...leftOut)
    }
  }

  // A room unit that stands in none of the rooms totalled serves none of their load.
  const inTotals = new Set(enclosed.map((r) => r.roomId))
  const serving = equipment.filter((e) => e.role !== 'unit' || (e.roomId !== null && inTotals.has(e.roomId)))
  const outside = equipment.filter((e) => !serving.includes(e))
  if (outside.length) warnings.push(`unit(s) in no estimated room, not counted in the building's capacity: ${outside.map((e) => e.id).join(', ')}`)
  warnings.push(...scenarioWarnings(doc, scenario))

  return {
    label: ESTIMATE_LABEL,
    scenarioName: scenario.name,
    hash: estimateHash(doc, registry, scenario),
    inputs: wizardInputs(doc, registry, scenario),
    assumptions: assumptionsOf(scenario, v),
    rooms,
    equipment,
    service: serviceAreas(rooms, equipment),
    totals: {
      floorAreaM2: enclosed.length ? enclosed.reduce((sum, r) => sum + r.floorAreaM2!, 0) : null,
      volumeM3: enclosed.length ? enclosed.reduce((sum, r) => sum + r.volumeM3!, 0) : null,
      heatingLoss,
      coolingGain,
      heating: capacity('heating', heatingLoss, serving, null, 'building'),
      cooling: capacity('cooling', coolingGain, serving, null, 'building'),
    },
    warnings,
  }
}

/** Less floor than this, in m², or narrower than this, in mm, is a gap between walls and not a space. */
const SLIVER_M2 = 0.5
const SLIVER_MM = 300

/** The enclosed spaces of the building that carry no room name, on the levels without one too. */
function unnamedSpaces(doc: Document, registry: Registry, scenario: Scenario): { count: number; areaM2: number } {
  const ids = new Set(planIds(doc, scenario))
  if (!scenario.planId) {
    const pages = new Set([...ids].map((id) => (doc.nodes[id]?.type === 'level' ? doc.nodes[id].parent : id)))
    for (const n of Object.values(doc.nodes)) if (n.type === 'level' && pages.has(n.parent)) ids.add(n.id)
  }
  let count = 0
  let total = 0
  for (const planId of ids) {
    const named = new Set(roomsOf(doc, planId).map((room) => roomAt(doc, planId, room)))
    for (const region of roomRegions(doc, planId)) {
      if (named.has(region)) continue
      const areaM2 = floorArea(doc, planId, region) / 1e6
      if (areaM2 < SLIVER_M2 || (2 * region.area) / regionPerimeter(region) < SLIVER_MM) continue
      count++
      total += areaM2
    }
  }
  return { count, areaM2: total }
}

/** What of the scenario or the choice of plans a person should know is not as they may think. */
function scenarioWarnings(doc: Document, scenario: Scenario): string[] {
  const out: string[] = []
  const plans = planIds(doc, scenario)
  if (scenario.planId && !plans.length) out.push(`planId "${scenario.planId}" is not a page or level of this drawing`)
  const pages = new Set(plans.map((id) => (doc.nodes[id]?.type === 'level' ? doc.nodes[id].parent : id)))
  if (pages.size > 1) out.push('rooms of more than one page are added together: set planId if the pages are variants of one building')
  const named = { loads: scenario.loads, 'ceilingHeights.rooms': scenario.ceilingHeights?.rooms, openings: scenario.openings, equipment: scenario.equipment }
  for (const [group, entries] of Object.entries(named))
    for (const id of Object.keys(entries ?? {})) if (!Object.hasOwn(doc.nodes, id)) out.push(`scenario ${group}.${id} matches nothing on the drawing and is not used`)
  return out
}

function assumptionsOf(scenario: Scenario, v: ReturnType<typeof resolved>): string[] {
  const own = (['wallU', 'windowU', 'doorU', 'roofU', 'floorU'] as const).filter((k) => scenario.envelope?.[k] !== undefined)
  return [
    ESTIMATE_LABEL,
    'Steady state at one outdoor temperature; sensible heat only, no moisture (latent) load, thermal mass, thermal bridges or duct losses.',
    `U-values in W/m²K: walls ${v.wallU}, windows ${v.windowU}, doors ${v.doorU}, roof ${v.roofU}, floor ${v.floorU} (${ENVELOPE_PRESETS[scenario.envelope?.preset ?? DEFAULTS.preset].label}${own.length ? `; given: ${own.join(', ')}` : ''}).`,
    `Setpoints ${v.heatingC} °C heating, ${v.coolingC} °C cooling; air leakage ${v.ach} air changes per hour with outdoor air (a rule of thumb, not a blower-door test).`,
    `Drawn equipment that states watts is counted as heat without being typed; a drawn server that states none counts ${ASSUMED_SERVER_W} W (assumed), as in the airflow preview. A scenario’s server watts replace the drawn servers’ figure.`,
    ...(v.floorExposed ? ['The raised floor is taken to have outdoor air under it; a closed, skirted crawl space is usually milder, so this leans high.'] : []),
    'A wall is exterior where no enclosed space lies across it. Every enclosed space is taken as being at the same temperature, so interior walls and doors pass no heat (garages and unheated rooms included).',
    'Wall areas are measured on the inside faces, at ceiling height. Doors and windows not set to open are taken as closed; airflow through open ones is not modelled. Roof windows are not counted.',
    `The ceiling loses heat only under the sky (by default where no level above has an enclosed space; a level above covers the whole of the one below, however small it is), the floor only when marked exposed (${v.floorExposed ? 'it is' : 'it is not'}; ground losses are not modelled).`,
    `Heating loss credits no internal or solar gains. Cooling adds ${v.perPerson} W per person, the loads given, and ${v.solar} W per m² of exterior window whatever way it faces.`,
    'Air changes count only stated airflow of supply vents and room units (recirculated air included); ceiling fans and return vents add none.',
    'A unit marked for both heating and cooling is taken to give its one stated capacity in either.',
    "A central unit counts in the building's capacity, not in that of the room it stands in; a room unit that stands in no estimated room counts in neither.",
  ]
}

export interface Change {
  before: number | null
  after: number | null
  delta: number | null
}

const change = (before: number | null, after: number | null): Change => ({ before, after, delta: before === null || after === null ? null : after - before })

export interface Comparison {
  label: typeof ESTIMATE_LABEL
  a: string
  b: string
  /** Inputs whose value or basis differ. */
  inputs: { key: string; label: string; a: InputItem['value']; b: InputItem['value'] }[]
  rooms: { roomId: string; name: string; heatingBtuh: Change; coolingBtuh: Change; airChangesPerHour: Change }[]
  totals: { heatingBtuh: Change; coolingBtuh: Change; installedHeatingBtuh: Change; installedCoolingBtuh: Change }
  warnings: string[]
}

/** Two results side by side; a difference is null where either figure is not known. */
export function compareEstimates(a: EstimateResult, b: EstimateResult): Comparison {
  const keys = [...new Set([...a.inputs, ...b.inputs].map((i) => i.key))]
  const at = (r: EstimateResult, key: string) => r.inputs.find((i) => i.key === key)
  const ids = [...new Set([...a.rooms, ...b.rooms].map((r) => r.roomId))]
  const warnings: string[] = []
  const left = (r: EstimateResult) => [r.totals.heatingLoss.excluded, r.totals.coolingGain.excluded].join('|')
  if (left(a) !== left(b)) warnings.push('the two leave out different things, so their loads are not like for like')
  const partial = (r: EstimateResult) => !r.totals.heating.installedComplete || !r.totals.cooling.installedComplete
  if (partial(a) || partial(b)) warnings.push('installed capacities are sums of the stated figures only: some units state none')
  return {
    label: ESTIMATE_LABEL,
    a: a.scenarioName,
    b: b.scenarioName,
    inputs: keys.flatMap((key) => {
      const [x, y] = [at(a, key), at(b, key)]
      return x?.value === y?.value && x?.basis === y?.basis ? [] : [{ key, label: (x ?? y)!.label, a: x?.value ?? null, b: y?.value ?? null }]
    }),
    rooms: ids.map((roomId) => {
      const x = a.rooms.find((r) => r.roomId === roomId)
      const y = b.rooms.find((r) => r.roomId === roomId)
      return {
        roomId,
        name: (y ?? x)!.name,
        heatingBtuh: change(x?.heatingLoss.btuh ?? null, y?.heatingLoss.btuh ?? null),
        coolingBtuh: change(x?.coolingGain.btuh ?? null, y?.coolingGain.btuh ?? null),
        airChangesPerHour: change(x?.airChangesPerHour ?? null, y?.airChangesPerHour ?? null),
      }
    }),
    totals: {
      heatingBtuh: change(a.totals.heatingLoss.btuh, b.totals.heatingLoss.btuh),
      coolingBtuh: change(a.totals.coolingGain.btuh, b.totals.coolingGain.btuh),
      installedHeatingBtuh: change(a.totals.heating.installedBtuh, b.totals.heating.installedBtuh),
      installedCoolingBtuh: change(a.totals.cooling.installedBtuh, b.totals.cooling.installedBtuh),
    },
    warnings,
  }
}
