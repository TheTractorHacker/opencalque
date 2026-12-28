import { describe, expect, it } from 'vitest'
import { guardFormula, unguardFormula } from '../src/csv'
import { haRecordsToCsv, parseHaCsv, type HaRecord } from '../src/ha'
import { previewImport } from '../src/telemetry'
import { summarizeZones } from '../src/energyplus'

// What a device on the network can make Home Assistant say.
const record: HaRecord = { entity_id: 'sensor.x', timestamp: '2026-01-01T00:00:00.000000Z', value: '=HYPERLINK("http://evil","x")', unit: '@SUM(A1)', data_kind: 'state', source: 'home-assistant' }

describe('CSV formula injection', () => {
  it('guards what a spreadsheet would run, and leaves signed numbers', () => {
    for (const text of ['=1', '+A1', '-A1', '@x', '  =1', '＝1', '\t=1', '\n=1', "'=1"]) {
      expect(guardFormula(text)).toBe(`'${text}`)
      expect(unguardFormula(guardFormula(text))).toBe(text)
    }
    for (const text of ['-5', '+1.5e3', 'on', '']) expect(guardFormula(text)).toBe(text)
  })

  it('imports the CSV ha-sync writes, a guarded unit as it was', () => {
    const preview = previewImport(haRecordsToCsv([{ ...record, value: '1', unit: '-u' }]))
    expect(preview.invalid).toEqual([])
    expect(preview.samples.map((s) => [s.originalValue, s.originalUnit])).toEqual([['1', '-u']])
  })

  it('guards the Home Assistant CSV and reads it back as it was', () => {
    const csv = haRecordsToCsv([record])
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"",""x"")"`)
    expect(csv).toContain("'@SUM(A1)")
    expect(parseHaCsv(csv)).toEqual([record])
  })
})

it('summarizes a run of more values than a function call takes', () => {
  const values = Array.from({ length: 600_000 }, (_, i) => i % 30)
  const [zone] = summarizeZones({ times: values.map(() => ''), series: [{ key: 'Z', variable: 'Zone Mean Air Temperature', unit: 'C', values }] }, [{ zone: 'Z', roomId: 'r', roomName: 'R' } as Parameters<typeof summarizeZones>[1][number]])
  expect([zone.minTemperatureC, zone.maxTemperatureC]).toEqual([0, 29])
})
