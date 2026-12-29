import { describe, expect, it } from 'vitest'
import { parseFoamField, parseSolverLog } from '../src/cfd'
import { parseEnergyPlusCsv } from '../src/energyplus'

const quickly = (run: () => unknown) => {
  const started = performance.now()
  run()
  expect(performance.now() - started).toBeLessThan(1000)
}

/** A column's heading as the reader takes it, or null when it refuses it. */
function column(heading: string) {
  try {
    const { key, variable, unit } = parseEnergyPlusCsv(`Date/Time,${heading}\n 01/21  01:00:00,1`).series[0]
    return [key, variable, unit]
  } catch {
    return null
  }
}

describe('EnergyPlus column headings', () => {
  it('reads them as the regular expression did', () => {
    const parts = ['A', ':', ' [', '](', ')', ' ', 'C']
    let headings = ['']
    for (let i = 0; i < 6; i++) {
      headings = headings.flatMap((h) => parts.map((p) => h + p))
      for (const heading of headings) {
        const old = /^(.*?):(.*?) \[(.*?)\]\((.*?)\)\s*$/.exec(heading)
        expect(column(heading), JSON.stringify(heading)).toEqual(old ? old.slice(1, 4) : null)
      }
    }
    expect(column('ZONE ONE:Zone Mean Air Temperature [C](Hourly) ')).toEqual(['ZONE ONE', 'Zone Mean Air Temperature', 'C'])
  })

  it('takes no long time over a hostile heading', () => {
    for (const heading of [':a'.repeat(100_000), `: [${' [a'.repeat(100_000)}`, `: [](${'](a'.repeat(100_000)}`]) quickly(() => column(heading))
  })
})

describe('what the solver wrote', () => {
  const list = (kind: string, values: string) => `internalField nonuniform List<${kind}>\n2\n(\n${values}\n)\n;`

  it('reads fields as before', () => {
    expect(parseFoamField('internalField   uniform (0 0.5 -1e-3);', 2)).toEqual([[0, 0.5, -0.001], [0, 0.5, -0.001]])
    expect(parseFoamField('internalField\nuniform\n293.15 ;\nboundaryField {}', 1)).toEqual([[293.15]])
    expect(parseFoamField('internalField uniform ( 1 2 3 )\n;', 1)).toEqual([[1, 2, 3]])
    expect(parseFoamField(list('scalar', '1\n  2'), 2)).toEqual([[1], [2]])
    expect(parseFoamField(list('vector', '(1 2 3)\n(4 5 6)'), 2)).toEqual([[1, 2, 3], [4, 5, 6]])
    expect(() => parseFoamField('internalField uniform (0 0', 1)).toThrow('No internalField')
    expect(() => parseFoamField('internalField uniform 1 2;', 1)).toThrow('No internalField')
    expect(() => parseFoamField(list('scalar', '1'), 2)).toThrow('cut short')
  })

  it('reads the fatal error as before', () => {
    for (const log of ['', '--> FOAM FATAL ERROR', '--> FOAM FATAL ERROR:\n', 'x\n--> FOAM FATAL IO ERROR:\nbad file\n\nmore\n--> FOAM FATAL\nsecond', `--> FOAM FATAL\n${'y'.repeat(500)}`]) {
      const old = /--> FOAM FATAL[^\n]*\n([\s\S]{0,400})/.exec(log)
      expect(parseSolverLog(log).fatal).toBe(old ? old[1].trim() : null)
    }
  })

  it('takes no long time over hostile files', () => {
    quickly(() => parseSolverLog('--> FOAM FATAL'.repeat(50_000)))
    quickly(() => expect(() => parseFoamField('internalField uniform ('.repeat(50_000), 1)).toThrow())
    quickly(() => expect(() => parseFoamField(list('scalar', ' '.repeat(300_000)), 2)).toThrow())
  })
})
