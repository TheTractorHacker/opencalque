/**
 * Runs EnergyPlus (Node only). The executable is the caller's, or `ENERGYPLUS_EXE`; nothing is
 * searched for. A run that does not complete is reported as such, with its error file, and no
 * results are read from it.
 */
import { spawn } from 'node:child_process'
import { access, constants, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { parseEnergyPlusCsv, type EnergyPlusResults } from '../energyplus'

export interface RunOptions {
  /** An epJSON object, or the path of an .idf or .epJSON file. */
  input: object | string
  /** An EPW file, for a run over a weather file. */
  weatherFile?: string
  executable?: string
  /** Where the run's own directory is made; left out, the system's temporary directory. */
  scratchDir?: string
  /** Default 10 minutes. */
  timeoutMs?: number
  signal?: AbortSignal
  /** Given each line EnergyPlus prints during the run, as it comes. */
  onOutput?: (line: string) => void
}

export type RunStatus = 'ok' | 'failed' | 'timeout' | 'cancelled'

export interface RunResult {
  status: RunStatus
  /** Why it is not 'ok'. */
  reason?: string
  /** What `--version` said. */
  version: string | null
  exitCode: number | null
  /** The run's directory, kept for inspection: remove it with `cleanupRun`. */
  dir: string
  errorFile: string | null
  /** The whole of eplusout.err, or null when EnergyPlus wrote none. */
  errorText: string | null
  warnings: number | null
  severeErrors: number | null
  /** Only when 'ok' and the model asked for output variables. */
  results: EnergyPlusResults | null
}

export const cleanupRun = (run: RunResult) => rm(run.dir, { recursive: true, force: true })

const read = (path: string) => readFile(path, 'utf8').catch(() => null)

interface Exit {
  code: number | null
  output: string
  stopped: 'timeout' | 'cancelled' | null
}

function launch(executable: string, args: string[], cwd: string, timeoutMs: number, signal?: AbortSignal, onOutput?: (line: string) => void): Promise<Exit> {
  return new Promise((done, fail) => {
    // Its own process group, so that what it starts (ReadVarsESO) is stopped with it.
    const child = spawn(executable, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    let output = ''
    let pending = ''
    let stopped: Exit['stopped'] = null
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-20000)
      if (!onOutput) return
      const lines = (pending + chunk.toString()).split(/\r?\n/)
      pending = (lines.pop() ?? '').slice(-2000)
      for (const line of lines) if (line.trim()) onOutput(line.trim())
    }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    const stop = (why: 'timeout' | 'cancelled') => {
      stopped ??= why
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      } catch {
        // It ended by itself in the meantime.
      }
    }
    const timer = setTimeout(() => stop('timeout'), timeoutMs)
    const abort = () => stop('cancelled')
    signal?.addEventListener('abort', abort, { once: true })
    // Aborted before it was listened to: no event will come.
    if (signal?.aborted) abort()
    const finish = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    child.on('error', (error) => {
      finish()
      fail(error)
    })
    child.on('close', (code) => {
      finish()
      done({ code, output, stopped })
    })
  })
}

export async function runEnergyPlus(options: RunOptions): Promise<RunResult> {
  const given = options.executable ?? process.env.ENERGYPLUS_EXE
  if (!given) throw new Error('No EnergyPlus executable: pass `executable` or set ENERGYPLUS_EXE.')
  // Absolute: it is started from the run's directory, not from here.
  const executable = resolve(given)
  await access(executable, constants.X_OK).catch(() => {
    throw new Error(`EnergyPlus executable not found or not executable: ${executable}`)
  })
  if (options.weatherFile)
    await access(options.weatherFile, constants.R_OK).catch(() => {
      throw new Error(`Weather file not readable: ${options.weatherFile}`)
    })
  const timeoutMs = options.timeoutMs ?? 600_000
  if (!(timeoutMs > 0)) throw new Error('timeoutMs must be positive.')

  const scratch = resolve(options.scratchDir ?? tmpdir())
  await mkdir(scratch, { recursive: true })
  const dir = await mkdtemp(join(scratch, 'energyplus-'))
  const out = join(dir, 'out')
  const base: RunResult = { status: 'failed', version: null, exitCode: null, dir, errorFile: null, errorText: null, warnings: null, severeErrors: null, results: null }
  if (options.signal?.aborted) return { ...base, status: 'cancelled', reason: 'Cancelled before it started.' }

  let input: string
  if (typeof options.input === 'string') {
    // Copied into the run's directory: EnergyPlus follows an .rvi beside the input, whose paths
    // are relative to it, and then writes no CSV. Files the input names relatively are not copied.
    input = join(dir, extname(options.input).toLowerCase() === '.idf' ? 'in.idf' : 'in.epJSON')
    await copyFile(resolve(options.input), input).catch(() => {
      throw new Error(`Input file not readable: ${basename(options.input as string)}`)
    })
  } else {
    input = join(dir, 'in.epJSON')
    await writeFile(input, JSON.stringify(options.input, null, 1))
  }

  const version = (await launch(executable, ['--version'], dir, 60_000, options.signal)).output.trim() || null
  if (options.signal?.aborted) return { ...base, status: 'cancelled', reason: 'Cancelled before it started.' }
  const args = ['-d', out, '-r', ...(options.weatherFile ? ['-w', resolve(options.weatherFile)] : []), input]
  const exit = await launch(executable, args, dir, timeoutMs, options.signal, options.onOutput)

  const errorFile = join(out, 'eplusout.err')
  const errorText = await read(errorFile)
  // The closing line: the warmup's and sizing's summaries come before it, with counts of their own.
  const summary = /EnergyPlus (?:Completed Successfully|Terminated)[^\n]*?(\d+) Warning; (\d+) Severe Errors/.exec(errorText ?? '')
  const run: RunResult = {
    ...base,
    version,
    exitCode: exit.code,
    errorFile: errorText === null ? null : errorFile,
    errorText,
    warnings: summary ? Number(summary[1]) : null,
    severeErrors: summary ? Number(summary[2]) : null,
  }
  if (exit.stopped) return { ...run, status: exit.stopped, reason: exit.stopped === 'timeout' ? `Stopped after ${timeoutMs} ms.` : 'Cancelled.' }
  const end = await read(join(out, 'eplusout.end'))
  if (exit.code !== 0 || !end?.includes('EnergyPlus Completed Successfully')) {
    const fatal = errorText?.split('\n').filter((l) => /\*\*\s+(Severe|Fatal)\s+\*\*/.test(l)).slice(0, 5).join('\n')
    return { ...run, reason: `EnergyPlus did not complete (exit ${exit.code}).${fatal ? `\n${fatal}` : `\n${exit.output.slice(-1000)}`}` }
  }
  const csv = await read(join(out, 'eplusout.csv'))
  if (csv === null) return { ...run, status: 'ok' }
  try {
    return { ...run, status: 'ok', results: parseEnergyPlusCsv(csv) }
  } catch (error) {
    return { ...run, reason: `The run completed but its results could not be read: ${(error as Error).message}` }
  }
}
