import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { parseDocument } from '@opencalque/core'
import { align, calibrate, loadDataset, metricsOf, residualsBy, snapshotDataset, type Sample } from '../src/calibration'
import { EnergyInputError, energyPlusSamples, generateEpjson, parseEnergyPlusCsv, summarizeZones, type GenerateOptions } from '../src/energyplus'
import { runEnergyPlus } from '../src/node/energyplus-run'

const raw = () => JSON.parse(readFileSync(fileURLToPath(new URL('../fixtures/energy-two-rooms.opencalque', import.meta.url)), 'utf8'))
const site = { latitude: 39.74, longitude: -105.18, utcOffset: -7, elevationM: 1829 }
const day = { month: 1, day: 21, dailyRangeK: 0, pressurePa: 81200, windSpeed: 3, windDirection: 0 }
/** Invented design conditions, not a published station's. */
const options: GenerateOptions = {
  site,
  weather: { kind: 'designDay', days: [{ ...day, name: 'Winter sample', type: 'WinterDesignDay', maxDryBulbC: -15, wetBulbC: -15, clearness: 0 }] },
}

type Raw = ReturnType<typeof raw>
const generate = (change?: (d: Raw) => void, more?: Partial<GenerateOptions>) => {
  const d = raw()
  change?.(d)
  return generateEpjson(parseDocument(d), { ...options, ...more })
}
const problems = (change?: (d: Raw) => void, more?: Partial<GenerateOptions>): string => {
  try {
    generate(change, more)
  } catch (error) {
    if (error instanceof EnergyInputError) return error.problems.join('\n')
    throw error
  }
  return ''
}
const wall = (d: Raw, id: string, a: [number, number], b: [number, number], thickness = 200) => {
  d.nodes[id] = { id, type: 'wall', parent: 'page_1', layer: 'layer_1', order: `a${id}`.replace(/[^A-Za-z0-9]/g, ''), a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] }, thickness, height: 2700 }
}

interface V {
  vertex_x_coordinate: number
  vertex_y_coordinate: number
  vertex_z_coordinate: number
}
/** Newell's normal: the way the surface faces, by the right hand rule. */
function normal(v: V[]) {
  const p = v.map((q) => [q.vertex_x_coordinate, q.vertex_y_coordinate, q.vertex_z_coordinate])
  const n = [0, 0, 0]
  p.forEach((a, i) => {
    const b = p[(i + 1) % p.length]
    n[0] += (a[1] - b[1]) * (a[2] + b[2])
    n[1] += (a[2] - b[2]) * (a[0] + b[0])
    n[2] += (a[0] - b[0]) * (a[1] + b[1])
  })
  const l = Math.hypot(...n)
  return n.map((x) => Math.round(x / l) + 0)
}
const surfaces = (m: ReturnType<typeof generate>) => Object.entries(m.epjson['BuildingSurface:Detailed']) as [string, any][]

describe('epJSON from a drawing', () => {
  const model = generate()

  it('makes a zone for each room, its area and volume between the wall faces', () => {
    expect(model.zones.map((z) => z.roomName)).toEqual(['Living', 'Bedroom'])
    // 4000 less half an outer wall (100) and half the partition (50), by 4000 less two halves.
    expect(model.zones[0].floorAreaM2).toBeCloseTo(3.85 * 3.8, 3)
    expect(model.zones[1].floorAreaM2).toBeCloseTo(2.85 * 3.8, 3)
    expect((model.epjson.Zone['Z1 Living'] as any).volume).toBeCloseTo(3.85 * 3.8 * 2.7, 2)
  })

  it('faces every surface outwards', () => {
    const centres: Record<string, [number, number]> = { 'Z1 Living': [2, -2], 'Z2 Bedroom': [5.5, -2] }
    for (const [, s] of surfaces(model)) {
      const n = normal(s.vertices)
      if (s.surface_type === 'Floor') expect(n).toEqual([0, 0, -1])
      else if (s.surface_type !== 'Wall') expect(n).toEqual([0, 0, 1])
      else {
        const [cx, cy] = centres[s.zone_name]
        const at = s.vertices[1] as V
        const to = s.vertices[2] as V
        expect(n[0] * ((at.vertex_x_coordinate + to.vertex_x_coordinate) / 2 - cx) + n[1] * ((at.vertex_y_coordinate + to.vertex_y_coordinate) / 2 - cy)).toBeGreaterThan(0)
      }
    }
  })

  it('pairs the shared wall and the door in it', () => {
    const shared = surfaces(model).filter(([, s]) => s.outside_boundary_condition === 'Surface')
    expect(shared).toHaveLength(2)
    const [[a, one], [b, two]] = shared
    expect([one.outside_boundary_condition_object, two.outside_boundary_condition_object]).toEqual([b, a])
    expect(normal(one.vertices)).toEqual(normal(two.vertices).map((x) => -x + 0))
    const doors = Object.entries(model.epjson['FenestrationSurface:Detailed']).filter(([, f]) => f.outside_boundary_condition_object)
    expect(doors).toHaveLength(2)
    expect(doors[0][1].outside_boundary_condition_object).toBe(doors[1][0])
  })

  it('puts windows and doors on their walls', () => {
    const openings = Object.values(model.epjson['FenestrationSurface:Detailed'])
    expect(openings.map((o) => o.surface_type).sort()).toEqual(['Door', 'Door', 'Door', 'Window', 'Window'])
  })

  it('turns the building by the page north', () => {
    const turned = generate((d) => (d.nodes.page_1.north = 90))
    expect(Object.values(turned.epjson.Building)[0].north_axis).toBe(270)
  })

  it('says what it assumed, and takes overrides for one room', () => {
    expect(model.assumptions.join(' ')).toContain('assumed, not measured')
    const m = generate(undefined, { assumptions: { rooms: { [model.zones[0].roomId]: { infiltrationAch: 2 } } } })
    expect(m.epjson['ZoneInfiltration:DesignFlowRate']['Z1 Living Infiltration'].air_changes_per_hour).toBe(2)
    expect(m.epjson['ZoneInfiltration:DesignFlowRate']['Z2 Bedroom Infiltration'].air_changes_per_hour).toBe(0.5)
  })

  it('splits a long side where a partition meets it', () => {
    const m = generate((d) => {
      // A partition across the bedroom: the living room side stays whole, the other side is two rooms.
      wall(d, 'w_across', [4000, 2500], [7000, 2500], 100)
      const room = Object.values<any>(d.nodes).find((n) => n.name === 'Bedroom')
      room.y = 1000
      d.nodes.office = { ...room, id: 'office', name: 'Office', y: 3300, order: 'a0V' }
      d.nodes.door_inner.y = 900
    })
    expect(m.zones).toHaveLength(3)
    const shared = surfaces(m).filter(([, s]) => s.outside_boundary_condition === 'Surface')
    expect(shared).toHaveLength(6)
    for (const [name, s] of shared) expect((m.epjson['BuildingSurface:Detailed'] as any)[s.outside_boundary_condition_object].outside_boundary_condition_object).toBe(name)
  })

  it('makes an air boundary of a divider', () => {
    const m = generate((d) => {
      for (const n of Object.values<any>(d.nodes)) if (n.type === 'wall' && n.thickness === 100) d.nodes[n.id] = { id: n.id, type: 'divider', parent: n.parent, layer: n.layer, order: n.order, a: n.a, b: n.b }
      delete d.nodes.door_inner
    })
    const shared = surfaces(m).filter(([, s]) => s.outside_boundary_condition === 'Surface')
    expect(shared.map(([, s]) => s.construction_name)).toEqual(['Air boundary', 'Air boundary'])
  })

  it('refuses what it cannot model, with reasons', () => {
    expect(problems((d) => delete d.nodes[Object.values<any>(d.nodes).find((n) => n.type === 'wall').id])).toMatch(/not closed/)
    expect(problems((d) => Object.values<any>(d.nodes).filter((n) => n.type === 'room').forEach((n) => delete d.nodes[n.id]))).toMatch(/no room/)
    expect(problems((d) => (Object.values<any>(d.nodes).find((n) => n.type === 'wall').bulge = 300))).toMatch(/curved/)
    expect(problems(undefined, { site: undefined, weather: options.weather })).toBe('')
    expect(problems((d) => delete d.settings, { site: undefined })).toMatch(/needs the site/)
    expect(problems(undefined, { assumptions: { heatingSetpointC: 30 } })).toMatch(/below the cooling/)
    expect(problems(undefined, { assumptions: { infiltrationAch: NaN } })).toMatch(/infiltrationAch/)
    expect(problems(undefined, { weather: { kind: 'epw', begin: [2, 30], end: [3, 1] } })).toMatch(/not a day/)
  })
})

describe('EnergyPlus output', () => {
  const csv = 'Date/Time,Z1 LIVING:Zone Mean Air Temperature [C](Hourly),Z1 LIVING IDEAL:Zone Ideal Loads Supply Air Total Heating Energy [J](Hourly) \n 01/21  01:00:00,20,3600000\n 01/21  02:00:00,19,\n'
  const zones = [{ zone: 'Z1 Living', roomId: 'r', roomName: 'Living', levelId: 'p', floorAreaM2: 1, heightM: 1 }]

  it('is read, a gap staying a gap', () => {
    const results = parseEnergyPlusCsv(csv)
    expect(results.times).toEqual(['01/21  01:00:00', '01/21  02:00:00'])
    expect(results.series[1].values).toEqual([3600000, null])
    expect(summarizeZones(results, zones)[0]).toMatchObject({ minTemperatureC: 19, maxTemperatureC: 20, heatingKwh: null, coolingKwh: null })
    expect(summarizeZones(parseEnergyPlusCsv(csv.replace('19,\n', '19,3600000\n')), zones)[0].heatingKwh).toBe(2)
  })

  it('becomes samples in standard time, a gap or a zone not in the file staying null', () => {
    const results = parseEnergyPlusCsv(csv.replace('01/21  02:00:00', '07/21  24:00:00'))
    const others = [...zones, { ...zones[0], zone: 'Z2', roomId: 's' }]
    // Los Angeles is 8 hours behind in winter, and EnergyPlus keeps to that in July.
    expect(energyPlusSamples(results, others, { year: 2027, timezone: 'America/Los_Angeles' })).toEqual([
      { time: '2027-01-21T09:00:00.000Z', room: 'r', value: 20 },
      { time: '2027-07-22T08:00:00.000Z', room: 'r', value: 19 },
      { time: '2027-01-21T09:00:00.000Z', room: 's', value: null },
      { time: '2027-07-22T08:00:00.000Z', room: 's', value: null },
    ])
    const energy = energyPlusSamples(results, zones, { year: 2027, timezone: 1, variable: 'nothing', roomOf: (z) => z.roomName })
    expect(energy[0]).toEqual({ time: '2027-01-21T00:00:00.000Z', room: 'Living', value: null })
  })

  it('goes into the next year past December, and refuses times it cannot place', () => {
    const over = parseEnergyPlusCsv(csv.replace('01/21  01:00:00', '12/31  24:00:00').replace('01/21  02:00:00', '01/01  01:00:00'))
    expect(energyPlusSamples(over, zones, { year: 2026, timezone: 0 }).map((s) => s.time)).toEqual(['2027-01-01T00:00:00.000Z', '2027-01-01T01:00:00.000Z'])
    const leap = parseEnergyPlusCsv(csv.replace('01/21  01:00:00', '02/29  01:00:00'))
    expect(() => energyPlusSamples(leap, zones, { year: 2027, timezone: 0 })).toThrow('There is no')
    expect(() => energyPlusSamples({ times: ['January'], series: [] }, zones, { year: 2027, timezone: 0 })).toThrow()
  })

  it('refuses what is not it', () => {
    expect(() => parseEnergyPlusCsv('')).toThrow()
    expect(() => parseEnergyPlusCsv('a,b\n1,2')).toThrow()
  })
})

describe.skipIf(process.platform === 'win32')('the runner, with stand-ins for EnergyPlus', () => {
  const dir = mkdtempSync(join(tmpdir(), 'energy-test-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const fake = (name: string, body: string) => {
    const path = join(dir, name)
    writeFileSync(path, `#!/bin/sh\n[ "$1" = --version ] && { echo FakePlus; exit 0; }\n${body}\n`)
    chmodSync(path, 0o755)
    return path
  }
  const run = (executable: string, more = {}) => runEnergyPlus({ input: {}, executable, scratchDir: dir, ...more })

  it('reports a failure with its error file, and no numbers', async () => {
    const exe = fake('fails', 'mkdir -p "$2"; echo "   **  Fatal  ** broken" > "$2/eplusout.err"; echo "Date/Time,A:B [C](Hourly)" > "$2/eplusout.csv"; exit 1')
    const r = await run(exe)
    expect(r).toMatchObject({ status: 'failed', exitCode: 1, results: null, version: 'FakePlus' })
    expect(r.errorText).toContain('broken')
    expect(r.reason).toContain('broken')
  })

  it('does not take exit 0 alone for success', async () => {
    expect((await run(fake('silent', 'exit 0'))).status).toBe('failed')
  })

  it('stops at its timeout and when cancelled', async () => {
    const exe = fake('slow', 'sleep 30')
    expect((await run(exe, { timeoutMs: 200 })).status).toBe('timeout')
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 200)
    expect((await run(exe, { signal: stop.signal })).status).toBe('cancelled')
  }, 15000)
})

it('refuses a missing executable', async () => {
  await expect(runEnergyPlus({ input: {}, executable: join(tmpdir(), 'no-such-energyplus') })).rejects.toThrow(/not found/)
})

const at = (hour: number) => new Date(Date.UTC(2027, 0, 1, hour)).toISOString()
const series = (values: (number | null)[], room = 'a'): Sample[] => values.map((value, i) => ({ time: at(i), room, value }))

describe('calibration', () => {
  it('gives the known errors of a known series', () => {
    const a = align(series([20, 21, null, 23, 24]), series([21, 20, 22, 26, null]))
    expect(a).toMatchObject({ measured: 4, missingMeasured: 1, missingPredicted: 1, coverage: 0.75 })
    const m = metricsOf(a.pairs)!
    expect(m.n).toBe(3)
    expect(m.meanBias).toBeCloseTo(1)
    expect(m.mae).toBeCloseTo(5 / 3)
    expect(m.rmse).toBeCloseTo(Math.sqrt(11 / 3))
    expect(m.peakError).toMatchObject({ residual: 3, room: 'a' })
    expect(m.peakValueError).toBe(3)
    expect(residualsBy(a.pairs).byHour['03'].meanBias).toBe(3)
    expect(metricsOf([])).toBeNull()
    expect(align([], []).coverage).toBeNull()
  })

  it('matches within its tolerance only, each prediction once', () => {
    const measured = series([1, 2])
    const predicted = [{ time: Date.parse(at(0)) + 1000, room: 'a', value: 1 }]
    expect(align(measured, predicted).pairs).toHaveLength(0)
    expect(align(measured, predicted, { toleranceMs: 7_200_000 }).pairs).toHaveLength(1)
    expect(() => align([{ time: '2027-01-01T00:00', room: 'a', value: 1 }], [])).toThrow(/time zone/)
  })

  const model = (p: Record<string, number>) => series(Array.from({ length: 48 }, (_, i) => p.gain * Math.sin(i / 4) + p.offset))
  const setup = {
    measured: model({ gain: 3, offset: 18 }),
    parameters: [
      { name: 'gain', min: 0, max: 8, initial: 1 },
      { name: 'offset', min: 10, max: 30, initial: 22 },
    ],
    predict: async (p: Record<string, number>) => model(p),
    training: { start: at(0), end: at(32) },
    validation: { start: at(32), end: at(48) },
    rounds: 4,
  }

  it('finds the parameters that made synthetic measurements', async () => {
    const c = await calibrate(setup)
    expect(c.best.params.gain).toBeCloseTo(3, 0)
    expect(c.best.params.offset).toBeCloseTo(18, 0)
    expect(c.best.validation.rmse).toBeLessThan(c.baseline.validation.rmse / 5)
    expect(c.improvedOnValidation).toBe(true)
  })

  it('says so when the fit does not hold on the held-out range', async () => {
    // The building changes after the training range.
    const measured = model({ gain: 3, offset: 18 }).map((s, i) => (i >= 32 ? { ...s, value: s.value! + 8 } : s))
    const c = await calibrate({ ...setup, measured })
    expect(c.improvedOnValidation).toBe(false)
    expect(c.notes.join(' ')).toMatch(/do not adopt/)
  })

  it('does not score failed runs, and refuses bad setups', async () => {
    const c = await calibrate({ ...setup, predict: async (p) => (p.gain > 4 ? Promise.reject(new Error('run failed')) : model(p)) })
    expect(c.candidates.some((x) => x.trainingRmse === null && x.error === 'run failed')).toBe(true)
    await expect(calibrate({ ...setup, validation: { start: at(10), end: at(40) } })).rejects.toThrow(/overlap/)
    await expect(calibrate({ ...setup, parameters: [] })).rejects.toThrow()
    expect((await calibrate({ ...setup, maxEvaluations: 5 })).truncated).toBe(true)
  })

  it('keeps a versioned snapshot and notices a change', () => {
    const d = snapshotDataset({ createdAt: at(0), variable: 'temperature', unit: 'C', source: 'synthetic', samples: series([1, null]) })
    expect(loadDataset(JSON.stringify(d))).toEqual(d)
    expect(() => loadDataset(JSON.stringify({ ...d, unit: 'F' }))).toThrow(/checksum/)
    expect(() => loadDataset(JSON.stringify({ ...d, version: 2 }))).toThrow(/not supported/)
  })
})

/** Run with ENERGYPLUS_EXE set to an EnergyPlus 25.1 executable. */
describe.skipIf(!process.env.ENERGYPLUS_EXE)('with EnergyPlus', () => {
  const dir = mkdtempSync(join(tmpdir(), 'energy-real-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const run = async (change?: (d: Raw) => void, more?: Partial<GenerateOptions>) => {
    const model = generate(change, more)
    model.epjson['Output:Surfaces:List'] = { list: { report_type: 'Details' } }
    const result = await runEnergyPlus({ input: model.epjson, scratchDir: dir })
    expect(result.reason ?? '').toBe('')
    expect(result.status).toBe('ok')
    expect(result.severeErrors).toBe(0)
    return { model, result }
  }

  it('runs a bundled example file and reads its results', async () => {
    const exe = process.env.ENERGYPLUS_EXE!
    const home = join(realpathSync(exe), '..')
    const result = await runEnergyPlus({ input: join(home, 'ExampleFiles', '1ZoneUncontrolled.idf'), weatherFile: join(home, 'WeatherData', 'USA_CO_Golden-NREL.724666_TMY3.epw'), scratchDir: dir })
    expect(result).toMatchObject({ status: 'ok', severeErrors: 0 })
    expect(result.results!.times.length).toBeGreaterThan(0)
  }, 60000)

  it('runs a generated design day, its surfaces facing as drawn', async () => {
    const { model, result } = await run((d) => (d.nodes.page_1.north = 90))
    const [living] = summarizeZones(result.results!, model.zones)
    expect(living.hours).toBe(24)
    expect(living.heatingKwh).toBeGreaterThan(0)
    expect(living.minTemperatureC).toBeCloseTo(20, 1)
    const eio = readFileSync(join(result.dir, 'out', 'eplusout.eio'), 'utf8')
    const facing = (name: string) => eio.split('\n').find((l) => l.startsWith(`HeatTransfer Surface,${name},`))!.split(',')
    // North to the right of the page: the bottom of the page, with the entrance, faces east.
    expect(facing('Z1 LIVING WALL 3').slice(12, 14)).toEqual(['90.00', '90.00'])
    expect(facing('Z1 LIVING FLOOR')[13]).toBe('180.00')
    expect(facing('Z1 LIVING CEILING')[13]).toBe('0.00')
  }, 60000)

  it('runs two levels and a divider', async () => {
    await run((d) => {
      d.nodes.upper = { id: 'upper', type: 'level', name: 'Upper', parent: 'page_1', order: 'a1', height: 2700, slab: 200 }
      d.nodes.lower = { id: 'lower', type: 'level', name: 'Lower', parent: 'page_1', order: 'a0', height: 2700 }
      const nodes = Object.values<any>(d.nodes).filter((n) => n.parent === 'page_1' && n.type !== 'level')
      for (const n of nodes) {
        d.nodes[`${n.id}_up`] = { ...n, id: `${n.id}_up`, parent: 'upper' }
        n.parent = 'lower'
      }
    })
  }, 60000)

  it('recovers a known infiltration rate from its own predictions', async () => {
    const predict = async (p: Record<string, number>): Promise<Sample[]> => {
      // Free floating (set points out of reach), so that temperatures answer to the parameter.
      const { model, result } = await run(undefined, { assumptions: { infiltrationAch: p.ach, heatingSetpointC: 0, coolingSetpointC: 50 } })
      return model.zones.flatMap((z) => series(result.results!.series.find((s) => s.key === z.zone.toUpperCase() && s.variable === 'Zone Mean Air Temperature')!.values, z.roomName))
    }
    const c = await calibrate({
      measured: await predict({ ach: 1.5 }),
      parameters: [{ name: 'ach', min: 0, max: 3, initial: 0.5, steps: 5 }],
      predict,
      training: { start: at(0), end: at(16) },
      validation: { start: at(16), end: at(24) },
    })
    expect(c.best.params.ach).toBeCloseTo(1.5, 5)
    expect(c.improvedOnValidation).toBe(true)
  }, 120000)
})

describe('review: the model says no more than it knows', () => {
  const wallSurfaces = (model: ReturnType<typeof generate>) => surfaces(model).filter(([, s]) => s.surface_type === 'Wall')
  const top = (s: any) => Math.max(...(s.vertices as V[]).map((v) => v.vertex_z_coordinate))
  const room = (d: Raw, name: string) => Object.values<any>(d.nodes).find((n) => n.name === name)

  it('asks ideal loads for no latent cooling of an assumed sensible heat ratio', () => {
    for (const system of Object.values(generate().epjson['ZoneHVAC:IdealLoadsAirSystem'])) expect(system).toMatchObject({ dehumidification_control_type: 'None' })
  })

  it("takes the site's time zone, and says where the offset came from", () => {
    const m = generate((d) => (d.settings.site = { latitude: 48.86, longitude: 2.35, timeZone: 'Europe/Paris' }), { site: undefined })
    expect((m.epjson['Site:Location'].Site as any).time_zone).toBe(1)
    expect(m.assumptions.join(' ')).toMatch(/UTC\+1.*Europe\/Paris/)
    const guessed = generate(undefined, { site: undefined })
    expect(guessed.assumptions.join(' ')).toMatch(/UTC-7.*longitude/)
    expect(problems((d) => (d.settings.site.timeZone = 'Nowhere/Else'), { site: undefined })).toMatch(/time zone/)
  })

  it("lowers rooms to their level's false ceiling", () => {
    const m = generate((d) => {
      d.nodes.lv = { id: 'lv', type: 'level', name: 'Ground', parent: 'page_1', order: 'a0', height: 2700, ceiling: 2400 }
      for (const n of Object.values<any>(d.nodes)) if (n.parent === 'page_1' && n.type !== 'level') n.parent = 'lv'
      room(d, 'Bedroom').ceiling = 'slab'
    })
    expect(m.zones.map((z) => z.heightM)).toEqual([2.4, 2.7])
  })

  it('pairs only what two rooms of unequal height share', () => {
    const m = generate((d) => (room(d, 'Bedroom').ceiling = 2400))
    const all = m.epjson['BuildingSurface:Detailed'] as any
    const shared = wallSurfaces(m).filter(([, s]) => s.outside_boundary_condition === 'Surface')
    expect(shared.map(([, s]) => top(s))).toEqual([2.4, 2.4])
    for (const [, s] of shared) expect(all[s.outside_boundary_condition_object]).toBeDefined()
    const above = wallSurfaces(m).filter(([name]) => name.endsWith('Above'))
    expect(above).toHaveLength(1)
    expect(above[0][1]).toMatchObject({ zone_name: 'Z1 Living', outside_boundary_condition: 'Adiabatic' })
    expect(top(above[0][1])).toBe(2.7)
    expect(Math.min(...above[0][1].vertices.map((v: V) => v.vertex_z_coordinate))).toBe(2.4)
  })

  it('warns of a wall opening it does not model', () => {
    const m = generate((d) => (d.nodes.hole = { ...d.nodes.win_north, id: 'hole', order: 'aD', kind: 'arch.wallopening', x: 1500, y: 0, props: {} }))
    expect(m.warnings.join(' ')).toMatch(/arch\.wallopening hole is not modelled/)
  })

  it('refuses design days that would overwrite each other', () => {
    const winter = (options.weather as any).days[0]
    expect(problems(undefined, { weather: { kind: 'designDay', days: [winter, { ...winter, name: winter.name.toUpperCase() }] } })).toMatch(/name of its own/)
    expect(problems(undefined, { weather: { kind: 'designDay', days: [{ ...winter, type: 'Winter' }] } })).toMatch(/type/)
    expect(problems(undefined, { weather: { kind: 'epw' } as any })).toMatch(/not a day/)
  })

  it('refuses a misspelled assumption instead of using the default, and lists room values', () => {
    expect(problems(undefined, { assumptions: { infiltrationACH: 3 } as any })).toMatch(/infiltrationACH/)
    const id = generate().zones[0].roomId
    expect(problems(undefined, { assumptions: { rooms: { [id]: { groundTemperatureC: 5 } as any } } })).toMatch(/groundTemperatureC/)
    expect(generate(undefined, { assumptions: { rooms: { [id]: { infiltrationAch: 2 } } } }).assumptions.join(' ')).toMatch(/Living: infiltrationAch 2/)
  })

  it('refuses a side that is part outside and part against an unnamed space', () => {
    // A closet with no room, against part of the living room's west wall.
    const closet = (d: Raw) => {
      wall(d, 'c_top', [-1500, 1000], [0, 1000])
      wall(d, 'c_left', [-1500, 1000], [-1500, 2500])
      wall(d, 'c_bottom', [-1500, 2500], [0, 2500])
    }
    expect(problems(closet)).toMatch(/part of a side of "Living"/i)
  })
})

describe('review: calibration', () => {
  it('gives each prediction to the measurement closest to it', () => {
    const a = align(
      [{ time: 0, room: 'a', value: 1 }, { time: 10, room: 'a', value: 2 }],
      [{ time: 10, room: 'a', value: 2 }],
      { toleranceMs: 15 },
    )
    expect(a.pairs).toMatchObject([{ time: 10, residual: 0 }])
  })

  it('refuses a day that does not exist', () => {
    expect(() => align([{ time: '2027-02-30T00:00Z', room: 'a', value: 1 }], [])).toThrow(/Not a time/)
  })

  it('does not call a fit better when it predicts too little of the held-out range', async () => {
    const make = (p: Record<string, number>) => series(Array.from({ length: 20 }, (_, i) => (p.k === 1 && i > 10 ? null : p.k)))
    const c = await calibrate({
      measured: series(Array(20).fill(1)),
      parameters: [{ name: 'k', min: 0, max: 2, initial: 0, steps: 3 }],
      predict: async (p) => make(p),
      training: { start: at(0), end: at(10) },
      validation: { start: at(10), end: at(20) },
    })
    expect(c.best.params.k).toBe(1)
    expect(c.improvedOnValidation).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('review: the runner', () => {
  const dir = mkdtempSync(join(tmpdir(), 'energy-review-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  const fake = (name: string, version: string, body: string) => {
    const path = join(dir, name)
    writeFileSync(path, `#!/bin/sh\n[ "$1" = --version ] && { ${version}; exit 0; }\n${body}\n`)
    chmodSync(path, 0o755)
    return path
  }

  it('counts the errors of the whole run, not of its warmup', async () => {
    const exe = fake('counts', 'echo v', 'mkdir -p "$2"; printf "   ************* EnergyPlus Warmup Error Summary. During Warmup: 0 Warning; 0 Severe Errors.\\n   ************* EnergyPlus Completed Successfully-- 7 Warning; 3 Severe Errors; Elapsed\\n" > "$2/eplusout.err"; echo "EnergyPlus Completed Successfully" > "$2/eplusout.end"')
    expect(await runEnergyPlus({ input: {}, executable: exe, scratchDir: dir })).toMatchObject({ status: 'ok', warnings: 7, severeErrors: 3 })
  })

  it('is cancelled while still asking for the version', async () => {
    const exe = fake('late', 'sleep 1; echo v', 'sleep 30')
    const stop = new AbortController()
    setTimeout(() => stop.abort(), 200)
    expect((await runEnergyPlus({ input: {}, executable: exe, scratchDir: dir, signal: stop.signal, timeoutMs: 5000 })).status).toBe('cancelled')
  }, 15000)

  it('takes an executable given relative to where it is called from', async () => {
    const exe = fake('rel', 'echo v', 'exit 1')
    const r = await runEnergyPlus({ input: {}, executable: relative(process.cwd(), exe), scratchDir: join(dir, 'a', 'b', 'c', 'd', 'e') })
    expect(r).toMatchObject({ status: 'failed', exitCode: 1 })
  })
})
