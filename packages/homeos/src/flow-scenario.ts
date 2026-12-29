/**
 * What-ifs for the airflow preview: a `FlowScenario` applied to the model read from a drawing. Pure,
 * and it touches nothing but the copy it gives back: no equipment is ever switched.
 *
 * The model given holds the openings, fans and heat boxes of every device as they are when it runs
 * (each naming its device in `deviceId`), so that a device that is off is left out here, and one
 * that was never in the model cannot be switched on. Every figure assumed is said in `notes`.
 */
import type { FlowDevice, FlowModel, FlowOpening, FlowScenario, FlowSetup } from './flow-types'
import { DEFAULTS, ENVELOPE_PRESETS, type Scenario } from './scenario'

/** W per m³/s and kelvin, the air of the solver. */
export const FLOW_RHO_CP = 1.2 * 1005
const M3S_PER_CFM = 0.00047194745
const W_PER_BTUH = 1 / 3.412142
/** Supply temperatures used where no capacity says what a unit puts out. */
export const ASSUMED_SUPPLY_C = { cooling: 13, heating: 35 }
/** A rated capacity is not let warm or cool the air of a unit by more than this, K. */
export const MAX_SUPPLY_DELTA_K = { cooling: 20, heating: 30 }

export const FLOW_PRESETS: FlowScenario['preset'][] = ['live', 'heating', 'cooling', 'passive', 'custom']

type Override = NonNullable<FlowScenario['devices']>[string]
type Field = keyof FlowDevice['basis']
/** Where each overridden value of each device came from; `entered` where not said. */
export type FlowOverrideBasis = Record<string, FlowDevice['basis']>

const FIELDS: Field[] = ['on', 'mode', 'capacityBtuh', 'airflowCfm', 'watts', 'cop', 'fanPct', 'direction']
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const deviceOf = (e: { id: string; deviceId?: string }) => e.deviceId ?? e.id.replace(/:return$/, '')

/**
 * The HVAC scenario's own say on doors, equipment and the weather, under its `flow`, which wins.
 */
export function flowScenarioOf(scenario: Scenario): FlowScenario {
  const flow: FlowScenario = scenario.flow ?? { preset: 'custom' }
  const devices: Record<string, Override> = {}
  for (const [id, e] of Object.entries(scenario.equipment ?? {})) {
    const { mode, ...rest } = e
    devices[id] = { ...rest, ...(mode && mode !== 'both' ? { mode } : {}) }
  }
  for (const [id, o] of Object.entries(flow.devices ?? {})) devices[id] = { ...devices[id], ...o }
  const out: FlowScenario = { ...flow, devices, doors: { ...scenario.openings, ...flow.doors } }
  if (out.outdoorC === undefined && scenario.outdoor?.tempC !== undefined) out.outdoorC = scenario.outdoor.tempC
  const wallU = scenario.envelope?.wallU ?? (scenario.envelope?.preset ? ENVELOPE_PRESETS[scenario.envelope.preset].wallU : undefined)
  if (out.wallU === undefined && wallU !== undefined) out.wallU = wallU
  return out
}

/** What the preset and the season say of a device, before anything said of it by name. */
function presetOf(device: FlowDevice, scenario: FlowScenario, forced: boolean): Override {
  const { preset, season } = scenario
  const out: Override = {}
  const air = device.role === 'ac' || device.role === 'supply' || device.role === 'central'
  if (preset === 'heating' || preset === 'cooling') {
    if (air) Object.assign(out, { on: true, mode: preset })
    if (device.role === 'heater') out.on = preset === 'heating'
  }
  if (preset === 'passive' && (air || device.role === 'fan' || (device.role === 'heater' && forced))) out.on = false
  if (season && device.role === 'fan') out.direction = season === 'summer' ? 'down' : 'up'
  return out
}

export function applyFlowScenario(model: FlowModel, scenario: FlowScenario, basis: FlowOverrideBasis = {}): FlowModel {
  const setup = structuredClone(model.setup) as FlowSetup
  const notes = [...model.notes]
  const known = new Set(model.devices.map((d) => d.id))
  const unknown = Object.keys(scenario.devices ?? {}).filter((id) => !known.has(id))
  if (unknown.length) notes.push(`Not in this model, so without effect: ${unknown.join(', ')}`)

  if (scenario.indoorC !== undefined) {
    setup.initialTemperatureC = scenario.indoorC
    for (const o of setup.openings) if (o.kind === 'return') o.temperatureC = scenario.indoorC
    // Without an outdoor temperature the outer walls stay as warm as the room, like every surface.
    for (const s of setup.surfaces ?? []) s.outsideC = scenario.indoorC
    notes.push(`Room air, walls, floor and ceiling start at ${scenario.indoorC.toFixed(1)} °C`)
  }
  if (scenario.outdoorC !== undefined) {
    const wallU = scenario.wallU ?? ENVELOPE_PRESETS[DEFAULTS.preset].wallU
    if (setup.surfaces?.length) {
      for (const s of setup.surfaces) Object.assign(s, { outsideC: scenario.outdoorC, uWm2K: wallU })
      notes.push(`Outer walls pass ${wallU} W/m²K to ${scenario.outdoorC.toFixed(1)} °C outside${scenario.wallU === undefined ? ' (assumed: average insulation, not measured)' : ''}`)
    } else notes.push('The outdoor temperature has no effect: this model has no wall with a U-value')
  }
  if (setup.doorways) for (const door of setup.doorways) door.open = scenario.doors?.[door.id] ? scenario.doors[door.id] === 'open' : door.open
  else if (scenario.doors && Object.keys(scenario.doors).length) notes.push('Doors have no effect: only one room is modelled, with its doors shut')

  const elements = (id: string) => ({
    openings: model.setup.openings.filter((o) => deviceOf(o) === id),
    fans: model.setup.fans.filter((f) => deviceOf(f) === id),
    heat: model.setup.heat.filter((h) => deviceOf(h) === id),
  })

  // What each device is after the preset and then what is said of it.
  const said = new Map<string, Override>()
  const devices = model.devices.map((base): FlowDevice => {
    const own = elements(base.id)
    const preset = presetOf(base, scenario, own.openings.some((o) => o.kind === 'supply') || own.fans.length > 0)
    const named = scenario.devices?.[base.id] ?? {}
    const change: Override = { ...preset, ...named }
    said.set(base.id, change)
    const next: FlowDevice = { ...base, ...change, basis: { ...base.basis } }
    for (const f of FIELDS) {
      if (named[f] !== undefined) next.basis[f] = basis[base.id]?.[f] ?? 'entered'
      else if (preset[f] !== undefined && preset[f] !== base[f]) next.basis[f] = 'assumed'
    }
    return next
  })

  // The central unit feeds the supply vents: what it does, they do, unless said of a vent itself.
  const centrals = devices.filter((d) => d.role === 'central')
  const supplies = devices.filter((d) => d.role === 'supply')
  if (centrals.length && supplies.length) {
    const running = centrals.filter((c) => c.on && c.fanPct !== 0)
    const own = (d: FlowDevice) => scenario.devices?.[d.id] ?? {}
    const mode = running.find((c) => said.get(c.id)?.mode)?.mode
    for (const d of supplies) {
      if (!running.length && own(d).on === undefined) {
        d.on = false
        d.basis.on = 'derived'
      }
      if (mode && own(d).mode === undefined) d.mode = mode
    }
    if (!running.length) notes.push('The central unit is off: its supply vents are taken to blow nothing (assumed to be fed by it)')
    const flowOf = (d: FlowDevice) => elements(d.id).openings.reduce((sum, o) => sum + (o.kind === 'supply' ? o.flowM3s : 0), 0)
    const fed = supplies.filter((d) => d.on)
    const total = fed.reduce((sum, d) => sum + flowOf(d), 0)
    const sum = (key: 'capacityBtuh' | 'airflowCfm') => running.reduce((s, c) => s + (said.get(c.id)?.[key] ?? 0), 0)
    const [capacity, cfm] = [sum('capacityBtuh'), sum('airflowCfm')]
    const pct = running.length === 1 ? said.get(running[0].id)?.fanPct : undefined
    for (const d of fed) {
      const share = total > 0 ? flowOf(d) / total : 0
      if (capacity && own(d).capacityBtuh === undefined) d.capacityBtuh = capacity * share
      if (cfm && own(d).airflowCfm === undefined) d.airflowCfm = cfm * share
      if (pct !== undefined && own(d).fanPct === undefined) d.fanPct = pct
    }
    // An idle central unit (capacity 0) warms and cools nothing.
    if (running.length && running.every((c) => c.capacityBtuh === 0)) for (const d of fed) if (own(d).capacityBtuh === undefined) d.capacityBtuh = 0
    if ((capacity || cfm) && fed.length) notes.push('The central unit’s capacity and airflow are split over its supply vents by their airflow (assumed)')
  }

  const gone = new Set<string>()
  for (const d of devices) {
    const base = model.devices.find((b) => b.id === d.id)!
    const own = elements(d.id)
    const has = own.openings.length + own.fans.length + own.heat.length > 0
    if (d.on && !base.on && !has && d.role !== 'central') notes.push(`${d.name}: cannot be switched on here, the model has nothing for it`)
    if (!d.on || (d.fanPct === 0 && (own.fans.length || own.openings.length))) {
      gone.add(d.id)
      continue
    }
    const speed = (d.fanPct ?? 100) / (base.fanPct || 100)
    const cfmChanged = d.airflowCfm !== undefined && d.airflowCfm !== base.airflowCfm
    const capacityChanged = d.capacityBtuh !== base.capacityBtuh
    const wattsChanged = d.watts !== base.watts

    for (const fan of setup.fans.filter((f) => deviceOf(f) === d.id)) {
      const area = Math.PI * (fan.radiusMm / 1000) ** 2
      let at = fan.speedMs
      if (cfmChanged) at = base.airflowCfm ? at * (d.airflowCfm! / base.airflowCfm) : (d.airflowCfm! * M3S_PER_CFM) / area
      fan.speedMs = clamp(at * speed, 0, 8)
      if (d.direction) fan.direction = { ...fan.direction, z: (d.direction === 'down' ? -1 : 1) * Math.abs(fan.direction.z) }
    }

    const blowing = setup.openings.filter((o) => o.kind === 'supply' && deviceOf(o) === d.id)
    const drawn = blowing.reduce((sum, o) => sum + o.flowM3s, 0)
    for (const o of blowing) {
      const share = drawn > 0 ? o.flowM3s / drawn : 1 / blowing.length
      o.flowM3s = clamp((cfmChanged ? d.airflowCfm! * M3S_PER_CFM * share : o.flowM3s) * speed, 0, 5)
      if (d.tiltDeg !== undefined && d.tiltDeg !== base.tiltDeg) tilt(o, d, notes)
      const was = base.mode ?? (o.sensibleW !== undefined ? (o.sensibleW > 0 ? 'heating' : 'cooling') : o.temperatureC > setup.initialTemperatureC ? 'heating' : 'cooling')
      const mode = d.role === 'heater' ? 'heating' : (d.mode ?? was)
      // A change of airflow changes nothing here: a `sensibleW` already says what the unit puts out.
      if (mode === was && !capacityChanged && !(d.role === 'heater' && wattsChanged)) continue
      const sign = mode === 'heating' ? 1 : -1
      const rated = d.role === 'heater' && wattsChanged && d.watts !== undefined ? d.watts : d.capacityBtuh !== undefined ? d.capacityBtuh * W_PER_BTUH : undefined
      if (rated !== undefined) {
        const most = FLOW_RHO_CP * o.flowM3s * MAX_SUPPLY_DELTA_K[mode]
        const watts = rated * share
        o.sensibleW = sign * Math.min(watts, most) || 0
        o.returnId = returnFor(model.setup, d.id, o)
        if (watts > most) notes.push(`${d.name}: at this airflow its capacity would change the air by more than ${MAX_SUPPLY_DELTA_K[mode]} K; held to that (assumed)`)
        else if (watts > 0) notes.push(`${d.name}: ${Math.round(watts)} W of ${mode}, the rated capacity taken as sensible and constant (estimate)`)
        else notes.push(`${d.name}: moves air without heating or cooling it`)
      } else if (o.sensibleW !== undefined) o.sensibleW = sign * Math.abs(o.sensibleW)
      else {
        o.temperatureC = ASSUMED_SUPPLY_C[mode]
        notes.push(`${d.name}: ${mode} at ${ASSUMED_SUPPLY_C[mode]} °C supply air (assumed, no capacity is given)`)
      }
    }

    const boxes = setup.heat.filter((h) => deviceOf(h) === d.id)
    const watts = wattsChanged && d.watts !== undefined ? d.watts : d.role === 'heater' && capacityChanged && d.capacityBtuh !== undefined ? d.capacityBtuh * W_PER_BTUH : undefined
    // A heater that blows gives its heat to its air, not to a box as well.
    if (watts !== undefined) for (const h of boxes) h.watts = clamp(watts / boxes.length, 0, 20000)
  }

  const kept = (e: { id: string; deviceId?: string }) => !gone.has(deviceOf(e))
  setup.fans = setup.fans.filter(kept)
  setup.heat = setup.heat.filter(kept)
  const openings = setup.openings.filter(kept)
  if (openings.some((o) => o.kind === 'supply') && !openings.some((o) => o.kind === 'return')) {
    const way = setup.openings.find((o) => o.kind === 'return')
    if (way) {
      openings.push(way)
      notes.push(`${way.name}: left open, or the supplied air would have no way out`)
    }
  }
  for (const o of openings) if (o.returnId !== undefined && !openings.some((r) => r.id === o.returnId)) o.returnId = openings.find((r) => r.kind === 'return')?.id
  setup.openings = openings

  return { setup, devices, notes }
}

function returnFor(setup: FlowSetup, id: string, supply: FlowOpening): string | undefined {
  const returns = setup.openings.filter((o) => o.kind === 'return')
  if (supply.returnId && returns.some((r) => r.id === supply.returnId)) return supply.returnId
  // Its own intake; else one that belongs to no unit; else any.
  const units = new Set(setup.openings.filter((o) => o.kind === 'supply').map(deviceOf))
  return (returns.find((r) => deviceOf(r) === id) ?? returns.find((r) => !units.has(deviceOf(r))) ?? returns[0])?.id
}

function tilt(o: FlowOpening, d: FlowDevice, notes: string[]) {
  const flat = Math.hypot(o.normal.x, o.normal.y)
  if (flat < 1e-6) {
    notes.push(`${d.name}: blows straight up or down, so its tilt has no effect`)
    return
  }
  const a = (clamp(d.tiltDeg!, -80, 80) * Math.PI) / 180
  o.normal = { x: (o.normal.x / flat) * Math.cos(a), y: (o.normal.y / flat) * Math.cos(a), z: -Math.sin(a) }
}

export interface FlowPower {
  /** Electrical power of the devices that are on and whose draw is known or can be estimated, W. */
  watts: number
  /** Whether any of it is worked out from capacity and COP. */
  estimated: boolean
  counted: string[]
  /** On, with no figure: left out, not taken as zero. */
  unknown: { id: string; name: string }[]
}

/**
 * The rated electrical draw of a model's equipment, for comparing scenarios and costing an hour of
 * each. It is not a metered consumption, and no thermostat cycling is modelled.
 */
export function flowPower(model: FlowModel): FlowPower {
  const out: FlowPower = { watts: 0, estimated: false, counted: [], unknown: [] }
  for (const d of model.devices) {
    // Vents draw nothing of their own.
    if (!d.on || d.role === 'supply' || d.role === 'return') continue
    let watts = d.watts
    if (watts === undefined && d.cop && d.capacityBtuh !== undefined) {
      watts = (d.capacityBtuh * W_PER_BTUH) / d.cop
      out.estimated = true
    }
    if (watts === undefined) out.unknown.push({ id: d.id, name: d.name })
    else {
      out.watts += watts
      out.counted.push(d.id)
    }
  }
  return out
}
