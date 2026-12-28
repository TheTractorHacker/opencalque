import type { HaRecord } from '@opencalque/homeos/ha'
import { describe, expect, it } from 'vitest'
import { mergeHaRecords, syncInfo } from './haDataset'

const record = (entity_id: string, timestamp: string, value: string, unit: string | null): HaRecord => ({ entity_id, timestamp, value, unit, data_kind: 'state', source: 'home-assistant' })
const info = { server: 'http://ha.local:8123', syncedAt: '2026-03-02T00:00:00Z', from: '2026-03-01T00:00:00Z', to: '2026-03-02T00:00:00Z', entities: ['sensor.t', 'sensor.none'] }
const doc = { nodes: { a: { id: 'a', type: 'parametric', name: 'Probe', props: { haEntity: 'sensor.t' } } } }

describe('a Home Assistant sync into a dataset', () => {
  it('keeps gaps as gaps, says which entity sent nothing and adds no reading twice', () => {
    const records = [record('sensor.t', '2026-03-01T01:00:00Z', '20.5', '°C'), record('sensor.t', '2026-03-01T02:00:00Z', 'unavailable', null)]
    const first = mergeHaRecords(null, records, info, doc)
    expect(first.added).toBe(2)
    expect(first.empty).toEqual(['sensor.none'])
    expect(first.dataset.samples[1]).toMatchObject({ value: null, gap: 'unavailable', dataKind: 'unknown', source: 'home-assistant' })
    expect(first.dataset.mappings['sensor.t']).toEqual({ nodeId: 'a' })
    expect(syncInfo(first.dataset)).toEqual(info)
    expect(mergeHaRecords(first.dataset, records, info, doc).added).toBe(0)
  })

  it('counts readings it cannot read, without making them zero', () => {
    const out = mergeHaRecords(null, [record('sensor.t', '2026-03-01T01:00:00Z', 'warm, "very"', '°C')], info, doc)
    expect(out).toMatchObject({ added: 0, left: 1 })
  })
})
