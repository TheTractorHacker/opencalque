/**
 * A drawing as an EnergyPlus model (epJSON), and EnergyPlus's CSV results read back.
 *
 * `generateEpjson(doc, options)` makes one thermal zone for each closed room, the heat loads met by
 * ideal-loads air systems. No real equipment is modelled and no equipment performance is assumed.
 * Everything that is not in the drawing (constructions, gains, infiltration, set points) comes from
 * `EnergyAssumptions`, and is listed in the result. A drawing that cannot be modelled faithfully is
 * refused, with every reason found, rather than modelled wrongly.
 *
 * How the geometry is made:
 * - Heat transfer surfaces run along the middle of each wall, so two rooms share one surface pair.
 *   The zone's volume and floor area are set to the net ones, between the wall faces.
 * - A divider between two rooms is an air boundary.
 * - With several levels, floors and ceilings between them are adiabatic: no heat passes between
 *   storeys. That is a stated limit, not a physical claim.
 * - Drawing X is EnergyPlus X, drawing Y (down) is EnergyPlus -Y, in metres; the page's `north`
 *   becomes the building's north axis.
 */
import {
  childrenOf,
  courseOf,
  dividerLine,
  heightOf,
  hostWall,
  isRailing,
  knownTimeZone,
  leavesOf,
  levelCeiling,
  levelsOn,
  wallSides,
  openingSpan,
  pagesOf,
  planWallHeight,
  roomAt,
  roomRegions,
  siteOffset,
  wallArc,
  type Document,
  type NodeOf,
  type Region,
  type Registry,
} from '@opencalque/core'
import { standardRegistry } from '@opencalque/warehouse'
import type { Sample } from './calibration'
import { zonedParts } from './telemetry'

/** The EnergyPlus release the generated files are written for. */
export const ENERGYPLUS_VERSION = '25.1'

export interface Layer {
  name: string
  /** m */
  thickness: number
  /** W/m·K */
  conductivity: number
  /** kg/m³ */
  density: number
  /** J/kg·K */
  specificHeat: number
}

export interface Glazing {
  /** W/m²·K */
  uFactor: number
  /** Solar heat gain coefficient, 0 to 1. */
  shgc: number
}

/** Everything the drawing does not say. All of it is assumed, none of it measured. */
export interface EnergyAssumptions {
  /** Layers from outside to inside. */
  exteriorWall: Layer[]
  /** A wall between two rooms; its layers must read the same from both sides. */
  interiorWall: Layer[]
  roof: Layer[]
  groundFloor: Layer[]
  /** A floor or ceiling between levels (adiabatic). */
  interiorSlab: Layer[]
  door: Layer[]
  glazing: { Single: Glazing; Double: Glazing; Triple: Glazing }
  /** Air changes per hour of each zone. */
  infiltrationAch: number
  peoplePerM2: number
  /** W a person gives off. */
  activityWPerPerson: number
  lightingWPerM2: number
  equipmentWPerM2: number
  heatingSetpointC: number
  coolingSetpointC: number
  /** Temperature under the ground floor, all year, °C. */
  groundTemperatureC: number
  /** Per room, by room node id: what differs from the above. */
  rooms?: Record<string, Partial<Pick<EnergyAssumptions, 'infiltrationAch' | 'peoplePerM2' | 'lightingWPerM2' | 'equipmentWPerM2' | 'heatingSetpointC' | 'coolingSetpointC'>>>
}

const layer = (name: string, thickness: number, conductivity: number, density: number, specificHeat: number): Layer => ({ name, thickness, conductivity, density, specificHeat })
const GYPSUM = layer('Gypsum 13mm', 0.013, 0.16, 800, 1090)

/** Generic textbook-like values, a placeholder for what is really built. Not a survey and not a code minimum. */
export const DEFAULT_ASSUMPTIONS: EnergyAssumptions = {
  exteriorWall: [layer('Brick 100mm', 0.1, 0.89, 1920, 790), layer('Insulation 80mm', 0.08, 0.04, 30, 840), GYPSUM],
  interiorWall: [GYPSUM, layer('Stud insulation 70mm', 0.07, 0.05, 30, 840), GYPSUM],
  roof: [layer('Roof deck 20mm', 0.02, 0.16, 800, 1090), layer('Roof insulation 150mm', 0.15, 0.04, 30, 840), GYPSUM],
  groundFloor: [layer('Floor insulation 50mm', 0.05, 0.035, 30, 1400), layer('Concrete 150mm', 0.15, 1.7, 2300, 880)],
  interiorSlab: [layer('Concrete 150mm', 0.15, 1.7, 2300, 880)],
  door: [layer('Wood door 40mm', 0.04, 0.15, 600, 1600)],
  glazing: { Single: { uFactor: 5.7, shgc: 0.82 }, Double: { uFactor: 2.7, shgc: 0.7 }, Triple: { uFactor: 1.6, shgc: 0.55 } },
  infiltrationAch: 0.5,
  peoplePerM2: 0.03,
  activityWPerPerson: 110,
  lightingWPerM2: 4,
  equipmentWPerM2: 5,
  heatingSetpointC: 20,
  coolingSetpointC: 26,
  groundTemperatureC: 18,
}

/** A design day, every value given by the caller (from the site's published design conditions). */
export interface DesignDay {
  name: string
  type: 'WinterDesignDay' | 'SummerDesignDay'
  month: number
  day: number
  maxDryBulbC: number
  /** K the dry bulb falls from its maximum over the day. */
  dailyRangeK: number
  wetBulbC: number
  pressurePa: number
  windSpeed: number
  windDirection: number
  /** ASHRAE clear sky clearness, 0 (no sun) to 1.2. */
  clearness: number
}

export type Weather =
  /** A run over a weather file, which `runEnergyPlus` is given; from month/day to month/day. */
  | { kind: 'epw'; begin: [month: number, day: number]; end: [month: number, day: number] }
  | { kind: 'designDay'; days: DesignDay[] }

export interface GenerateOptions {
  weather: Weather
  /** The page to model; left out, the only page with rooms. */
  pageId?: string
  /** Where the building is; left out, the drawing's `settings.site`. `utcOffset` in hours of standard time, else that of the drawing's time zone, else from the longitude. */
  site?: { latitude: number; longitude: number; utcOffset?: number; elevationM?: number }
  assumptions?: Partial<EnergyAssumptions>
  timestepsPerHour?: number
  registry?: Registry
}

export interface ZoneInfo {
  zone: string
  roomId: string
  roomName: string
  levelId: string
  /** Net floor area between wall faces, m². */
  floorAreaM2: number
  heightM: number
}

export interface EnergyModel {
  epjson: Record<string, Record<string, Record<string, unknown>>>
  zones: ZoneInfo[]
  /** What was assumed, in words, to show with any result. */
  assumptions: string[]
  warnings: string[]
}

/** The drawing cannot be modelled; `problems` says every reason found. */
export class EnergyInputError extends Error {
  constructor(readonly problems: string[]) {
    super(`Cannot generate an EnergyPlus model:\n- ${problems.join('\n- ')}`)
    this.name = 'EnergyInputError'
  }
}

type P = { x: number; y: number }
const sub = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y })
const add = (a: P, b: P): P => ({ x: a.x + b.x, y: a.y + b.y })
const mul = (a: P, k: number): P => ({ x: a.x * k, y: a.y * k })
const dot = (a: P, b: P) => a.x * b.x + a.y * b.y
const cross = (a: P, b: P) => a.x * b.y - a.y * b.x
const len = (a: P) => Math.hypot(a.x, a.y)
const unit = (a: P) => mul(a, 1 / (len(a) || 1))
/** Drawing to model plan, still in mm: Y turned up. Its own inverse. */
const flip = (p: P): P => ({ x: p.x, y: -p.y || 0 })
const signedArea = (ring: P[]) => ring.reduce((s, p, i) => s + cross(p, ring[(i + 1) % ring.length]), 0) / 2

/** Vertices closer than this, in mm, are one. */
const SNAP = 10

interface HostLine {
  /** Middle of the wall, in model plan. */
  a: P
  b: P
  thickness: number
  wallId: string | null
}

/** Drops points doubling another, lying on a straight side, or at the tip of a spike. */
function simplify(ring: P[]): P[] {
  const out = [...ring]
  for (let again = true; again && out.length > 3; ) {
    again = false
    for (let i = 0; i < out.length && out.length > 3; i++) {
      const [a, b, c] = [out[(i + out.length - 1) % out.length], out[i], out[(i + 1) % out.length]]
      const [u, v] = [sub(b, a), sub(c, b)]
      if (len(u) < 2 || Math.abs(cross(u, v)) / (len(u) * len(v) || 1) < 0.002) {
        out.splice(i, 1)
        again = true
        i--
      }
    }
  }
  return out
}

/** The room's outline (between wall faces) pushed out to the middle of the walls along it. */
function toCentrelines(outline: P[], lines: HostLine[], warnings: string[], room: string): P[] {
  let ring = simplify(outline.map(flip))
  if (signedArea(ring) < 0) ring = ring.reverse()
  const edges = ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length]
    const u = unit(sub(b, a))
    const out: P = { x: u.y, y: -u.x }
    const length = len(sub(b, a))
    // How far out the middle of the wall along this side is, the one covering most of it first.
    const covered = new Map<number, number>()
    for (const line of lines) {
      if (Math.abs(cross(u, unit(sub(line.b, line.a)))) > 0.01) continue
      const d = dot(sub(line.a, a), out)
      if (Math.abs(d - line.thickness / 2) > 20) continue
      const [t0, t1] = [dot(sub(line.a, a), u), dot(sub(line.b, a), u)].sort((p, q) => p - q)
      const overlap = Math.min(length, t1) - Math.max(0, t0)
      if (overlap <= 1) continue
      const key = Math.round(d * 10) / 10
      covered.set(key, (covered.get(key) ?? 0) + overlap)
    }
    const ordered = [...covered].sort((p, q) => q[1] - p[1])
    if (ordered.length > 1) warnings.push(`Room "${room}": one side runs along walls of different thickness; the longest one's middle is used.`)
    const offset = ordered[0]?.[0] ?? 0
    return { a: add(a, mul(out, offset)), u }
  })
  const moved: P[] = []
  for (let i = 0; i < edges.length; i++) {
    const before = edges[(i + edges.length - 1) % edges.length]
    const here = edges[i]
    const turn = cross(before.u, here.u)
    if (Math.abs(turn) < 0.01) {
      // Two sides in one line at different depths: a step.
      const corner = ring[i]
      moved.push(add(before.a, mul(before.u, dot(sub(corner, before.a), before.u))), add(here.a, mul(here.u, dot(sub(corner, here.a), here.u))))
    } else moved.push(add(before.a, mul(before.u, cross(sub(here.a, before.a), here.u) / turn)))
  }
  return simplify(moved)
}

function crosses(a: P, b: P, c: P, d: P): boolean {
  const side = (p: P, q: P, r: P) => Math.sign(Math.round(cross(sub(q, p), sub(r, p))))
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0
}
const isSimple = (ring: P[]) =>
  ring.every((a, i) => ring.every((c, j) => j <= i || !crosses(a, ring[(i + 1) % ring.length], c, ring[(j + 1) % ring.length])))

interface Zone extends ZoneInfo {
  region: Region
  ring: P[]
  lines: HostLine[]
  level: number
  height: number
  floorZ: number
}

interface Segment {
  zone: Zone
  a: P
  b: P
  name: string
  line: HostLine | null
  boundary: 'Outdoors' | 'Adiabatic' | 'Surface'
  other?: Segment
  openings: Opening[]
}

interface Opening {
  name: string
  nodeId: string
  type: 'Window' | 'Door'
  glazing: keyof EnergyAssumptions['glazing']
  /** Along the segment, from its `a`, mm. */
  from: number
  to: number
  sill: number
  top: number
}

const safeName = (s: string) => s.replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 40)

const ROOM_KEYS = ['infiltrationAch', 'peoplePerM2', 'lightingWPerM2', 'equipmentWPerM2', 'heatingSetpointC', 'coolingSetpointC']

/** A misspelled key would leave the default in place, and the result would look like the caller's. */
function checkKeys(options: GenerateOptions, problems: string[]) {
  for (const key of Object.keys(options.assumptions ?? {})) if (key !== 'rooms' && !(key in DEFAULT_ASSUMPTIONS)) problems.push(`assumptions.${key} is not an assumption.`)
  for (const key of Object.keys(options.assumptions?.glazing ?? {})) if (!(key in DEFAULT_ASSUMPTIONS.glazing)) problems.push(`assumptions.glazing.${key} is not a glazing.`)
  for (const [id, o] of Object.entries(options.assumptions?.rooms ?? {})) for (const key of Object.keys(o)) if (!ROOM_KEYS.includes(key)) problems.push(`assumptions.rooms.${id}.${key} cannot be set for one room.`)
}

function validateInputs(options: GenerateOptions, a: EnergyAssumptions, site: GenerateOptions['site'], problems: string[]) {
  checkKeys(options, problems)
  const finite = (v: unknown, lo: number, hi: number, what: string) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) problems.push(`${what} must be a number from ${lo} to ${hi}, got ${String(v)}.`)
  }
  for (const [key, layers] of Object.entries({ exteriorWall: a.exteriorWall, interiorWall: a.interiorWall, roof: a.roof, groundFloor: a.groundFloor, interiorSlab: a.interiorSlab, door: a.door })) {
    if (!Array.isArray(layers) || layers.length === 0 || layers.length > 10) problems.push(`Construction ${key} needs 1 to 10 layers.`)
    else
      for (const l of layers) {
        finite(l.thickness, 0.001, 2, `${key}: thickness of "${l.name}" (m)`)
        finite(l.conductivity, 0.005, 500, `${key}: conductivity of "${l.name}"`)
        finite(l.density, 1, 10000, `${key}: density of "${l.name}"`)
        finite(l.specificHeat, 100, 5000, `${key}: specific heat of "${l.name}"`)
      }
  }
  for (const [name, g] of Object.entries(a.glazing)) {
    finite(g.uFactor, 0.3, 7, `glazing ${name} U-factor`)
    finite(g.shgc, 0.01, 0.95, `glazing ${name} SHGC`)
  }
  for (const [where, o] of [['', a], ...Object.entries(a.rooms ?? {}).map(([id, o]) => [`room ${id}: `, { ...a, ...o }])] as [string, EnergyAssumptions][]) {
    finite(o.infiltrationAch, 0, 30, `${where}infiltrationAch`)
    finite(o.peoplePerM2, 0, 5, `${where}peoplePerM2`)
    finite(o.lightingWPerM2, 0, 200, `${where}lightingWPerM2`)
    finite(o.equipmentWPerM2, 0, 2000, `${where}equipmentWPerM2`)
    finite(o.heatingSetpointC, 0, 40, `${where}heatingSetpointC`)
    finite(o.coolingSetpointC, 10, 50, `${where}coolingSetpointC`)
    if (o.heatingSetpointC >= o.coolingSetpointC) problems.push(`${where}the heating set point must be below the cooling one.`)
  }
  const shape = (l: Layer) => `${l.thickness} ${l.conductivity} ${l.density} ${l.specificHeat}`
  if (Array.isArray(a.interiorWall) && a.interiorWall.some((l, i) => shape(l) !== shape(a.interiorWall[a.interiorWall.length - 1 - i]))) problems.push('Construction interiorWall must read the same from both sides.')
  finite(a.activityWPerPerson, 0, 1000, 'activityWPerPerson')
  finite(a.groundTemperatureC, -20, 40, 'groundTemperatureC')
  if (options.timestepsPerHour !== undefined && ![1, 2, 3, 4, 5, 6, 10, 12, 15, 20, 30, 60].includes(options.timestepsPerHour)) problems.push('timestepsPerHour must divide 60.')
  const monthDay = (m: number, d: number, what: string) => {
    if (!Number.isInteger(m) || !Number.isInteger(d) || m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(2001, m, 0)).getUTCDate()) problems.push(`${what}: ${m}/${d} is not a day of the year.`)
  }
  const w = options.weather
  if (w?.kind === 'epw') {
    monthDay(w.begin?.[0]!, w.begin?.[1]!, 'Run begin')
    monthDay(w.end?.[0]!, w.end?.[1]!, 'Run end')
    if (w.begin?.[0]! * 100 + w.begin?.[1]! > w.end?.[0]! * 100 + w.end?.[1]!) problems.push('The run must begin on or before the day it ends.')
  } else if (w?.kind === 'designDay') {
    if (!w.days?.length) problems.push('A design-day run needs at least one design day.')
    // EnergyPlus tells them apart by name alone, without regard to case: a second would replace the first.
    const names = (w.days ?? []).map((d) => (safeName(d.name ?? '') || d.type).toUpperCase())
    if (new Set(names).size < names.length) problems.push('Each design day needs a name of its own (only letters, digits, spaces, _ and - count).')
    for (const d of w.days ?? []) {
      if (d.type !== 'WinterDesignDay' && d.type !== 'SummerDesignDay') problems.push(`Design day "${d.name}": type must be WinterDesignDay or SummerDesignDay.`)
      monthDay(d.month, d.day, `Design day "${d.name}"`)
      finite(d.maxDryBulbC, -70, 60, `${d.name}: maxDryBulbC`)
      finite(d.dailyRangeK, 0, 40, `${d.name}: dailyRangeK`)
      finite(d.wetBulbC, -70, 40, `${d.name}: wetBulbC`)
      if (d.wetBulbC > d.maxDryBulbC) problems.push(`${d.name}: the wet bulb is over the dry bulb.`)
      finite(d.pressurePa, 50000, 110000, `${d.name}: pressurePa`)
      finite(d.windSpeed, 0, 60, `${d.name}: windSpeed`)
      finite(d.windDirection, 0, 360, `${d.name}: windDirection`)
      finite(d.clearness, 0, 1.2, `${d.name}: clearness`)
    }
    if (!site) problems.push('A design-day run needs the site: set settings.site in the drawing or pass options.site.')
  } else problems.push("weather.kind must be 'epw' or 'designDay'.")
  if (site) {
    if (site.elevationM !== undefined) finite(site.elevationM, -430, 6000, 'site elevationM')
    finite(site.latitude, -90, 90, 'site latitude')
    finite(site.longitude, -180, 180, 'site longitude')
    if (site.utcOffset !== undefined) finite(site.utcOffset, -12, 14, 'site utcOffset')
  }
}

/** The page to model, its plans from the lowest up (its levels, or the page itself). */
function plansOf(doc: Document, pageId: string | undefined, problems: string[]): { page: NodeOf<'page'> | null; plans: string[] } {
  const plansFor = (id: string) => {
    const levels = levelsOn(doc, id)
    return levels.length ? levels.map((l) => l.id) : [id]
  }
  const roomy = pagesOf(doc).filter((p) => plansFor(p.id).some((plan) => leavesOf(doc, plan).some((n) => n.type === 'room')))
  const page = pageId === undefined ? roomy[0] : pagesOf(doc).find((p) => p.id === pageId)
  if (pageId === undefined && roomy.length > 1) problems.push(`Several pages have rooms (${roomy.map((p) => p.name).join(', ')}): say which with pageId.`)
  if (!page) problems.push(pageId === undefined ? 'The drawing has no room. Name each space to model with the Room tool.' : `No page ${pageId}.`)
  return { page: (page as NodeOf<'page'>) ?? null, plans: page ? plansFor(page.id) : [] }
}

export function generateEpjson(doc: Document, options: GenerateOptions): EnergyModel {
  const registry = options.registry ?? standardRegistry()
  const a: EnergyAssumptions = { ...DEFAULT_ASSUMPTIONS, ...options.assumptions, glazing: { ...DEFAULT_ASSUMPTIONS.glazing, ...options.assumptions?.glazing } }
  const problems: string[] = []
  const warnings: string[] = []
  const settingsSite = doc.settings?.site
  let site = options.site ?? (settingsSite ? { latitude: settingsSite.latitude, longitude: settingsSite.longitude } : undefined)
  let offsetFrom: string | null = null
  if (site && site.utcOffset === undefined) {
    const zone = options.site ? undefined : settingsSite?.timeZone
    if (zone !== undefined && !knownTimeZone(zone)) problems.push(`The site's time zone "${zone}" is not one this system knows.`)
    // Standard time: the lesser of winter's and summer's offset, whichever hemisphere.
    const clock = { ...site, timeZone: zone }
    const offset = Math.min(siteOffset(clock, Date.UTC(2001, 0, 15)), siteOffset(clock, Date.UTC(2001, 6, 15))) / 60
    offsetFrom = `Time zone UTC${offset < 0 ? '' : '+'}${offset}, ${zone ? `the standard time of ${zone}` : 'guessed from the longitude'}; no summer time.`
    site = { ...site, utcOffset: offset }
  }
  validateInputs(options, a, site, problems)
  for (const id of Object.keys(a.rooms ?? {})) if (doc.nodes[id]?.type !== 'room') problems.push(`assumptions.rooms: ${id} is not a room of the drawing.`)
  const { page, plans } = plansOf(doc, options.pageId, problems)
  if (problems.length || !page) throw new EnergyInputError(problems)

  const zones: Zone[] = []
  const segments: Segment[] = []
  let floorZ = 0

  // Zones: one for each room of each plan.
  for (const [level, planId] of plans.entries()) {
    const plan = doc.nodes[planId]
    const leaves = leavesOf(doc, planId)
    const walls = leaves.filter((n): n is NodeOf<'wall'> => n.type === 'wall' && !isRailing(n))
    // One height for a plan: its level's or page's; a page that says none, its walls' commonest.
    let height = planWallHeight(doc, planId)
    if (plan.type === 'page' && plan.wallHeight === undefined && walls.length) {
      const counts = new Map<number, number>()
      for (const wall of walls) counts.set(heightOf(doc, wall), (counts.get(heightOf(doc, wall)) ?? 0) + 1)
      height = [...counts].sort((p, q) => q[1] - p[1])[0][0]
    }
    const odd = walls.filter((wall) => Math.abs(heightOf(doc, wall) - height) > 1).length
    if (odd) warnings.push(`${odd} wall(s) are not ${height} mm high: every room of the plan is modelled ${height} mm high.`)
    const lines: HostLine[] = []
    for (const wall of walls) {
      if (wallArc(wall)) {
        problems.push(`Wall ${wall.id} is curved: curved walls are not supported yet.`)
        continue
      }
      if (!Number.isFinite(wall.thickness) || wall.thickness <= 0 || len(sub(wall.b, wall.a)) < 1) {
        problems.push(`Wall ${wall.id} has no length or thickness.`)
        continue
      }
      const course = courseOf(wall)
      const sides = wallSides(wall)
      const across = (sides.right - sides.left) / 2
      lines.push({ a: flip(course.offset(0, across)), b: flip(course.offset(course.length, across)), thickness: wall.thickness, wallId: wall.id })
    }
    for (const d of leaves) if (d.type === 'divider') {
      const points = dividerLine(d)
      for (let i = 1; i < points.length; i++) lines.push({ a: flip(points[i - 1]), b: flip(points[i]), thickness: 0, wallId: null })
    }

    const taken = new Map<Region, string>()
    for (const room of leaves) {
      if (room.type !== 'room') continue
      const name = room.name?.trim() || room.id
      const region = roomAt(doc, room.parent, room)
      if (!region) {
        problems.push(`Room "${name}" is not closed by walls (or its name point is inside a wall).`)
        continue
      }
      if (taken.has(region)) {
        problems.push(`Rooms "${taken.get(region)}" and "${name}" are in the same enclosed space: keep one, or put a wall or divider between them.`)
        continue
      }
      taken.set(region, name)
      if (room.open) {
        warnings.push(`Room "${name}" is open to the sky: not a zone; walls onto it are exterior.`)
        continue
      }
      // As the drawing says: the room's own false ceiling or the slab, else its level's ceiling.
      const h = room.ceiling === 'slab' ? height : typeof room.ceiling === 'number' ? Math.min(room.ceiling, height) : plan.type === 'level' ? levelCeiling(plan) : height
      if (!(h >= 1000)) {
        problems.push(`Room "${name}" is ${h} mm high: under 1000 mm is not modelled.`)
        continue
      }
      if (region.holes.length) warnings.push(`Room "${name}": what stands inside it (columns, enclosures) is left out of its surfaces and floor area.`)
      const ring = toCentrelines(region.outline, lines, warnings, name)
      if (ring.length < 3 || !isSimple(ring) || signedArea(ring) <= 0) {
        problems.push(`Room "${name}": its shape could not be turned into a simple polygon.`)
        continue
      }
      const zone = `Z${zones.length + 1} ${safeName(name)}`.trim()
      zones.push({ zone, roomId: room.id, roomName: name, levelId: planId, floorAreaM2: region.area / 1e6, heightM: h / 1000, region, ring, lines, level, height: h, floorZ })
    }
    floorZ += height + (plan.type === 'level' ? ((doc.nodes[plans[level + 1]] as { slab?: number } | undefined)?.slab ?? 0) : 0)
  }
  if (!zones.length && !problems.length) problems.push('No closed room to model.')
  if (problems.length) throw new EnergyInputError(problems)

  // Corners within SNAP of each other are one, so that two rooms' sides meet exactly.
  for (const [level] of plans.entries()) {
    const here = zones.filter((z) => z.level === level)
    const points: P[] = []
    for (const z of here)
      z.ring = z.ring.map((p) => {
        const found = points.find((q) => len(sub(p, q)) <= SNAP)
        if (found) return found
        points.push(p)
        return p
      })
    for (const z of here) {
      let count = 0
      for (let i = 0; i < z.ring.length; i++) {
        const [a0, b0] = [z.ring[i], z.ring[(i + 1) % z.ring.length]]
        const u = unit(sub(b0, a0))
        const length = len(sub(b0, a0))
        // Split where another room's corner lies on this side.
        const cuts = points
          .map((p) => ({ p, t: dot(sub(p, a0), u), d: Math.abs(cross(u, sub(p, a0))) }))
          .filter((c) => c.d <= SNAP && c.t > SNAP && c.t < length - SNAP)
          .sort((p, q) => p.t - q.t)
        const stops = [a0, ...cuts.map((c) => c.p), b0]
        for (let s = 1; s < stops.length; s++) {
          const [sa, sb] = [stops[s - 1], stops[s]]
          const mid = mul(add(sa, sb), 0.5)
          const line =
            z.lines.find((l) => {
              const v = unit(sub(l.b, l.a))
              const t = dot(sub(mid, l.a), v)
              return Math.abs(cross(u, v)) < 0.01 && Math.abs(cross(v, sub(mid, l.a))) <= SNAP && t >= -SNAP && t <= len(sub(l.b, l.a)) + SNAP
            }) ?? null
          segments.push({ zone: z, a: sa, b: sb, name: `${z.zone} Wall ${++count}`, line, boundary: 'Outdoors', openings: [] })
        }
      }
    }
  }

  // Pair what two rooms share; say what is on the other side of the rest.
  const same = (p: P, q: P) => len(sub(p, q)) <= SNAP
  for (const s of segments) {
    if (s.other) continue
    const other = segments.find((o) => o !== s && !o.other && o.zone.level === s.zone.level && o.zone !== s.zone && same(o.a, s.b) && same(o.b, s.a))
    if (other) {
      s.other = other
      other.other = s
      s.boundary = other.boundary = 'Surface'
      continue
    }
    const u = unit(sub(s.b, s.a))
    const out: P = { x: u.y, y: -u.x }
    const reach = (s.line?.thickness ?? 0) / 2 + 60
    const planId = plans[s.zone.level]
    // Looked at all along, away from the corners: one surface has one thing behind it.
    const length = len(sub(s.b, s.a))
    const run = { in: 0, out: 0 }
    const longest = { in: 0, out: 0 }
    for (let t = 400; t <= length - 400; t += 100) {
      const region = roomAt(doc, planId, flip(add(add(s.a, mul(u, t)), mul(out, reach))))
      const side = region && region !== s.zone.region && !isOpenRegion(doc, planId, region) ? 'in' : 'out'
      run[side] += 100
      run[side === 'in' ? 'out' : 'in'] = 0
      longest[side] = Math.max(longest[side], run[side])
    }
    if (longest.in >= 600 && longest.out >= 600) {
      problems.push(`Only part of a side of "${s.zone.roomName}" borders an enclosed space, the rest the outside: name that space with a room, so that the side is split.`)
      continue
    }
    const beyond = [0.25, 0.5, 0.75].map((k) => roomAt(doc, planId, flip(add(add(s.a, mul(sub(s.b, s.a), k)), mul(out, reach)))))
    const inside = beyond.filter((r): r is Region => r !== null)
    if (!inside.length) continue
    const neighbour = zones.find((z) => z.level === s.zone.level && inside.includes(z.region))
    if (neighbour && neighbour !== s.zone) problems.push(`The wall between "${s.zone.roomName}" and "${neighbour.roomName}" could not be matched on both sides (stacked walls, or walls of different thickness in one line).`)
    else if (inside.some((r) => !isOpenRegion(doc, planId, r))) {
      s.boundary = 'Adiabatic'
      warnings.push(`${s.name}: beyond it is an enclosed space with no room; taken as adiabatic. Name it to model it.`)
    }
  }
  if (problems.length) throw new EnergyInputError(problems)

  // Doors and windows.
  const placed = new Set<string>()
  for (const [level, planId] of plans.entries()) {
    for (const node of leavesOf(doc, planId)) {
      if (node.type !== 'parametric') continue
      if (node.kind !== 'arch.door' && node.kind !== 'arch.window') {
        if (registry.parametric.get(node.kind)?.opening && openingSpan(node, registry) && hostWall(doc, node, registry)) warnings.push(`${node.kind} ${node.id} is not modelled: the wall is closed where it is.`)
        continue
      }
      const span = openingSpan(node, registry)
      const wall = hostWall(doc, node, registry)
      if (!span || !wall) {
        warnings.push(`${node.kind} ${node.id} is in no wall: ignored.`)
        continue
      }
      const props = registry.resolveProps(registry.parametric.get(node.kind)!, node.props)
      if (node.kind === 'arch.door' && props.type === 'Opening only') {
        warnings.push(`Door ${node.id} is an opening with no door: modelled as closed wall, no air passes between the rooms.`)
        continue
      }
      const [p, q] = span.map(flip)
      const mid = mul(add(p, q), 0.5)
      const height = Number(props.height)
      const sill = Number(props.sillHeight ?? 0)
      const width = len(sub(q, p))
      if (!(width > 50) || !(height > 50) || !(sill >= 0)) {
        problems.push(`${node.kind} ${node.id} has no valid width, height or sill.`)
        continue
      }
      for (const s of segments) {
        if (s.zone.level !== level || !s.line) continue
        const u = unit(sub(s.b, s.a))
        if (Math.abs(cross(u, unit(sub(q, p)))) > 0.02 || Math.abs(cross(u, sub(mid, s.a))) > wall.thickness) continue
        const length = len(sub(s.b, s.a))
        const t = dot(sub(mid, s.a), u)
        if (t < 0 || t > length) continue
        placed.add(node.id)
        const [from, to] = [t - width / 2, t + width / 2]
        if (from < -50 || to > length + 50) {
          problems.push(`${node.kind} ${node.id} reaches past the wall surface of room "${s.zone.roomName}" (a partition meets the wall within it).`)
          continue
        }
        // Kept 10 mm inside the surface, as EnergyPlus asks of what is cut in it.
        const high = sharedHeight(s)
        const top = Math.min(sill + height, high - 10)
        const bottom = Math.max(sill, 10)
        if (sill + height > high + 1) warnings.push(`${node.kind} ${node.id} is higher than the wall surface of room "${s.zone.roomName}": cut at the ceiling (of the lower room, in a shared wall).`)
        if (top - bottom <= 50) {
          problems.push(`${node.kind} ${node.id} is above the ceiling of room "${s.zone.roomName}".`)
          continue
        }
        const glazing = (['Single', 'Double', 'Triple'] as const).find((g) => g === props.glazing)
        if (node.kind === 'arch.window' && !glazing) {
          problems.push(`Window ${node.id} has unknown glazing "${String(props.glazing)}".`)
          continue
        }
        s.openings.push({ name: `${s.name} Opening ${s.openings.length + 1}`, nodeId: node.id, type: node.kind === 'arch.window' ? 'Window' : 'Door', glazing: glazing ?? 'Double', from: Math.max(10, from), to: Math.min(length - 10, to), sill: bottom, top })
      }
      if (!placed.has(node.id)) warnings.push(`${node.kind} ${node.id} borders no modelled room: ignored.`)
    }
  }
  for (const s of segments) {
    const sorted = [...s.openings].sort((p, q) => p.from - q.from)
    if (sorted.some((o, i) => i > 0 && o.from < sorted[i - 1].to - 1 && o.sill < sorted[i - 1].top && sorted[i - 1].sill < o.top)) problems.push(`${s.name}: doors or windows overlap.`)
    if (s.other && s.openings.length !== s.other.openings.length) problems.push(`${s.name}: an opening could not be matched on both sides of the wall.`)
  }
  if (problems.length) throw new EnergyInputError(problems)

  if (segments.some((s) => s.zone.height - sharedHeight(s) > 1)) warnings.push('Rooms of unequal height share walls: what the taller has above the lower ceiling is taken as adiabatic.')

  const equipment = plans.flatMap((planId) => leavesOf(doc, planId)).filter((n) => n.type === 'parametric' && (n.kind === 'arch.aircon' || n.kind === 'arch.radiator' || n.kind.startsWith('tech.')))
  if (equipment.length) warnings.push(`${equipment.length} placed device(s) or unit(s) are not modelled: heating and cooling are ideal loads, and device heat is only what equipmentWPerM2 assumes.`)
  if (plans.length > 1) warnings.push('Several levels: floors and ceilings between them are adiabatic (no heat passes between storeys).')

  return {
    epjson: write(doc, page, options, a, site, zones, segments, plans),
    zones: zones.map(({ zone, roomId, roomName, levelId, floorAreaM2, heightM }) => ({ zone, roomId, roomName, levelId, floorAreaM2, heightM })),
    assumptions: [...describe(a, options, zones), ...(offsetFrom && options.weather.kind === 'designDay' ? [offsetFrom] : [])],
    warnings: [...new Set(warnings)],
  }
}

/** How high a wall surface is paired or exposed: in a shared wall, up to the lower ceiling. */
const sharedHeight = (s: Segment) => Math.min(s.zone.height, s.other?.zone.height ?? s.zone.height)

function isOpenRegion(doc: Document, planId: string, region: Region): boolean {
  return leavesOf(doc, planId).some((n) => n.type === 'room' && n.open === true && roomAt(doc, n.parent, n) === region)
}

function describe(a: EnergyAssumptions, options: GenerateOptions, zones: ZoneInfo[]): string[] {
  const roomName = (id: string) => zones.find((z) => z.roomId === id)?.roomName ?? id
  const layers = (l: Layer[]) => l.map((x) => x.name).join(' + ')
  return [
    'Estimate from an uncalibrated model: constructions, gains, infiltration and set points are assumed, not measured.',
    `Exterior walls (outside to inside): ${layers(a.exteriorWall)}. Interior walls: ${layers(a.interiorWall)}. Drawn wall thickness does not change the construction.`,
    `Roof: ${layers(a.roof)}. Ground floor: ${layers(a.groundFloor)}. Between levels: ${layers(a.interiorSlab)}. Doors: ${layers(a.door)}.`,
    `Glazing U/SHGC: ${Object.entries(a.glazing).map(([k, g]) => `${k} ${g.uFactor}/${g.shgc}`).join(', ')}; frames are not modelled.`,
    `Infiltration ${a.infiltrationAch} ACH; ${a.peoplePerM2} people/m2 at ${a.activityWPerPerson} W; lights ${a.lightingWPerM2} W/m2; equipment ${a.equipmentWPerM2} W/m2; all constant, day and night.`,
    `Set points: heating ${a.heatingSetpointC} C, cooling ${a.coolingSetpointC} C. Ground ${a.groundTemperatureC} C all year.`,
    'HVAC is ideal loads: results are heat delivered or removed, not electricity or fuel used. Cooling is sensible only: humidity is not controlled and no latent load is counted.',
    'Every door, sliding and glazed ones too, is modelled as opaque.',
    options.weather.kind === 'designDay' ? 'Weather: design days given by the caller; results are not annual energy.' : 'Weather: the weather file given to the run.',
    'Zone volume and floor area are the net ones between wall faces; surfaces run along the middle of the walls (EnergyPlus warns that the two differ, as expected).',
    ...(options.weather.kind === 'designDay' && options.site?.elevationM === undefined ? ['Site elevation taken as 0 m.'] : []),
    ...Object.entries(a.rooms ?? {}).map(([id, o]) => `${roomName(id)}: ${Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ')}.`),
  ]
}

const m = (mm: number) => Math.round(mm) / 1000 || 0
const vertex = (p: P, z: number) => ({ vertex_x_coordinate: m(p.x), vertex_y_coordinate: m(p.y), vertex_z_coordinate: m(z) })

function write(
  doc: Document,
  page: NodeOf<'page'>,
  options: GenerateOptions,
  a: EnergyAssumptions,
  site: GenerateOptions['site'],
  zones: Zone[],
  segments: Segment[],
  plans: string[],
): EnergyModel['epjson'] {
  const out: EnergyModel['epjson'] = {}
  const put = (type: string, name: string, fields: Record<string, unknown>) => {
    ;(out[type] ??= {})[name] = fields
  }
  const north = (page as { north?: number }).north ?? 0
  put('Version', 'Version 1', { version_identifier: ENERGYPLUS_VERSION })
  put('Building', safeName(doc.name) || 'Building', { north_axis: (((360 - north) % 360) + 360) % 360, terrain: 'Suburbs', solar_distribution: 'FullExterior' })
  put('GlobalGeometryRules', 'GlobalGeometryRules 1', { starting_vertex_position: 'UpperLeftCorner', vertex_entry_direction: 'Counterclockwise', coordinate_system: 'Relative' })
  put('Timestep', 'Timestep 1', { number_of_timesteps_per_hour: options.timestepsPerHour ?? 4 })
  const designDay = options.weather.kind === 'designDay'
  put('SimulationControl', 'SimulationControl 1', {
    do_zone_sizing_calculation: 'No',
    do_system_sizing_calculation: 'No',
    do_plant_sizing_calculation: 'No',
    run_simulation_for_sizing_periods: designDay ? 'Yes' : 'No',
    run_simulation_for_weather_file_run_periods: designDay ? 'No' : 'Yes',
  })
  if (site) {
    put('Site:Location', 'Site', { latitude: site.latitude, longitude: site.longitude, time_zone: site.utcOffset!, elevation: site.elevationM ?? 0 })
  }
  if (options.weather.kind === 'epw') {
    const { begin, end } = options.weather
    put('RunPeriod', 'Run', { begin_month: begin[0], begin_day_of_month: begin[1], end_month: end[0], end_day_of_month: end[1] })
  } else {
    for (const d of options.weather.days)
      put('SizingPeriod:DesignDay', safeName(d.name) || d.type, {
        month: d.month,
        day_of_month: d.day,
        day_type: d.type,
        maximum_dry_bulb_temperature: d.maxDryBulbC,
        daily_dry_bulb_temperature_range: d.dailyRangeK,
        humidity_condition_type: 'WetBulb',
        wetbulb_or_dewpoint_at_maximum_dry_bulb: d.wetBulbC,
        barometric_pressure: d.pressurePa,
        wind_speed: d.windSpeed,
        wind_direction: d.windDirection,
        solar_model_indicator: 'ASHRAEClearSky',
        sky_clearness: d.clearness,
      })
  }
  put('Site:GroundTemperature:BuildingSurface', 'Ground', Object.fromEntries(['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'].map((k) => [`${k}_ground_temperature`, a.groundTemperatureC])))

  // Layers of the same properties are one material: EnergyPlus compares the two sides of a shared wall by it.
  const materials = new Map<string, string>()
  const material = (l: Layer) => {
    const key = JSON.stringify([l.thickness, l.conductivity, l.density, l.specificHeat])
    let name = materials.get(key)
    if (!name) {
      materials.set(key, (name = `Material ${materials.size + 1} ${safeName(l.name)}`.trim()))
      put('Material', name, { roughness: 'MediumRough', thickness: l.thickness, conductivity: l.conductivity, density: l.density, specific_heat: l.specificHeat })
    }
    return name
  }
  const construction = (name: string, layers: Layer[]) =>
    put('Construction', name, Object.fromEntries(layers.map((l, i) => [i === 0 ? 'outside_layer' : `layer_${i + 1}`, material(l)])))
  construction('Exterior wall', a.exteriorWall)
  if (segments.some((s) => (s.boundary !== 'Outdoors' && s.line?.wallId !== null) || s.zone.height - sharedHeight(s) > 1)) construction('Interior wall', a.interiorWall)
  construction('Roof', a.roof)
  construction('Ground floor', a.groundFloor)
  if (plans.length > 1) construction('Interior slab', a.interiorSlab)
  if (segments.some((s) => s.openings.some((o) => o.type === 'Door'))) construction('Door', a.door)
  if (segments.some((s) => s.boundary === 'Surface' && !s.line?.wallId)) put('Construction:AirBoundary', 'Air boundary', { air_exchange_method: 'None' })
  for (const g of new Set(segments.flatMap((s) => s.openings.filter((o) => o.type === 'Window').map((o) => o.glazing)))) {
    put('WindowMaterial:SimpleGlazingSystem', `${g} glazing`, { u_factor: a.glazing[g].uFactor, solar_heat_gain_coefficient: a.glazing[g].shgc })
    put('Construction', `${g} window`, { outside_layer: `${g} glazing` })
  }

  put('ScheduleTypeLimits', 'Any', {})
  const constant = (name: string, value: number) => put('Schedule:Constant', name, { schedule_type_limits_name: 'Any', hourly_value: value })
  constant('Always on', 1)
  constant('Activity', a.activityWPerPerson)
  constant('Dual setpoint control', 4)

  const exposed = (s: Segment) => (s.boundary === 'Outdoors' ? { outside_boundary_condition: 'Outdoors', sun_exposure: 'SunExposed', wind_exposure: 'WindExposed' } : { outside_boundary_condition: s.boundary, sun_exposure: 'NoSun', wind_exposure: 'NoWind' })

  for (const s of segments) {
    const { floorZ, height } = s.zone
    const air = s.boundary === 'Surface' && !s.line?.wallId
    put('BuildingSurface:Detailed', s.name, {
      surface_type: 'Wall',
      construction_name: air ? 'Air boundary' : s.boundary === 'Outdoors' ? 'Exterior wall' : 'Interior wall',
      zone_name: s.zone.zone,
      ...exposed(s),
      ...(s.other ? { outside_boundary_condition_object: s.other.name } : {}),
      // Seen from outside: upper left, lower left, lower right, upper right.
      vertices: [vertex(s.a, floorZ + sharedHeight(s)), vertex(s.a, floorZ), vertex(s.b, floorZ), vertex(s.b, floorZ + sharedHeight(s))],
    })
    // What the taller room has over the lower one's ceiling: the void there is not modelled.
    const low = sharedHeight(s)
    if (height - low > 1)
      put('BuildingSurface:Detailed', `${s.name} Above`, {
        surface_type: 'Wall',
        construction_name: 'Interior wall',
        zone_name: s.zone.zone,
        outside_boundary_condition: 'Adiabatic',
        sun_exposure: 'NoSun',
        wind_exposure: 'NoWind',
        vertices: [vertex(s.a, floorZ + height), vertex(s.a, floorZ + low), vertex(s.b, floorZ + low), vertex(s.b, floorZ + height)],
      })
    for (const o of s.openings) {
      const u = unit(sub(s.b, s.a))
      const [p, q] = [add(s.a, mul(u, o.from)), add(s.a, mul(u, o.to))]
      const pair = s.other?.openings.find((x) => x.nodeId === o.nodeId)
      const points = [
        [p, floorZ + o.top],
        [p, floorZ + o.sill],
        [q, floorZ + o.sill],
        [q, floorZ + o.top],
      ] as const
      put('FenestrationSurface:Detailed', o.name, {
        surface_type: o.type,
        construction_name: o.type === 'Door' ? 'Door' : `${o.glazing} window`,
        building_surface_name: s.name,
        ...(pair ? { outside_boundary_condition_object: pair.name } : {}),
        ...Object.fromEntries(points.flatMap(([at, z], i) => Object.entries(vertex(at, z)).map(([k, v]) => [k.replace('vertex_', `vertex_${i + 1}_`), v]))),
      })
    }
  }

  for (const z of zones) {
    const o = { ...a, ...a.rooms?.[z.roomId] }
    put('Zone', z.zone, { volume: Math.round((z.region.area / 1e9) * z.height * 1000) / 1000, floor_area: Math.round(z.region.area / 1e3) / 1000, ceiling_height: z.height / 1000 })
    const ground = z.level === 0
    const above = plans[z.level + 1]
    const covered = above !== undefined && roomRegions(doc, above).length > 0 && roomAtCentre(doc, above, z)
    put('BuildingSurface:Detailed', `${z.zone} Floor`, {
      surface_type: 'Floor',
      construction_name: ground ? 'Ground floor' : 'Interior slab',
      zone_name: z.zone,
      outside_boundary_condition: ground ? 'Ground' : 'Adiabatic',
      sun_exposure: 'NoSun',
      wind_exposure: 'NoWind',
      // Clockwise seen from above, so that it faces down.
      vertices: [...z.ring].reverse().map((p) => vertex(p, z.floorZ)),
    })
    put('BuildingSurface:Detailed', `${z.zone} Ceiling`, {
      surface_type: covered ? 'Ceiling' : 'Roof',
      construction_name: covered ? 'Interior slab' : 'Roof',
      zone_name: z.zone,
      outside_boundary_condition: covered ? 'Adiabatic' : 'Outdoors',
      sun_exposure: covered ? 'NoSun' : 'SunExposed',
      wind_exposure: covered ? 'NoWind' : 'WindExposed',
      vertices: z.ring.map((p) => vertex(p, z.floorZ + z.height)),
    })

    put('ZoneInfiltration:DesignFlowRate', `${z.zone} Infiltration`, { zone_or_zonelist_or_space_or_spacelist_name: z.zone, schedule_name: 'Always on', design_flow_rate_calculation_method: 'AirChanges/Hour', air_changes_per_hour: o.infiltrationAch })
    put('People', `${z.zone} People`, { zone_or_zonelist_or_space_or_spacelist_name: z.zone, number_of_people_schedule_name: 'Always on', number_of_people_calculation_method: 'People/Area', people_per_floor_area: o.peoplePerM2, fraction_radiant: 0.3, activity_level_schedule_name: 'Activity' })
    put('Lights', `${z.zone} Lights`, { zone_or_zonelist_or_space_or_spacelist_name: z.zone, schedule_name: 'Always on', design_level_calculation_method: 'Watts/Area', watts_per_floor_area: o.lightingWPerM2, fraction_radiant: 0.4, fraction_visible: 0.2 })
    put('ElectricEquipment', `${z.zone} Equipment`, { zone_or_zonelist_or_space_or_spacelist_name: z.zone, schedule_name: 'Always on', design_level_calculation_method: 'Watts/Area', watts_per_floor_area: o.equipmentWPerM2, fraction_radiant: 0.3 })

    constant(`${z.zone} Heating setpoint`, o.heatingSetpointC)
    constant(`${z.zone} Cooling setpoint`, o.coolingSetpointC)
    put('ThermostatSetpoint:DualSetpoint', `${z.zone} Setpoints`, { heating_setpoint_temperature_schedule_name: `${z.zone} Heating setpoint`, cooling_setpoint_temperature_schedule_name: `${z.zone} Cooling setpoint` })
    put('ZoneControl:Thermostat', `${z.zone} Thermostat`, { zone_or_zonelist_name: z.zone, control_type_schedule_name: 'Dual setpoint control', control_1_object_type: 'ThermostatSetpoint:DualSetpoint', control_1_name: `${z.zone} Setpoints` })
    // EnergyPlus would otherwise add latent cooling from a sensible heat ratio of 0.7 nobody gave.
    put('ZoneHVAC:IdealLoadsAirSystem', `${z.zone} Ideal`, { zone_supply_air_node_name: `${z.zone} Supply`, dehumidification_control_type: 'None' })
    put('ZoneHVAC:EquipmentList', `${z.zone} Equipment list`, { equipment: [{ zone_equipment_object_type: 'ZoneHVAC:IdealLoadsAirSystem', zone_equipment_name: `${z.zone} Ideal`, zone_equipment_cooling_sequence: 1, zone_equipment_heating_or_no_load_sequence: 1 }] })
    put('ZoneHVAC:EquipmentConnections', `${z.zone} Connections`, { zone_name: z.zone, zone_conditioning_equipment_list_name: `${z.zone} Equipment list`, zone_air_inlet_node_or_nodelist_name: `${z.zone} Supply`, zone_air_node_name: `${z.zone} Air node`, zone_return_air_node_or_nodelist_name: `${z.zone} Return` })
  }

  for (const [i, variable] of ['Site Outdoor Air Drybulb Temperature', 'Zone Mean Air Temperature', 'Zone Ideal Loads Supply Air Total Heating Energy', 'Zone Ideal Loads Supply Air Total Cooling Energy'].entries())
    put('Output:Variable', `Output:Variable ${i + 1}`, { key_value: '*', variable_name: variable, reporting_frequency: 'Hourly' })
  put('Output:VariableDictionary', 'Output:VariableDictionary 1', { key_field: 'IDF' })
  return out
}

/** Whether a room of the level above lies over the middle of this one. */
function roomAtCentre(doc: Document, above: string, zone: Zone): boolean {
  const room = childrenOf(doc, zone.levelId).find((n) => n.id === zone.roomId) ?? doc.nodes[zone.roomId]
  return room?.type === 'room' && roomAt(doc, above, room) !== null
}

// Results.

export interface EnergyPlusSeries {
  /** Zone or site name, as EnergyPlus writes it (upper case). */
  key: string
  variable: string
  unit: string
  /** null where the file has no number. */
  values: (number | null)[]
}

export interface EnergyPlusResults {
  /** As the file writes them, one for each row: ' 01/21  01:00:00'. The hour ends the interval; no year. */
  times: string[]
  series: EnergyPlusSeries[]
}

/**
 * A column's heading, "KEY:Variable [unit](interval)", read by hand: as a regular expression it
 * takes minutes over a long heading of a made-up file.
 */
function readColumn(heading: string): { key: string; variable: string; unit: string } | null {
  const text = heading.trimEnd()
  if (!text.endsWith(')') || /[\r\n\u2028\u2029]/.test(text)) return null
  const body = text.slice(0, -1)
  const colon = body.indexOf(':')
  const open = colon < 0 ? -1 : body.indexOf(' [', colon + 1)
  const close = open < 0 ? -1 : body.indexOf('](', open + 2)
  return close < 0 ? null : { key: body.slice(0, colon), variable: body.slice(colon + 1, open), unit: body.slice(open + 2, close) }
}

/** Reads the CSV EnergyPlus writes with `-r` (`eplusout.csv`). */
export function parseEnergyPlusCsv(csv: string): EnergyPlusResults {
  const rows = csv.split(/\r?\n/).filter((r) => r.trim())
  const head = rows[0]?.split(',') ?? []
  if (head[0]?.trim() !== 'Date/Time') throw new Error('Not an EnergyPlus output CSV: no Date/Time column.')
  if (rows.length < 2) throw new Error('The EnergyPlus output CSV has no data rows.')
  const series: EnergyPlusSeries[] = head.slice(1).map((h) => {
    const found = readColumn(h)
    if (!found) throw new Error(`Unreadable column in the EnergyPlus output CSV: ${h}`)
    return { ...found, values: [] }
  })
  const times: string[] = []
  for (const row of rows.slice(1)) {
    const cells = row.split(',')
    times.push(cells[0].trim())
    series.forEach((s, i) => {
      const text = cells[i + 1]?.trim()
      const value = text ? Number(text) : NaN
      s.values.push(Number.isFinite(value) ? value : null)
    })
  }
  return { times, series }
}

export interface SampleOptions {
  /** The year the file's "MM/DD" times are of: it does not say. A run over the turn of a year goes into the next. */
  year: number
  /** Where the building is: an IANA zone, or hours ahead of UTC. EnergyPlus writes standard time, so a zone's summer time is not applied. */
  timezone: string | number
  /** 'Zone Mean Air Temperature' when left out. */
  variable?: string
  /** The room a zone's samples are of, as the measurements name it; its room node's id when left out. */
  roomOf?: (zone: ZoneInfo) => string
}

/**
 * One variable of the results as samples to compare with measurements (`calibration.ts`): one for
 * each zone and time, stamped at the end of the interval it is of, as EnergyPlus stamps it. A value
 * the file lacks, or a zone it has no column for, is null. These are a model's figures, not readings.
 */
export function energyPlusSamples(results: EnergyPlusResults, zones: ZoneInfo[], options: SampleOptions): Sample[] {
  const { year, timezone } = options
  if (!Number.isInteger(year) || year < 1900 || year > 2200) throw new Error(`"${year}" is not a year.`)
  if (typeof timezone === 'number' && !(timezone >= -12 && timezone <= 14)) throw new Error(`"${timezone}" is not a number of hours ahead of UTC.`)
  const offsetAt = (month: number) => {
    const t = Date.UTC(year, month, 15, 12)
    const p = zonedParts(t, timezone as string)
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t
  }
  // Standard time is the smaller of the winter's and the summer's, on either side of the equator.
  const offset = typeof timezone === 'number' ? timezone * 3_600_000 : Math.min(offsetAt(0), offsetAt(6))
  let at = year
  let last = 0
  const times = results.times.map((text) => {
    const found = /^(\d{2})\/(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/.exec(text)
    if (!found) throw new Error(`"${text}" is not a time of an hourly or timestep result ("MM/DD HH:MM:SS").`)
    const [month, day, hour, minute, second] = found.slice(1).map(Number)
    if (last === 12 && month === 1) at++
    last = month
    const date = new Date(Date.UTC(at, month - 1, day))
    if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || hour > 24 || minute > 59 || second > 59) throw new Error(`There is no "${text}" in ${at}.`)
    // 24:00 is the midnight that ends the day.
    return new Date(date.getTime() + ((hour * 60 + minute) * 60 + second) * 1000 - offset).toISOString()
  })
  const variable = options.variable ?? 'Zone Mean Air Temperature'
  return zones.flatMap((zone) => {
    const series = results.series.find((s) => s.key.toUpperCase() === zone.zone.toUpperCase() && s.variable === variable)
    const room = options.roomOf?.(zone) ?? zone.roomId
    return times.map((time, i) => ({ time, room, value: series?.values[i] ?? null }))
  })
}

export interface ZoneSummary {
  zone: string
  roomId: string
  roomName: string
  minTemperatureC: number | null
  maxTemperatureC: number | null
  /** Heat the ideal system delivered and removed over the rows of the file, kWh; null when the file lacks it or has gaps. Not energy bought. */
  heatingKwh: number | null
  coolingKwh: number | null
  hours: number
}

export function summarizeZones(results: EnergyPlusResults, zones: ZoneInfo[]): ZoneSummary[] {
  return zones.map((z) => {
    const find = (key: string, variable: string) => results.series.find((s) => s.key.toUpperCase() === key.toUpperCase() && s.variable === variable)
    const temps = find(z.zone, 'Zone Mean Air Temperature')?.values.filter((v): v is number => v !== null) ?? []
    const energy = (variable: string) => {
      const s = find(`${z.zone} Ideal`, variable)
      if (!s || s.unit !== 'J' || s.values.some((v) => v === null)) return null
      return (s.values as number[]).reduce((a, b) => a + b, 0) / 3.6e6
    }
    return {
      zone: z.zone,
      roomId: z.roomId,
      roomName: z.roomName,
      // Not Math.min(...temps): a long run with short steps has more values than a call takes.
      minTemperatureC: temps.length ? temps.reduce((a, b) => Math.min(a, b)) : null,
      maxTemperatureC: temps.length ? temps.reduce((a, b) => Math.max(a, b)) : null,
      heatingKwh: energy('Zone Ideal Loads Supply Air Total Heating Energy'),
      coolingKwh: energy('Zone Ideal Loads Supply Air Total Cooling Energy'),
      hours: results.times.length,
    }
  })
}
