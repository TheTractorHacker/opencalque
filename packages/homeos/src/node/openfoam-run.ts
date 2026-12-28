/**
 * Runs the OpenFOAM case of `../cfd.ts` with an installed OpenFOAM (tested with Ubuntu's 1912
 * package). A run that fails or does not converge is returned flagged, never thrown away silently
 * nor passed off as a result.
 */
import { spawn, execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve as absolute } from 'node:path'
import {
  buildOpenFoamCase,
  cfdChecks,
  CFD_SOLVER,
  judgeCfdRun,
  parseFoamField,
  sliceFields,
  type CfdCase,
  type CfdResult,
  type CfdRoomInput,
  type CfdSlice,
} from '../cfd'

export interface OpenFoam {
  /** The distribution's package version, when it can be asked. */
  packageVersion: string | null
  env: NodeJS.ProcessEnv
}

const TOOLS = ['blockMesh', 'topoSet', 'checkMesh', CFD_SOLVER]

/** The installed OpenFOAM, or null when a tool it takes is not on the PATH. */
export function detectOpenFoam(env: NodeJS.ProcessEnv = process.env): OpenFoam | null {
  const path = (env.PATH ?? '').split(delimiter)
  const found = TOOLS.map((tool) => path.find((dir) => dir && existsSync(join(dir, tool))))
  if (!found.every(Boolean)) return null
  let packageVersion: string | null = null
  // The package's version says nothing about a solver installed elsewhere.
  if (found[TOOLS.indexOf(CFD_SOLVER)] === '/usr/bin')
    try {
      packageVersion = execFileSync('dpkg-query', ['-W', '-f=${Version}', 'openfoam'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null
    } catch {
      // Not a dpkg system, or installed another way: the solver's own header still says its version.
    }
  // Ubuntu's binaries find their settings through this; a sourced OpenFOAM shell has it already.
  const project = env.WM_PROJECT_DIR ?? (existsSync('/usr/share/openfoam/etc/controlDict') ? '/usr/share/openfoam' : undefined)
  return { packageVersion, env: { ...env, ...(project ? { WM_PROJECT_DIR: project } : {}) } }
}

export interface RunCfdOptions {
  /** Where the case is written; it must not exist or be empty. A temporary folder, removed afterwards, when left out. */
  dir?: string
  /** Height of the slice over the floor, in mm. 1100 (a seated head) when left out. */
  sliceHeightMm?: number
  /** Most time for the whole run, in ms, above 0. 10 minutes when left out. */
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
}

/** Writes the files of a case into `dir`. */
export function writeCfdCase(c: CfdCase, dir: string): void {
  for (const [name, text] of Object.entries(c.files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
}

function run(tool: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ ok: boolean; log: string; error?: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    const child = spawn(tool, [...args, '-case', cwd], { cwd, env, timeout: Math.max(1, timeoutMs), killSignal: 'SIGKILL' })
    child.stdout.on('data', (d: Buffer) => chunks.push(d))
    child.stderr.on('data', (d: Buffer) => chunks.push(d))
    const done = (ok: boolean, error?: string) => {
      const log = Buffer.concat(chunks).toString('utf8')
      writeFileSync(join(cwd, `log.${tool}`), log)
      resolve({ ok, log, error })
    }
    child.on('error', (e) => done(false, `${tool} could not be started: ${e.message}`))
    child.on('close', (code, signal) => done(code === 0, code === 0 ? undefined : signal ? `${tool} was stopped (${signal}), out of time or crashed` : `${tool} failed with code ${code}`))
  })
}

function read(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined
}

/**
 * Meshes, checks, solves and reads back one room. Throws only for input it refuses
 * (`CfdInputError`) or when OpenFOAM is not installed; anything that goes wrong in the run comes
 * back as `status: 'failed'` with its reasons.
 */
export async function runCfd(input: CfdRoomInput, options: RunCfdOptions = {}): Promise<CfdResult> {
  const c = buildOpenFoamCase(input)
  const height = options.sliceHeightMm ?? Math.min(1100, input.heightMm)
  if (!(height >= 0 && height <= input.heightMm)) throw new RangeError(`Slice height must be from 0 to ${input.heightMm} mm`)
  const foam = detectOpenFoam(options.env)
  if (!foam) throw new Error(`OpenFOAM is not installed (needs ${TOOLS.join(', ')} on the PATH)`)
  const timeoutMs = options.timeoutMs ?? 600_000
  if (!(Number.isInteger(timeoutMs) && timeoutMs > 0)) throw new RangeError('The time limit must be a whole number of ms above 0')
  if (options.dir && existsSync(options.dir) && readdirSync(options.dir).length) throw new Error(`The case folder is not empty: ${options.dir}`)
  // OpenFOAM strips spaces and quotes out of paths and then works in another folder, so the case is
  // always solved in a temporary folder of a plain name and copied to the asked one afterwards.
  const base = /[\s"']/.test(tmpdir()) ? '/tmp' : absolute(tmpdir())
  const dir = mkdtempSync(join(base, 'homeos-cfd-'))
  try {
    writeCfdCase(c, dir)
    const end = Date.now() + timeoutMs
    const step = (tool: string, args: string[] = []) => run(tool, args, dir, foam.env, end - Date.now())
    const errors: string[] = []
    let checkMesh: string | undefined
    let solver: string | undefined
    const mesh = await step('blockMesh')
    if (!mesh.ok) errors.push(mesh.error!)
    else if (c.files['system/topoSetDict']) {
      const sets = await step('topoSet')
      if (!sets.ok) errors.push(sets.error!)
    }
    if (!errors.length) {
      const checked = await step('checkMesh')
      checkMesh = checked.log
      if (!checked.ok) errors.push(checked.error!)
    }
    if (!errors.length) {
      const solved = await step(CFD_SOLVER)
      solver = solved.log
      if (!solved.ok) errors.push(solved.error!)
    }
    const latest = readdirSync(dir).filter((n) => /^\d+$/.test(n) && n !== '0').sort((a, b) => Number(b) - Number(a))[0]
    const written = (name: string) => (latest ? read(join(dir, latest, name)) : undefined)
    const checks = cfdChecks(c, { checkMesh, solver }, { phi: written('phi'), T: written('T') })
    let { status, reasons } = judgeCfdRun(c, checks)
    if (errors.length) [status, reasons] = ['failed', [...errors, ...reasons]]
    let slice: CfdSlice | null = null
    if (status !== 'failed') {
      try {
        const values = (name: string) => {
          const text = written(name)
          if (text === undefined) throw new Error(`The solver wrote no ${name}`)
          return parseFoamField(text, c.mesh.cells)
        }
        slice = sliceFields(c.mesh, values('U'), values('T'), height)
      } catch (e) {
        ;[status, reasons] = ['failed', [`The result could not be read: ${e instanceof Error ? e.message : String(e)}`]]
      }
    }
    return {
      scenario: input.name,
      status,
      reasons,
      solver: { name: CFD_SOLVER, version: checks.log?.version ?? null, packageVersion: foam.packageVersion },
      checks,
      slice,
      inlet: input.inlet,
      outlet: input.outlet,
      flowM3s: c.flowM3s,
      inletSpeedMs: c.inletSpeedMs,
      supplyTemperatureC: input.inlet.temperatureC,
      cells: c.mesh.cells,
      assumptions: c.assumptions,
    }
  } finally {
    try {
      if (options.dir) cpSync(dir, options.dir, { recursive: true })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
