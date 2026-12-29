import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertReadRequest,
  assertReadWsMessage,
  checkHaUrl,
  HaClient,
  haRecordsToCsv,
  haStatisticRecords,
  isPrivateHost,
  parseHaCsv,
  type HaClientOptions,
  type HaHistoryRequest,
  type HaSocket,
  type HaWatermarks
} from '../src/ha'
import { runSync } from '../src/node/ha-sync'

const TOKEN = 'invented-token-123'
const NOW = Date.parse('2026-03-05T00:00:00Z')
const ID = 'sensor.example_power'

/** A small Home Assistant made of invented data, over real HTTP and WebSocket */
const fake = {
  server: null as unknown as Server,
  url: '',
  requests: [] as { method: string; url: string }[],
  messages: [] as any[],
  /** statuses answered before requests succeed */
  failures: [] as number[],
  changes: [] as { at: string; state: string }[],
  statisticsKnown: true,
  /** how far off its start the carried state is stamped */
  carryUs: 0,
  /** answered instead of the usual statistics, when set */
  statistics: undefined as unknown,
  sockets: [] as Socket[]
}

const state = (at: string, value: string) => ({ entity_id: ID, state: value, attributes: { unit_of_measurement: 'W' }, last_changed: at, last_updated: at })

function rest(url: URL): unknown {
  if (url.pathname === '/api/') return { message: 'API running.' }
  if (url.pathname === '/api/config') return { version: '0.0-fake' }
  if (url.pathname === '/api/states') return [state('2026-03-04T10:00:00+00:00', '5'), { junk: true }]
  const start = Date.parse(url.pathname.split('/').pop()!)
  const end = Date.parse(url.searchParams.get('end_time')!)
  const inside = fake.changes.filter((c) => Date.parse(c.at) > start && Date.parse(c.at) <= end)
  // as Home Assistant does: the state at the start, stamped with the start
  return [[state(new Date(start).toISOString().replace('Z', `${String(fake.carryUs).padStart(3, '0')}Z`), 'carried'), ...inside.map((c) => state(c.at, c.state))]]
}

function reply(message: any): object {
  if (message.type === 'auth') return { type: message.access_token === TOKEN ? 'auth_ok' : 'auth_invalid' }
  const ok = (result: unknown) => ({ id: message.id, type: 'result', success: true, result })
  const no = (code: string) => ({ id: message.id, type: 'result', success: false, error: { code, message: code } })
  switch (message.type) {
    case 'config/area_registry/list':
      return ok([{ area_id: 'plant', name: 'Plant room' }])
    case 'config/device_registry/list':
      return no('unauthorized')
    case 'config/entity_registry/list':
      return ok([{ entity_id: ID, device_id: null, area_id: 'plant' }])
    case 'recorder/list_statistic_ids':
      return ok([{ statistic_id: ID, statistics_unit_of_measurement: 'W' }])
    case 'recorder/statistics_during_period':
      // the same bucket in every answer, to see that it is kept once
      if (fake.statistics !== undefined) return ok(fake.statistics)
      return fake.statisticsKnown ? ok({ [ID]: [{ start: Date.parse('2026-03-01T00:00:00Z'), end: Date.parse('2026-03-01T01:00:00Z'), mean: 0, max: null }] }) : no('unknown_command')
    default:
      return no('unknown_command')
  }
}

/** Short text frames only, which is all this needs */
function frame(value: object): Buffer {
  const body = Buffer.from(JSON.stringify(value))
  const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
  return Buffer.concat([head, body])
}

beforeEach(async () => {
  Object.assign(fake, { requests: [], messages: [], failures: [], statisticsKnown: true, carryUs: 0, statistics: undefined, sockets: [] })
  fake.changes = [
    { at: '2026-03-01T06:00:00.123456+00:00', state: '10' },
    { at: '2026-03-01T06:00:00.123457+00:00', state: '11' },
    // exactly where one day's chunk ends and the next begins
    { at: '2026-03-02T00:00:00+00:00', state: '20' },
    { at: '2026-03-04T23:59:30+00:00', state: 'unavailable' }
  ]
  fake.server = createServer((req, res) => {
    fake.requests.push({ method: req.method!, url: req.url! })
    const status = req.headers.authorization !== `Bearer ${TOKEN}` ? 401 : fake.failures.shift()
    if (status) return void res.writeHead(status).end()
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(rest(new URL(req.url!, fake.url))))
  })
  fake.server.on('upgrade', (req, socket: Socket) => {
    fake.sockets.push(socket)
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    socket.write(frame({ type: 'auth_required' }))
    let buffer = Buffer.alloc(0)
    socket.on('data', (data: Buffer) => {
      buffer = Buffer.concat([buffer, data])
      while (buffer.length >= 6) {
        let length = buffer[1] & 127
        let at = 2
        if (length === 126) {
          length = buffer.readUInt16BE(2)
          at = 4
        }
        if (buffer.length < at + 4 + length) return
        const mask = buffer.subarray(at, at + 4)
        const body = Buffer.from(buffer.subarray(at + 4, at + 4 + length).map((b, i) => b ^ mask[i % 4]))
        const opcode = buffer[0] & 15
        buffer = buffer.subarray(at + 4 + length)
        if (opcode !== 1) return void socket.end()
        const message = JSON.parse(body.toString())
        fake.messages.push(message)
        socket.write(frame(reply(message)))
      }
    })
    socket.on('error', () => {})
  })
  await new Promise<void>((done) => fake.server.listen(0, '127.0.0.1', done))
  fake.url = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`
})

afterEach(async () => {
  for (const s of fake.sockets) s.destroy()
  fake.server.closeAllConnections()
  await new Promise((done) => fake.server.close(done))
})

const webSocket = (url: string): HaSocket => new WebSocket(url)
const slept: number[] = []
const client = (more: Partial<HaClientOptions> = {}) =>
  new HaClient({ url: fake.url, token: TOKEN, fetch, webSocket, now: () => NOW, sleep: async (ms) => void slept.push(ms), ...more })

async function read(c: HaClient, more: Partial<HaHistoryRequest> = {}) {
  const chunks = []
  for await (const chunk of c.history({ entityIds: [ID], start: '2026-03-01T00:00:00Z', ...more })) chunks.push(chunk)
  return chunks
}

describe('nothing can be written', () => {
  it('refuses every other method, path and message type', () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) expect(() => assertReadRequest(method, '/api/states')).toThrow(/Refused/)
    for (const path of ['/api/services/light/turn_on', '/api/events/x', '/api/states/light.a', '/api/template', '/api/states/../services']) {
      expect(() => assertReadRequest('GET', path)).toThrow(/Refused/)
    }
    for (const type of ['call_service', 'fire_event', 'config/area_registry/create', 'recorder/clear_statistics', 'subscribe_events', undefined]) {
      expect(() => assertReadWsMessage({ type })).toThrow(/Refused/)
    }
  })

  it('refuses at the point of sending, even when reached around the types', async () => {
    const c = client() as any
    await expect(c.get('/api/services/light/turn_on')).rejects.toThrow(/Refused/)
    await expect(c.session(undefined, (command: any) => command('call_service', { domain: 'light' }))).rejects.toThrow(/Refused/)
    // nor can a parameter change the type of an allowed command
    await c.session(undefined, (command: any) => command('config/area_registry/list', { type: 'call_service' }))
    expect(fake.requests).toEqual([])
    expect(fake.messages.map((m) => m.type)).toEqual(['auth', 'auth', 'config/area_registry/list'])
  })

  it('does not let an entity id reach into the address', async () => {
    for (const id of ['sensor.a/../../services', 'sensor.a&x=1', 'sensor.a,light.b', '']) {
      await expect(read(client(), { entityIds: [id] })).rejects.toThrow(/entity id/)
    }
    expect(fake.requests).toEqual([])
  })

  it('only GETs and only reads over a whole session', async () => {
    const c = client()
    await c.testConnection()
    await c.listStates()
    await read(c)
    await c.registries()
    await c.statistics({ statisticIds: [ID], start: '2026-03-01T00:00:00Z', period: 'hour' })
    expect(new Set(fake.requests.map((r) => r.method))).toEqual(new Set(['GET']))
    for (const r of fake.requests) expect(() => assertReadRequest('GET', new URL(r.url, fake.url).pathname)).not.toThrow()
    for (const m of fake.messages) expect(() => assertReadWsMessage(m)).not.toThrow()
  })
})

describe('the token', () => {
  it('is not sent unencrypted to a public host', () => {
    expect(() => checkHaUrl('http://example.com:8123')).toThrow(/unencrypted/)
    expect(() => checkHaUrl('http://8.8.8.8')).toThrow()
    expect(checkHaUrl('http://example.com/', true)).toBe('http://example.com')
    expect(checkHaUrl('https://example.com/ha/')).toBe('https://example.com/ha')
    expect(() => checkHaUrl('http://user:pw@192.168.1.2')).toThrow()
    for (const host of ['localhost', '127.0.0.1', '10.1.2.3', '172.31.0.1', '192.168.0.9', 'ha.local', '[::1]', '[fd00::1]']) expect(isPrivateHost(host)).toBe(true)
    for (const host of ['172.32.0.1', '100.64.0.1', 'fd.example.com', '10.example.com', 'local.example.com', '[2001:db8::1]']) expect(isPrivateHost(host)).toBe(false)
  })

  it('shows in no error and not in the client', async () => {
    const c = client({
      retries: 0,
      fetch: async () => {
        throw new Error(`bad header Bearer ${TOKEN}`)
      }
    })
    await expect(c.listStates()).rejects.toThrow('[token]')
    expect(JSON.stringify(c)).not.toContain(TOKEN)
  })

  it('gives a clear error when refused, without retrying', async () => {
    const bad = client({ token: 'wrong' })
    expect(await bad.testConnection()).toMatchObject({ ok: false, kind: 'auth', message: expect.stringContaining('401') })
    expect(fake.requests).toHaveLength(1)
    await expect(bad.registries()).rejects.toMatchObject({ kind: 'auth' })
  })
})

describe('failures', () => {
  it('backs off on 429 and 5xx, and gives up', async () => {
    slept.length = 0
    fake.failures = [429, 503]
    expect(await client().testConnection()).toEqual({ ok: true, version: '0.0-fake' })
    expect(slept).toEqual([500, 1000])
    fake.failures = [500, 500, 500]
    await expect(client({ retries: 2 }).listStates()).rejects.toMatchObject({ kind: 'http', code: 500 })
  })

  it('times out and can be cancelled, also when fetch ignores the signal', async () => {
    const never = () => new Promise<never>(() => {})
    await expect(client({ fetch: never, timeoutMs: 20, retries: 1 }).listStates()).rejects.toMatchObject({ kind: 'timeout' })
    const controller = new AbortController()
    const pending = client({ fetch: never }).listStates(controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    fake.failures = [503]
    const second = new AbortController()
    const waiting = client({ sleep: undefined, backoffMs: 30_000 }).listStates(second.signal)
    setTimeout(() => second.abort(), 50)
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('reading', () => {
  it('keeps only the named attributes, and reads the unit system', async () => {
    const answer = (body: unknown) => async () => ({ status: 200, headers: { get: () => null }, json: async () => body })
    const attributes = { current_temperature: 21.5, temperature: 'warm', hvac_action: 'cooling', access_token: 'secret', latitude: 1, percentage: 40, direction: 'forward' }
    const { states } = await client({ fetch: answer([{ entity_id: 'climate.a', state: 'cool', attributes }, { entity_id: 'sensor.b', state: '1', attributes: {} }]) }).listStates()
    expect(states[0].attributes).toEqual({ current_temperature: 21.5, percentage: 40, hvac_action: 'cooling', direction: 'forward' })
    expect(states[1]).not.toHaveProperty('attributes')
    expect(await client({ fetch: answer({ unit_system: { temperature: '°F' } }) }).temperatureUnit()).toBe('°F')
    expect(await client({ fetch: answer({}) }).temperatureUnit()).toBeNull()
  })

  it('lists states, with what is unreadable counted', async () => {
    const { states, skipped } = await client().listStates()
    expect(states).toEqual([expect.objectContaining({ entity_id: ID, state: '5', unit: 'W', friendly_name: null })])
    expect(skipped).toBe(1)
  })

  it('reads history in chunks, without the carried state or repeats', async () => {
    const chunks = await read(client())
    expect(chunks).toHaveLength(4)
    const records = chunks.flatMap((c) => c.records)
    expect(records.map((r) => r.value)).toEqual(['10', '11', '20', 'unavailable'])
    expect(records[0]).toEqual({ entity_id: ID, timestamp: '2026-03-01T06:00:00.123456Z', value: '10', unit: 'W', data_kind: 'state', source: 'home-assistant' })
    // the last minute is not yet counted as read
    expect(chunks[3].watermark).toEqual({ last: '2026-03-04T23:59:30.000Z', coveredTo: '2026-03-04T23:59:00.000Z', seen: ['2026-03-04T23:59:30.000Z'] })
  })

  it('resumes from a watermark with only what is new', async () => {
    const watermarks: HaWatermarks = {}
    for (const c of await read(client(), { end: '2026-03-01T12:00:00Z' })) watermarks[c.entityId] = c.watermark
    expect((await read(client(), { watermarks })).flatMap((c) => c.records).map((r) => r.value)).toEqual(['20', 'unavailable'])
    for (const c of await read(client(), { watermarks })) watermarks[c.entityId] = c.watermark
    expect((await read(client(), { watermarks })).flatMap((c) => c.records)).toEqual([])
  })

  it('refuses times without a zone', async () => {
    await expect(read(client(), { start: '2026-03-01T00:00:00' })).rejects.toThrow(/time zone/)
    await expect(read(client(), { start: '2026-02-30T00:00:00Z' })).rejects.toThrow(/time zone/)
  })

  it('says which registry is refused rather than giving an empty one', async () => {
    const r = await client().registries()
    expect(r.areas).toEqual({ available: true, items: [{ area_id: 'plant', name: 'Plant room' }] })
    expect(r.devices).toEqual({ available: false, reason: expect.stringContaining('unauthorized') })
  })

  it('reads statistics with missing fields as null, never zero', async () => {
    const result = await client().statistics({ statisticIds: [ID], start: '2026-01-01T00:00:00Z', period: 'hour' })
    if (!result.supported) throw new Error(result.reason)
    expect(result.rows).toEqual([
      { statistic_id: ID, start: '2026-03-01T00:00:00.000Z', end: '2026-03-01T01:00:00.000Z', unit: 'W', mean: 0, min: null, max: null, sum: null, state: null, change: null, partial: false }
    ])
    expect(haStatisticRecords(result.rows, 'hour')).toEqual([expect.objectContaining({ value: '0', data_kind: 'statistic_mean_hour' })])
    expect(fake.messages.filter((m) => m.type === 'recorder/statistics_during_period').length).toBeGreaterThan(1)
  })

  it('says when the server has no statistics command', async () => {
    fake.statisticsKnown = false
    expect(await client().statistics({ statisticIds: [ID], start: '2026-03-01T00:00:00Z', period: 'day' })).toMatchObject({ supported: false })
  })

  it('writes CSV that reads back the same', () => {
    const records = [{ entity_id: ID, timestamp: '2026-03-01T00:00:00.000Z', value: 'a,"b"\nc', unit: null, data_kind: 'state', source: 'home-assistant' as const }]
    const csv = haRecordsToCsv(records)
    expect(csv.split('\n')[0]).toBe('entity_id,timestamp,value,unit,data_kind,source')
    expect(parseHaCsv(csv)).toEqual(records)
    expect(() => parseHaCsv(csv.slice(0, -3))).toThrow()
  })
})

describe('ha-sync', () => {
  let dir: string
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'ha-sync-'))))
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const sync = async (extra: string[] = [], env: Record<string, string> = { HA_TOKEN: TOKEN }) => {
    const lines: string[] = []
    const out = join(dir, 'h.csv')
    const code = await runSync(['--url', fake.url, '--entity', ID, '--out', out, '--since', '2026-03-01T00:00:00Z', ...extra], env, {
      now: () => NOW,
      log: (l) => lines.push(l)
    })
    return { code, out, lines: lines.join('\n') }
  }

  it('appends only what is new, and keeps no token', async () => {
    const first = await sync()
    expect(first.code).toBe(0)
    expect(parseHaCsv(readFileSync(first.out, 'utf8'))).toHaveLength(4)
    fake.changes.push({ at: '2026-03-04T23:59:45+00:00', state: '30' })
    await sync()
    const csv = readFileSync(first.out, 'utf8')
    expect(parseHaCsv(csv).map((r) => r.value)).toEqual(['10', '11', '20', 'unavailable', '30'])
    expect(csv + readFileSync(`${first.out}.state.json`, 'utf8') + first.lines).not.toContain(TOKEN)
  })

  it('repeats no row when the state file is behind the CSV', async () => {
    const { out } = await sync()
    rmSync(`${out}.state.json`)
    await sync()
    expect(parseHaCsv(readFileSync(out, 'utf8'))).toHaveLength(4)
  })

  it('takes the token from HA_TOKEN only, and leaves a foreign file alone', async () => {
    expect((await sync(['--token', TOKEN], {})).code).toBe(1)
    expect((await sync([], {})).lines).toContain('HA_TOKEN')
    writeFileSync(join(dir, 'h.csv'), 'something else\n')
    expect((await sync()).code).toBe(1)
    expect(readFileSync(join(dir, 'h.csv'), 'utf8')).toBe('something else\n')
    expect(fake.requests).toEqual([])
  })
})

describe('review regressions', () => {
  const values = (chunks: Awaited<ReturnType<typeof read>>) => chunks.flatMap((c) => c.records).map((r) => r.value)
  const answer = (body: () => Promise<unknown>) => ({ status: 200, headers: { get: () => null }, json: body })

  it("calls fetch as a bare function, as a browser's fetch requires", async () => {
    const strict = async function (this: unknown) {
      if (this !== undefined) throw new TypeError('Illegal invocation')
      return answer(async () => [])
    }
    expect(await client({ fetch: strict, retries: 0 }).listStates()).toEqual({ states: [], skipped: 0 })
  })

  it('reads a row the recorder wrote late, inside the lag, and repeats none', async () => {
    const watermarks: HaWatermarks = {}
    for (const c of await read(client())) watermarks[c.entityId] = c.watermark
    // older than the newest row already read (23:59:30), newer than coveredTo (23:59:00)
    fake.changes.splice(3, 0, { at: '2026-03-04T23:59:20+00:00', state: 'late' })
    const again = await read(client(), { watermarks })
    expect(values(again)).toEqual(['late'])
    for (const c of again) watermarks[c.entityId] = c.watermark
    expect(values(await read(client(), { watermarks }))).toEqual([])
  })

  it('repeats nothing when chunks are shorter than the lag', async () => {
    fake.changes = [{ at: '2026-03-04T23:59:30+00:00', state: 'a' }]
    const start = '2026-03-04T23:58:00Z'
    const short = { start, chunkHours: 1 / 120 }
    const chunks = await read(client(), short)
    expect(values(chunks)).toEqual(['a'])
    const watermarks = { [ID]: chunks[chunks.length - 1].watermark }
    expect(values(await read(client(), { ...short, watermarks }))).toEqual([])
  })

  it('drops the carried state even if it is stamped a microsecond late', async () => {
    fake.carryUs = 1
    expect(values(await read(client()))).toEqual(['10', '11', '20', 'unavailable'])
  })

  it("does not count as read what is after the server's own clock", async () => {
    const behind = async (url: string, init: any) => {
      const response = await fetch(url, init)
      return { status: response.status, headers: { get: (n: string) => (n === 'date' ? 'Wed, 04 Mar 2026 23:00:00 GMT' : null) }, json: () => response.json() }
    }
    const chunks = await read(client({ fetch: behind }))
    expect(chunks[chunks.length - 1].watermark.coveredTo).toBe('2026-03-04T22:59:00.000Z')
  })

  it('retries an answer cut off on the way', async () => {
    let calls = 0
    const cut = async () =>
      answer(async () => {
        if (!calls++) throw new TypeError('terminated')
        return []
      })
    expect(await client({ fetch: cut }).listStates()).toEqual({ states: [], skipped: 0 })
    expect(calls).toBe(2)
  })

  it('says why the server could not be reached', async () => {
    const down = async () => {
      throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') })
    }
    await expect(client({ fetch: down, retries: 0 }).listStates()).rejects.toThrow(/ECONNREFUSED/)
  })

  it('does not take an unreadable statistics answer for no data', async () => {
    for (const garbage of [null, [], 'x', { [ID]: {} }]) {
      fake.statistics = garbage
      await expect(client().statistics({ statisticIds: [ID], start: '2026-03-01T00:00:00Z', period: 'hour' })).rejects.toMatchObject({ kind: 'protocol' })
    }
  })

  it('marks a bucket that has not ended as partial', async () => {
    fake.statistics = { [ID]: [{ start: Date.parse('2026-03-04T00:00:00Z'), end: Date.parse('2026-03-05T00:00:00Z'), change: 3 }] }
    const early = client({ now: () => Date.parse('2026-03-04T12:00:00Z') })
    const result = await early.statistics({ statisticIds: [ID], start: '2026-03-04T00:00:00Z', period: 'day' })
    if (!result.supported) throw new Error(result.reason)
    expect(haStatisticRecords(result.rows, 'day').map((r) => r.data_kind)).toEqual(['statistic_change_day_partial'])
  })

  it('warns when a resumed run may have a gap', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ha-resume-'))
    const lines: string[] = []
    const run = (now: number) =>
      runSync(['--url', fake.url, '--entity', ID, '--out', join(dir, 'h.csv'), '--since', '2026-03-01T00:00:00Z'], { HA_TOKEN: TOKEN }, { now: () => now, log: (l) => lines.push(l) })
    await run(NOW)
    expect(lines.join('\n')).not.toContain('gap')
    await run(NOW + 20 * 86_400_000)
    expect(lines.join('\n')).toContain(`${ID}: last read up to 2026-03-04T23:59:00.000Z`)
    expect(lines.join('\n')).toContain('gap')
    rmSync(dir, { recursive: true, force: true })
  })
})
