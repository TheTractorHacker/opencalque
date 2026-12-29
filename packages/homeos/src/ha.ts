/**
 * Read-only Home Assistant connector: states, registries, raw history and long-term statistics.
 *
 * It can only read. Every HTTP request is a GET to a path in `HA_READ_PATHS`, and every WebSocket
 * message has a type in `HA_READ_WS_TYPES`; there is no way to call a service or to change anything.
 * `fetch` and the WebSocket are given by the caller, so this file runs in the editor and in Node.
 *
 * Written from Home Assistant's documented API and tested against a fake server only: it has not
 * been tried against a real Home Assistant.
 */

// ---------------------------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------------------------

/** One observed value. `timestamp` is ISO 8601 in UTC; `unit` is null when none was reported. */
export interface HaRecord {
  entity_id: string
  timestamp: string
  /** as Home Assistant reported it, 'unavailable' and 'unknown' included */
  value: string
  unit: string | null
  /** 'state' for raw history, 'statistic_<field>_<period>' for long-term statistics */
  data_kind: string
  source: 'home-assistant'
}

import { guardFormula, unguardFormula } from './csv'

export const HA_CSV_HEADER = 'entity_id,timestamp,value,unit,data_kind,source'

const csvCell = (raw: string) => {
  const text = guardFormula(raw)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** Records as CSV rows, each ending in a newline; a missing unit is an empty cell */
export function haRecordsToCsvRows(records: readonly HaRecord[]): string {
  return records.map((r) => [r.entity_id, r.timestamp, r.value, r.unit ?? '', r.data_kind, r.source].map(csvCell).join(',') + '\n').join('')
}

/** A whole CSV file: the header and the rows */
export const haRecordsToCsv = (records: readonly HaRecord[]): string => `${HA_CSV_HEADER}\n${haRecordsToCsvRows(records)}`

/** What makes two records the same observation */
export const haRecordKey = (r: Pick<HaRecord, 'entity_id' | 'timestamp' | 'data_kind'>): string => `${r.entity_id}|${r.timestamp}|${r.data_kind}`

/** Reads a CSV written by `haRecordsToCsv`; throws on anything else, a cut off last row included */
export function parseHaCsv(text: string): HaRecord[] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') cell += text[++i]
      else quoted = false
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else if (!(c === '\r' && text[i + 1] === '\n')) cell += c
  }
  if (quoted || cell !== '' || row.length) throw new Error('The CSV ends in the middle of a row')
  const header = rows.shift()?.join(',')
  if (header !== HA_CSV_HEADER) throw new Error(`Not a Home Assistant CSV: the header must be ${HA_CSV_HEADER}`)
  return rows.map((r, i) => {
    if (r.length !== 6 || r[5] !== 'home-assistant') throw new Error(`Malformed CSV row ${i + 2}`)
    const [entity_id, timestamp, value, unit, data_kind] = r.map(unguardFormula)
    return { entity_id, timestamp, value, unit: unit === '' ? null : unit, data_kind, source: 'home-assistant' }
  })
}

// ---------------------------------------------------------------------------------------------
// Time, to the microsecond (Home Assistant stamps states with microseconds)
// ---------------------------------------------------------------------------------------------

const ISO = /^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d(?::\d\d)?)(?:\.(\d+))?(Z|[+-]\d\d:?\d\d)$/

/** Microseconds since 1970 of an ISO 8601 time with a time zone, or null: a time without one is not guessed */
export function parseHaTime(text: unknown): number | null {
  if (typeof text !== 'string') return null
  const m = ISO.exec(text)
  if (!m) return null
  const ms = Date.parse(`${m[1]}T${m[2]}${m[4]}`)
  // Date.parse rolls 30 February over into March
  if (!Number.isFinite(ms) || new Date(`${m[1]}T00:00:00Z`).toISOString().slice(0, 10) !== m[1]) return null
  return ms * 1000 + Number((m[3] ?? '').padEnd(6, '0').slice(0, 6))
}

/** ISO 8601 UTC of microseconds since 1970: milliseconds, and microseconds when there are any */
export function formatHaTime(us: number): string {
  const sub = ((us % 1000) + 1000) % 1000
  const iso = new Date((us - sub) / 1000).toISOString()
  return sub ? iso.replace('Z', `${String(sub).padStart(3, '0')}Z`) : iso
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

export type HaErrorKind = 'config' | 'auth' | 'http' | 'network' | 'timeout' | 'protocol' | 'command' | 'forbidden' | 'abort'

export class HaError extends Error {
  constructor(
    readonly kind: HaErrorKind,
    message: string,
    /** HTTP status, or the WebSocket error code */
    readonly code?: number | string
  ) {
    super(message)
    this.name = kind === 'abort' ? 'AbortError' : 'HaError'
  }
}

// ---------------------------------------------------------------------------------------------
// The read allowlist
// ---------------------------------------------------------------------------------------------

/** The only HTTP paths ever requested, all with GET */
export const HA_READ_PATHS: readonly RegExp[] = Object.freeze([
  /^\/api\/$/,
  /^\/api\/config$/,
  /^\/api\/states$/,
  /^\/api\/history\/period\/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$/
])

/** The only WebSocket message types ever sent; 'auth' is the handshake */
export const HA_READ_WS_TYPES: readonly string[] = Object.freeze([
  'auth',
  'recorder/statistics_during_period',
  'recorder/list_statistic_ids',
  'config/area_registry/list',
  'config/device_registry/list',
  'config/entity_registry/list'
])

/** Throws unless this is an HTTP request the connector may make */
export function assertReadRequest(method: string, path: string): void {
  if (method !== 'GET' || !HA_READ_PATHS.some((p) => p.test(path))) {
    throw new HaError('forbidden', `Refused: ${method} ${path} is not an allowed read`)
  }
}

/** Throws unless this is a WebSocket message the connector may send */
export function assertReadWsMessage(message: { type?: unknown }): void {
  if (typeof message.type !== 'string' || !HA_READ_WS_TYPES.includes(message.type)) {
    throw new HaError('forbidden', `Refused: WebSocket message "${String(message.type)}" is not an allowed read`)
  }
}

// ---------------------------------------------------------------------------------------------
// Where a token may be sent
// ---------------------------------------------------------------------------------------------

/** A loopback, link-local or private address, or a .local, .lan or .home.arpa name. Names are not resolved. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (host.includes(':')) return host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)
  const ip = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host)
  if (ip) {
    const [a, b] = [Number(ip[1]), Number(ip[2])]
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  }
  return host === 'localhost' || /\.(localhost|local|lan|home\.arpa)$/.test(host)
}

/** The server's address without a trailing slash; throws if a token must not be sent there */
export function checkHaUrl(url: string, allowInsecureHttp = false): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new HaError('config', 'The Home Assistant address is not a URL (for example http://homeassistant.local:8123)')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new HaError('config', 'The address must start with http:// or https://')
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new HaError('config', 'The address must not hold a user, password, query or fragment')
  }
  if (parsed.protocol === 'http:' && !allowInsecureHttp && !isPrivateHost(parsed.hostname)) {
    throw new HaError('config', `Refused to send a token unencrypted to ${parsed.hostname}: use https, or allow insecure http explicitly`)
  }
  return (parsed.origin + parsed.pathname).replace(/\/+$/, '')
}

// ---------------------------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------------------------

export interface HaResponse {
  status: number
  headers: { get(name: string): string | null }
  json(): Promise<unknown>
}

export type HaFetch = (url: string, init: { method: 'GET'; headers: Record<string, string>; signal: AbortSignal; redirect: 'error' }) => Promise<HaResponse>

/** The part of a browser's (or Node's) WebSocket that is used */
export interface HaSocket {
  send(data: string): void
  close(): void
  onmessage: ((event: any) => void) | null
  onerror: ((event: any) => void) | null
  onclose: ((event: any) => void) | null
}

export interface HaClientOptions {
  url: string
  /** a long-lived access token; kept in memory only, and never put in a message or a log */
  token: string
  fetch: HaFetch
  /** needed for areas, devices and statistics only */
  webSocket?: (url: string) => HaSocket
  allowInsecureHttp?: boolean
  /** of one request or WebSocket reply; 30 000 by default */
  timeoutMs?: number
  /** after 429, 5xx, a network error or a timeout; 4 by default */
  retries?: number
  /** the first wait, doubled each time, 30 s at most; 500 by default */
  backoffMs?: number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  now?: () => number
}

export interface HaState {
  entity_id: string
  state: string
  unit: string | null
  friendly_name: string | null
  device_class: string | null
  state_class: string | null
  last_updated: string | null
  /** Only the attributes named in `HaAttributes`, and left out when there are none. */
  attributes?: HaAttributes
}

/** The attributes of a state that are read; every other one is dropped. */
export interface HaAttributes {
  /** A thermostat's own reading, and its setpoint; in `temperature_unit`. */
  current_temperature?: number
  temperature?: number
  temperature_unit?: string
  current_humidity?: number
  humidity?: number
  hvac_action?: string
  fan_mode?: string
  /** A fan's speed, 0 to 100. */
  percentage?: number
  /** A fan's: 'forward' or 'reverse'. */
  direction?: string
  /** A fan's: whether its head is swinging. */
  oscillating?: boolean
}

const NUMBER_ATTRIBUTES = ['current_temperature', 'temperature', 'current_humidity', 'humidity', 'percentage'] as const
const TEXT_ATTRIBUTES = ['temperature_unit', 'hvac_action', 'fan_mode', 'direction'] as const

function haAttributes(a: Record<string, unknown>): HaAttributes | undefined {
  const out: HaAttributes = {}
  for (const key of NUMBER_ATTRIBUTES) {
    const v = num(a[key])
    if (v !== null) out[key] = v
  }
  for (const key of TEXT_ATTRIBUTES) {
    const v = text(a[key])
    if (v !== null) out[key] = v
  }
  if (typeof a.oscillating === 'boolean') out.oscillating = a.oscillating
  return Object.keys(out).length ? out : undefined
}

export type HaConnection = { ok: true; version: string | null } | { ok: false; kind: HaErrorKind; message: string }

/** A registry that may be refused or unknown to this server: then why, never an empty list */
export type HaListing<T> = { available: true; items: T[] } | { available: false; reason: string }

export interface HaArea {
  area_id: string
  name: string | null
}
export interface HaDevice {
  id: string
  name: string | null
  area_id: string | null
  manufacturer: string | null
  model: string | null
}
export interface HaEntity {
  entity_id: string
  device_id: string | null
  area_id: string | null
}
export interface HaRegistries {
  areas: HaListing<HaArea>
  devices: HaListing<HaDevice>
  entities: HaListing<HaEntity>
}

/** How far an entity's history has been read */
export interface HaWatermark {
  /** time of the newest record returned, null if none yet */
  last: string | null
  /** the window has been read up to here */
  coveredTo: string
  /** records already returned from `coveredTo` on: those are read again, and not returned twice */
  seen?: string[]
}
export type HaWatermarks = Record<string, HaWatermark>

export interface HaHistoryRequest {
  entityIds: readonly string[]
  /** where to begin for an entity with no watermark; ISO 8601 with a time zone */
  start: string
  /** now by default */
  end?: string
  watermarks?: HaWatermarks
  /** hours asked for at once, 24 by default, 168 at most */
  chunkHours?: number
  /**
   * the last moments are read again next time, as the recorder writes late; 60 000 by default.
   * A row written later than this after its own time is missed.
   */
  lagMs?: number
  signal?: AbortSignal
}

export interface HaHistoryChunk {
  entityId: string
  from: string
  to: string
  /** new ones only, oldest first */
  records: HaRecord[]
  /** to keep once the records are stored */
  watermark: HaWatermark
  /** entries the server sent that had no readable time or state */
  skipped: number
}

export const HA_STATISTIC_FIELDS = ['mean', 'min', 'max', 'sum', 'state', 'change'] as const
export type HaStatisticPeriod = '5minute' | 'hour' | 'day' | 'week' | 'month'

/** One bucket; a field the server did not give is null, never zero */
export interface HaStatisticRow {
  statistic_id: string
  start: string
  end: string | null
  unit: string | null
  mean: number | null
  min: number | null
  max: number | null
  sum: number | null
  state: number | null
  change: number | null
  /** the bucket had not ended when it was read, so its values cover only part of it */
  partial: boolean
}

export type HaStatistics = { supported: true; period: HaStatisticPeriod; rows: HaStatisticRow[]; skipped: number } | { supported: false; reason: string }

export interface HaStatisticsRequest {
  statisticIds: readonly string[]
  start: string
  end?: string
  period: HaStatisticPeriod
  signal?: AbortSignal
}

/**
 * Records of the fields that are there, one each, stamped with the bucket's start; the data_kind of
 * a bucket that had not ended yet ends in '_partial'
 */
export function haStatisticRecords(rows: readonly HaStatisticRow[], period: HaStatisticPeriod): HaRecord[] {
  return rows.flatMap((row) =>
    HA_STATISTIC_FIELDS.flatMap((field): HaRecord[] => {
      const value = row[field]
      if (value === null) return []
      return [{ entity_id: row.statistic_id, timestamp: row.start, value: String(value), unit: row.unit, data_kind: `statistic_${field}_${period}${row.partial ? '_partial' : ''}`, source: 'home-assistant' }]
    })
  )
}

const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/
/** recorder's external statistics are written domain:name */
const STATISTIC_ID = /^[a-z0-9_]+[.:][a-z0-9_]+$/
const HOUR = 3_600_000_000
const MAX_CHUNKS = 10_000

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

function checkIds(ids: readonly string[], pattern: RegExp) {
  if (!ids.length) throw new HaError('config', 'No entity was given')
  for (const id of ids) if (!pattern.test(id)) throw new HaError('config', `Not an entity id: ${JSON.stringify(id)}`)
}

const aborted = () => new HaError('abort', 'Cancelled')

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(aborted())
    const stop = () => {
      clearTimeout(timer)
      reject(aborted())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      resolve()
    }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })
}

/** `work`, ended by a time limit or the caller's signal, even if `work` ignores the signal it is given */
function bounded<T>(ms: number, signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (signal?.aborted) return Promise.reject(aborted())
  const controller = new AbortController()
  return new Promise<T>((resolve, reject) => {
    const finish = (settle: () => void) => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      settle()
    }
    const stop = (error: HaError) => {
      controller.abort()
      finish(() => reject(error))
    }
    const onAbort = () => stop(aborted())
    const timer = setTimeout(() => stop(new HaError('timeout', `Home Assistant did not answer within ${ms} ms`)), ms)
    signal?.addEventListener('abort', onAbort, { once: true })
    work(controller.signal).then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error))
    )
  })
}

type Command = (type: string, params?: Record<string, unknown>) => Promise<unknown>

export class HaClient {
  readonly url: string
  // private for real: neither JSON.stringify nor a console shows it
  #token: string
  private options: Omit<HaClientOptions, 'token' | 'url'>

  constructor(options: HaClientOptions) {
    const { token, url, ...rest } = options
    if (typeof token !== 'string' || !/^\S+$/.test(token)) throw new HaError('config', 'The access token is empty or has spaces in it')
    this.url = checkHaUrl(url, options.allowInsecureHttp)
    this.#token = token
    this.options = rest
  }

  private scrub(message: string): string {
    return message.split(this.#token).join('[token]')
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }

  /** The one place HTTP requests are made */
  private async get(path: string, query: Record<string, string> = {}, signal?: AbortSignal, onDate?: (ms: number) => void): Promise<unknown> {
    assertReadRequest('GET', path)
    const search = new URLSearchParams(query).toString()
    const url = this.url + path + (search ? `?${search}` : '')
    // taken out of the options: a browser's fetch refuses to be called as a method of another object
    const { fetch, retries = 4, backoffMs = 500, timeoutMs = 30_000, sleep = wait } = this.options
    for (let attempt = 0; ; attempt++) {
      let delay = Math.min(backoffMs * 2 ** attempt, 30_000)
      let failure: HaError
      try {
        const result = await bounded(timeoutMs, signal, async (limit) => {
          const response = await fetch(url, {
            method: 'GET',
            headers: { Authorization: `Bearer ${this.#token}` },
            signal: limit,
            // a redirect could carry the token elsewhere
            redirect: 'error'
          })
          if (response.status >= 200 && response.status < 300) {
            try {
              return { body: await response.json(), date: response.headers.get('date') }
            } catch (error) {
              // only bad JSON is the server's answer; a cut off one is a network failure, tried again
              if (!(error instanceof SyntaxError)) throw error
              throw new HaError('protocol', `Home Assistant's answer to ${path} is not JSON`)
            }
          }
          return { status: response.status, retryAfter: response.headers.get('retry-after') }
        })
        if ('body' in result) {
          const date = Date.parse(result.date ?? '')
          if (Number.isFinite(date)) onDate?.(date)
          return result.body
        }
        const status = result.status!
        if (status === 401) throw new HaError('auth', 'Home Assistant refused the access token (401). Make a new long-lived access token and try again.', 401)
        if (status === 403) throw new HaError('auth', `This token may not read ${path} (403)`, 403)
        failure = new HaError('http', `Home Assistant answered ${status} to ${path}`, status)
        if (status !== 429 && status < 500) throw failure
        const after = Number(result.retryAfter)
        if (result.retryAfter && Number.isFinite(after) && after >= 0) delay = Math.min(after * 1000, 60_000)
      } catch (error) {
        if (error instanceof HaError) {
          if (error.kind !== 'timeout') throw error
          failure = error
        } else {
          // fetch says only "fetch failed": the reason is in its cause
          const cause = (error as { cause?: { message?: string; code?: string } })?.cause
          const why = cause?.message || cause?.code
          failure = new HaError('network', this.scrub(`Could not reach Home Assistant: ${(error as Error)?.message ?? error}${why ? ` (${why})` : ''}`))
        }
      }
      if (attempt >= retries) throw failure
      await sleep(delay, signal)
    }
  }

  async testConnection(signal?: AbortSignal): Promise<HaConnection> {
    try {
      const hello = obj(await this.get('/api/', {}, signal))
      if (typeof hello.message !== 'string') return { ok: false, kind: 'protocol', message: 'This address does not answer like Home Assistant' }
      let version: string | null = null
      try {
        version = text(obj(await this.get('/api/config', {}, signal)).version)
      } catch (error) {
        if ((error as HaError).kind === 'abort') throw error
      }
      return { ok: true, version }
    } catch (error) {
      if (!(error instanceof HaError) || error.kind === 'abort') throw error
      return { ok: false, kind: error.kind, message: error.message }
    }
  }

  async listStates(signal?: AbortSignal): Promise<{ states: HaState[]; skipped: number }> {
    const body = await this.get('/api/states', {}, signal)
    if (!Array.isArray(body)) throw new HaError('protocol', '/api/states did not answer a list')
    const states = body.flatMap((entry): HaState[] => {
      const e = obj(entry)
      const a = obj(e.attributes)
      if (typeof e.entity_id !== 'string' || !ENTITY_ID.test(e.entity_id) || typeof e.state !== 'string') return []
      const updated = parseHaTime(e.last_updated)
      const attributes = haAttributes(a)
      return [
        {
          entity_id: e.entity_id,
          state: e.state,
          unit: text(a.unit_of_measurement),
          friendly_name: text(a.friendly_name),
          device_class: text(a.device_class),
          state_class: text(a.state_class),
          last_updated: updated === null ? null : formatHaTime(updated),
          ...(attributes ? { attributes } : {})
        }
      ]
    })
    return { states, skipped: body.length - states.length }
  }

  /** The temperature unit of the server's unit system, which a thermostat's figures are in; null if not said. */
  async temperatureUnit(signal?: AbortSignal): Promise<string | null> {
    return text(obj(obj(await this.get('/api/config', {}, signal)).unit_system).temperature)
  }

  /**
   * Raw history, one entity and one stretch of time after another. Store a chunk's records, then
   * its watermark; passing the watermarks back resumes without repeating a record. Home Assistant
   * keeps raw history only as long as its recorder is set to (10 days by default), so an empty
   * chunk does not mean nothing happened.
   */
  async *history(request: HaHistoryRequest): AsyncGenerator<HaHistoryChunk> {
    const { entityIds, watermarks = {}, chunkHours = 24, lagMs = 60_000, signal } = request
    checkIds(entityIds, ENTITY_ID)
    if (!(chunkHours > 0 && chunkHours <= 168)) throw new HaError('config', 'A chunk must be more than 0 and at most 168 hours')
    const now = this.now() * 1000
    const time = (value: string, what: string) => {
      const us = parseHaTime(value)
      if (us === null) throw new HaError('config', `${what} must be an ISO 8601 time with a time zone, not ${JSON.stringify(value)}`)
      return us
    }
    const start = time(request.start, 'The start')
    const end = request.end === undefined ? now : time(request.end, 'The end')
    const step = Math.max(1000, Math.round(chunkHours * HOUR))

    for (const entityId of new Set(entityIds)) {
      const mark = watermarks[entityId]
      let last = mark?.last ? time(mark.last, `The watermark of ${entityId}`) : null
      let covered = mark ? time(mark.coveredTo, `The watermark of ${entityId}`) : null
      let seen = new Set((mark?.seen ?? []).map((t) => time(t, `The watermark of ${entityId}`)))
      let from = covered ?? start
      if ((end - from) / step > MAX_CHUNKS) throw new HaError('config', 'The window is too long for this chunk size')
      while (from < end) {
        const to = Math.min(from + step, end)
        // Home Assistant opens its answer with the state as it was at the start, stamped with the
        // start: ask from a millisecond earlier and drop what is stamped there or before
        const asked = Math.floor(from / 1000) * 1000 - 1000
        let serverNow = now
        const body = await this.get(
          `/api/history/period/${formatHaTime(asked)}`,
          { filter_entity_id: entityId, end_time: formatHaTime(to), significant_changes_only: '0' },
          signal,
          // what the server has not lived through is not read, however far ahead this clock is
          (ms) => (serverNow = Math.min(now, ms * 1000))
        )
        if (!Array.isArray(body) || body.some((list) => !Array.isArray(list))) {
          throw new HaError('protocol', 'The history answer is not a list of lists')
        }
        let skipped = 0
        const found = new Map<number, HaRecord>()
        for (const entry of (body as unknown[][]).flat()) {
          const e = obj(entry)
          const at = parseHaTime(e.last_updated ?? e.last_changed)
          if (at === null || typeof e.state !== 'string' || (e.entity_id !== undefined && e.entity_id !== entityId)) {
            skipped++
            continue
          }
          if (at < from || at > to || seen.has(at)) continue
          found.set(at, {
            entity_id: entityId,
            timestamp: formatHaTime(at),
            value: e.state,
            unit: text(obj(e.attributes).unit_of_measurement),
            data_kind: 'state',
            source: 'home-assistant'
          })
        }
        const times = [...found.keys()].sort((a, b) => a - b)
        if (times.length) last = Math.max(last ?? times[0], times[times.length - 1])
        covered = Math.max(covered ?? from, Math.min(to, serverNow - lagMs * 1000))
        const floor = covered
        seen = new Set([...seen, ...times].filter((t) => t >= floor))
        yield {
          entityId,
          from: formatHaTime(from),
          to: formatHaTime(to),
          records: times.map((t) => found.get(t)!),
          watermark: {
            last: last === null ? null : formatHaTime(last),
            coveredTo: formatHaTime(covered),
            ...(seen.size ? { seen: [...seen].sort((a, b) => a - b).map(formatHaTime) } : {})
          },
          skipped
        }
        from = to
      }
    }
  }

  /** One authenticated WebSocket for the length of `work` */
  private async session<T>(signal: AbortSignal | undefined, work: (command: Command) => Promise<T>): Promise<T> {
    const factory = this.options.webSocket
    if (!factory) throw new HaError('config', 'This needs a WebSocket, and none was given')
    const timeoutMs = this.options.timeoutMs ?? 30_000
    let socket: HaSocket
    try {
      socket = factory(this.url.replace(/^http/, 'ws') + '/api/websocket')
    } catch (error) {
      throw new HaError('network', this.scrub(`Could not open the WebSocket: ${(error as Error).message}`))
    }
    const inbox: Record<string, unknown>[] = []
    let failure: HaError | null = null
    let wake = () => {}
    const fail = (error: HaError) => {
      failure ??= error
      wake()
    }
    socket.onmessage = (event: { data: unknown }) => {
      try {
        inbox.push(obj(JSON.parse(String(event.data))))
        wake()
      } catch {
        fail(new HaError('protocol', 'Home Assistant sent something that is not JSON'))
      }
    }
    socket.onerror = () => fail(new HaError('network', 'The WebSocket connection failed'))
    socket.onclose = () => fail(new HaError('network', 'The WebSocket was closed'))

    const next = (wanted: (m: Record<string, unknown>) => boolean) =>
      bounded(timeoutMs, signal, async (limit) => {
        for (;;) {
          while (inbox.length) {
            const message = inbox.shift()!
            if (wanted(message)) return message
          }
          if (failure) throw failure
          if (limit.aborted) throw aborted()
          await new Promise<void>((resolve) => (wake = resolve))
        }
      })
    /** the one place WebSocket messages are sent */
    const send = (message: { type: string; [key: string]: unknown }) => {
      assertReadWsMessage(message)
      socket.send(JSON.stringify(message))
    }

    try {
      await next((m) => m.type === 'auth_required')
      send({ type: 'auth', access_token: this.#token })
      const answer = await next((m) => m.type === 'auth_ok' || m.type === 'auth_invalid')
      if (answer.type !== 'auth_ok') throw new HaError('auth', 'Home Assistant refused the access token. Make a new long-lived access token and try again.')
      let id = 0
      return await work(async (type, params = {}) => {
        const sent = ++id
        send({ ...params, id: sent, type })
        const reply = await next((m) => m.type === 'result' && m.id === sent)
        if (reply.success !== true) {
          const error = obj(reply.error)
          throw new HaError('command', this.scrub(`${type}: ${text(error.message) ?? 'failed'}`), text(error.code) ?? undefined)
        }
        return reply.result
      })
    } finally {
      socket.onmessage = socket.onerror = socket.onclose = null
      socket.close()
    }
  }

  /** Areas, devices and which entity belongs where; each listing says if the server would not give it */
  async registries(signal?: AbortSignal): Promise<HaRegistries> {
    return this.session(signal, async (command) => {
      const list = async <T>(type: string, read: (e: Record<string, unknown>) => T | null): Promise<HaListing<T>> => {
        try {
          const result = await command(type)
          if (!Array.isArray(result)) return { available: false, reason: `${type} did not answer a list` }
          return { available: true, items: result.flatMap((e) => read(obj(e)) ?? []) }
        } catch (error) {
          if (!(error instanceof HaError) || error.kind !== 'command') throw error
          return { available: false, reason: error.message }
        }
      }
      return {
        areas: await list('config/area_registry/list', (e): HaArea | null => (text(e.area_id) ? { area_id: e.area_id as string, name: text(e.name) } : null)),
        devices: await list('config/device_registry/list', (e): HaDevice | null =>
          text(e.id)
            ? { id: e.id as string, name: text(e.name_by_user) ?? text(e.name), area_id: text(e.area_id), manufacturer: text(e.manufacturer), model: text(e.model) }
            : null
        ),
        entities: await list('config/entity_registry/list', (e): HaEntity | null =>
          text(e.entity_id) ? { entity_id: e.entity_id as string, device_id: text(e.device_id), area_id: text(e.area_id) } : null
        )
      }
    })
  }

  /** Long-term statistics, or why this server cannot give them */
  async statistics(request: HaStatisticsRequest): Promise<HaStatistics> {
    const { statisticIds, period, signal } = request
    checkIds(statisticIds, STATISTIC_ID)
    if (!['5minute', 'hour', 'day', 'week', 'month'].includes(period)) throw new HaError('config', `Unknown period ${String(period)}`)
    const start = parseHaTime(request.start)
    const end = request.end === undefined ? this.now() * 1000 : parseHaTime(request.end)
    if (start === null || end === null || end <= start) throw new HaError('config', 'Give a start before the end, both ISO 8601 with a time zone')
    // longer buckets are asked for in one go: cutting the window would cut buckets in two
    const step = period === '5minute' ? 24 * HOUR : period === 'hour' ? 31 * 24 * HOUR : end - start
    if ((end - start) / step > MAX_CHUNKS || end - start > 20 * 366 * 24 * HOUR) throw new HaError('config', 'The window is too long')

    return this.session(signal, async (command): Promise<HaStatistics> => {
      const units = new Map<string, string>()
      try {
        const listed = await command('recorder/list_statistic_ids')
        for (const entry of Array.isArray(listed) ? listed : []) {
          const e = obj(entry)
          const unit = text(e.display_unit_of_measurement) ?? text(e.statistics_unit_of_measurement) ?? text(e.unit_of_measurement)
          if (typeof e.statistic_id === 'string' && unit) units.set(e.statistic_id, unit)
        }
      } catch (error) {
        // without it the units are unknown, and stay null
        if (!(error instanceof HaError) || error.kind !== 'command') throw error
      }
      const rows = new Map<string, HaStatisticRow>()
      let skipped = 0
      for (let from = start; from < end; from += step) {
        let result: unknown
        try {
          result = await command('recorder/statistics_during_period', {
            start_time: formatHaTime(from),
            end_time: formatHaTime(Math.min(from + step, end)),
            statistic_ids: [...statisticIds],
            period
          })
        } catch (error) {
          if (error instanceof HaError && error.code === 'unknown_command') {
            return { supported: false, reason: 'This Home Assistant does not offer recorder/statistics_during_period' }
          }
          throw error
        }
        const unreadable = () => new HaError('protocol', 'The statistics answer is not a list for each id')
        if (!result || typeof result !== 'object' || Array.isArray(result)) throw unreadable()
        for (const id of statisticIds) {
          // an id with nothing kept is left out of the answer
          const list = obj(result)[id] ?? []
          if (!Array.isArray(list)) throw unreadable()
          for (const entry of list) {
            const e = obj(entry)
            // newer servers give milliseconds since 1970, older ones ISO text
            const when = (v: unknown) => (typeof v === 'number' && v > 1e11 ? Math.round(v * 1000) : parseHaTime(v))
            const at = when(e.start)
            if (at === null) {
              skipped++
              continue
            }
            const until = when(e.end)
            rows.set(`${id}|${at}`, {
              statistic_id: id,
              start: formatHaTime(at),
              end: until === null ? null : formatHaTime(until),
              unit: units.get(id) ?? null,
              mean: num(e.mean),
              min: num(e.min),
              max: num(e.max),
              sum: num(e.sum),
              state: num(e.state),
              change: num(e.change),
              partial: until !== null && until > this.now() * 1000
            })
          }
        }
      }
      const sorted = [...rows.values()].sort((a, b) => a.statistic_id.localeCompare(b.statistic_id) || parseHaTime(a.start)! - parseHaTime(b.start)!)
      return { supported: true, period, rows: sorted, skipped }
    })
  }
}
