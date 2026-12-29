import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHomeAssistant, type HomeAssistantHost } from './homeAssistant'

// The desktop app's side of the Home Assistant link, against a fake server over real HTTP, with invented data.
const TOKEN = 'invented-token-123'
let server: Server
let url = ''
let requests: string[] = []
let thermostat = false
let folder = ''

beforeEach(async () => {
  requests = []
  thermostat = false
  folder = mkdtempSync(join(tmpdir(), 'opencalque-ha-'))
  server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`)
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    if (request.headers.authorization !== `Bearer ${TOKEN}`) return send(401, {})
    const at = new URL(request.url!, 'http://x')
    if (at.pathname === '/api/') return send(200, { message: 'API running.' })
    if (at.pathname === '/api/config') return send(200, { version: '0.0-fake', unit_system: { temperature: '°F' } })
    if (at.pathname === '/api/states' && thermostat) return send(200, [{ entity_id: 'climate.a', state: 'heat', attributes: { current_temperature: 68, secret: 'x' } }])
    if (at.pathname === '/api/states') return send(200, [{ entity_id: 'sensor.t', state: '21', attributes: { unit_of_measurement: '°C', friendly_name: 'T' } }])
    const state = { entity_id: 'sensor.t', state: '20', attributes: { unit_of_measurement: '°C' }, last_updated: '2026-03-01T06:00:00+00:00' }
    send(200, [at.pathname.includes('2026-03-01') || at.pathname.includes('2026-02-28') ? [state] : []])
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(() => {
  server.closeAllConnections()
  server.close()
  rmSync(folder, { recursive: true, force: true })
})

const host = (over: Partial<HomeAssistantHost> = {}): HomeAssistantHost => ({
  file: join(folder, 'home-assistant.json'),
  canEncrypt: () => true,
  encrypt: (text) => Buffer.from([...text].reverse().join('')).toString('base64'),
  decrypt: (text) => [...Buffer.from(text, 'base64').toString()].reverse().join(''),
  fetch: (address, init) => fetch(address, init),
  allow: async () => false,
  sleep: async () => {},
  ...over,
})
const range = { entityIds: ['sensor.t'], start: '2026-03-01T00:00:00Z', end: '2026-03-02T00:00:00Z' }

describe('Home Assistant in the desktop app', () => {
  it('keeps the token encrypted, never gives it back and reads with GET only', async () => {
    const link = createHomeAssistant(host())
    const saved = await link.save({ url, token: TOKEN })
    expect(saved).toEqual({ ok: true, settings: { url, hasToken: true, canKeepToken: true } })
    expect(readFileSync(host().file, 'utf8')).not.toContain(TOKEN)
    // Read back by a new run of the app.
    const again = createHomeAssistant(host())
    expect(await again.test()).toEqual({ ok: true, version: '0.0-fake' })
    expect(await again.entities()).toMatchObject({ ok: true, entities: [{ id: 'sensor.t', name: 'T', unit: '°C' }] })
    const progress: number[] = []
    const read = await again.history(range, (p) => progress.push(p.done))
    expect(read).toMatchObject({ ok: true, records: [{ entity_id: 'sensor.t', value: '20', unit: '°C' }] })
    expect(progress).toEqual([1])
    expect(requests.length).toBeGreaterThan(0)
    expect(requests.every((r) => r.startsWith('GET /api/'))).toBe(true)
    expect(JSON.stringify([saved, read, await again.settings()])).not.toContain(TOKEN)
  })

  it('gives a thermostat the server’s temperature unit, and no other attribute', async () => {
    thermostat = true
    const link = createHomeAssistant(host())
    await link.save({ url, token: TOKEN })
    const read = await link.entities()
    expect(read.ok && read.entities[0].attributes).toEqual({ current_temperature: 68, temperature_unit: '°F' })
    expect(requests.every((r) => r.startsWith('GET /api/'))).toBe(true)
  })

  it('refuses anything that is not an entity and a date range', async () => {
    const link = createHomeAssistant(host())
    await link.save({ url, token: TOKEN })
    for (const bad of [{ ...range, entityIds: ['../../services/light/turn_on'] }, { ...range, start: 'yesterday' }, { ...range, start: '2000-01-01T00:00:00Z' }, { ...range, entityIds: 'sensor.t' }])
      expect(await link.history(bad)).toMatchObject({ ok: false, kind: 'config' })
    expect(requests).toEqual([])
  })

  it('sends a token to another server only once allowed, and never the one typed for the first', async () => {
    const asked: string[] = []
    let answer = false
    const link = createHomeAssistant(host({ allow: async (address) => (asked.push(address), answer) }))
    await link.save({ url, token: TOKEN })
    expect(await link.save({ url: 'http://homeassistant.local:8123' })).toMatchObject({ ok: false, kind: 'refused' })
    expect((await link.settings()).url).toBe(url)
    answer = true
    expect(await link.save({ url: 'http://homeassistant.local:8123' })).toMatchObject({ ok: true, settings: { hasToken: false } })
    expect(asked).toEqual(['http://homeassistant.local:8123', 'http://homeassistant.local:8123'])
    expect(await link.test()).toMatchObject({ ok: false, kind: 'config' })
    // Unencrypted to an address on the internet: refused outright.
    expect(await link.save({ url: 'http://example.com', token: TOKEN })).toMatchObject({ ok: false, kind: 'config' })
  })

  it('writes no token where the system cannot encrypt, and forgets on request', async () => {
    const link = createHomeAssistant(host({ canEncrypt: () => false }))
    await link.save({ url, token: TOKEN })
    expect(readFileSync(host().file, 'utf8')).not.toContain(TOKEN)
    expect(await link.test()).toMatchObject({ ok: true })
    expect((await createHomeAssistant(host({ canEncrypt: () => false })).settings()).hasToken).toBe(false)
    expect(await link.save({ url: '' })).toMatchObject({ ok: true, settings: { url: '', hasToken: false } })
  })

  it('says a refused token and an unreachable server, without the token', async () => {
    const link = createHomeAssistant(host())
    await link.save({ url, token: 'wrong' })
    expect(await link.test()).toMatchObject({ ok: false, kind: 'auth' })
    await link.save({ url: 'http://127.0.0.1:9', token: TOKEN })
    const reply = await link.test()
    expect(reply).toMatchObject({ ok: false, kind: 'network' })
    expect(JSON.stringify(reply)).not.toContain(TOKEN)
  })

  it('stops a sync that is cancelled', async () => {
    let release = () => {}
    const link = createHomeAssistant(host({ fetch: () => new Promise((_, fail) => (release = () => fail(new Error('late')))) }))
    await link.save({ url, token: TOKEN })
    const reading = link.history(range)
    expect(await link.history(range)).toMatchObject({ ok: false, kind: 'busy' })
    link.cancel()
    expect(await reading).toMatchObject({ ok: false, kind: 'abort' })
    release()
  })
})
