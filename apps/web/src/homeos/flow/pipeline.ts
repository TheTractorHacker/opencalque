import { runtime } from '@opencalque/homeos/analytics'
import { childrenOf, leavesOf, levelsOn, pagesOf, type Document, type Registry } from '@opencalque/core'
import { readFlowModel } from '@opencalque/homeos/airflow'
import { scenarioFromDataset, scenarioFromStates, type FlowLive, type FlowLiveContext } from '@opencalque/homeos/flow-live'
import { applyFlowScenario, buildingOf, type FlowOverrideBasis } from '@opencalque/homeos/flow-scenario'
import type { Basis, FlowDevice, FlowModel, FlowScenario, FlowSetup } from '@opencalque/homeos/flow-types'
import type { Scenario } from '@opencalque/homeos/scenario'
import { planNodeRefs, type Dataset, type Sample } from '@opencalque/homeos/telemetry'
import type { FlowState } from './state'
import type { LayerId } from './layers/types'
import { inPolygon } from './setup'

/* From the drawing to what is solved: the spaces offered, what is read of one, and the scenario laid over it. Pure. */

export interface Space {
  id: string
  name: string
  planId: string
  /** A point in the room; null for a whole storey. */
  point: { x: number; y: number } | null
  /** The plan's name, where the drawing has more than one with rooms. */
  plan: string
}

/** Every plan with rooms as a whole, then every room of the drawing. */
export function spacesOf(doc: Document): Space[] {
  const plans = pagesOf(doc)
    .flatMap((page) => [page, ...levelsOn(doc, page.id)])
    .flatMap((plan) => {
      const rooms = childrenOf(doc, plan.id).flatMap((room) => (room.type === 'room' ? [{ id: room.id, name: room.name ?? room.id, planId: plan.id, point: { x: room.x, y: room.y }, plan: '' }] : []))
      return rooms.length ? [{ plan: plan.name ?? '', planId: plan.id, rooms }] : []
    })
  const homes = plans.map((p): Space => ({ id: `home:${p.planId}`, name: '', planId: p.planId, point: null, plan: plans.length > 1 ? p.plan : '' }))
  return [...homes, ...plans.flatMap((p) => p.rooms)]
}

export function readSpace(doc: Document, space: Space, registry: Registry) {
  return readFlowModel(doc, space.planId, space.point ?? 'home', registry)
}

/** The dataset's mappings and the drawing's own names, for tying entities to what is drawn. */
export function liveContext(doc: Document, setup: FlowSetup, planId: string | null, dataset: Dataset | undefined, outdoorEntity: string): FlowLiveContext {
  return { mappings: dataset?.mappings, nodes: planNodeRefs(doc), doorways: setup.doorways?.map((d) => d.id), air: airOf(doc, setup, planId), home: !!setup.rooms, ...(outdoorEntity ? { outdoorEntity } : {}) }
}

/** The ids and names of the rooms solved, and the ids of the climate sensors drawn in them. */
function airOf(doc: Document, setup: FlowSetup, planId: string | null): Set<string> {
  if (!planId || !doc.nodes[planId]) return new Set()
  const spaces = setup.rooms ?? [setup]
  const inside = (p: { x: number; y: number }) => spaces.some((s) => inPolygon(p, s.outline) && !s.holes.some((hole) => inPolygon(p, hole)))
  const rooms = childrenOf(doc, planId).flatMap((n) => (n.type === 'room' && (setup.rooms ? setup.rooms.some((r) => r.id === n.id) : inside(n)) ? [n.id, ...(n.name ? [n.name] : [])] : []))
  const sensors = leavesOf(doc, planId).flatMap((n) => (n.type === 'parametric' && n.kind === 'tech.climate' && inside(n) ? [n.id] : []))
  return new Set([...rooms, ...(setup.rooms ?? []).map((r) => r.id), ...sensors])
}

export interface Inputs extends Pick<FlowState, 'setup' | 'planId' | 'devices' | 'notes' | 'choice' | 'own' | 'entities' | 'at' | 'outdoorEntity'> {
  doc: Document
  dataset: Dataset | undefined
  /** The HomeOS HVAC scenario open, for insulation, air leakage and the outdoor temperature. */
  hvac: Scenario | undefined
}

export interface Applied {
  model: FlowModel
  /** The scenario as it was laid over the model. */
  flow: FlowScenario
  live: FlowLive | null
}

export function liveOf({ doc, setup, devices, planId, choice, entities, dataset, outdoorEntity, at }: Inputs): FlowLive | null {
  if (!setup) return null
  const context = liveContext(doc, setup, planId, dataset, outdoorEntity)
  if (choice === 'live') return entities ? scenarioFromStates(devices, entities, context) : null
  if (choice === 'history') return dataset?.samples.length ? scenarioFromDataset(devices, dataset, context, at ?? undefined) : null
  return null
}

const M3S_PER_CFM = 0.00047194745

/**
 * The supplies and fans that stand for no thing of the drawing (the sample room's, those added in
 * the room setup), as equipment a scenario can switch and change.
 */
function handMade(setup: FlowSetup, devices: readonly FlowDevice[]): FlowDevice[] {
  const known = new Set(devices.map((d) => d.id))
  const free = (e: { id: string; deviceId?: string }) => !e.deviceId && !known.has(e.id)
  return [
    ...setup.openings
      .filter((o) => o.kind === 'supply' && free(o))
      .map((o): FlowDevice => ({ id: o.id, name: o.name, kind: 'hand.supply', role: 'supply', on: true, mode: o.temperatureC > setup.initialTemperatureC ? 'heating' : 'cooling', airflowCfm: o.flowM3s / M3S_PER_CFM, basis: { on: 'assumed', mode: 'assumed', airflowCfm: 'assumed' } })),
    // A fan that blows level has no up or down to turn: it says no direction.
    ...setup.fans.filter(free).map((f): FlowDevice => ({ id: f.id, name: f.name, role: 'fan', on: true, basis: { on: 'assumed' }, ...(Math.abs(f.direction.z) > 0.5 ? { kind: 'hand.fan', direction: f.direction.z < 0 ? ('down' as const) : ('up' as const) } : { kind: 'hand.fan.level' }) })),
  ]
}

/** The setup to solve and draw: the one read, under the choice made and what was changed by hand. */
export function applyInputs(inputs: Inputs): Applied | null {
  const { setup, devices, notes, choice, own, hvac } = inputs
  if (!setup) return null
  const live = liveOf(inputs)
  const read = live?.scenario
  const merged: NonNullable<FlowScenario['devices']> = { ...read?.devices }
  const basis: FlowOverrideBasis = Object.fromEntries(Object.entries(live?.basis ?? {}).map(([id, b]) => [id, { ...b }]))
  for (const [id, change] of Object.entries(own.devices ?? {})) {
    merged[id] = { ...merged[id], ...change }
    for (const key of Object.keys(change)) delete basis[id]?.[key as keyof FlowOverrideBasis[string]]
  }
  // The building, and the outdoor temperature where none is said here, are the HVAC scenario's.
  const outdoorC = own.outdoorC ?? read?.outdoorC ?? hvac?.outdoor?.tempC
  const building = { ...buildingOf(hvac), ...(hvac?.flow?.wallU !== undefined ? { wallU: hvac.flow.wallU } : {}) }
  const flow: FlowScenario = {
    preset: choice === 'history' ? 'live' : choice,
    ...(own.season ? { season: own.season } : {}),
    devices: merged,
    doors: { ...read?.doors, ...own.doors },
    ...((own.indoorC ?? read?.indoorC) !== undefined ? { indoorC: own.indoorC ?? read?.indoorC } : {}),
    ...(outdoorC !== undefined ? { outdoorC } : {}),
    ...building,
    ...(read?.at !== undefined ? { at: read.at } : {}),
  }
  const model = applyFlowScenario({ setup, devices: [...devices, ...handMade(setup, devices)], notes }, flow, basis)
  // Without an outdoor temperature every surface holds what the room's own setting says of them all.
  if (flow.outdoorC === undefined) delete model.setup.surfaces
  return { model, flow, live }
}

export const signatureOf = (setup: FlowSetup, fine: boolean) => JSON.stringify([setup, fine])

/** The layers each mode shows. */
export const MODES = {
  particles: ['particles', 'heatmap'],
  streamlines: ['streamlines'],
  heatmap: ['heatmap'],
  vectors: ['vectors'],
  stagnation: ['stagnation'],
  section: ['section'],
} satisfies Record<string, LayerId[]>
export type Mode = keyof typeof MODES | 'combined'

export const layersOfMode = (mode: keyof typeof MODES): Record<LayerId, boolean> => {
  const on: LayerId[] = MODES[mode]
  return { particles: on.includes('particles'), streamlines: on.includes('streamlines'), heatmap: on.includes('heatmap'), vectors: on.includes('vectors'), stagnation: on.includes('stagnation'), section: on.includes('section') }
}

export function modeOf(layers: Record<LayerId, boolean>): Mode {
  const found = (Object.keys(MODES) as (keyof typeof MODES)[]).find((mode) => Object.entries(layersOfMode(mode)).every(([id, on]) => layers[id as LayerId] === on))
  return found ?? 'combined'
}

/** The four kinds of figure the window tells apart, and a person's own. */
export const basisKind = (basis: Basis) => (basis === 'drawing' || basis === 'configured' ? 'configured' : basis === 'assumed' || basis === 'derived' ? 'estimated' : basis)

/** The elements of a setup by the thing they stand for, for hiding them. */
export function thingsOf(setup: FlowSetup): { id: string; name: string }[] {
  const found = new Map<string, string>()
  for (const item of [...setup.openings, ...setup.fans, ...setup.heat, ...(setup.bodies ?? [])]) {
    const id = ('deviceId' in item && item.deviceId) || item.id.replace(/:return$/, '')
    if (!found.has(id)) found.set(id, item.name)
  }
  return [...found].map(([id, name]) => ({ id, name }))
}

/** Above this a meter is taken to be running, W. */
const ON_WATTS = 5

/**
 * How long a thing ran. A thermostat's state is a word for its mode: any but off counts as on. A
 * meter is on above a few watts. Anything else (a temperature, a humidity) says nothing of running,
 * and has no runtime.
 */
export function runtimeOf(series: readonly Sample[], entityId: string) {
  if (entityId.startsWith('climate.'))
    return runtime(series.map((s) => (s.gap ? s : { ...s, quantity: 'binary' as const, value: (s.state ?? s.originalValue).toLowerCase() === 'off' ? 0 : 1 })))
  const read = series.filter((s) => !s.gap)
  if (read.length && read.every((s) => s.quantity === 'binary')) return runtime(series)
  if (read.length && read.every((s) => s.quantity === 'power')) return runtime(series, { threshold: ON_WATTS })
  return { onMs: 0, knownMs: 0, starts: 0 }
}
