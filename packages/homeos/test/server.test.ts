import { spawn } from 'node:child_process'
import { existsSync, fsyncSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { request, type IncomingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkContent, createHomeosServer, isFileName, optionsFromEnv, type HomeosServer, type ServerOptions } from '../src/node/server'

// The real file system, with fsync watched.
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  return { ...real, fsyncSync: vi.fn(real.fsyncSync) }
})

const ADMIN = 'owner-password-123'
const PASSWORD = 'sample-password-123'
const drawing = (name: string) => JSON.stringify({ format: 'opencalque', version: 1, nodes: {}, name, keptUnknown: { a: 1 } })

let root: string
let homeos: HomeosServer
let url: string
let port: number
let clock: number

interface Reply {
  status: number
  headers: IncomingHttpHeaders
  body: string
  json: any
}

/** Sends the path exactly as written: fetch would resolve ".." before it left. */
function call(method: string, path: string, options: { cookie?: string; origin?: string | null; body?: string | Buffer; headers?: Record<string, string> } = {}): Promise<Reply> {
  return new Promise((done, fail) => {
    const headers: Record<string, string> = { ...options.headers }
    if (options.cookie) headers.Cookie = options.cookie
    const origin = options.origin === undefined ? url : options.origin
    if (origin !== null) headers.Origin = origin
    if (options.body !== undefined && !headers['Transfer-Encoding']) headers['Content-Length'] = String(Buffer.byteLength(options.body))
    const req = request({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8')
        let json: unknown
        try {
          json = JSON.parse(body)
        } catch {
          json = undefined
        }
        done({ status: res.statusCode!, headers: res.headers, body, json })
      })
    })
    req.on('error', fail)
    req.end(options.body)
  })
}

async function start(extra: Partial<ServerOptions> = {}) {
  homeos = await createHomeosServer({
    dataDir: join(root, 'data'),
    webDir: join(root, 'web'),
    firstAdmin: { username: 'owner', password: ADMIN },
    scryptN: 1024,
    now: () => clock,
    ...extra,
  })
  const at = await homeos.listen(0)
  url = at.url
  port = at.port
}
const restart = async (extra: Partial<ServerOptions> = {}) => {
  await homeos.close()
  await start(extra)
}

async function signIn(username: string, password = PASSWORD): Promise<string> {
  const reply = await call('POST', '/login', { body: JSON.stringify({ username, password }) })
  expect(reply.status).toBe(200)
  return reply.headers['set-cookie']![0].split(';')[0]
}
const send = (method: string, path: string, cookie: string, value?: unknown) => call(method, path, { cookie, body: value === undefined ? undefined : JSON.stringify(value) })

/** owner of "home"; anna admin, ed editor and vic viewer of "home" too; "other" holds bob only (and the owner, its maker). */
async function people() {
  const owner = await signIn('owner', ADMIN)
  for (const name of ['anna', 'ed', 'vic', 'bob']) expect((await send('POST', '/api/users', owner, { username: name, password: PASSWORD })).status).toBe(201)
  expect((await send('POST', '/api/workspaces', owner, { name: 'other' })).status).toBe(201)
  for (const [name, role] of [['anna', 'admin'], ['ed', 'editor'], ['vic', 'viewer']]) expect((await send('PUT', `/api/workspaces/home/members/${name}`, owner, { role })).status).toBe(200)
  expect((await send('PUT', '/api/workspaces/other/members/bob', owner, { role: 'admin' })).status).toBe(200)
  return { owner, anna: await signIn('anna'), ed: await signIn('ed'), vic: await signIn('vic'), bob: await signIn('bob') }
}
const files = '/api/workspaces/home/files'

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'homeos-server-'))
  mkdirSync(join(root, 'web', 'assets'), { recursive: true })
  writeFileSync(join(root, 'web', 'index.html'), '<!doctype html><title>editor</title>')
  writeFileSync(join(root, 'web', 'sw.js'), '//')
  writeFileSync(join(root, 'web', 'assets', 'a.js'), 'export {}')
  writeFileSync(join(root, 'secret.txt'), 'SECRET')
  clock = Date.now()
  await start()
})
afterEach(async () => {
  await homeos.close()
  rmSync(root, { recursive: true, force: true })
})

describe('accounts and sessions', () => {
  it('does not start without an account or a first admin, nor with a weak one', async () => {
    await expect(createHomeosServer({ dataDir: join(root, 'empty') })).rejects.toThrow(/HOMEOS_ADMIN_USER/)
    await expect(createHomeosServer({ dataDir: join(root, 'weak'), firstAdmin: { username: 'a', password: 'short' } })).rejects.toThrow(/12/)
  })

  it('keeps salted scrypt hashes, never the password, and ignores the first admin later', async () => {
    const stored = readFileSync(join(root, 'data', 'users.json'), 'utf8')
    expect(stored).not.toContain(ADMIN)
    expect(JSON.parse(stored).users.owner.salt.length).toBeGreaterThan(10)
    await restart({ firstAdmin: { username: 'intruder', password: PASSWORD } })
    expect((await call('POST', '/login', { body: JSON.stringify({ username: 'intruder', password: PASSWORD }) })).status).toBe(401)
    await signIn('owner', ADMIN)
  })

  it('refuses to replace a damaged users file', async () => {
    await homeos.close()
    writeFileSync(join(root, 'data', 'users.json'), '{broken')
    await expect(createHomeosServer({ dataDir: join(root, 'data'), firstAdmin: { username: 'owner', password: ADMIN } })).rejects.toThrow()
    expect(readFileSync(join(root, 'data', 'users.json'), 'utf8')).toBe('{broken')
    rmSync(join(root, 'data'), { recursive: true })
    await start()
  })

  it('sets a HttpOnly SameSite=Strict cookie, Secure and HSTS behind TLS', async () => {
    const login = () => call('POST', '/login', { body: JSON.stringify({ username: 'owner', password: ADMIN }), origin: url })
    const plain = (await login()).headers['set-cookie']![0]
    expect(plain).toMatch(/HttpOnly; SameSite=Strict/)
    expect(plain).not.toContain('Secure')
    await restart({ secureCookies: true })
    const reply = await call('POST', '/login', { body: JSON.stringify({ username: 'owner', password: ADMIN }), origin: url.replace('http:', 'https:') })
    expect(reply.headers['set-cookie']![0]).toMatch(/^__Host-homeos_session=.*; Secure$/)
    expect(reply.headers['strict-transport-security']).toBeTruthy()
  })

  it('takes a form login and shows the file list', async () => {
    const reply = await call('POST', '/login', { body: `username=owner&password=${ADMIN}`, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
    expect(reply.status).toBe(303)
    const list = await call('GET', '/', { cookie: reply.headers['set-cookie']![0].split(';')[0] })
    expect(list.body).toContain('Signed in as owner')
    expect((await call('GET', '/login')).body).toContain('<form')
  })

  it('refuses forged, expired and signed-out cookies', async () => {
    for (const cookie of ['homeos_session=forged', 'homeos_session=', `homeos_session=${'A'.repeat(43)}`]) expect((await call('GET', '/api/me', { cookie })).status).toBe(401)
    let cookie = await signIn('owner', ADMIN)
    expect((await call('GET', '/api/me', { cookie: `${cookie}x` })).status).toBe(401)
    clock += 9 * 3600_000
    expect((await call('GET', '/api/me', { cookie })).status).toBe(401)
    cookie = await signIn('owner', ADMIN)
    for (let hours = 0; hours < 7 * 24; hours += 7) {
      clock += 7 * 3600_000
      await call('GET', '/api/me', { cookie })
    }
    // Used all along, and still ended by its age.
    clock += 3600_000
    expect((await call('GET', '/api/me', { cookie })).status).toBe(401)
    cookie = await signIn('owner', ADMIN)
    expect((await call('POST', '/logout', { cookie })).status).toBe(303)
    expect((await call('GET', '/api/me', { cookie })).status).toBe(401)
  })

  it('limits failed logins, also sent all at once, and lets go after the window', async () => {
    const wrong = () => call('POST', '/login', { body: JSON.stringify({ username: 'owner', password: 'not-the-password' }) })
    const statuses = (await Promise.all(Array.from({ length: 12 }, wrong))).map((r) => r.status)
    expect(statuses.filter((s) => s === 401)).toHaveLength(5)
    expect(statuses.filter((s) => s === 429)).toHaveLength(7)
    expect((await call('POST', '/login', { body: JSON.stringify({ username: 'owner', password: ADMIN }) })).status).toBe(429)
    clock += 16 * 60_000
    await signIn('owner', ADMIN)
  })

  it('limits one address trying many names, and does not trust X-Forwarded-For unasked', async () => {
    let last = 0
    for (let i = 0; i < 21; i++) {
      last = (await call('POST', '/login', { body: JSON.stringify({ username: `u${i}`, password: 'x' }), headers: { 'X-Forwarded-For': `10.0.0.${i}` } })).status
    }
    expect(last).toBe(429)
  })

  it('ends the other sessions when a password changes', async () => {
    const one = await signIn('owner', ADMIN)
    const two = await signIn('owner', ADMIN)
    expect((await send('POST', '/api/password', one, { current: 'wrong-password-1', password: PASSWORD })).status).toBe(403)
    expect((await send('POST', '/api/password', one, { current: ADMIN, password: 'short' })).status).toBe(400)
    expect((await send('POST', '/api/password', one, { current: ADMIN, password: PASSWORD })).status).toBe(200)
    expect((await call('GET', '/api/me', { cookie: one })).status).toBe(200)
    expect((await call('GET', '/api/me', { cookie: two })).status).toBe(401)
  })

  it('has no self-registration', async () => {
    expect((await call('POST', '/api/users', { body: JSON.stringify({ username: 'eve', password: PASSWORD }) })).status).toBe(401)
    expect((await call('POST', '/register', { body: '{}' })).status).toBe(401)
  })
})

describe('CSRF and Host', () => {
  it('refuses writes with no, a null or a foreign Origin', async () => {
    const cookie = await signIn('owner', ADMIN)
    for (const origin of [null, 'null', 'http://evil.example', `${url}.evil.example`, url.replace('http:', 'https:')]) {
      expect((await call('PUT', `${files}/a.opencalque`, { cookie, origin, body: drawing('a') })).status).toBe(403)
      expect((await call('POST', '/logout', { cookie, origin })).status).toBe(403)
      expect((await call('POST', '/login', { origin, body: JSON.stringify({ username: 'owner', password: ADMIN }) })).status).toBe(403)
    }
    expect((await call('GET', '/api/me', { cookie })).status).toBe(200)
    expect((await call('GET', `${files}/a.opencalque`, { cookie })).status).toBe(404)
  })

  it('refuses a rebound host name, and keeps to the configured origins', async () => {
    expect((await call('GET', '/login', { headers: { Host: 'evil.example' } })).status).toBe(421)
    await restart({ origins: ['https://plans.example.test'] })
    expect((await call('GET', '/login')).status).toBe(421)
    expect((await call('GET', '/healthz')).status).toBe(200)
    const headers = { Host: 'plans.example.test' }
    const body = JSON.stringify({ username: 'owner', password: ADMIN })
    expect((await call('POST', '/login', { headers, body, origin: 'https://plans.example.test' })).status).toBe(200)
    expect((await call('POST', '/login', { headers, body, origin: 'http://plans.example.test' })).status).toBe(403)
  })
})

describe('roles and isolation', () => {
  it('lets a viewer read and nothing else', async () => {
    const { ed, vic } = await people()
    expect((await call('PUT', `${files}/plan.opencalque`, { cookie: ed, body: drawing('v1') })).status).toBe(201)
    expect((await call('GET', `${files}/plan.opencalque`, { cookie: vic })).body).toBe(drawing('v1'))
    expect((await call('PUT', `${files}/plan.opencalque`, { cookie: vic, body: drawing('v2') })).status).toBe(403)
    expect((await call('PUT', `${files}/new.opencalque`, { cookie: vic, body: drawing('v2') })).status).toBe(403)
    expect((await send('DELETE', `${files}/plan.opencalque`, vic)).status).toBe(403)
    expect((await send('POST', `${files}/plan.opencalque/versions/000001/restore`, vic)).status).toBe(403)
    expect((await send('GET', '/api/workspaces/home/backup', vic)).status).toBe(403)
    expect((await send('POST', '/api/workspaces/home/restore', vic, {})).status).toBe(403)
    expect((await send('GET', '/api/workspaces/home/members', vic)).status).toBe(403)
    expect((await send('PUT', '/api/workspaces/home/members/vic', vic, { role: 'admin' })).status).toBe(403)
    expect((await send('POST', '/api/users', vic, { username: 'x', password: PASSWORD })).status).toBe(403)
    expect((await call('GET', `${files}/plan.opencalque`, { cookie: ed })).body).toBe(drawing('v1'))
    expect((await call('GET', '/', { cookie: vic })).body).not.toContain('type="file"')
  })

  it('keeps editors and workspace admins out of what is not theirs to give', async () => {
    const { ed, anna } = await people()
    expect((await send('GET', '/api/workspaces/home/backup', ed)).status).toBe(403)
    expect((await send('PUT', '/api/workspaces/home/members/ed', ed, { role: 'admin' })).status).toBe(403)
    expect((await send('POST', '/api/users', anna, { username: 'x', password: PASSWORD })).status).toBe(403)
    expect((await send('POST', '/api/workspaces', anna, { name: 'x' })).status).toBe(403)
    expect((await send('DELETE', '/api/users/bob', anna)).status).toBe(403)
  })

  it('answers another workspace as one that does not exist, for every route', async () => {
    const { bob, anna } = await people()
    await call('PUT', `${files}/plan.opencalque`, { cookie: anna, body: drawing('secret') })
    const routes: [string, string][] = [
      ['GET', files], ['GET', `${files}/plan.opencalque`], ['PUT', `${files}/plan.opencalque`], ['DELETE', `${files}/plan.opencalque`],
      ['GET', `${files}/plan.opencalque/versions`], ['GET', `${files}/plan.opencalque/versions/000001`], ['POST', `${files}/plan.opencalque/versions/000001/restore`],
      ['GET', '/api/workspaces/home/backup'], ['POST', '/api/workspaces/home/restore'], ['GET', '/api/workspaces/home/members'], ['PUT', '/api/workspaces/home/members/bob'],
    ]
    for (const [method, path] of routes) {
      const reply = await call(method, path, { cookie: bob, body: method === 'GET' ? undefined : '{"role":"admin"}' })
      expect([method, path, reply.status]).toEqual([method, path, 404])
      expect(reply.body).not.toContain('secret')
    }
    expect((await call('GET', '/', { cookie: bob })).body).not.toContain('plan.opencalque')
    expect((await send('GET', '/api/workspaces/constructor/files', bob)).status).toBe(404)
    expect((await send('GET', '/api/workspaces/__proto__/files', bob)).status).toBe(404)
  })

  it('takes access away at once, and keeps one admin', async () => {
    const { owner, anna, ed } = await people()
    expect((await send('DELETE', '/api/workspaces/home/members/ed', anna)).status).toBe(200)
    expect((await send('GET', files, ed)).status).toBe(404)
    expect((await send('DELETE', '/api/workspaces/home/members/anna', owner)).status).toBe(200)
    expect((await send('DELETE', '/api/workspaces/home/members/owner', owner)).status).toBe(409)
    expect((await send('DELETE', '/api/users/bob', owner)).status).toBe(200)
    expect((await send('DELETE', '/api/users/owner', owner)).status).toBe(409)
  })

  it('does not give a new workspace named like an object property to anyone', async () => {
    const { owner, bob } = await people()
    expect((await send('POST', '/api/workspaces', owner, { name: 'constructor' })).status).toBe(201)
    expect((await send('GET', '/api/workspaces/constructor/files', bob)).status).toBe(404)
  })
})

describe('files', () => {
  it('refuses traversal and odd names', async () => {
    const { bob } = await people()
    const names = [
      '..', '%2e%2e', '..%2f..%2fusers.json', '%2e%2e%2f%2e%2e%2fusers.json', '..%5c..%5cusers.json', '.hidden.json', 'a..json', 'a%00.json',
      'users.json%2f..', 'x.exe', 'x', `${'a'.repeat(200)}.json`, '%ff.json',
    ]
    for (const name of names) {
      for (const method of ['GET', 'PUT', 'DELETE']) {
        const reply = await call(method, `/api/workspaces/other/files/${name}`, { cookie: bob, body: method === 'PUT' ? '{}' : undefined })
        expect([name, method, reply.status >= 400 && reply.status < 500]).toEqual([name, method, true])
        expect(reply.body).not.toContain('"hash"')
      }
    }
    for (const path of ['/api/workspaces/other/files/../../home/files', '/api/workspaces/..%2fhome/files', '/api/workspaces/other/files/a.json/versions/..%2f..%2f..']) {
      expect((await call('GET', path, { cookie: bob })).status).toBeGreaterThanOrEqual(400)
    }
    expect(readdirSync(join(root, 'data', 'workspaces'))).toEqual([])
    expect(isFileName('Ground floor v2.opencalque')).toBe(true)
  })

  it('does not follow a link planted in the data directory', async () => {
    const cookie = await signIn('owner', ADMIN)
    mkdirSync(join(root, 'data', 'workspaces', 'home', 'link.json'), { recursive: true })
    symlinkSync(join(root, 'secret.txt'), join(root, 'data', 'workspaces', 'home', 'link.json', '000001'))
    const reply = await call('GET', `${files}/link.json`, { cookie })
    expect(reply.status).toBe(404)
    expect(reply.body).not.toContain('SECRET')
  })

  it('refuses content that is not what it says, and runs the extra check', async () => {
    const cookie = await signIn('owner', ADMIN)
    const put = (name: string, body: string | Buffer) => call('PUT', `${files}/${name}`, { cookie, body })
    expect((await put('a.opencalque', 'not json')).status).toBe(422)
    expect((await put('a.opencalque', '{"format":"other"}')).status).toBe(422)
    expect((await put('a.json', Buffer.from([0xff, 0xfe, 0]))).status).toBe(422)
    expect((await put('a.csv', 'a\0b')).status).toBe(422)
    expect((await put('readings.csv', 'time,watts\n2026-01-01T00:00:00Z,\n')).status).toBe(201)
    await restart({ validate: () => { throw new Error('refused by the check') } })
    const again = await signIn('owner', ADMIN)
    expect((await call('PUT', `${files}/b.json`, { cookie: again, body: '{}' })).json.error).toBe('refused by the check')
  })

  it('keeps every version, restores one, and keeps unknown properties byte for byte', async () => {
    const cookie = await signIn('owner', ADMIN)
    const path = `${files}/plan.opencalque`
    const put = (body: string, headers?: Record<string, string>) => call('PUT', path, { cookie, body, headers })
    const first = await put(drawing('v1'))
    expect((await put(drawing('v2'))).json.version).toBe('000002')
    expect((await put(drawing('v2'))).json.version).toBe('000002')
    expect((await put(drawing('v3'), { 'If-Match': String(first.headers.etag) })).status).toBe(412)
    expect((await put(drawing('v3'), { 'If-None-Match': '*' })).status).toBe(412)
    expect((await send('GET', `${path}/versions`, cookie)).json.versions.map((v: any) => v.id)).toEqual(['000001', '000002'])
    expect((await send('GET', `${path}/versions/000001`, cookie)).body).toBe(drawing('v1'))
    expect((await send('POST', `${path}/versions/000001/restore`, cookie)).json.version).toBe('000003')
    expect((await send('GET', path, cookie)).body).toBe(drawing('v1'))
    expect((await send('DELETE', path, cookie)).status).toBe(200)
    expect((await send('GET', path, cookie)).status).toBe(404)
    expect(readdirSync(join(root, 'data', 'trash'))).toHaveLength(1)
  })

  it('drops the oldest versions past the limit', async () => {
    await restart({ maxVersions: 2 })
    const cookie = await signIn('owner', ADMIN)
    for (const n of [1, 2, 3]) await call('PUT', `${files}/a.json`, { cookie, body: `{"n":${n}}` })
    expect((await send('GET', `${files}/a.json/versions`, cookie)).json.versions.map((v: any) => v.id)).toEqual(['000002', '000003'])
  })

  it('limits bodies, with or without a Content-Length, and the workspace as a whole', async () => {
    await restart({ maxFileBytes: 1000, maxWorkspaceBytes: 1500 })
    const cookie = await signIn('owner', ADMIN)
    const big = JSON.stringify({ a: 'x'.repeat(5000) })
    expect((await call('PUT', `${files}/a.json`, { cookie, body: big })).status).toBe(413)
    expect((await call('PUT', `${files}/a.json`, { cookie, body: big, headers: { 'Transfer-Encoding': 'chunked' } })).status).toBe(413)
    expect((await call('POST', '/login', { body: 'x'.repeat(100_000) })).status).toBe(413)
    const some = JSON.stringify({ a: 'x'.repeat(900) })
    expect((await call('PUT', `${files}/a.json`, { cookie, body: some })).status).toBe(201)
    expect((await call('PUT', `${files}/b.json`, { cookie, body: some })).status).toBe(507)
    expect((await send('GET', files, cookie)).json.files.map((f: any) => f.name)).toEqual(['a.json'])
  })
})

describe('backup and restore', () => {
  // Empty files weigh nothing, so their number is capped by itself.
  it('refuses more files than a workspace may hold', async () => {
    const cookie = await signIn('owner', ADMIN)
    const files_ = Array.from({ length: 1001 }, (_, i) => ({ name: `${i}.csv`, versions: [{ id: '000001', content: '' }] }))
    const made = await call('POST', '/api/workspaces/home/restore', { cookie, body: JSON.stringify({ format: 'homeos-backup', version: 1, files: files_ }) })
    expect(made.status).toBe(422)
  })

  it('brings a workspace back with its history, and keeps what it replaces', async () => {
    const { anna, bob } = await people()
    await call('PUT', `${files}/plan.opencalque`, { cookie: anna, body: drawing('v1') })
    await call('PUT', `${files}/plan.opencalque`, { cookie: anna, body: drawing('v2') })
    const backup = (await send('GET', '/api/workspaces/home/backup', anna)).body
    await send('DELETE', `${files}/plan.opencalque`, anna)
    await call('PUT', `${files}/later.json`, { cookie: anna, body: '{}' })
    expect((await call('POST', '/api/workspaces/home/restore', { cookie: anna, body: backup })).json).toEqual({ restored: 1 })
    expect((await send('GET', files, anna)).json.files.map((f: any) => [f.name, f.versions])).toEqual([['plan.opencalque', 2]])
    expect(readdirSync(join(root, 'data', 'trash')).some((n) => n.includes('workspace-home'))).toBe(true)
    // A backup restored elsewhere goes into the workspace asked for, not the one it names.
    expect((await call('POST', '/api/workspaces/other/restore', { cookie: bob, body: backup })).status).toBe(200)
  })

  it('changes nothing when any part of a backup is bad', async () => {
    const cookie = await signIn('owner', ADMIN)
    await call('PUT', `${files}/keep.json`, { cookie, body: '{}' })
    const version = { id: '000001', content: Buffer.from('{}').toString('base64') }
    const good = { name: 'ok.json', versions: [version] }
    const bad = [
      { name: '../../users.json', versions: [version] },
      { name: 'x.json', versions: [{ ...version, id: '../../x' }] },
      { name: 'x.json', versions: [{ ...version, content: Buffer.from('nope').toString('base64') }] },
      { name: 'x.json', versions: [] },
      good,
    ]
    for (const file of bad) {
      const reply = await send('POST', '/api/workspaces/home/restore', cookie, { format: 'homeos-backup', version: 1, files: [good, file] })
      expect(reply.status).toBe(422)
    }
    expect((await send('GET', files, cookie)).json.files.map((f: any) => f.name)).toEqual(['keep.json'])
    expect(readdirSync(join(root, 'data')).filter((n) => n.startsWith('restore-'))).toEqual([])
  })
})

describe('the editor and headers', () => {
  it('serves the build behind the login only, with security headers', async () => {
    expect((await call('GET', '/editor/')).headers.location).toBe('/login')
    expect((await call('GET', '/editor/assets/a.js')).status).toBe(303)
    const cookie = await signIn('owner', ADMIN)
    const index = await call('GET', '/editor/', { cookie })
    expect(index.body).toContain('editor')
    expect(index.headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(index.headers['x-content-type-options']).toBe('nosniff')
    expect(index.headers['x-frame-options']).toBe('DENY')
    expect((await call('GET', '/editor/assets/a.js', { cookie })).headers['content-type']).toContain('javascript')
    expect((await call('GET', '/editor/sw.js', { cookie })).status).toBe(404)
    for (const path of ['/editor/../secret.txt', '/editor/%2e%2e/secret.txt', '/editor/..%2fsecret.txt', '/editor/assets/..%2f..%2fsecret.txt', '/editor//etc/passwd']) {
      const reply = await call('GET', path, { cookie })
      expect(reply.status).toBeGreaterThanOrEqual(400)
      expect(reply.body).not.toContain('SECRET')
    }
    symlinkSync(join(root, 'secret.txt'), join(root, 'web', 'out.txt'))
    expect((await call('GET', '/editor/out.txt', { cookie })).status).toBe(404)
  })

  it('reads its settings from the environment', () => {
    const { options, host, port } = optionsFromEnv({ HOMEOS_ADMIN_USER: 'a', HOMEOS_ADMIN_PASSWORD: PASSWORD })
    expect([host, port, options.secureCookies, options.firstAdmin?.username]).toEqual(['127.0.0.1', 8787, false, 'a'])
    expect(() => optionsFromEnv({ HOMEOS_PORT: 'x' })).toThrow()
    expect(() => optionsFromEnv({ HOMEOS_SECURE: 'yes' })).toThrow()
  })

  it('runs as a single file under Node alone, as the container does', async () => {
    const app = join(root, 'app')
    mkdirSync(app)
    writeFileSync(join(app, 'package.json'), '{"type":"module"}')
    writeFileSync(join(app, 'server.ts'), readFileSync(fileURLToPath(new URL('../src/node/server.ts', import.meta.url))))
    const child = spawn(process.execPath, ['--experimental-strip-types', join(app, 'server.ts')], {
      env: { HOMEOS_DATA: join(app, 'data'), HOMEOS_PORT: '0', HOMEOS_ADMIN_USER: 'owner', HOMEOS_ADMIN_PASSWORD: ADMIN },
    })
    try {
      const at = await new Promise<string>((done, fail) => {
        let output = ''
        child.stdout.on('data', (d) => {
          output += d
          const found = /on (http:\/\/\S+),/.exec(output)
          if (found) done(found[1])
        })
        child.on('exit', (code) => fail(new Error(`exit ${code}`)))
      })
      expect(await (await fetch(`${at}/healthz`)).text()).toBe('ok')
      expect(existsSync(join(app, 'data', 'users.json'))).toBe(true)
    } finally {
      child.kill()
    }
  })
})

describe('what must not be lost or made up', () => {
  const signedIn = () => signIn('owner', ADMIN)
  const trashed = () => readdirSync(join(root, 'data', 'trash'))

  it('keeps the name of a deleted file in the trash', async () => {
    const cookie = await signedIn()
    await call('PUT', `${files}/Ground floor.json`.replace(' ', '%20'), { cookie, body: '{"n":1}' })
    expect((await send('DELETE', `${files}/Ground%20floor.json`, cookie)).status).toBe(200)
    expect(readFileSync(join(root, 'data', 'trash', trashed()[0], 'Ground floor.json', '000001'), 'utf8')).toBe('{"n":1}')
  })

  it('never prunes the trash of another workspace whose name ends alike', async () => {
    const cookie = await signedIn()
    expect((await send('POST', '/api/workspaces', cookie, { name: 'my-file-home' })).status).toBe(201)
    const remove = async (workspace: string, name: string) => {
      const path = `/api/workspaces/${workspace}/files/${name}.json`
      await call('PUT', path, { cookie, body: '{}' })
      expect((await send('DELETE', path, cookie)).status).toBe(200)
      clock += 1000
    }
    await remove('my-file-home', 'theirs')
    for (let i = 0; i < 21; i++) await remove('home', `mine${i}`)
    expect(trashed().filter((entry) => entry.endsWith('-file-my-file-home'))).toHaveLength(1)
    expect(trashed().filter((entry) => /^\d+-[0-9a-f]+-file-home$/.test(entry))).toHaveLength(20)
  })

  it('keeps when each version was saved through a backup and restore', async () => {
    const cookie = await signedIn()
    await call('PUT', `${files}/a.json`, { cookie, body: '{}' })
    const then = new Date('2024-03-05T10:20:30.000Z')
    utimesSync(join(root, 'data', 'workspaces', 'home', 'a.json', '000001'), then, then)
    const backup = (await send('GET', '/api/workspaces/home/backup', cookie)).body
    expect((await call('POST', '/api/workspaces/home/restore', { cookie, body: backup })).status).toBe(200)
    expect((await send('GET', `${files}/a.json/versions`, cookie)).json.versions[0].saved).toBe(then.toISOString())
  })

  it('refuses a backup with damaged content, a version number it could not count on from, or a bad date', async () => {
    const cookie = await signedIn()
    const content = Buffer.from('time,watts\n1,2\n').toString('base64')
    const restore = async (version: object) => (await send('POST', '/api/workspaces/home/restore', cookie, { format: 'homeos-backup', version: 1, files: [{ name: 'a.csv', versions: [version] }] })).status
    expect(await restore({ id: '000001', content: `${content.slice(0, 4)}!!!!${content.slice(4)}` })).toBe(422)
    expect(await restore({ id: '000001', content: content.slice(0, -3) })).toBe(422)
    expect(await restore({ id: '999999999999', content })).toBe(422)
    expect(await restore({ id: '0000001', content })).toBe(422)
    expect(await restore({ id: '000001', content, saved: 'yesterday' })).toBe(422)
    expect(await restore({ id: '000001', content })).toBe(200)
  })

  it('has a save on the disk before it says so', async () => {
    const cookie = await signedIn()
    vi.mocked(fsyncSync).mockClear()
    expect((await call('PUT', `${files}/a.json`, { cookie, body: '{}' })).status).toBe(201)
    // The file, then the directory that names it.
    expect(vi.mocked(fsyncSync).mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('takes a drawing under its former extension, checked as a drawing', async () => {
    const cookie = await signedIn()
    const old = JSON.stringify({ format: 'opencad', version: 1, nodes: {} })
    expect((await call('PUT', `${files}/old.opencad`, { cookie, body: '{}' })).status).toBe(422)
    expect((await call('PUT', `${files}/old.opencad`, { cookie, body: old })).status).toBe(201)
    expect((await call('GET', `${files}/old.opencad`, { cookie })).body).toBe(old)
    expect((await call('GET', '/', { cookie })).body).toContain('accept=".opencalque,.opencad,.json,.csv"')
  })

  it('refuses a configured origin that is not a web address, rather than refusing every request later', async () => {
    for (const origin of ['localhost:8787', 'plans.example.test', 'ftp://plans.example.test']) {
      await expect(createHomeosServer({ dataDir: join(root, 'data'), origins: [origin] })).rejects.toThrow(/https:\/\/plans/)
    }
  })

  it('says so on the list page when an upload gets no answer', async () => {
    const script = (await call('GET', '/ui.js', { cookie: await signedIn() })).body
    let submit: (event: object) => Promise<void> = async () => {}
    const output = { textContent: '' }
    const form = {
      dataset: { workspace: 'home' },
      addEventListener: (_: string, listener: typeof submit) => (submit = listener),
      querySelector: (selector: string) => (selector === 'output' ? output : { files: [{ name: 'a.json' }] }),
    }
    new Function('document', 'fetch', 'location', script)({ querySelectorAll: () => [form] }, () => Promise.reject(new TypeError('reset')), {})
    await submit({ preventDefault: () => {} })
    expect(output.textContent).toMatch(/failed/i)
  })
})

it('refuses, before parsing it, a JSON file of more values than would fit in memory', () => {
  expect(() => checkContent('a.json', Buffer.from(`[${'[],'.repeat(2_100_000)}[]]`))).toThrow(/more values/)
  // Commas and brackets in a string are only its text, after a quote within it too.
  expect(() => checkContent('a.json', Buffer.from(JSON.stringify({ text: `\\"${',[{'.repeat(2_100_000)}` })))).not.toThrow()
})
