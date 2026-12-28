import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { compareDoorStates, costOf, dailyEnergy, dailySummary, degreeHours, energyOf, energyReport, runtime, serverHeat, summarize, toSegments } from '../src/analytics'
import { createDataset, deleteSamples, exportCsv, exportJson, mergeSamples, parseCsv, parseDataset, planNodeRefs, previewImport, seriesOf, setMapping, suggestMappings, type ImportOptions } from '../src/telemetry'

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')
const HOUR = 36e5
const at = (h: number) => Date.UTC(2026, 0, 10, h)
const load = (text: string, options: ImportOptions = {}) => mergeSamples(createDataset(), previewImport(text, options).samples).dataset
const rows = (entity: string, unit: string, list: [string, string | number][]) => ['entity_id,timestamp,value,unit,data_kind,source', ...list.map(([t, v]) => `${entity},${t},${v},${unit},measured,test`)].join('\n')
const z = (h: number) => new Date(at(h)).toISOString()
const hourly = (values: (string | number)[]) => values.map((v, h) => [z(h), v] as [string, string | number])

const sample = () => mergeSamples(load(fixture('sample-history.csv')), previewImport(fixture('sample-history-ha.csv')).samples).dataset
const get = (id: string) => seriesOf(sample(), id)
const temp = 'sensor.sample_room_temperature'
const power = 'sensor.sample_heater_power'
const energy = 'sensor.sample_heater_energy'
const door = 'binary_sensor.sample_door'

describe('import', () => {
  it('reads Home Assistant history with unavailable as a gap', () => {
    const p = previewImport(fixture('sample-history-ha.csv'))
    expect(p).toMatchObject({ format: 'ha-history-csv', totalRows: 4, validRows: 4, invalidRows: 0, gapRows: 1, coverage: { from: at(0), to: at(5) } })
    expect(p.samples.map((s) => s.value)).toEqual([0, 1, null, 0])
  })

  it('keeps originals, converts units, never zeroes a gap', () => {
    const t = get(temp)
    expect(t[0]).toMatchObject({ value: 20, unit: '°C', originalValue: '68', originalUnit: '°F' })
    expect(t[4]).toMatchObject({ value: null, gap: 'unavailable' })
    expect(get(energy)[0].value).toBe(10000)
    expect(load(rows('sensor.a', 'kW', [[z(0), 1.5]])).samples[0].value).toBe(1500)
  })

  it('explains invalid rows', () => {
    const p = previewImport(rows('sensor.a', 'W', [[z(0), 1], ['2026-02-30T00:00:00Z', 1], ['10/01/2026', 1], [z(1), '1,5x'], ['2026-01-10 03:00', 1]]))
    expect(p).toMatchObject({ totalRows: 5, validRows: 1, invalidRows: 4 })
    expect(Object.keys(p.reasons)).toHaveLength(4)
    expect(p.invalid[0].row).toBe(3)
  })

  it('refuses skipped and repeated local times unless told', () => {
    const csv = rows('sensor.a', 'W', [['2026-03-29 01:30', 1], ['2026-10-25 01:30', 1]])
    const p = previewImport(csv, { timezone: 'Europe/London' })
    expect(p.validRows).toBe(0)
    const q = previewImport(csv, { timezone: 'Europe/London', ambiguous: 'later' })
    expect(q.samples[0].t).toBe(Date.UTC(2026, 9, 25, 1, 30))
  })

  it('merges out of order without duplicates and reports conflicts', () => {
    const a = load(rows('sensor.a', 'W', [[z(2), 3], [z(0), 1], [z(0), 1]]))
    expect(a.samples.map((s) => s.t)).toEqual([at(0), at(2)])
    const m = mergeSamples(a, previewImport(rows('sensor.a', 'W', [[z(0), 1], [z(1), 2], [z(2), 9]])).samples)
    expect(m).toMatchObject({ added: 1, duplicates: 1 })
    expect(m.conflicts).toHaveLength(1)
    expect(m.dataset.samples[2].value).toBe(3)
  })

  it('round trips CSV and JSON and deletes', () => {
    const d = { ...setMapping(sample(), temp, { room: 'Sample room' }), future: 1 }
    const csv = previewImport(exportCsv(d))
    expect(csv.invalidRows).toBe(0)
    expect(mergeSamples(d, csv.samples)).toMatchObject({ added: 0, conflicts: [] })
    expect(load(exportCsv(d)).samples.map((s) => [s.value, s.originalValue, s.originalUnit])).toEqual(d.samples.map((s) => [s.value, s.originalValue, s.originalUnit]))
    expect(parseDataset(exportJson(d))).toEqual(d)
    expect(deleteSamples(d, { entityId: temp }).removed).toBe(7)
    expect(() => deleteSamples(d, {})).toThrow()
  })

  it('reads Home Assistant API JSON and suggests mappings', () => {
    const p = previewImport(JSON.stringify([[{ entity_id: 'sensor.sample_hall_temperature', state: '20', last_changed: z(0), attributes: { unit_of_measurement: '°C' } }, { state: 'unknown', last_changed: z(1) }]]))
    expect(p).toMatchObject({ validRows: 2, gapRows: 1 })
    const nodes = planNodeRefs({ nodes: { r: { id: 'r', type: 'room', name: 'Hall' } } })
    expect(suggestMappings(['sensor.sample_hall_temperature'], nodes)).toMatchObject([{ nodeId: 'r', confidence: 'name' }])
  })
})

describe('analytics', () => {
  it('weights by time and counts what is missing', () => {
    const s = summarize(get(temp))
    expect(s.windowMs).toBe(6 * HOUR)
    expect(s.validMs).toBe(5 * HOUR)
    expect(s.mean).toBeCloseTo((20 + 20 + 19 + 18 + 20) / 5)
    expect(s.min).toBeCloseTo(18)
    expect(s.missingPercent).toBeCloseTo(100 / 6)
    expect(toSegments(load(rows('sensor.a', 'W', [[z(0), 1], [z(9), 1]])).samples)).toEqual([{ start: at(0), end: at(1), value: 1 }])
  })

  it('integrates only valid power and takes meter deltas', () => {
    expect(energyOf(get(power)).totalWh).toBe(100 + 100 + 300 + 300 + 100)
    const meter = energyOf(get(energy))
    expect(meter.totalWh).toBeCloseTo(1000)
    // The two hours across the unavailable reading are metered but belong to no hour.
    expect(meter.unallocated).toHaveLength(1)
  })

  it('counts power and meter of one source once', () => {
    const r = energyReport(sample(), { timezone: 'UTC' })
    expect(r.sources).toHaveLength(1)
    expect(r.sources[0].excluded).toEqual([power])
    expect(r.totalWh).toBeCloseTo(1000)
  })

  it('handles reset, rollover and small decreases without inventing use', () => {
    const meter = (values: number[]) => load(rows('sensor.e', 'Wh', hourly(values))).samples
    const reset = energyOf(meter([500, 600, 5, 25]))
    expect(reset.totalWh).toBe(120)
    expect(reset.issues[0].kind).toBe('reset')
    expect(energyOf(meter([500, 600, 5, 25]), { resetPolicy: 'from-zero' }).totalWh).toBe(125)
    expect(energyOf(meter([990, 10]), { rolloverAtWh: 1000 }).totalWh).toBe(20)
    expect(energyOf(meter([100, 99, 101])).totalWh).toBe(1)
    expect(energyOf(meter([100])).totalWh).toBeNull()
  })

  it('buckets by local day across DST', () => {
    const start = Date.UTC(2026, 2, 28, 0)
    const list = Array.from({ length: 72 }, (_, h) => [new Date(start + h * HOUR).toISOString(), 1000] as [string, number])
    const s = load(rows('sensor.p', 'W', list)).samples
    const days = dailyEnergy(energyOf(s).pieces, 'Europe/London')
    expect(days.map((d) => [d.day, d.wh])).toEqual([['2026-03-28', 24000], ['2026-03-29', 23000], ['2026-03-30', 24000]])
    expect(days[1].dayMs).toBe(23 * HOUR)
    expect(dailySummary(s, 'Europe/London')[1].missingPercent).toBe(0)
    const autumn = load(rows('sensor.p', 'W', [['2026-10-25T00:00:00+01:00', 1], ['2026-10-26T00:00:00Z', 1]])).samples
    expect(dailySummary(autumn, 'Europe/London', { maxHoldMs: 30 * HOUR })[0].dayMs).toBe(25 * HOUR)
  })

  it('takes a sum over an interval as that interval\'s energy', () => {
    const csv = `entity_id,timestamp,value,unit,interval_start,interval_end,aggregation\nsensor.e,${z(1)},2,kWh,${z(0)},${z(1)},sum`
    expect(energyOf(load(csv).samples)).toMatchObject({ method: 'interval-energy', totalWh: 2000, dataKinds: ['unknown'] })
  })

  it('prices flat and time of use', () => {
    const e = energyOf(get(power))
    expect(costOf(e, { currency: 'XTS', ratePerKwh: 0.5 }, 'UTC').total).toBeCloseTo(0.45)
    const tou = costOf(e, { currency: 'XTS', ratePerKwh: 0.5, periods: [{ from: '02:00', to: '04:00', ratePerKwh: 1 }], dailyStandingCharge: 0.1 }, 'UTC')
    expect(tou.total).toBeCloseTo(0.6 + 0.15 + 0.1)
    expect(() => costOf(e, { currency: 'XTS', ratePerKwh: NaN }, 'UTC')).toThrow()
  })

  it('degree hours, runtime, door comparison', () => {
    expect(degreeHours(get(temp), { heatingBaseC: 20, coolingBaseC: 19 })).toMatchObject({ coveredHours: 5 })
    expect(degreeHours(get(temp), { heatingBaseC: 20, coolingBaseC: 24 }).heating).toBeCloseTo(3)
    expect(runtime(get(door), { to: at(6) })).toEqual({ onMs: 2 * HOUR, knownMs: 5 * HOUR, starts: 1 })
    const c = compareDoorStates({ door: get(door), response: get(power), outdoor: get('sensor.sample_outdoor_temperature') })
    expect(c.bands).toMatchObject([{ fromC: 0, toC: 5, openHours: 2, closedHours: 2, openMean: 300, closedMean: 100 }])
    expect(c.difference).toBe(200)
    expect(c.note).toMatch(/not proof/)
  })

  it('counts server heat once behind a UPS', () => {
    const d = load([rows('sensor.ups', 'W', hourly([200, 200])), ...rows('sensor.server', 'W', hourly([150, 150])).split('\n').slice(1)].join('\n'))
    expect(() => serverHeat(d, [{ entityId: 'sensor.ups' }, { entityId: 'sensor.server' }])).toThrow()
    const h = serverHeat(d, [{ entityId: 'sensor.ups', fedBy: null }, { entityId: 'sensor.server', fedBy: 'sensor.ups' }])
    expect(h.meanBtuPerHour).toBeCloseTo(200 * 3.412142)
    expect(h.excluded).toEqual(['sensor.server'])
  })
})

describe('review regressions', () => {
  it('does not read mWh as MWh, and rejects a declared unit of another size', () => {
    expect(load(rows('sensor.a', 'mWh', [[z(0), 500]])).samples[0]).toMatchObject({ value: 0.5, unit: 'Wh' })
    expect(load(rows('sensor.a', 'MWh', [[z(0), 1]])).samples[0].value).toBe(1e6)
    expect(previewImport(rows('sensor.a', 'W', [[z(0), 1]]), { units: { 'sensor.a': 'kW' } }).invalidRows).toBe(1)
  })

  it('treats words that name object members as ordinary text', () => {
    const p = previewImport(`entity_id,state,last_changed\nsensor.a,constructor,${z(0)}\nsensor.a,toString,${z(1)}`)
    expect(p.samples.map((s) => [s.value, s.quantity, s.gap])).toEqual([[null, 'text', undefined], [null, 'text', undefined]])
    expect(previewImport(`entity_id,timestamp,value,data_kind\nsensor.a,${z(0)},1,constructor`).invalidRows).toBe(1)
    expect(previewImport(rows('sensor.a', 'constructor', [[z(0), 1]])).samples[0]).toMatchObject({ quantity: 'other', value: 1 })
  })

  it('rejects a value that is an object, not a reading', () => {
    expect(previewImport(JSON.stringify([{ entity_id: 'sensor.a', timestamp: z(0), value: { a: 1 } }])).invalidRows).toBe(1)
  })

  it('previews a large homeos export', () => {
    const samples = Array.from({ length: 200000 }, (_, i) => ({ entityId: 'sensor.a', t: i * 1000, value: 1, unit: 'W', quantity: 'power', originalValue: '1', originalTimestamp: 'x', dataKind: 'measured', source: 's' }))
    expect(previewImport(JSON.stringify({ format: 'homeos-history', version: 1, samples, mappings: {} })).validRows).toBe(200000)
  })

  it('refuses a dataset whose times no calendar holds', () => {
    const s = { entityId: 'sensor.a', t: 1e20, value: 1, unit: 'W', quantity: 'power', originalValue: '1' }
    expect(() => parseDataset(JSON.stringify({ format: 'homeos-history', version: 1, samples: [s] }))).toThrow()
  })

  it('neutralises spreadsheet formulas in CSV and reads them back unchanged', () => {
    const d = load(`entity_id,timestamp,value,unit,source,note\nsensor.a,${z(0)},=1+1,,@cmd,-x\nsensor.a,${z(1)},-5,W,'=kept,+1`)
    const csv = exportCsv(d)
    for (const line of parseCsv(csv).slice(1)) for (const c of line) expect(c).not.toMatch(/^([=@\t]|[+-](?!\d+$))/)
    expect(csv).toContain(',-5,W,')
    expect(load(csv).samples.map((s) => [s.originalValue, s.source, s.extra?.note])).toEqual(d.samples.map((s) => [s.originalValue, s.source, s.extra?.note]))
  })

  it('does not silently drop rows of an aggregation it does not know', () => {
    const csv = (a: string) => `entity_id,timestamp,value,unit,aggregation\nsensor.a,${z(0)},100,W,${a}\nsensor.a,${z(1)},100,W,${a}`
    expect(energyOf(load(csv('average')).samples).totalWh).toBe(100)
    expect(() => energyOf(load(csv('median')).samples)).toThrow(/median/)
    expect(energyOf(load(csv('max')).samples).totalWh).toBeNull()
  })

  it('refuses overlapping interval energy rather than adding it twice', () => {
    const csv = `entity_id,timestamp,value,unit,interval_start,interval_end,aggregation\nsensor.e,${z(1)},1,kWh,${z(0)},${z(1)},sum\nsensor.e,${z(2)},3,kWh,${z(0)},${z(2)},sum`
    expect(() => energyOf(load(csv).samples)).toThrow(/overlap/)
    const r = energyReport(load(csv), { timezone: 'UTC' })
    expect(r.totalWh).toBeNull()
    expect(r.warnings.join()).toMatch(/overlap/)
  })

  it('says a carried-in estimate is estimated', () => {
    const d = load(`entity_id,timestamp,value,unit,data_kind\nsensor.p,${z(0)},100,W,estimated\nsensor.p,${z(2)},100,W,measured`).samples
    const window = { from: at(0) + HOUR / 2, to: at(1) }
    expect(energyOf(d, window)).toMatchObject({ totalWh: 50, estimated: true, dataKinds: ['estimated'] })
    expect(summarize(d, window).dataKinds).toEqual(['estimated'])
  })

  it('does not call energy from data of unknown origin measured', () => {
    const d = load(`entity_id,timestamp,value,unit\nsensor.p,${z(0)},100,W\nsensor.p,${z(1)},100,W`).samples
    expect(energyOf(d).estimated).toBe(true)
  })

  it('counts a source once when its power and meter are mapped differently', () => {
    let d = load([rows('sensor.x_power', 'W', hourly([100, 100])), ...rows('sensor.x_energy', 'Wh', hourly([0, 100])).split('\n').slice(1)].join('\n'))
    d = setMapping(setMapping(d, 'sensor.x_power', { device: 'dev' }), 'sensor.x_energy', { nodeId: 'n1' })
    expect(energyReport(d, { timezone: 'UTC' }).totalWh).toBe(100)
  })

  it('warns when the meter chosen covers far less than the power left out', () => {
    const d = load([rows('sensor.x_power', 'W', hourly([100, 100, 100, 100, 100])), ...rows('sensor.x_energy', 'Wh', hourly([0, 100])).split('\n').slice(1)].join('\n'))
    expect(energyReport(d, { timezone: 'UTC' }).warnings.join()).toMatch(/covers/)
  })

  it('prices each instant by its local clock when an hour repeats', () => {
    // London 2026-10-25: 00:00Z is 01:00 BST, 01:00Z is 01:00 GMT. 00:00-01:30 covers 00:00-00:30Z and 01:00-01:30Z.
    const pieces = [{ start: Date.UTC(2026, 9, 25, 0), end: Date.UTC(2026, 9, 25, 2), wh: 2000 }]
    const c = costOf({ pieces, unallocated: [], estimated: false }, { currency: 'XTS', ratePerKwh: 0, periods: [{ from: '00:00', to: '01:30', ratePerKwh: 1 }] }, 'Europe/London')
    expect(c.total).toBeCloseTo(1)
  })

  it('does not compare a running meter total between door states', () => {
    expect(() => compareDoorStates({ door: get(door), response: get(energy), outdoor: get('sensor.sample_outdoor_temperature') })).toThrow()
  })
})
