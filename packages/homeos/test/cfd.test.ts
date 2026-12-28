import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyOps, createDocument, type Op } from '@opencalque/core'
import {
  buildOpenFoamCase,
  CfdInputError,
  cfdChecks,
  judgeCfdRun,
  parseCheckMesh,
  parseFoamField,
  parsePatchValues,
  parseSolverLog,
  rectangularRoomFromDocument,
  renderCfdSliceSvg,
  sliceFields,
  validateCfdRoom,
  type CfdCase,
  type CfdHeat,
  type CfdResult,
  type CfdRoomInput,
} from '../src/cfd'
import { detectOpenFoam, runCfd } from '../src/node/openfoam-run'

const still: CfdHeat = { kind: 'adiabatic' }
const room: CfdRoomInput = {
  name: 'Sample study <warm wall>',
  widthMm: 4000,
  depthMm: 3000,
  heightMm: 2500,
  cellSizeMm: 200,
  inlet: { wall: 'left', offsetMm: 1100, widthMm: 800, bottomMm: 2100, heightMm: 100, airflow: { value: 300, unit: 'cfm' }, temperatureC: 20 },
  outlet: { wall: 'right', offsetMm: 1100, widthMm: 800, bottomMm: 200, heightMm: 300 },
  heat: { left: still, right: { kind: 'heat', watts: 100 }, top: still, bottom: still, ceiling: still, floor: still },
}

const add = (node: Record<string, unknown>): Op => ({ op: 'add_node', node: { parent: 'page_1', ...node } }) as Op
const walls = (points: [number, number][]) =>
  applyOps(
    createDocument(),
    points.map(([x, y], i) => {
      const [bx, by] = points[(i + 1) % points.length]
      return add({ type: 'wall', id: `w${i}`, a: { x, y }, b: { x: bx, y: by }, thickness: 200 })
    }),
  )

describe('the room of a drawing', () => {
  it('measures a rectangle to the inner faces of its walls', () => {
    const doc = walls([[0, 0], [4200, 0], [4200, 3200], [0, 3200]])
    expect(rectangularRoomFromDocument(doc, 'page_1', { x: 2000, y: 1500 })).toEqual({ ok: true, widthMm: 4000, depthMm: 3000, originMm: { x: 100, y: 100 } })
  })

  it('refuses an L-shaped room, a rotated one and no room', () => {
    const l = walls([[0, 0], [4000, 0], [4000, 2000], [2000, 2000], [2000, 4000], [0, 4000]])
    expect(rectangularRoomFromDocument(l, 'page_1', { x: 1000, y: 1000 })).toMatchObject({ ok: false, error: expect.stringContaining('not rectangular') })
    const tilted = walls([[0, 0], [4000, 1000], [3000, 5000], [-1000, 4000]])
    expect(rectangularRoomFromDocument(tilted, 'page_1', { x: 1500, y: 2500 })).toMatchObject({ ok: false, error: expect.stringContaining('square to the page') })
    expect(rectangularRoomFromDocument(l, 'page_1', { x: 9000, y: 9000 })).toMatchObject({ ok: false })
  })
})

describe('input', () => {
  it('accepts the sample', () => expect(validateCfdRoom(room)).toEqual([]))

  it('names what is missing and takes nothing as zero', () => {
    const errors = validateCfdRoom({ name: 'x', widthMm: 4000, depthMm: 3000, inlet: { wall: 'left' }, heat: { floor: still } }).join('\n')
    for (const what of ['height', 'Inlet offset', 'Outlet is missing', 'airflow is missing', 'Supply air temperature', 'Heat boundary of ceiling']) expect(errors).toContain(what)
  })

  it('never takes a capacity for an airflow', () => {
    const inlet = { ...room.inlet, airflow: { value: 12000, unit: 'btu/h' } }
    expect(validateCfdRoom({ ...room, inlet }).join()).toContain('capacity, not an airflow')
    expect(() => buildOpenFoamCase({ ...room, inlet: { ...room.inlet, airflow: undefined as never } })).toThrow(CfdInputError)
  })

  it('refuses openings off their wall or over one another, and sizes out of bounds', () => {
    expect(validateCfdRoom({ ...room, outlet: { ...room.outlet, offsetMm: 2500 } }).join()).toContain('past the end')
    expect(validateCfdRoom({ ...room, outlet: { ...room.inlet } }).join()).toContain('overlap')
    expect(validateCfdRoom({ ...room, widthMm: Number.NaN }).join()).toContain('width')
    expect(() => buildOpenFoamCase({ ...room, widthMm: 20000, depthMm: 20000, heightMm: 8000, cellSizeMm: 50 })).toThrow(/cells/)
    expect(() => buildOpenFoamCase({ ...room, inlet: { ...room.inlet, airflow: { value: 4, unit: 'm3/s' } } })).toThrow(/Supply speed/)
  })
})

describe('the case', () => {
  const c = buildOpenFoamCase(room)

  it('puts the openings exactly on faces', () => {
    expect(c.mesh.z).toContain(2.1)
    expect(c.mesh.y).toContain(1.1)
    expect(c.mesh.y).toContain(1.9)
    expect(c.mesh.cells).toBe((c.mesh.x.length - 1) * (c.mesh.y.length - 1) * (c.mesh.z.length - 1))
    expect(c.mesh.inletFaces).toBe(8)
    expect(c.mesh.outletFaces).toBe(8)
  })

  it('takes the supply speed from the airflow and the inlet area', () => {
    expect(c.flowM3s).toBeCloseTo(0.14158, 4)
    expect(c.inletSpeedMs).toBeCloseTo(c.flowM3s / 0.08, 10)
    expect(c.files['0/U']).toMatch(/inlet \{ type fixedValue; value uniform \(1\.7698029\d* 0 0\)/)
    expect(c.files['0/T']).toContain('value uniform 293.15')
  })

  it('puts heat in as a source of exactly its watts', () => {
    expect(c.files['constant/fvOptions']).toContain(`T (${Number((100 / (1.2 * 1005)).toPrecision(10))} 0)`)
    expect(c.files['system/topoSetDict']).toContain('heat_right')
    expect(c.energyCheckable).toBe(true)
  })

  it('leaves the temperature out of the targets when nothing differs from the supply', () => {
    const flat = buildOpenFoamCase({ ...room, heat: { ...room.heat, right: still } })
    expect(flat.files['system/fvSolution']).not.toContain('T 2e-4')
    expect(flat.files['system/topoSetDict']).toBeUndefined()
  })

  it('states its assumptions, a horizontal jet among them', () => {
    expect(c.assumptions.join()).toContain('not validated')
    expect(c.assumptions.join()).toContain('horizontal')
  })
})

/** Texts as the solver writes them, for a run of `c` that is all right. */
function written(c: CfdCase, outletK: number, outflow = c.flowM3s) {
  const list = (values: number[]) => `nonuniform List<scalar> ${values.length}(${values.join(' ')})`
  const faces = (n: number, v: number) => list(Array.from({ length: n }, () => v))
  const phi = `boundaryField\n{\n    inlet\n    {\n        type calculated;\n        value ${faces(c.mesh.inletFaces, -c.flowM3s / c.mesh.inletFaces)};\n    }\n    outlet\n    {\n        type calculated;\n        value ${faces(c.mesh.outletFaces, outflow / c.mesh.outletFaces)};\n    }\n}\n`
  const T = `boundaryField\n{\n    outlet\n    {\n        type inletOutlet;\n        value uniform ${outletK};\n    }\n}\n`
  return { phi, T }
}
const header = 'Build  : OPENFOAM=1912 patch=200626\nTime = 10\nDILUPBiCGStab:  Solving for Ux, Initial residual = 1e-05, Final residual = 1e-07, No Iterations 1\n'
const goodLog = `${header}\nSIMPLE solution converged in 10 iterations\n\nEnd\n`
const meshLog = (cells: number) => `Mesh stats\n    cells:            ${cells}\nMesh OK.\n`

describe('reading and judging a run', () => {
  const c = buildOpenFoamCase(room)
  const warm = 293.15 + 100 / (1.2 * 1005 * c.flowM3s)
  const judge = (solver: string, mesh = meshLog(c.mesh.cells), fields = written(c, warm)) => judgeCfdRun(c, cfdChecks(c, { checkMesh: mesh, solver }, fields))

  it('reads the log', () => {
    expect(parseSolverLog(goodLog)).toMatchObject({ version: '1912 patch 200626', solverConverged: true, ended: true, fatal: null, iterations: 10, residuals: { Ux: 1e-5 } })
    expect(parseSolverLog('--> FOAM FATAL ERROR: \nbad thing\n').fatal).toContain('bad thing')
    expect(parseCheckMesh('Failed 2 mesh checks.')).toMatchObject({ ok: false })
  })

  it('believes a run only when everything agrees', () => {
    expect(judge(goodLog)).toEqual({ status: 'converged', reasons: [] })
  })

  it('flags what does not', () => {
    expect(judge(`${header}End\n`)).toMatchObject({ status: 'unconverged', reasons: [expect.stringContaining('Residual')] })
    expect(judge(goodLog, undefined, written(c, warm, c.flowM3s * 1.01)).reasons.join()).toContain('Mass balance')
    expect(judge(goodLog, undefined, written(c, warm + 1)).reasons.join()).toContain('Heat balance')
    expect(judge(goodLog, undefined, { phi: '', T: '' }).status).toBe('unconverged')
    expect(judge(`${header}`).status).toBe('failed')
    expect(judge(goodLog, 'Failed 1 mesh checks.').status).toBe('failed')
    expect(judge(goodLog, meshLog(3)).status).toBe('failed')
  })

  it('reads fields, and refuses ones cut short or not numbers', () => {
    expect(parseFoamField('internalField   uniform (0 0 1);', 2)).toEqual([[0, 0, 1], [0, 0, 1]])
    expect(parseFoamField('internalField   nonuniform List<scalar> \n2\n(\n290\n291\n)\n;', 2)).toEqual([[290], [291]])
    expect(() => parseFoamField('internalField nonuniform List<scalar> \n3\n(\n1\n2\n3\n)\n;', 2)).toThrow()
    expect(() => parseFoamField('internalField uniform nan;', 1)).toThrow()
    expect(parsePatchValues('boundaryField\n{\n    outlet\n    {\n        type zeroGradient;\n    }\n}', 'outlet', 2)).toBeNull()
  })
})

describe('nothing made up', () => {
  const c = buildOpenFoamCase(room)

  it('refuses a field list that ends early instead of reading zeros', () => {
    expect(() => parseFoamField('internalField nonuniform List<scalar> \n2\n(\n290\n)\n;', 2)).toThrow()
    expect(() => parseFoamField('internalField nonuniform List<scalar> \n2\n(\n290\n29', 2)).toThrow()
    expect(() => parseFoamField('internalField nonuniform List<vector> \n2\n(\n(1 0 0)\n(1 0)\n)\n;', 2)).toThrow()
    expect(parseFoamField('internalField nonuniform List<scalar> 2(290 291);', 2)).toEqual([[290], [291]])
    expect(parsePatchValues('boundaryField\n{\n    outlet\n    {\n        value nonuniform List<scalar> 1();\n    }\n}', 'outlet', 1)).toBeNull()
  })

  it('sees a crash in a log that also says it traps floating point exceptions', () => {
    expect(parseSolverLog('trapFpe: Floating point exception trapping enabled (FOAM_SIGFPE).\nTime = 3\nEnd\n').fatal).toBeNull()
    expect(parseSolverLog('trapFpe: Floating point exception trapping enabled (FOAM_SIGFPE).\nTime = 3\nFloating point exception (core dumped)\n').fatal).toBe('The solver crashed')
  })

  it('says it is the inlet flow that is wrong when in and out agree', () => {
    const short = written({ ...c, flowM3s: c.flowM3s * 0.9 }, 293.15, c.flowM3s * 0.9)
    const reasons = judgeCfdRun(c, cfdChecks(c, { checkMesh: meshLog(c.mesh.cells), solver: goodLog }, short)).reasons.join()
    expect(reasons).toContain('airflow asked for')
    expect(reasons).not.toContain('0.00%')
  })

  it('counts the discharge angle in the jet speed', () => {
    const angled = (deg: number) => buildOpenFoamCase({ ...room, inlet: { ...room.inlet, downAngleDeg: deg } })
    expect(angled(60).inletSpeedMs).toBeCloseTo(2 * c.inletSpeedMs, 6)
    // 4.4 m/s through the face is 17 m/s along a jet 75 degrees down; 6 m/s is 23.
    expect(() => buildOpenFoamCase({ ...room, inlet: { ...room.inlet, airflow: { value: 0.48, unit: 'm3/s' }, downAngleDeg: 75 } })).toThrow(/Supply speed/)
  })

  it('refuses heat that the airflow cannot carry at any room temperature', () => {
    const trickle = { ...room.inlet, airflow: { value: 1, unit: 'L/s' as const } }
    expect(validateCfdRoom({ ...room, inlet: trickle, heat: { ...room.heat, right: { kind: 'heat', watts: 1000 } } }).join()).toContain('would leave at')
    expect(validateCfdRoom(room)).toEqual([])
  })

  const uniformSlice = (spread: number) => sliceFields({ cells: 8, cellSizeMm: 500, x: [0, 1, 2], y: [0, 1, 2], z: [0, 1, 2], inletFaces: 1, outletFaces: 1 }, Array.from({ length: 8 }, () => [0, 0, 0]), Array.from({ length: 8 }, (_, n) => [293.15 + n * spread]), 1000)
  const result: CfdResult = {
    scenario: 'a\u000bb',
    status: 'converged',
    reasons: [],
    solver: { name: 'buoyantBoussinesqSimpleFoam', version: '1912', packageVersion: null },
    checks: { mesh: null, log: null, mass: null, energy: null, outletTemperatureC: null },
    slice: uniformSlice(1e-9),
    inlet: room.inlet,
    outlet: room.outlet,
    flowM3s: 0.14,
    inletSpeedMs: 1.8,
    supplyTemperatureC: 20,
    cells: 8,
    assumptions: [],
  }

  it('does not paint round-off as hot and cold', () => {
    const cells = [...renderCfdSliceSvg(result).matchAll(/<rect x="[^"]+" y="[^"]+" width="280[^"]*" height="[^"]+" fill="([^"]+)"/g)].map((m) => m[1])
    expect(cells).toHaveLength(4)
    expect(new Set(cells).size).toBe(1)
  })

  it('writes every reason whole, no control characters, and whether heat was checked', () => {
    const reasons = ['Residual targets not reached in 3000 iterations', 'Mass balance off by 0.21% of the supply airflow', 'Heat balance off by -28 W, the last reason']
    const svg = renderCfdSliceSvg({ ...result, status: 'unconverged', reasons })
    expect(svg).toContain('the last reason')
    expect(svg).not.toContain('\u000b')
    expect(renderCfdSliceSvg(result)).toContain('heat balance not checked')
  })

  it('claims no package version for an OpenFOAM that is not the package', () => {
    const bin = mkdtempSync(join(tmpdir(), 'homeos-fake-'))
    for (const tool of ['blockMesh', 'topoSet', 'checkMesh', 'buoyantBoussinesqSimpleFoam']) {
      writeFileSync(join(bin, tool), '#!/bin/sh\n')
      chmodSync(join(bin, tool), 0o755)
    }
    expect(detectOpenFoam({ PATH: bin })!.packageVersion).toBeNull()
    rmSync(bin, { recursive: true, force: true })
  })
})

describe('slice and picture', () => {
  const mesh = { cells: 8, cellSizeMm: 500, x: [0, 1, 2], y: [0, 1, 2], z: [0, 1, 2], inletFaces: 1, outletFaces: 1 }
  // Cell n = i + 2 (j + 2 k): temperature says which.
  const T = Array.from({ length: 8 }, (_, n) => [273.15 + n])
  const U = Array.from({ length: 8 }, () => [1, 2, 0])

  it('turns the case over into the plan and interpolates between layers', () => {
    const slice = sliceFields(mesh, U, T, 1000)
    // The top row of the plan is the far row of the case (j = 1), halfway between k = 0 and k = 1.
    expect(slice.temperatureC.map((row) => row.map(Math.round))).toEqual([[4, 5], [2, 3]])
    expect(slice.v[0][0]).toBe(-2)
    expect(slice.speed[0][0]).toBeCloseTo(Math.hypot(1, 2))
    expect(() => sliceFields(mesh, U, T, 2500)).toThrow(CfdInputError)
    expect(() => sliceFields(mesh, U.slice(1), T, 1000)).toThrow()
  })

  const result: CfdResult = {
    scenario: room.name,
    status: 'unconverged',
    reasons: ['Residual targets not reached'],
    solver: { name: 'buoyantBoussinesqSimpleFoam', version: '1912', packageVersion: null },
    checks: { mesh: null, log: null, mass: null, energy: null, outletTemperatureC: null },
    slice: sliceFields(mesh, U, T, 1000),
    inlet: room.inlet,
    outlet: room.outlet,
    flowM3s: 0.14,
    inletSpeedMs: 1.8,
    supplyTemperatureC: 20,
    cells: 8,
    assumptions: [],
  }

  it('says units, scenario, solver and that it did not converge', () => {
    const svg = renderCfdSliceSvg(result)
    for (const part of ['°C', 'Sample study &#60;warm wall&#62;', 'buoyantBoussinesqSimpleFoam, OpenFOAM 1912', 'NOT CONVERGED', 'Residual targets', '1000 mm']) expect(svg).toContain(part)
    expect(renderCfdSliceSvg({ ...result, status: 'converged', reasons: [] }, { quantity: 'speed' })).toContain('m/s')
    expect(() => renderCfdSliceSvg({ ...result, status: 'failed', slice: null })).toThrow(/nothing to draw/)
  })
})

describe.skipIf(!detectOpenFoam())('with OpenFOAM installed', () => {
  it('converges the sample, keeping mass and heat', { timeout: 300_000 }, async () => {
    const r = await runCfd(room)
    expect(r.reasons).toEqual([])
    expect(r.status).toBe('converged')
    expect(r.solver.version).toMatch(/^1912|^\d+/)
    expect(r.checks.mass!.imbalance).toBeLessThan(0.001)
    expect(Math.abs(r.checks.energy!.errorW)).toBeLessThan(5)
    const t = r.slice!.temperatureC.flat()
    expect(Math.min(...t)).toBeGreaterThanOrEqual(19.99)
    expect(Math.max(...t)).toBeLessThan(30)
  })

  it('numbers the cells as the mesh does: the jet is where the inlet is', { timeout: 300_000 }, async () => {
    // An inlet near the top of the left wall of the plan, so that a slice turned over would miss it.
    const r = await runCfd({ ...room, maxIterations: 30, inlet: { ...room.inlet, offsetMm: 200 } }, { sliceHeightMm: 2150 })
    const { u, yMm } = r.slice!
    u.forEach((row, i) => {
      const middle = (yMm[i] + yMm[i + 1]) / 2
      if (middle > 200 && middle < 1000) expect(row[0]).toBeGreaterThan(1)
      else if (middle > 1400) expect(Math.abs(row[0])).toBeLessThan(0.5)
    })
  })

  it('writes the case where asked, a relative folder or one with spaces', { timeout: 300_000 }, async () => {
    const base = mkdtempSync(join(tmpdir(), 'homeos cfd test '))
    for (const dir of [join(base, 'my case'), relative(process.cwd(), join(base, 'rel'))]) {
      const r = await runCfd({ ...room, maxIterations: 10 }, { dir })
      expect(r.status).toBe('unconverged')
      expect(existsSync(join(dir, 'log.blockMesh'))).toBe(true)
    }
    await expect(runCfd(room, { timeoutMs: Number.NaN })).rejects.toThrow(RangeError)
    rmSync(base, { recursive: true, force: true })
  })

  it('flags a run stopped early and one that runs out of time', { timeout: 300_000 }, async () => {
    const early = await runCfd({ ...room, maxIterations: 20 })
    expect(early.status).toBe('unconverged')
    expect(renderCfdSliceSvg(early)).toContain('NOT CONVERGED')
    const late = await runCfd(room, { timeoutMs: 1 })
    expect(late.status).toBe('failed')
    expect(late.slice).toBeNull()
  })
})
