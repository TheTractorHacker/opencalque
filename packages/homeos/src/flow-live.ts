/**
 * What Home Assistant says, as a scenario of the airflow preview: from the states read now, or from
 * a history dataset at an instant. It reads only; nothing here can reach a device.
 *
 * An entity counts only where it is tied to the drawing: by an object's `haEntity`, by a mapping of
 * the dataset, or (outdoors) because it was named. What cannot be used is listed in `unused` with
 * why; nothing is filled in for it.
 */
import type { FlowOverrideBasis } from './flow-scenario'
import type { FlowDevice, FlowScenario } from './flow-types'
import type { HaAttributes } from './ha'
import { toCanonical, type Dataset, type EntityMapping, type PlanNodeRef, type Sample } from './telemetry'

/** A state, as the desktop app gives it or as a dataset had it. */
export interface FlowEntity {
  id: string
  name?: string | null
  state: string
  unit: string | null
  attributes?: HaAttributes
  lastUpdated?: string | null
}

export interface FlowLiveContext {
  /** Which node or room an entity belongs to: a dataset's `mappings`. */
  mappings?: Readonly<Record<string, EntityMapping>>
  /** `planNodeRefs(doc)`: an object naming its entity. */
  nodes?: readonly PlanNodeRef[]
  /** Ids of the doorways of the model. */
  doorways?: readonly string[]
  /**
   * Where a temperature is that of the air solved: the ids and names of its rooms, and the ids of
   * the climate sensors drawn in them. Left out, any reading mapped to a room and to no object is.
   */
  air?: ReadonlySet<string>
  /** Whether the whole home is solved, and a central thermostat's reading is of its air. */
  home?: boolean
  /** The outdoor temperature sensor or `weather.` entity the person chose. */
  outdoorEntity?: string
  /** A plug or meter drawing more than this is taken as on; 5 W when left out. */
  onWatts?: number
}

export interface FlowReading {
  entityId: string
  quantity: 'temperature' | 'setpoint' | 'humidity' | 'power' | 'state' | 'fanPct'
  /** °C, %RH or W; a state as written. */
  value: number | string
  /** UTC ms of the reading; null when not said. */
  at: number | null
  basis: 'measured'
  nodeId?: string
  room?: string
  outdoor?: boolean
  /** A temperature taken as that of the air solved; only these set the indoor temperature. */
  air?: boolean
}

export interface FlowLive {
  scenario: FlowScenario
  /** For `applyFlowScenario`: where each device value came from. */
  basis: FlowOverrideBasis
  readings: FlowReading[]
  unused: { entityId: string; reason: string }[]
}

const WEATHER = /^weather\./
const NO_VALUE = new Set(['unknown', 'unavailable', '', 'none'])

/** °C of a figure in a unit; null when the unit is not a temperature one. */
function celsius(value: number, unit: string | null | undefined): number | null {
  if (!unit) return null
  const c = toCanonical(value, unit)
  return c.quantity === 'temperature' ? c.value : null
}

export function scenarioFromStates(devices: readonly FlowDevice[], entities: readonly FlowEntity[], context: FlowLiveContext = {}): FlowLive {
  const out: FlowLive = { scenario: { preset: 'live', devices: {}, doors: {} }, basis: {}, readings: [], unused: [] }
  const byDevice = new Map(devices.map((d) => [d.id, d]))
  const doorways = new Set(context.doorways ?? [])
  const onWatts = context.onWatts ?? 5
  const indoor: number[] = []
  const power = new Map<string, number>()
  const stated = new Set<string>()
  let newest: number | null = null

  const set = <K extends keyof FlowDevice['basis']>(id: string, key: K, value: FlowDevice[K], basis: 'measured' | 'derived') => {
    out.scenario.devices![id] = { ...out.scenario.devices![id], [key]: value }
    out.basis[id] = { ...out.basis[id], [key]: basis }
  }

  for (const e of [...entities].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const domain = e.id.slice(0, e.id.indexOf('.'))
    const mapping = context.mappings?.[e.id]
    const named = [...devices.filter((d) => d.haEntity === e.id).map((d) => d.id), ...(context.nodes ?? []).filter((n) => n.haEntity === e.id).map((n) => n.id)]
    const nodeId = mapping?.nodeId ?? named[0]
    const device = nodeId === undefined ? undefined : byDevice.get(nodeId)
    const door = nodeId !== undefined && doorways.has(nodeId)
    const room = mapping?.room ?? (context.nodes ?? []).find((n) => n.id === nodeId)?.room
    const outdoor = e.id === context.outdoorEntity
    // Entities tied to nothing here are another matter's: not listed.
    if (!outdoor && nodeId === undefined && room === undefined) continue
    const unused = (reason: string) => out.unused.push({ entityId: e.id, reason })
    const raw = e.state.trim()
    const lower = raw.toLowerCase()
    if (NO_VALUE.has(lower)) {
      unused(`Home Assistant reports it as ${lower || 'empty'}`)
      continue
    }
    const at = e.lastUpdated ? Date.parse(e.lastUpdated) : NaN
    const when = Number.isFinite(at) ? at : null
    if (when !== null) newest = Math.max(newest ?? when, when)
    // Of the air only what says so: a room, a climate sensor, a thermostat. A sensor on equipment
    // (a processor's, a coil's) reads that thing.
    const placed = context.air ? (nodeId !== undefined ? context.air.has(nodeId) : room !== undefined && context.air.has(room)) : nodeId === undefined && room !== undefined
    const thermostat = domain === 'climate' && (placed || (device ? device.role !== 'central' || !context.air || !!context.home : !context.air))
    const read = (quantity: FlowReading['quantity'], value: number | string, air = false) =>
      out.readings.push({ ...(air ? { air } : {}), entityId: e.id, quantity, value, at: when, basis: 'measured', ...(nodeId ? { nodeId } : {}), ...(room ? { room } : {}), ...(outdoor ? { outdoor } : {}) })
    const a = e.attributes ?? {}
    const number = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(raw) ? Number(raw) : null

    if (WEATHER.test(e.id)) {
      if (!outdoor) unused('A weather entity is used only when chosen as the outdoor temperature')
      else {
        const c = a.temperature === undefined ? null : celsius(a.temperature, a.temperature_unit)
        if (c === null) unused('It gives no temperature with a unit')
        else {
          out.scenario.outdoorC = c
          read('temperature', c)
          if (a.humidity !== undefined) read('humidity', a.humidity)
        }
      }
      continue
    }

    if (domain === 'climate') {
      const current = a.current_temperature === undefined ? null : celsius(a.current_temperature, a.temperature_unit)
      const setpoint = a.temperature === undefined ? null : celsius(a.temperature, a.temperature_unit)
      if (current !== null) {
        read('temperature', current, thermostat)
        if (thermostat) indoor.push(current)
      }
      if (setpoint !== null) read('setpoint', setpoint)
      if (a.current_humidity !== undefined) read('humidity', a.current_humidity)
      if ((a.current_temperature !== undefined || a.temperature !== undefined) && current === null && setpoint === null) unused('Its temperatures name no unit, so they are not used')
      read('state', a.hvac_action ? `${raw} (${a.hvac_action})` : raw)
      if (!device) continue
      stated.add(device.id)
      const action = a.hvac_action?.toLowerCase()
      const mode = action === 'cooling' || (!action && lower === 'cool') ? 'cooling' : action === 'heating' || action === 'preheating' || (!action && lower === 'heat') ? 'heating' : null
      if (lower === 'off') set(device.id, 'on', false, 'measured')
      else if (mode) {
        set(device.id, 'on', true, 'measured')
        set(device.id, 'mode', mode, 'measured')
      } else if (action === 'fan' || lower === 'fan_only' || (action === 'idle' && a.fan_mode?.toLowerCase() === 'on')) {
        set(device.id, 'on', true, 'derived')
        set(device.id, 'capacityBtuh', 0, 'derived')
      } else if (action === 'idle' || action === 'off') {
        // Whether its fan still turns is not reported.
        set(device.id, 'on', false, 'derived')
        unused('It is idle: taken as blowing nothing')
      } else unused(`Its mode "${raw}" does not say whether it heats or cools`)
      if (a.fan_mode && a.fan_mode.toLowerCase() !== 'on' && a.fan_mode.toLowerCase() !== 'auto') unused(`Its fan mode "${a.fan_mode}" gives no airflow figure`)
      continue
    }

    if (number !== null) {
      const unit = e.unit ?? ''
      const c = unit ? toCanonical(number, unit, e.id) : null
      if (c?.quantity === 'temperature') {
        read('temperature', c.value, placed && !outdoor)
        if (outdoor) out.scenario.outdoorC = c.value
        else if (placed) indoor.push(c.value)
        else unused('Not taken as room air: it is on equipment or of another space. Map it to a room, or to a climate sensor drawn in one')
      } else if (c?.quantity === 'humidity') read('humidity', c.value)
      else if (c?.quantity === 'power') {
        read('power', c.value)
        if (device) power.set(device.id, (power.get(device.id) ?? 0) + c.value)
      } else unused(unit ? `${unit} is not a quantity the preview uses` : 'A number without a unit')
      continue
    }

    const on = lower === 'on' || lower === 'open' ? true : lower === 'off' || lower === 'closed' ? false : null
    if (on === null) {
      unused(`"${raw}" is not a state the preview reads`)
      continue
    }
    read('state', raw)
    if (door) out.scenario.doors![nodeId!] = on ? 'open' : 'closed'
    else if (device) {
      stated.add(device.id)
      set(device.id, 'on', on, 'measured')
      if (a.percentage !== undefined && on) {
        set(device.id, 'fanPct', a.percentage, 'measured')
        read('fanPct', a.percentage)
      }
      if (a.oscillating !== undefined && on) set(device.id, 'oscillate', a.oscillating, 'measured')
      // Forward is what Home Assistant calls a ceiling fan's summer, downward turn.
      const direction = a.direction?.toLowerCase()
      if (direction === 'forward' || direction === 'reverse') set(device.id, 'direction', direction === 'forward' ? 'down' : 'up', 'derived')
    } else if (domain === 'binary_sensor') unused('No door of the model is tied to it; open windows are not modelled')
    else unused('No equipment of the model is tied to it')
  }

  for (const [id, watts] of power) {
    const device = byDevice.get(id)!
    // A unit's rated figure is not replaced by what a plug happens to read: only heat follows the meter.
    if (device.role === 'heat' || device.role === 'heater') {
      if (watts > onWatts) set(id, 'watts', watts, 'measured')
    }
    if (!stated.has(id)) set(id, 'on', watts > onWatts, 'derived')
  }
  if (indoor.length) out.scenario.indoorC = indoor.reduce((s, v) => s + v, 0) / indoor.length
  if (newest !== null) out.scenario.at = newest
  return out
}

const HOUR = 36e5
const SERIES = new Set(['', 'mean', 'average', 'avg', 'instant', 'last', 'state'])

/**
 * The dataset as it stood at `t` (its last instant when left out): each entity's latest reading that
 * still holds then (a number for an hour, a state for a day, as the analytics hold them; a gap ends
 * it). A history records no attributes, so a thermostat gives only its mode.
 */
export function scenarioFromDataset(devices: readonly FlowDevice[], dataset: Dataset, context: FlowLiveContext = {}, t?: number): FlowLive {
  const at = t ?? dataset.samples.reduce((max, s) => Math.max(max, s.t), -Infinity)
  const latest = new Map<string, Sample>()
  for (const s of dataset.samples) {
    if (!SERIES.has(s.aggregation ?? '') || (s.intervalStart ?? s.t) > at) continue
    const had = latest.get(s.entityId)
    if (!had || s.t >= had.t) latest.set(s.entityId, s)
  }
  const stale: FlowLive['unused'] = []
  const entities: FlowEntity[] = []
  for (const s of latest.values()) {
    const number = s.value !== null && s.quantity !== 'binary'
    const hold = number && s.quantity !== 'other' ? HOUR : 24 * HOUR
    const until = s.intervalEnd ?? s.t + hold
    if (s.gap || at > until) {
      stale.push({ entityId: s.entityId, reason: s.gap ? `No value then (${s.gap})` : 'Its last reading is too old for that time' })
      continue
    }
    entities.push({ id: s.entityId, state: number ? String(s.value) : (s.state ?? s.originalValue), unit: number ? s.unit : null, lastUpdated: new Date(s.t).toISOString() })
  }
  const out = scenarioFromStates(devices, entities, { ...context, mappings: { ...dataset.mappings, ...context.mappings } })
  const tied = (id: string) => id === context.outdoorEntity || !!(context.mappings?.[id] ?? dataset.mappings[id]) || devices.some((d) => d.haEntity === id) || !!context.nodes?.some((n) => n.haEntity === id)
  out.unused.push(...stale.filter((s) => tied(s.entityId)))
  if (Number.isFinite(at)) out.scenario.at = at
  return out
}
