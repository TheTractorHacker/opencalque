import { describe, expect, it } from 'vitest'
import { validateFlowSetup } from '../src/airflow'
import { applyFlowScenario, flowPower, flowScenarioOf, FLOW_RHO_CP } from '../src/flow-scenario'
import type { FlowDevice, FlowModel, FlowOpening } from '../src/flow-types'
import { createScenario, parseScenario, ScenarioError, updateScenario } from '../src/scenario'

const opening = (id: string, deviceId: string, kind: 'supply' | 'return', over: Partial<FlowOpening> = {}): FlowOpening => ({
  id, name: id, deviceId, kind, centreMm: { x: 0, y: 1000, z: 2000 }, widthMm: 600, heightMm: 300, normal: { x: 1, y: 0, z: 0 }, flowM3s: kind === 'supply' ? 0.15 : 0, temperatureC: kind === 'supply' ? 13 : 24, ...over,
})
const device = (id: string, role: FlowDevice['role'], over: Partial<FlowDevice> = {}): FlowDevice => ({ id, name: id, kind: role, role, on: true, basis: {}, ...over })

function model(): FlowModel {
  return {
    setup: {
      outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }],
      holes: [],
      heightMm: 2500,
      cellMm: 250,
      openings: [opening('ac', 'ac', 'supply'), opening('ac:return', 'ac', 'return'), opening('vent', 'vent', 'supply', { centreMm: { x: 4000, y: 1000, z: 2000 }, normal: { x: -1, y: 0, z: 0 } })],
      fans: [{ id: 'fan', name: 'fan', deviceId: 'fan', centreMm: { x: 2000, y: 1500, z: 2300 }, radiusMm: 600, direction: { x: 0, y: 0, z: -1 }, speedMs: 1.5 }],
      heat: [{ id: 'server', name: 'server', deviceId: 'server', centreMm: { x: 3000, y: 2000, z: 500 }, sizeMm: { x: 400, y: 400, z: 800 }, watts: 300 }],
      doorways: [{ id: 'door', name: 'door', a: { x: 0, y: 0 }, b: { x: 900, y: 0 }, sillMm: 0, heightMm: 2000, wallMm: 100, open: false }],
      surfaces: [{ a: { x: 0, y: 0 }, b: { x: 4000, y: 0 }, uWm2K: 0.5, outsideC: 10 }],
      initialTemperatureC: 24,
    },
    devices: [device('ac', 'ac', { mode: 'cooling', capacityBtuh: 6000, cop: 3 }), device('vent', 'supply'), device('fan', 'fan', { watts: 50, direction: 'down' }), device('server', 'heat', { watts: 300 })],
    notes: [],
  }
}

describe('applying a flow scenario', () => {
  it('changes nothing for a live scenario that says nothing, and never the model given', () => {
    const base = model()
    const copy = structuredClone(base)
    expect(applyFlowScenario(base, { preset: 'live' }).setup).toEqual(base.setup)
    applyFlowScenario(base, { preset: 'passive', indoorC: 18, doors: { door: 'open' } })
    expect(base).toEqual(copy)
  })

  it('heats: the unit warms with its capacity, a vent without one blows at an assumed temperature', () => {
    const out = applyFlowScenario(model(), { preset: 'heating' })
    const ac = out.setup.openings.find((o) => o.id === 'ac')!
    expect(ac.sensibleW).toBeCloseTo(6000 / 3.412142, 3)
    expect(ac.returnId).toBe('ac:return')
    expect(out.setup.openings.find((o) => o.id === 'vent')!.temperatureC).toBe(35)
    expect(out.devices[0]).toMatchObject({ mode: 'heating', basis: { mode: 'assumed' } })
    expect(out.notes.join()).toContain('assumed')
    expect(validateFlowSetup(out.setup)).toEqual([])
  })

  it('holds a rated capacity to a possible temperature step at a low airflow', () => {
    const out = applyFlowScenario(model(), { preset: 'custom', devices: { ac: { capacityBtuh: 60000, airflowCfm: 100 } } })
    const ac = out.setup.openings.find((o) => o.id === 'ac')!
    expect(ac.sensibleW).toBeCloseTo(-FLOW_RHO_CP * ac.flowM3s * 20, 6)
    expect(ac.flowM3s).toBeCloseTo(100 * 0.00047194745, 9)
  })

  it('switches off what is forced for passive, leaving server heat', () => {
    const out = applyFlowScenario(model(), { preset: 'passive' })
    expect(out.setup.fans).toEqual([])
    expect(out.setup.openings.filter((o) => o.kind === 'supply')).toEqual([])
    expect(out.setup.heat).toHaveLength(1)
  })

  it('turns one thing off and keeps a way out for the air still supplied', () => {
    const out = applyFlowScenario(model(), { preset: 'custom', devices: { ac: { on: false } } })
    expect(out.setup.openings.map((o) => o.id)).toEqual(['vent', 'ac:return'])
    expect(validateFlowSetup(out.setup)).toEqual([])
    expect(out.devices[0]).toMatchObject({ on: false, basis: { on: 'entered' } })
  })

  it('reverses a fan for winter, scales its speed, and sets doors and temperatures', () => {
    const out = applyFlowScenario(model(), { preset: 'custom', season: 'winter', devices: { fan: { fanPct: 50 }, server: { watts: 800 }, ghost: { on: false } }, doors: { door: 'open' }, indoorC: 20, outdoorC: -5 })
    expect(out.setup.fans[0]).toMatchObject({ direction: { z: 1 }, speedMs: 0.75 })
    expect(out.setup.heat[0].watts).toBe(800)
    expect(out.setup.doorways![0].open).toBe(true)
    expect(out.setup.initialTemperatureC).toBe(20)
    expect(out.setup.surfaces![0].outsideC).toBe(-5)
    expect(out.notes.join()).toContain('ghost')
  })

  it('lets an off central unit silence its vents', () => {
    const base = model()
    base.devices.push(device('central', 'central'))
    const out = applyFlowScenario(base, { preset: 'custom', devices: { central: { on: false } } })
    expect(out.setup.openings.some((o) => o.id === 'vent')).toBe(false)
  })

  it('adds up only the power that is known', () => {
    const power = flowPower(applyFlowScenario(model(), { preset: 'live' }))
    expect(power.watts).toBeCloseTo(6000 / 3.412142 / 3 + 50 + 300, 3)
    expect(power.estimated).toBe(true)
    expect(power.unknown).toEqual([])
    const without = model()
    delete without.devices[0].cop
    expect(flowPower(without).unknown).toEqual([{ id: 'ac', name: 'ac' }])
  })
})

describe('the flow part of an HVAC scenario', () => {
  it('is kept, checked, and merged over what the scenario says', () => {
    const s = createScenario('What if', { outdoor: { tempC: 3 }, openings: { door: 'open' }, equipment: { ac: { watts: 900, mode: 'both' } }, flow: { preset: 'heating', devices: { ac: { on: false } } } })
    expect(parseScenario(JSON.stringify(s)).flow!.preset).toBe('heating')
    expect(flowScenarioOf(s)).toEqual({ preset: 'heating', devices: { ac: { watts: 900, on: false } }, doors: { door: 'open' }, outdoorC: 3 })
    expect(updateScenario(s, { flow: null }).flow).toBeUndefined()
    expect(() => updateScenario(s, { flow: { devices: { ac: { fanPct: 200 } } } })).toThrow(ScenarioError)
    expect(() => createScenario('x', { flow: {} as never })).toThrow('flow.preset')
  })
})

describe('the building in a flow', () => {
  it('takes air leakage, a raised floor and an exposed ceiling from the HVAC scenario, only with an outdoor temperature', () => {
    const said = createScenario('s', { outdoor: { tempC: 35 }, infiltrationAch: 0.7, envelope: { preset: 'below', floorExposed: true } })
    const flow = flowScenarioOf(said)
    expect(flow).toMatchObject({ outdoorC: 35, leakAch: 0.7, wallU: 0.8, floorU: 0.8, roofU: 0.55 })
    const out = applyFlowScenario({ ...model(), setup: { ...model().setup, underSky: true } }, flow)
    expect(out.setup.leak).toEqual({ ach: 0.7, outsideC: 35 })
    expect(out.setup.floorBeyond).toEqual({ uWm2K: 0.8, outsideC: 35 })
    expect(out.setup.ceilingBeyond).toEqual({ uWm2K: 0.55, outsideC: 35 })
    expect(validateFlowSetup(out.setup)).toEqual([])
    const without = applyFlowScenario(model(), { ...flow, outdoorC: undefined })
    expect(without.setup.leak).toBeUndefined()
    expect(without.notes.join()).toContain('need an outdoor temperature')
  })
})
