import type { EnergyPlusResults } from '@opencalque/homeos/energyplus'
import type { HaAttributes, HaErrorKind, HaRecord } from '@opencalque/homeos/ha'

/* The desktop app's HomeOS capabilities, part of `Platform`; types only, which the main process reads too. */

export interface HomeAssistantSettings {
  url: string
  hasToken: boolean
  /** False where the system cannot encrypt: a token is then kept only until the app closes. */
  canKeepToken: boolean
}

/** `message` is in English, from the connector; `kind` says what went wrong. */
export type HomeAssistantReply<T> = ({ ok: true } & T) | { ok: false; kind: HaErrorKind | 'refused' | 'busy'; message: string }

export interface HomeAssistantProgress {
  entity: string
  done: number
  total: number
  records: number
}

export interface HomeAssistantEntity {
  id: string
  name: string | null
  state: string
  unit: string | null
  /** The few attributes read (`HaAttributes`); a thermostat's carry the server's temperature unit. */
  attributes?: HaAttributes
  /** ISO 8601, when the state was last written. */
  lastUpdated?: string | null
}

export interface HomeAssistantLink {
  settings(): Promise<HomeAssistantSettings>
  /** An empty address forgets both; a token left out is kept (for the same server only), an empty one forgotten. */
  save(input: { url: string; token?: string }): Promise<HomeAssistantReply<{ settings: HomeAssistantSettings }>>
  test(): Promise<HomeAssistantReply<{ version: string | null }>>
  entities(): Promise<HomeAssistantReply<{ entities: HomeAssistantEntity[]; skipped: number }>>
  /** Raw recorder history of the entities between two ISO 8601 times. */
  history(request: { entityIds: string[]; start: string; end: string }, onProgress?: (progress: HomeAssistantProgress) => void): Promise<HomeAssistantReply<{ records: HaRecord[]; skipped: number }>>
  cancel(): void
}

export interface EnergyPlusSetup {
  executable: { path: string; version: string } | null
  weather: { name: string } | null
}

export interface EnergyPlusOutcome {
  status: 'ok' | 'failed' | 'timeout' | 'cancelled'
  /** Why the app did not start a run at all. */
  code?: 'noExecutable' | 'noWeather' | 'refused' | 'busy'
  /** In English, from the runner or EnergyPlus. */
  reason?: string
  version: string | null
  warnings: number | null
  severeErrors: number | null
  /** eplusout.err, its end when very long. */
  errorText: string | null
  results: EnergyPlusResults | null
}

export interface EnergyPlusLink {
  setup(): Promise<EnergyPlusSetup>
  /** `rejected` names a file that did not answer as EnergyPlus. */
  chooseExecutable(title: string): Promise<{ setup: EnergyPlusSetup; rejected?: string }>
  chooseWeather(title: string): Promise<{ setup: EnergyPlusSetup }>
  /** Runs an epJSON model HomeOS wrote; `onLine` hears what EnergyPlus prints. */
  run(epjson: object, onLine?: (line: string) => void): Promise<EnergyPlusOutcome>
  cancel(): void
}
