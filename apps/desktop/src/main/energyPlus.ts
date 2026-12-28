import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { cleanupRun, runEnergyPlus } from '@opencalque/homeos/node/energyplus-run'
import type { EnergyPlusOutcome, EnergyPlusSetup } from '../../../web/src/platformHomeos'

/*
 * Runs EnergyPlus for the desktop app. The program and the weather file are only ever those the
 * person picked in a dialog of the system's, kept here: the window names neither, so nothing in a
 * drawing can. The model the window sends may hold only the kinds of object HomeOS writes: others
 * of EnergyPlus read files or run Python plugins.
 *
 * No Electron here, so that it is tested with the real program where there is one (energyPlus.test.ts).
 */

export interface EnergyPlusHost {
  /** Where the two paths are kept. */
  file: string
  /** The system's file dialog; null when cancelled. */
  pick(kind: 'executable' | 'weather', title: string): Promise<string | null>
  /** Where each run's own folder is made. */
  scratchDir?: string
}

/** The object types `generateEpjson` writes (packages/homeos/src/energyplus.ts). */
export const ALLOWED_OBJECTS = new Set([
  'Version',
  'Building',
  'GlobalGeometryRules',
  'Timestep',
  'SimulationControl',
  'Site:Location',
  'RunPeriod',
  'SizingPeriod:DesignDay',
  'Site:GroundTemperature:BuildingSurface',
  'Material',
  'Construction',
  'Construction:AirBoundary',
  'WindowMaterial:SimpleGlazingSystem',
  'ScheduleTypeLimits',
  'Schedule:Constant',
  'BuildingSurface:Detailed',
  'FenestrationSurface:Detailed',
  'Zone',
  'ZoneInfiltration:DesignFlowRate',
  'People',
  'Lights',
  'ElectricEquipment',
  'ThermostatSetpoint:DualSetpoint',
  'ZoneControl:Thermostat',
  'ZoneHVAC:IdealLoadsAirSystem',
  'ZoneHVAC:EquipmentList',
  'ZoneHVAC:EquipmentConnections',
  'Output:Variable',
  'Output:VariableDictionary',
])

const MAX_MODEL = 20_000_000
const MAX_ERROR_TEXT = 500_000

export function createEnergyPlus(host: EnergyPlusHost) {
  let kept: { executable?: string; version?: string; weather?: string } = {}
  try {
    const stored = JSON.parse(readFileSync(host.file, 'utf8'))
    for (const key of ['executable', 'version', 'weather'] as const) if (typeof stored?.[key] === 'string') kept[key] = stored[key]
  } catch {
    // Nothing chosen yet.
  }
  let running: AbortController | null = null
  const keep = () => writeFile(host.file, JSON.stringify(kept))
  const setup = (): EnergyPlusSetup => ({
    executable: kept.executable ? { path: kept.executable, version: kept.version ?? '' } : null,
    weather: kept.weather ? { name: basename(kept.weather) } : null,
  })

  return {
    setup: async () => setup(),

    async chooseExecutable(title: string): Promise<{ setup: EnergyPlusSetup; rejected?: string }> {
      const path = await host.pick('executable', title)
      if (!path) return { setup: setup() }
      // Asked its version before it is kept: another program is refused.
      const version = await new Promise<string>((done) =>
        execFile(path, ['--version'], { timeout: 30_000, windowsHide: true }, (error, stdout) => done(error ? '' : stdout.trim())),
      )
      if (!version.startsWith('EnergyPlus')) return { setup: setup(), rejected: basename(path) }
      kept = { ...kept, executable: path, version: version.split('\n')[0] }
      await keep()
      return { setup: setup() }
    },

    async chooseWeather(title: string): Promise<{ setup: EnergyPlusSetup }> {
      const path = await host.pick('weather', title)
      if (path && extname(path).toLowerCase() === '.epw') {
        kept.weather = path
        await keep()
      }
      return { setup: setup() }
    },

    async run(epjson: unknown, onLine?: (line: string) => void): Promise<EnergyPlusOutcome> {
      const not = (code: EnergyPlusOutcome['code'], reason: string): EnergyPlusOutcome => ({ status: 'failed', code, reason, version: null, warnings: null, severeErrors: null, errorText: null, results: null })
      if (running) return not('busy', 'A run is already going')
      if (!kept.executable) return not('noExecutable', 'No EnergyPlus program has been chosen')
      if (!epjson || typeof epjson !== 'object' || Array.isArray(epjson) || Object.keys(epjson).some((type) => !ALLOWED_OBJECTS.has(type))) return not('refused', 'This is not a model HomeOS wrote')
      if (JSON.stringify(epjson).length > MAX_MODEL) return not('refused', 'The model is too large')
      const designDay = 'SizingPeriod:DesignDay' in epjson
      if (!designDay && !kept.weather) return not('noWeather', 'No weather file has been chosen')
      const controller = new AbortController()
      running = controller
      try {
        const run = await runEnergyPlus({
          executable: kept.executable,
          input: epjson,
          ...(designDay ? {} : { weatherFile: kept.weather }),
          scratchDir: host.scratchDir,
          timeoutMs: 30 * 60_000,
          signal: controller.signal,
          onOutput: onLine,
        })
        await cleanupRun(run).catch(() => {})
        const { status, reason, version, warnings, severeErrors, errorText, results } = run
        return { status, reason, version, warnings, severeErrors, errorText: errorText?.slice(-MAX_ERROR_TEXT) ?? null, results }
      } catch (error) {
        return not(undefined, (error as Error).message)
      } finally {
        running = null
      }
    },

    cancel: () => running?.abort(),
  }
}
