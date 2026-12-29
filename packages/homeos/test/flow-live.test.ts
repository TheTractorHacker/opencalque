import { describe, expect, it } from 'vitest'
import { scenarioFromDataset, scenarioFromStates, type FlowEntity } from '../src/flow-live'
import type { FlowDevice } from '../src/flow-types'
import { createDataset, mergeSamples, previewImport, setMapping } from '../src/telemetry'

const device = (id: string, role: FlowDevice['role'], haEntity?: string): FlowDevice => ({ id, name: id, kind: role, role, on: true, haEntity, basis: {} })
const devices = [device('ac', 'ac', 'climate.office'), device('fan', 'fan', 'fan.ceiling'), device('server', 'heat'), device('heater', 'heater', 'switch.heater')]
const entity = (id: string, state: string, unit: string | null = null, attributes?: FlowEntity['attributes']): FlowEntity => ({ id, state, unit, attributes, lastUpdated: '2026-03-01T12:00:00Z' })

describe('a scenario from Home Assistant states', () => {
  const live = scenarioFromStates(
    devices,
    [
      entity('climate.office', 'cool', null, { current_temperature: 77, temperature: 72, temperature_unit: '°F', hvac_action: 'cooling' }),
      entity('fan.ceiling', 'on', null, { percentage: 40, direction: 'reverse' }),
      entity('sensor.server_power', '250', 'W'),
      entity('switch.heater', 'off'),
      entity('binary_sensor.door', 'on'),
      entity('binary_sensor.window', 'on'),
      entity('sensor.desk', '23', '°C'),
      entity('weather.home', 'sunny', null, { temperature: 41, temperature_unit: '°F' }),
      entity('sensor.elsewhere', '5', '°C'),
      entity('sensor.damp', 'unavailable', '%'),
    ],
    {
      mappings: { 'sensor.server_power': { nodeId: 'server' }, 'binary_sensor.door': { nodeId: 'door' }, 'binary_sensor.window': { nodeId: 'window' }, 'sensor.desk': { room: 'Office' }, 'sensor.damp': { room: 'Office' } },
      doorways: ['door'],
      outdoorEntity: 'weather.home',
    },
  )

  it('sets equipment, doors and temperatures, saying where each came from', () => {
    expect(live.scenario.devices).toEqual({ ac: { on: true, mode: 'cooling' }, fan: { on: true, fanPct: 40, direction: 'up' }, server: { watts: 250, on: true }, heater: { on: false } })
    expect(live.basis.server).toEqual({ watts: 'measured', on: 'derived' })
    expect(live.scenario.doors).toEqual({ door: 'open' })
    expect(live.scenario.indoorC).toBeCloseTo((25 + 23) / 2, 6)
    expect(live.scenario.outdoorC).toBeCloseTo(5, 6)
    expect(live.scenario.at).toBe(Date.parse('2026-03-01T12:00:00Z'))
  })

  it('says what it cannot use, and ignores what is tied to nothing', () => {
    expect(live.unused.map((u) => u.entityId)).toEqual(['binary_sensor.window', 'sensor.damp'])
    expect(live.readings.some((r) => r.entityId === 'sensor.elsewhere')).toBe(false)
  })

  it('takes the room’s air only from a room, a climate sensor or a thermostat', () => {
    const entities = [entity('sensor.cpu', '60', '°C'), entity('sensor.room', '18', '°C'), entity('sensor.next_door', '30', '°C')]
    const context = { nodes: [{ id: 'server', haEntity: 'sensor.cpu' }, { id: 'probe', haEntity: 'sensor.room' }], mappings: { 'sensor.next_door': { room: 'Hall' } } }
    const out = scenarioFromStates(devices, entities, { ...context, air: new Set(['probe', 'Office']) })
    expect(out.scenario.indoorC).toBe(18)
    expect(out.readings.filter((r) => r.air).map((r) => r.entityId)).toEqual(['sensor.room'])
    expect(out.unused.map((u) => u.entityId)).toEqual(['sensor.cpu', 'sensor.next_door'])
  })

  it('takes no temperature without a unit, and no idle unit as blowing', () => {
    const out = scenarioFromStates(devices, [entity('climate.office', 'cool', null, { current_temperature: 77, hvac_action: 'idle' })])
    expect(out.scenario.indoorC).toBeUndefined()
    expect(out.scenario.devices).toEqual({ ac: { on: false } })
    expect(out.unused).toHaveLength(2)
  })
})

describe('a scenario from a history', () => {
  const rows = ['entity_id,timestamp,value,unit', 'climate.office,2026-03-01T00:00:00Z,heat,', 'sensor.desk,2026-03-01T00:00:00Z,20,°C', 'sensor.desk,2026-03-01T06:00:00Z,22,°C', 'fan.ceiling,2026-03-01T05:00:00Z,on,']
  const dataset = setMapping(mergeSamples(createDataset(), previewImport(rows.join('\n')).samples).dataset, 'sensor.desk', { room: 'Office' })

  it('stands at the instant asked for, and drops what had gone stale', () => {
    const early = scenarioFromDataset(devices, dataset, {}, Date.parse('2026-03-01T00:30:00Z'))
    expect(early.scenario).toMatchObject({ indoorC: 20, devices: { ac: { on: true, mode: 'heating' } } })
    expect(early.scenario.devices!.fan).toBeUndefined()
    const later = scenarioFromDataset(devices, dataset, {}, Date.parse('2026-03-01T03:00:00Z'))
    expect(later.scenario.indoorC).toBeUndefined()
    expect(later.unused.map((u) => u.entityId)).toContain('sensor.desk')
    const last = scenarioFromDataset(devices, dataset)
    expect(last.scenario).toMatchObject({ at: Date.parse('2026-03-01T06:00:00Z'), indoorC: 22, devices: { fan: { on: true } } })
  })
})
