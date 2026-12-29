import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { checkHaUrl, HaClient, HaError, parseHaTime, type HaFetch, type HaRecord } from '@opencalque/homeos/ha'
import type { HomeAssistantProgress, HomeAssistantReply, HomeAssistantSettings, HomeAssistantLink } from '../../../web/src/platformHomeos'

/*
 * The desktop app's read-only link to Home Assistant. The request is made here, so that no CORS
 * setting is needed, and the token stays here: the window hands it over once, when it is typed, and
 * can never read it back. All the window can ask for are `HaClient`'s reads, at the one address
 * saved: there is no way through it to another path or method. A token is kept for one origin, and
 * dropped when the address moves to another; an address not on this computer is saved only once the
 * person has agreed to it in a dialog of the system's.
 *
 * No Electron here, so that it is tested against a fake server (homeAssistant.test.ts).
 */

export interface HomeAssistantHost {
  /** Where the address and the encrypted token are kept. */
  file: string
  canEncrypt(): boolean
  encrypt(text: string): string
  decrypt(text: string): string
  fetch: HaFetch
  /** Asks the person whether a token may be sent to this address (not asked for one on this computer). */
  allow(url: string): Promise<boolean>
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]']
export const MAX_ENTITIES = 100
export const MAX_RECORDS = 300_000
const MAX_DAYS = 366

interface Kept {
  url?: string
  /** base64 of the encrypted token */
  token?: string
}

export function createHomeAssistant(host: HomeAssistantHost) {
  let kept: Kept = {}
  try {
    const stored = JSON.parse(readFileSync(host.file, 'utf8'))
    if (typeof stored?.url === 'string') kept = { url: stored.url, ...(typeof stored.token === 'string' ? { token: stored.token } : {}) }
  } catch {
    // Nothing set up yet.
  }
  // Where the system cannot encrypt, the token is held here until the app closes, and never written.
  let held: string | null = null
  let running: AbortController | null = null

  const token = (): string | null => {
    if (held) return held
    if (!kept.token || !host.canEncrypt()) return null
    try {
      return host.decrypt(kept.token)
    } catch {
      return null
    }
  }
  const settings = (): HomeAssistantSettings => ({ url: kept.url ?? '', hasToken: token() !== null, canKeepToken: host.canEncrypt() })

  const failure = (error: unknown): HomeAssistantReply<never> => {
    const secret = token()
    const message = String((error as Error)?.message ?? error)
    return { ok: false, kind: error instanceof HaError ? error.kind : 'network', message: secret ? message.split(secret).join('[token]') : message }
  }
  const client = (retries: number) => {
    const secret = token()
    if (!kept.url || !secret) throw new HaError('config', 'No address or no access token has been saved')
    return new HaClient({ url: kept.url, token: secret, fetch: host.fetch, retries, now: host.now, sleep: host.sleep })
  }

  return {
    settings: async () => settings(),

    async save(input: { url?: unknown; token?: unknown }): Promise<HomeAssistantReply<{ settings: HomeAssistantSettings }>> {
      try {
        if (typeof input?.url !== 'string' || (input.token !== undefined && typeof input.token !== 'string')) throw new HaError('config', 'An address is needed')
        const given = typeof input.token === 'string' ? input.token.trim() : undefined
        if (given && !/^\S+$/.test(given)) throw new HaError('config', 'The access token has spaces in it')
        running?.abort()
        if (!input.url.trim()) {
          kept = {}
          held = null
        } else {
          const url = checkHaUrl(input.url.trim())
          const same = !!kept.url && new URL(kept.url).origin === new URL(url).origin
          if (!same && !LOOPBACK.includes(new URL(url).hostname) && !(await host.allow(url))) return { ok: false, kind: 'refused', message: `Connecting to ${url} was not allowed` }
          // A token is for the server it was typed for.
          if (!same) {
            held = null
            delete kept.token
          }
          kept = { ...kept, url }
          if (given !== undefined) {
            held = given && !host.canEncrypt() ? given : null
            if (given && host.canEncrypt()) kept.token = host.encrypt(given)
            else delete kept.token
          }
        }
        await writeFile(host.file, JSON.stringify(kept))
        return { ok: true, settings: settings() }
      } catch (error) {
        return failure(error)
      }
    },

    async test(): Promise<HomeAssistantReply<{ version: string | null }>> {
      try {
        const result = await client(1).testConnection()
        return result.ok ? { ok: true, version: result.version } : failure(new HaError(result.kind, result.message))
      } catch (error) {
        return failure(error)
      }
    },

    async entities(): ReturnType<HomeAssistantLink['entities']> {
      try {
        const ha = client(1)
        const { states, skipped } = await ha.listStates()
        // A thermostat's figures name no unit: it is the server's. Unknown if the server will not say.
        const thermostat = (id: string) => id.startsWith('climate.') || id.startsWith('water_heater.')
        const unit = states.some((s) => thermostat(s.entity_id) && s.attributes) ? await ha.temperatureUnit().catch(() => null) : null
        return {
          ok: true,
          skipped,
          entities: states.map((s) => {
            const attributes = unit && thermostat(s.entity_id) && s.attributes ? { ...s.attributes, temperature_unit: unit } : s.attributes
            return { id: s.entity_id, name: s.friendly_name, state: s.state, unit: s.unit, lastUpdated: s.last_updated, ...(attributes ? { attributes } : {}) }
          }),
        }
      } catch (error) {
        return failure(error)
      }
    },

    async history(
      request: { entityIds?: unknown; start?: unknown; end?: unknown },
      onProgress?: (progress: HomeAssistantProgress) => void,
    ): Promise<HomeAssistantReply<{ records: HaRecord[]; skipped: number }>> {
      if (running) return { ok: false, kind: 'busy', message: 'A sync is already running' }
      const controller = new AbortController()
      running = controller
      try {
        const { entityIds, start, end } = request ?? {}
        if (!Array.isArray(entityIds) || !entityIds.every((id) => typeof id === 'string') || typeof start !== 'string' || typeof end !== 'string') throw new HaError('config', 'Entities and a date range are needed')
        const ids = [...new Set<string>(entityIds)]
        if (ids.length > MAX_ENTITIES) throw new HaError('config', `At most ${MAX_ENTITIES} entities at a time`)
        const from = parseHaTime(start)
        const to = parseHaTime(end)
        if (from === null || to === null || to <= from) throw new HaError('config', 'The date range is not valid')
        const days = (to - from) / 86_400e6
        if (days > MAX_DAYS) throw new HaError('config', `At most ${MAX_DAYS} days at a time`)
        const total = ids.length * Math.ceil(days)
        const records: HaRecord[] = []
        let skipped = 0
        let done = 0
        for await (const chunk of client(3).history({ entityIds: ids, start, end, signal: controller.signal })) {
          for (const record of chunk.records) records.push(record)
          skipped += chunk.skipped
          if (records.length > MAX_RECORDS) throw new HaError('config', `More than ${MAX_RECORDS} readings: choose fewer entities or a shorter range`)
          onProgress?.({ entity: chunk.entityId, done: ++done, total, records: records.length })
        }
        return { ok: true, records, skipped }
      } catch (error) {
        return failure(error)
      } finally {
        if (running === controller) running = null
      }
    },

    cancel: () => running?.abort(),
  }
}
