import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { generateEpjson, type GenerateOptions } from '@opencalque/homeos/energyplus'
import { building } from '../../../../e2e/build'
import { readDocument } from '@opencalque/core'
import { ALLOWED_OBJECTS, createEnergyPlus, type EnergyPlusHost } from './energyPlus'

const REAL = '/opt/energyplus/EnergyPlus-25.1.0-68a4a7c774-Linux-Ubuntu24.04-x86_64'

let folder = ''
beforeEach(() => (folder = mkdtempSync(join(tmpdir(), 'opencalque-ep-'))))
afterEach(() => rmSync(folder, { recursive: true, force: true }))

function model(weather: GenerateOptions['weather']) {
  const d = building()
  d.box(0, 0, 4000, 3000)
  d.room('Office', 2000, 1500)
  d.door(2000, 3000, { id: 'door' })
  d.node('parametric', { id: 'window', kind: 'arch.window', x: 2000, y: 0, rotation: 0, props: { width: 1200 } })
  return generateEpjson(readDocument(JSON.parse(d.json())).doc, { weather, site: { latitude: 45, longitude: 5 } })
}
const winter: GenerateOptions['weather'] = { kind: 'designDay', days: [{ name: 'Winter', type: 'WinterDesignDay', month: 1, day: 21, maxDryBulbC: -5, dailyRangeK: 0, wetBulbC: -7, pressurePa: 101325, windSpeed: 3, windDirection: 0, clearness: 0 }] }

const host = (picks: (string | null)[]): EnergyPlusHost => ({ file: join(folder, 'energyplus.json'), pick: async () => picks.shift() ?? null, scratchDir: join(folder, 'runs') })

/** A stand-in program: answers `--version` and then does what its script says. */
function fake(body: string): string {
  const path = join(folder, 'energyplus')
  writeFileSync(path, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "EnergyPlus, Version 0.0-fake"; exit 0; fi\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

describe('EnergyPlus in the desktop app', () => {
  it('allows every object HomeOS writes', () => {
    for (const weather of [winter, { kind: 'epw', begin: [1, 1], end: [1, 2] } satisfies GenerateOptions['weather']]) expect(Object.keys(model(weather).epjson).filter((type) => !ALLOWED_OBJECTS.has(type))).toEqual([])
  })

  it('runs nothing before a program is chosen, and no model it did not write', async () => {
    const plus = createEnergyPlus(host([]))
    expect(await plus.run(model(winter).epjson)).toMatchObject({ status: 'failed', code: 'noExecutable' })
  })

  it('refuses a program that does not answer as EnergyPlus', async () => {
    const plus = createEnergyPlus(host([process.execPath]))
    expect(await plus.chooseExecutable('x')).toMatchObject({ rejected: basename(process.execPath), setup: { executable: null } })
  })

  // The stand-in is a shell script, which only Unix runs.
  it.skipIf(process.platform === 'win32')('refuses another program, keeps the chosen one, shows the error file and stops on cancel', async () => {
    const other = join(folder, 'other')
    writeFileSync(other, '#!/bin/sh\necho hello\n')
    chmodSync(other, 0o755)
    mkdirSync(join(folder, 'runs'))
    const failing = fake('mkdir out; printf "   ** Severe  ** invented problem\\n" > out/eplusout.err; echo "Processing input"; exit 1')
    const plus = createEnergyPlus(host([other, failing]))
    expect(await plus.chooseExecutable('x')).toMatchObject({ rejected: 'other', setup: { executable: null } })
    expect((await plus.chooseExecutable('x')).setup.executable).toEqual({ path: failing, version: 'EnergyPlus, Version 0.0-fake' })
    expect(await plus.run({ 'PythonPlugin:Instance': {} })).toMatchObject({ code: 'refused' })
    expect(await plus.run(model({ kind: 'epw', begin: [1, 1], end: [1, 2] }).epjson)).toMatchObject({ code: 'noWeather' })
    const lines: string[] = []
    const run = await plus.run(model(winter).epjson, (line) => lines.push(line))
    expect(run).toMatchObject({ status: 'failed', results: null })
    expect(run.errorText).toContain('invented problem')
    expect(lines).toContain('Processing input')
    expect(readdirSync(join(folder, 'runs'))).toEqual([])
    fake('echo started; sleep 60')
    const slow = plus.run(model(winter).epjson, () => plus.cancel())
    expect(await slow).toMatchObject({ status: 'cancelled' })
    // The choice is there the next time.
    expect((await createEnergyPlus(host([])).setup()).executable?.path).toBe(failing)
  })

  it.skipIf(!existsSync(join(REAL, 'energyplus')))(
    'runs the real EnergyPlus over a design day and over a weather file',
    async () => {
      const epw = readdirSync(join(REAL, 'WeatherData')).find((name) => name.endsWith('.epw'))!
      const plus = createEnergyPlus(host([join(REAL, 'energyplus'), join(REAL, 'WeatherData', epw)]))
      await plus.chooseExecutable('x')
      const lines: string[] = []
      const design = await plus.run(model(winter).epjson, (line) => lines.push(line))
      expect(design.reason).toBeUndefined()
      expect(design).toMatchObject({ status: 'ok', severeErrors: 0 })
      expect(design.results!.times).toHaveLength(24)
      expect(lines.length).toBeGreaterThan(0)
      await plus.chooseWeather('x')
      const year = await plus.run(model({ kind: 'epw', begin: [1, 1], end: [1, 2] }).epjson)
      expect(year).toMatchObject({ status: 'ok' })
      expect(year.results!.times).toHaveLength(48)
    },
    120_000,
  )
})
