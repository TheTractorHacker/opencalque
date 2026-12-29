/**
 * HVAC scenario: an immutable JSON record of the conditions a quick estimate assumes, kept outside
 * the plan geometry. Only what a person gave is stored; defaults are applied when it is read
 * (`resolveInputs`), so what is missing stays missing. Temperatures in °C, lengths in mm, U-values
 * in W/m²K, powers in W, capacity in BTU/h, airflow in CFM.
 */

import type { FlowScenario } from './flow-types'

export const SCENARIO_KIND = 'homeos.hvac-scenario'
export const SCENARIO_VERSION = 1

export type EnvelopePreset = 'poor' | 'below' | 'average' | 'good'
export type HvacMode = 'heating' | 'cooling' | 'both'

export interface UValues {
  wallU: number
  windowU: number
  doorU: number
  roofU: number
  floorU: number
}

/** Rough U-values in W/m²K. Defaults for when nothing is known of the building, never measurements. */
export const ENVELOPE_PRESETS: Record<EnvelopePreset, UValues & { label: string }> = {
  poor: { label: 'Uninsulated (default assumption, not measured)', wallU: 2, windowU: 5.7, doorU: 3, roofU: 2, floorU: 1.5 },
  below: { label: 'Slightly below average (default assumption, not measured)', wallU: 0.8, windowU: 3.5, doorU: 2.3, roofU: 0.55, floorU: 0.8 },
  average: { label: 'Average insulation (default assumption, not measured)', wallU: 0.5, windowU: 2.8, doorU: 2, roofU: 0.35, floorU: 0.5 },
  good: { label: 'Well insulated (default assumption, not measured)', wallU: 0.25, windowU: 1.4, doorU: 1.2, roofU: 0.18, floorU: 0.25 },
}

/**
 * Air leakage as a person can tell it, in air changes per hour of the whole volume with outdoor
 * air. Rules of thumb, not a blower-door test; any other figure is stored as it is given.
 */
export const AIR_LEAKAGE = { tight: 0.2, average: 0.5, leaky: 0.7, veryLeaky: 1 } as const
export type AirLeakage = keyof typeof AIR_LEAKAGE
export const leakageOf = (ach: number): AirLeakage | 'custom' => (Object.keys(AIR_LEAKAGE) as AirLeakage[]).find((k) => AIR_LEAKAGE[k] === ach) ?? 'custom'

export const DEFAULTS = {
  heatingC: 20,
  coolingC: 24,
  ceilingHeightMm: 2400,
  preset: 'average' as EnvelopePreset,
  infiltrationAch: AIR_LEAKAGE.average as number,
  solarWPerM2: 150,
  sensibleWPerPerson: 75,
  floorExposed: false,
}

export interface RoomLoads {
  people?: number
  lightingW?: number
  equipmentW?: number
  serverW?: number
}

/** What is said of a piece of equipment in place of, or beyond, what the drawing says. */
export interface EquipmentOverride {
  capacityBtuh?: number
  airflowCfm?: number
  watts?: number
  mode?: HvacMode
}

export interface Scenario {
  readonly kind: typeof SCENARIO_KIND
  readonly version: number
  readonly name: string
  /** The page or level estimated. Left out, every plan that has rooms. */
  readonly planId?: string
  /** `rhPct` is recorded only: moisture (latent) loads are not computed. */
  readonly outdoor?: { readonly tempC?: number; readonly rhPct?: number }
  readonly indoor?: { readonly heatingC?: number; readonly coolingC?: number; readonly rhPct?: number }
  /** Heights given by the person, which win over the drawing's. */
  readonly ceilingHeights?: { readonly default?: number; readonly rooms?: Readonly<Record<string, number>> }
  readonly envelope?: Readonly<Partial<UValues>> & {
    readonly preset?: EnvelopePreset
    readonly ceilingExposed?: boolean
    readonly floorExposed?: boolean
  }
  readonly infiltrationAch?: number
  readonly solarWPerM2?: number
  readonly sensibleWPerPerson?: number
  /** Doors and windows by node id. Not listed: taken as closed. */
  readonly openings?: Readonly<Record<string, 'open' | 'closed'>>
  /** Internal loads by room node id. */
  readonly loads?: Readonly<Record<string, Readonly<RoomLoads>>>
  /** By equipment node id. */
  readonly equipment?: Readonly<Record<string, Readonly<EquipmentOverride>>>
  /** Keys of inputs (as `InputItem.key`) the person says were measured. */
  readonly measured?: readonly string[]
  /** A what-if of the airflow preview (flow-scenario.ts). */
  readonly flow?: FlowScenario
}

export class ScenarioError extends Error {
  constructor(readonly errors: string[]) {
    super(`Invalid scenario: ${errors.join('; ')}`)
    this.name = 'ScenarioError'
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

type Range = [number, number]
const TEMP: Range = [-60, 60]
const RH: Range = [0, 100]
const U: Range = [0.05, 10]
const HEIGHT: Range = [1500, 20000]
const WATTS: Range = [0, 1e6]

/** Every problem with a value read as a scenario; none when it is valid. Unknown properties are allowed. */
export function scenarioErrors(value: unknown): string[] {
  if (!isRecord(value)) return ['scenario must be an object']
  const errors: string[] = []
  const num = (v: unknown, path: string, [min, max]: Range) => {
    if (v === undefined) return
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) errors.push(`${path} must be a number from ${min} to ${max}`)
  }
  const group = (v: unknown, path: string, each: (o: Record<string, unknown>) => void) => {
    if (v === undefined) return
    if (!isRecord(v)) errors.push(`${path} must be an object`)
    else each(v)
  }
  const oneOf = (v: unknown, path: string, options: string[]) => {
    if (v !== undefined && !options.includes(v as string)) errors.push(`${path} must be one of ${options.join(', ')}`)
  }
  const flag = (v: unknown, path: string) => {
    if (v !== undefined && typeof v !== 'boolean') errors.push(`${path} must be true or false`)
  }
  if (value.kind !== SCENARIO_KIND) errors.push(`kind must be "${SCENARIO_KIND}"`)
  if (value.version !== SCENARIO_VERSION) errors.push(`version must be ${SCENARIO_VERSION}`)
  if (typeof value.name !== 'string' || !value.name.trim()) errors.push('name is required')
  if (value.planId !== undefined && typeof value.planId !== 'string') errors.push('planId must be a string')
  group(value.outdoor, 'outdoor', (o) => {
    num(o.tempC, 'outdoor.tempC', TEMP)
    num(o.rhPct, 'outdoor.rhPct', RH)
  })
  group(value.indoor, 'indoor', (o) => {
    num(o.heatingC, 'indoor.heatingC', TEMP)
    num(o.coolingC, 'indoor.coolingC', TEMP)
    num(o.rhPct, 'indoor.rhPct', RH)
  })
  group(value.ceilingHeights, 'ceilingHeights', (o) => {
    num(o.default, 'ceilingHeights.default', HEIGHT)
    group(o.rooms, 'ceilingHeights.rooms', (rooms) => {
      for (const [id, h] of Object.entries(rooms)) num(h, `ceilingHeights.rooms.${id}`, HEIGHT)
    })
  })
  group(value.envelope, 'envelope', (o) => {
    oneOf(o.preset, 'envelope.preset', Object.keys(ENVELOPE_PRESETS))
    for (const key of ['wallU', 'windowU', 'doorU', 'roofU', 'floorU']) num(o[key], `envelope.${key}`, U)
    flag(o.ceilingExposed, 'envelope.ceilingExposed')
    flag(o.floorExposed, 'envelope.floorExposed')
  })
  num(value.infiltrationAch, 'infiltrationAch', [0, 50])
  num(value.solarWPerM2, 'solarWPerM2', [0, 1200])
  num(value.sensibleWPerPerson, 'sensibleWPerPerson', [0, 500])
  group(value.openings, 'openings', (o) => {
    for (const [id, state] of Object.entries(o)) oneOf(state, `openings.${id}`, ['open', 'closed'])
  })
  group(value.loads, 'loads', (o) => {
    for (const [id, loads] of Object.entries(o))
      group(loads, `loads.${id}`, (l) => {
        num(l.people, `loads.${id}.people`, [0, 1000])
        for (const key of ['lightingW', 'equipmentW', 'serverW']) num(l[key], `loads.${id}.${key}`, WATTS)
      })
  })
  group(value.equipment, 'equipment', (o) => {
    for (const [id, item] of Object.entries(o))
      group(item, `equipment.${id}`, (e) => {
        num(e.capacityBtuh, `equipment.${id}.capacityBtuh`, [1, 1e7])
        num(e.airflowCfm, `equipment.${id}.airflowCfm`, [1, 1e6])
        num(e.watts, `equipment.${id}.watts`, [1, 1e6])
        oneOf(e.mode, `equipment.${id}.mode`, ['heating', 'cooling', 'both'])
      })
  })
  group(value.flow, 'flow', (f) => {
    if (f.preset === undefined) errors.push('flow.preset is required')
    oneOf(f.preset, 'flow.preset', ['live', 'heating', 'cooling', 'passive', 'custom'])
    oneOf(f.season, 'flow.season', ['summer', 'winter'])
    group(f.devices, 'flow.devices', (o) => {
      for (const [id, item] of Object.entries(o))
        group(item, `flow.devices.${id}`, (d) => {
          const at = `flow.devices.${id}`
          flag(d.on, `${at}.on`)
          oneOf(d.mode, `${at}.mode`, ['cooling', 'heating'])
          oneOf(d.direction, `${at}.direction`, ['down', 'up'])
          num(d.capacityBtuh, `${at}.capacityBtuh`, [0, 1e7])
          num(d.airflowCfm, `${at}.airflowCfm`, [0, 1e6])
          num(d.watts, `${at}.watts`, WATTS)
          num(d.cop, `${at}.cop`, [0.1, 20])
          num(d.fanPct, `${at}.fanPct`, [0, 100])
          num(d.tiltDeg, `${at}.tiltDeg`, [-90, 90])
          num(d.panDeg, `${at}.panDeg`, [-90, 90])
          flag(d.oscillate, `${at}.oscillate`)
          num(d.sweepDeg, `${at}.sweepDeg`, [0, 180])
        })
    })
    group(f.doors, 'flow.doors', (o) => {
      for (const [id, state] of Object.entries(o)) oneOf(state, `flow.doors.${id}`, ['open', 'closed'])
    })
    num(f.indoorC, 'flow.indoorC', TEMP)
    num(f.outdoorC, 'flow.outdoorC', TEMP)
    num(f.at, 'flow.at', [-8.64e15, 8.64e15])
  })
  if (value.measured !== undefined && !(Array.isArray(value.measured) && value.measured.every((k) => typeof k === 'string'))) errors.push('measured must be a list of input keys')
  return errors
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v)
    Object.freeze(value)
  }
  return value
}

/** A frozen copy of a value read as a scenario (from JSON text or an object). Throws `ScenarioError`. */
export function parseScenario(input: unknown): Scenario {
  let value = input
  try {
    if (typeof input === 'string') value = JSON.parse(input)
  } catch {
    throw new ScenarioError(['not valid JSON'])
  }
  const errors = scenarioErrors(value)
  if (errors.length) throw new ScenarioError(errors)
  return deepFreeze(JSON.parse(JSON.stringify(value)) as Scenario)
}

export type ScenarioFields = Omit<Scenario, 'kind' | 'version' | 'name'>

/** A new scenario. */
export function createScenario(name: string, fields: Partial<ScenarioFields> = {}): Scenario {
  return parseScenario({ ...fields, kind: SCENARIO_KIND, version: SCENARIO_VERSION, name })
}

/**
 * A new scenario with `patch` merged in, the old one untouched. Objects merge key by key, lists are
 * replaced, and a `null` removes a value (the input is missing again).
 */
export function updateScenario(scenario: Scenario, patch: Record<string, unknown>): Scenario {
  const merge = (base: unknown, change: Record<string, unknown>): Record<string, unknown> => {
    const out: Record<string, unknown> = isRecord(base) ? { ...base } : {}
    for (const [key, v] of Object.entries(change)) {
      if (key === '__proto__') continue
      if (v === null) delete out[key]
      else if (v !== undefined) out[key] = isRecord(v) ? merge(out[key], v) : v
    }
    return out
  }
  return parseScenario(merge(scenario, patch))
}

/** JSON with the keys of every object in order, so that equal values give equal text. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v ?? null)).join(',')}]`
  if (isRecord(value))
    return `{${Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

/** A 64-bit fingerprint for telling whether something changed. Not cryptographic. */
export function hashOf(value: unknown): string {
  const text = stableStringify(value)
  let a = 0x811c9dc5
  let b = 0x1000193
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = Math.imul(b ^ c, 0x85ebca6b)
  }
  return [a, b].map((n) => (n >>> 0).toString(16).padStart(8, '0')).join('')
}

export interface InputItem {
  /** Where it goes in the scenario, as a path: `outdoor.tempC`, `loads.<roomId>.people`. */
  key: string
  label: string
  unit: string
  /** `missing`: nothing is assumed, and what needs it is not computed or is said to be left out. */
  status: 'provided' | 'default' | 'missing'
  /** Where the value used comes from; null when missing. */
  basis: 'measured' | 'entered' | 'drawing' | 'default' | null
  value: number | string | boolean | null
  required: boolean
}

/** An input of the wizard: what the scenario says, else the drawing, else the default, else missing. */
export function inputItem(
  scenario: Scenario,
  key: string,
  label: string,
  unit: string,
  given: number | string | boolean | undefined,
  fallback: { drawing?: number | string | boolean; default?: number | string | boolean } = {},
  required = false,
): InputItem {
  const base = { key, label, unit, required }
  if (given !== undefined) return { ...base, value: given, status: 'provided', basis: scenario.measured?.includes(key) ? 'measured' : 'entered' }
  if (fallback.drawing !== undefined) return { ...base, value: fallback.drawing, status: 'provided', basis: 'drawing' }
  if (fallback.default !== undefined) return { ...base, value: fallback.default, status: 'default', basis: 'default' }
  return { ...base, value: null, status: 'missing', basis: null }
}

/** The inputs that are of the whole building; `wizardInputs` (estimates) adds those of its rooms. */
export function scenarioInputs(s: Scenario): InputItem[] {
  const preset = ENVELOPE_PRESETS[s.envelope?.preset ?? DEFAULTS.preset]
  const u = (key: keyof UValues, label: string) => inputItem(s, `envelope.${key}`, label, 'W/m²K', s.envelope?.[key], { default: preset[key] })
  return [
    inputItem(s, 'outdoor.tempC', 'Outdoor temperature', '°C', s.outdoor?.tempC, {}, true),
    inputItem(s, 'outdoor.rhPct', 'Outdoor relative humidity (recorded only)', '%', s.outdoor?.rhPct),
    inputItem(s, 'indoor.heatingC', 'Indoor heating setpoint', '°C', s.indoor?.heatingC, { default: DEFAULTS.heatingC }),
    inputItem(s, 'indoor.coolingC', 'Indoor cooling setpoint', '°C', s.indoor?.coolingC, { default: DEFAULTS.coolingC }),
    inputItem(s, 'envelope.preset', 'Envelope preset', '', s.envelope?.preset, { default: DEFAULTS.preset }),
    u('wallU', 'Wall U-value'),
    u('windowU', 'Window U-value'),
    u('doorU', 'Door U-value'),
    u('roofU', 'Roof or exposed ceiling U-value'),
    u('floorU', 'Exposed floor U-value'),
    inputItem(s, 'envelope.floorExposed', 'Floor exposed to outdoor air', '', s.envelope?.floorExposed, { default: DEFAULTS.floorExposed }),
    inputItem(s, 'infiltrationAch', 'Infiltration', 'air changes per hour', s.infiltrationAch, { default: DEFAULTS.infiltrationAch }),
    inputItem(s, 'solarWPerM2', 'Solar allowance per window area', 'W/m²', s.solarWPerM2, { default: DEFAULTS.solarWPerM2 }),
    inputItem(s, 'sensibleWPerPerson', 'Sensible heat per person', 'W', s.sensibleWPerPerson, { default: DEFAULTS.sensibleWPerPerson }),
  ]
}
