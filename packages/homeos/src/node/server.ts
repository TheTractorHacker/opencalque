/**
 * The optional self-hosted HomeOS server: accounts, workspaces (one per property) and their project
 * files with version history. Node built-ins only and no imports of the workspace packages, so that
 * `node --experimental-strip-types server.ts` runs this one file as it is.
 *
 * Roles are per workspace: viewer reads, editor also writes, admin also manages members, backup and
 * restore. The first account, made from the environment, is also the server owner, the only one who
 * creates accounts and workspaces. Being the owner gives no access to a workspace's files.
 *
 * On disk, under `dataDir`:
 *   users.json                               accounts and workspace names
 *   workspaces/<workspace>/<file>/<000001>   every saved version of a file; the last is current
 *   trash/                                   deleted files and workspaces replaced by a restore
 *
 * Files are stored byte for byte. They are checked for shape only (see `checkContent`); pass
 * `validate` for more.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export type Role = 'viewer' | 'editor' | 'admin'

export interface ServerOptions {
  /** Where accounts and files are kept. Created if missing. */
  dataDir: string
  /** The built web editor (apps/web/dist). Without it `/editor/` answers 404. */
  webDir?: string
  /** Makes the first account and the workspace `home`, only when there is no account yet. */
  firstAdmin?: { username: string; password: string }
  /** The addresses people use, e.g. `https://plans.example.lan`. Writes must come from one, and requests must name one as Host. */
  origins?: string[]
  /** Set when browsers reach the server over TLS (a reverse proxy): `Secure` cookies and HSTS. */
  secureCookies?: boolean
  /** Take the client's address from the last entry of X-Forwarded-For, for rate limiting. Only behind a proxy that sets it. */
  trustProxy?: boolean
  maxFileBytes?: number
  /** All versions of all files of one workspace together. */
  maxWorkspaceBytes?: number
  /** The largest backup made or restored. */
  maxBackupBytes?: number
  /** Versions kept of each file; the oldest go first. */
  maxVersions?: number
  sessionIdleMs?: number
  sessionMaxMs?: number
  loginWindowMs?: number
  /** Failed logins of one account from one address within the window before it must wait. */
  loginMaxFailures?: number
  /** scrypt's cost, a power of two. Lower it only in tests. */
  scryptN?: number
  /** Further checking of a file about to be saved: throw to refuse it with the error's message. */
  validate?: (name: string, content: Buffer) => void
  now?: () => number
}

export interface HomeosServer {
  server: Server
  /** Listens on 127.0.0.1 unless told otherwise; port 0 picks a free one. */
  listen(port?: number, host?: string): Promise<{ host: string; port: number; url: string }>
  close(): Promise<void>
}

interface User {
  salt: string
  hash: string
  n: number
  owner: boolean
  roles: Record<string, Role>
}
interface Store {
  version: 1
  users: Record<string, User>
  workspaces: string[]
}
interface Session {
  user: string
  created: number
  seen: number
}

const WORKSPACE = /^[a-z0-9][a-z0-9-]{0,39}$/
const USERNAME = /^[a-z0-9][a-z0-9._-]{0,39}$/
const FILE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,99}\.(opencalque|opencad|json|csv)$/
const VERSION = /^\d{6,12}$/
const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3 }
const MIN_PASSWORD = 12
const MAX_PASSWORD = 1024
const SMALL_BODY = 16 * 1024
const MAX_TRASH = 20
/** Files of one workspace: empty ones weigh nothing against its size. */
const MAX_FILES = 1000
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1'])

const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined)
const isPlain = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** A name a project file may be saved under: no separators, no leading dot, a known extension. */
export function isFileName(name: string): boolean {
  return FILE.test(name) && !name.includes('..')
}

/**
 * The most values a JSON text may hold. Parsed, each takes memory many times its bytes: 5 MB of
 * empty lists took 150 MB, and a whole file of them would stop the server.
 */
const MAX_JSON_VALUES = 4_000_000

/** Whether a JSON text holds more values than that: counted by what opens and separates them, outside strings, before anything is parsed. */
function tooManyValues(content: Buffer): boolean {
  let count = 0
  let quoted = false
  for (let i = 0; i < content.length; i++) {
    const byte = content[i]
    if (quoted) {
      if (byte === 0x5c) i++
      else if (byte === 0x22) quoted = false
    } else if (byte === 0x22) quoted = true
    else if ((byte === 0x2c || byte === 0x5b || byte === 0x7b) && ++count > MAX_JSON_VALUES) return true
  }
  return false
}

/** Throws unless the content is what its extension says: a drawing, JSON, or UTF-8 text. */
export function checkContent(name: string, content: Buffer): void {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(content)
  } catch {
    throw new Error('The file is not UTF-8 text.')
  }
  if (name.endsWith('.csv')) {
    if (text.includes('\0')) throw new Error('The CSV file holds binary data.')
    return
  }
  if (tooManyValues(content)) throw new Error('The file holds more values than can be read.')
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('The file is not valid JSON.')
  }
  // `.opencad` is what a drawing was saved as before the app was renamed.
  if (!name.endsWith('.opencalque') && !name.endsWith('.opencad')) return
  const drawing = isPlain(json) && (json.format === 'opencalque' || json.format === 'opencad') && Number.isInteger(json.version) && (json.version as number) >= 1 && isPlain(json.nodes)
  if (!drawing) throw new Error('The file is not an HomeOS Planner drawing (format, version and nodes).')
}

function hashPassword(password: string, salt: string, n: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    scrypt(password, Buffer.from(salt, 'base64'), 32, { N: n, r: 8, p: 3, maxmem: 256 * n * 8 }, (error, key) => (error ? fail(error) : done(key)))
  })
}

function checkPassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
    throw new HttpError(400, `A password has ${MIN_PASSWORD} to ${MAX_PASSWORD} characters.`)
  }
  return password
}

/** A new file that is on the disk, not only in the system's cache, when this returns. */
function writeDurable(path: string, content: string | Buffer): void {
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(fd, content)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Puts a directory's names on the disk too. Not every system lets a directory be opened for that. */
function syncDir(path: string): void {
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    fsyncSync(fd)
  } catch (error) {
    if (!['EISDIR', 'EPERM', 'EINVAL', 'EACCES'].includes((error as { code?: string }).code ?? '')) throw error
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** Writes beside the target and renames over it, so that a crash leaves the old file or the new one. */
function writeAtomic(path: string, content: string | Buffer): void {
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`
  try {
    writeDurable(temp, content)
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
  syncDir(dirname(path))
}

/** An origin as browsers send it. Anything else would have every request refused. */
function webOrigin(address: string): string {
  const url = URL.canParse(address) ? new URL(address) : undefined
  if (url?.protocol !== 'http:' && url?.protocol !== 'https:') throw new Error(`An origin is an address such as https://plans.example.lan, not "${address}".`)
  return url.origin
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')

const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
/** As the build's own meta tag (apps/web/csp.ts), with what only a header can say. */
const EDITOR_CSP =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data: blob:; media-src 'self' blob:; " +
  "connect-src 'self' https: http://localhost:* http://127.0.0.1:*; base-uri 'self'; frame-ancestors 'none'"

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
}

const UI_SCRIPT = `for (const form of document.querySelectorAll('form[data-workspace]')) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const file = form.querySelector('input[type=file]').files[0]
    const status = form.querySelector('output')
    if (!file) return
    status.textContent = 'Uploading...'
    let response
    try {
      response = await fetch('/api/workspaces/' + form.dataset.workspace + '/files/' + encodeURIComponent(file.name), { method: 'PUT', body: file })
    } catch {
      status.textContent = 'Upload failed: the server gave no answer. The file may be too large.'
      return
    }
    if (response.ok) location.reload()
    else status.textContent = (await response.json().catch(() => ({}))).error || 'Upload failed (' + response.status + ')'
  })
}
`

const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>` +
  `<style>body{font:15px/1.5 system-ui,sans-serif;max-width:44em;margin:40px auto;padding:0 16px}label{display:block;margin:8px 0}li{margin:4px 0}</style></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`

const loginPage = (message = '') =>
  page(
    'HomeOS sign in',
    `${message ? `<p role="alert">${escapeHtml(message)}</p>` : ''}<form method="post" action="/login"><label>User name <input name="username" autocomplete="username" required></label>` +
      `<label>Password <input name="password" type="password" autocomplete="current-password" required></label><button>Sign in</button></form>`,
  )

export async function createHomeosServer(options: ServerOptions): Promise<HomeosServer> {
  const dataDir = resolve(options.dataDir)
  const webDir = options.webDir ? resolve(options.webDir) : undefined
  const maxFile = options.maxFileBytes ?? 50 * 1024 * 1024
  const maxWorkspace = options.maxWorkspaceBytes ?? 256 * 1024 * 1024
  const maxBackup = options.maxBackupBytes ?? 384 * 1024 * 1024
  const maxVersions = Math.max(1, options.maxVersions ?? 50)
  const idleMs = options.sessionIdleMs ?? 8 * 3600_000
  const maxMs = options.sessionMaxMs ?? 7 * 24 * 3600_000
  const windowMs = options.loginWindowMs ?? 15 * 60_000
  const maxFailures = options.loginMaxFailures ?? 5
  const n = options.scryptN ?? 32768
  const now = options.now ?? Date.now
  const secure = options.secureCookies ?? false
  const origins = (options.origins ?? []).map(webOrigin)
  const hosts = new Set(origins.map((origin) => new URL(origin).host))
  const cookieName = secure ? '__Host-homeos_session' : 'homeos_session'

  const workspacesDir = join(dataDir, 'workspaces')
  const trashDir = join(dataDir, 'trash')
  const usersFile = join(dataDir, 'users.json')
  for (const dir of [dataDir, workspacesDir, trashDir]) mkdirSync(dir, { recursive: true, mode: 0o700 })

  // A users file that cannot be read stops the server: it is never replaced by a new one.
  let store: Store = { version: 1, users: {}, workspaces: [] }
  if (existsSync(usersFile)) {
    const read = JSON.parse(readFileSync(usersFile, 'utf8')) as Store
    if (read.version !== 1 || !isPlain(read.users) || !Array.isArray(read.workspaces)) throw new Error(`${usersFile} is not a HomeOS users file.`)
    store = read
  }
  const saveStore = () => writeAtomic(usersFile, JSON.stringify(store, null, 2))

  const makeUser = async (password: string, owner: boolean): Promise<User> => {
    const salt = randomBytes(16).toString('base64')
    return { salt, hash: (await hashPassword(password, salt, n)).toString('base64'), n, owner, roles: {} }
  }
  if (Object.keys(store.users).length === 0) {
    const first = options.firstAdmin
    if (!first) throw new Error('There is no account yet: set HOMEOS_ADMIN_USER and HOMEOS_ADMIN_PASSWORD to make the first one.')
    if (!USERNAME.test(first.username)) throw new Error('The first account needs a user name of lower-case letters, digits, ".", "_" or "-".')
    const user = await makeUser(checkPassword(first.password), true)
    user.roles.home = 'admin'
    store.users[first.username] = user
    store.workspaces = ['home']
    saveStore()
  }
  /** Hashed against when the account does not exist, so that both answers take as long. */
  const dummy = await makeUser(randomBytes(24).toString('base64'), false)
  const verify = async (user: User | undefined, password: string) => {
    const against = user ?? dummy
    const given = await hashPassword(password, against.salt, against.n)
    const kept = Buffer.from(against.hash, 'base64')
    return given.length === kept.length && timingSafeEqual(given, kept) && user !== undefined
  }

  const sessions = new Map<string, Session>()
  const endSessions = (user: string, keep?: string) => {
    for (const [key, session] of sessions) if (session.user === user && key !== keep) sessions.delete(key)
  }
  const sessionOf = (req: IncomingMessage) => {
    const pairs = (req.headers.cookie ?? '').split(';').map((part) => part.trim())
    const token = pairs.find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1)
    if (!token) return undefined
    const key = sha256(token)
    const session = sessions.get(key)
    if (!session) return undefined
    const time = now()
    const user = own(store.users, session.user)
    if (!user || time - session.seen > idleMs || time - session.created > maxMs) {
      sessions.delete(key)
      return undefined
    }
    session.seen = time
    return { key, name: session.user, user }
  }
  const cookie = (value: string, maxAge: number) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`

  /** Attempts are counted before the password is hashed, so that many at once count too. */
  const attempts = new Map<string, { count: number; since: number }>()
  const attempt = (key: string, limit: number) => {
    const time = now()
    if (attempts.size > 10_000) for (const [k, v] of attempts) if (time - v.since >= windowMs) attempts.delete(k)
    let entry = attempts.get(key)
    if (!entry || time - entry.since >= windowMs) attempts.set(key, (entry = { count: 0, since: time }))
    if (entry.count >= limit) throw new HttpError(429, 'Too many attempts. Wait and try again.')
    entry.count++
  }
  const addressOf = (req: IncomingMessage) => {
    const forwarded = options.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim() : ''
    return forwarded || req.socket.remoteAddress || ''
  }
  /** Checks a password under the rate limits of this account from this address, and of the address. */
  const limitedVerify = async (req: IncomingMessage, name: string, password: string) => {
    const address = addressOf(req)
    const pair = JSON.stringify([address, name.slice(0, 40)])
    attempt(address, maxFailures * 4)
    attempt(pair, maxFailures)
    const ok = await verify(own(store.users, name), password)
    if (ok) {
      attempts.delete(pair)
      const entry = attempts.get(address)
      if (entry) entry.count--
    }
    return ok
  }

  // ---- files ----

  const fileDir = (workspace: string, name: string) => join(workspacesDir, workspace, name)
  const isDir = (path: string) => existsSync(path) && lstatSync(path).isDirectory()
  const versionsIn = (dir: string) => (isDir(dir) ? readdirSync(dir).filter((id) => VERSION.test(id)).sort((a, b) => Number(a) - Number(b)) : [])
  const readRegular = (path: string) => {
    if (!existsSync(path) || !lstatSync(path).isFile()) throw new HttpError(404, 'Not found.')
    return readFileSync(path)
  }
  const namesIn = (workspace: string) => {
    const dir = join(workspacesDir, workspace)
    return isDir(dir) ? readdirSync(dir).filter((name) => isFileName(name) && versionsIn(join(dir, name)).length > 0).sort() : []
  }
  const sizeOf = (workspace: string) => {
    let total = 0
    for (const name of namesIn(workspace)) for (const id of versionsIn(fileDir(workspace, name))) total += lstatSync(join(fileDir(workspace, name), id)).size
    return total
  }
  const describe = (workspace: string, name: string) => {
    const ids = versionsIn(fileDir(workspace, name))
    if (ids.length === 0) throw new HttpError(404, 'Not found.')
    const stat = lstatSync(join(fileDir(workspace, name), ids[ids.length - 1]))
    return { name, size: stat.size, saved: stat.mtime.toISOString(), version: ids[ids.length - 1], versions: ids.length }
  }
  const current = (workspace: string, name: string) => {
    const ids = versionsIn(fileDir(workspace, name))
    if (ids.length === 0) throw new HttpError(404, 'Not found.')
    return readRegular(join(fileDir(workspace, name), ids[ids.length - 1]))
  }
  const validated = (name: string, content: Buffer) => {
    try {
      checkContent(name, content)
      options.validate?.(name, content)
    } catch (error) {
      throw new HttpError(422, error instanceof Error ? error.message : 'The file was refused.')
    }
  }
  /** Saves a new version, unless the content is the current one already. */
  const save = (workspace: string, name: string, content: Buffer) => {
    const dir = fileDir(workspace, name)
    const ids = versionsIn(dir)
    const last = ids[ids.length - 1]
    if (last && readRegular(join(dir, last)).equals(content)) return last
    const dropped = ids.slice(0, Math.max(0, ids.length + 1 - maxVersions))
    const freed = dropped.reduce((sum, id) => sum + lstatSync(join(dir, id)).size, 0)
    if (sizeOf(workspace) - freed + content.length > maxWorkspace || (!last && namesIn(workspace).length >= MAX_FILES)) throw new HttpError(507, 'The workspace is full.')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const id = String(Number(last ?? 0) + 1).padStart(6, '0')
    writeAtomic(join(dir, id), content)
    for (const old of dropped) rmSync(join(dir, old))
    return id
  }
  /** Moves `path` to the trash, under `name` when the entry itself does not say what it was. */
  const trash = (path: string, label: string, name?: string) => {
    const entry = join(trashDir, `${String(now()).padStart(15, '0')}-${randomBytes(4).toString('hex')}-${label}`)
    if (name !== undefined) mkdirSync(entry, { mode: 0o700 })
    renameSync(path, name === undefined ? entry : join(entry, name))
    // The whole entry is matched: the workspace "my-file-home" ends like the files of "home".
    const same = new RegExp(`^\\d{15}-[0-9a-f]{8}-${label}$`)
    const kept = readdirSync(trashDir).filter((other) => same.test(other)).sort()
    for (const old of kept.slice(0, Math.max(0, kept.length - MAX_TRASH))) rmSync(join(trashDir, old), { recursive: true, force: true })
  }

  const backup = (workspace: string) => {
    if (sizeOf(workspace) * 1.4 > maxBackup) throw new HttpError(413, 'The workspace is too large to back up over HTTP: copy the data directory instead.')
    const files = namesIn(workspace).map((name) => ({
      name,
      versions: versionsIn(fileDir(workspace, name)).map((id) => {
        const path = join(fileDir(workspace, name), id)
        const content = readRegular(path).toString('base64')
        return { id, saved: lstatSync(path).mtime.toISOString(), content }
      }),
    }))
    return JSON.stringify({ format: 'homeos-backup', version: 1, workspace, created: new Date(now()).toISOString(), files })
  }
  /** Replaces the workspace's files by the backup's. All is checked first; what was there goes to the trash. */
  const restore = (workspace: string, body: unknown) => {
    const bad = (why: string): never => {
      throw new HttpError(422, `Not a usable backup: ${why}`)
    }
    if (!isPlain(body) || body.format !== 'homeos-backup' || body.version !== 1 || !Array.isArray(body.files)) bad('wrong format or version.')
    const files = (body as { files: unknown[] }).files
    if (files.length > MAX_FILES) bad('it has more files than a workspace may hold.')
    const seen = new Set<string>()
    let total = 0
    const decoded = files.map((file) => {
      if (!isPlain(file) || typeof file.name !== 'string' || !isFileName(file.name) || seen.has(file.name)) return bad('a file name is missing, invalid or repeated.')
      seen.add(file.name)
      if (!Array.isArray(file.versions) || file.versions.length === 0) return bad(`"${file.name}" has no version.`)
      const ids = new Set<string>()
      const versions = file.versions.map((v) => {
        // As `save` numbers them, and low enough to count on from.
        const numbered = isPlain(v) && typeof v.id === 'string' && VERSION.test(v.id) && v.id === String(Number(v.id)).padStart(6, '0') && Number(v.id) <= 999_999_999
        if (!isPlain(v) || !numbered || typeof v.id !== 'string' || ids.has(v.id) || typeof v.content !== 'string') return bad(`"${file.name}" has an invalid version.`)
        ids.add(v.id)
        const content = Buffer.from(v.content, 'base64')
        // Decoding skips what is not base64, which would restore something else than was backed up.
        if (content.toString('base64') !== v.content) return bad(`"${file.name}" has damaged content.`)
        const saved = v.saved === undefined ? undefined : new Date(typeof v.saved === 'string' ? v.saved : NaN)
        if (saved && Number.isNaN(saved.getTime())) return bad(`"${file.name}" has an invalid date.`)
        if (content.length > maxFile) return bad(`"${file.name}" is larger than a file may be.`)
        validated(file.name as string, content)
        total += content.length
        return { id: v.id, content, saved }
      })
      return { name: file.name, versions }
    })
    if (total > maxWorkspace) bad('it is larger than a workspace may be.')
    const staging = join(dataDir, `restore-${randomBytes(8).toString('hex')}`)
    try {
      mkdirSync(staging, { mode: 0o700 })
      for (const file of decoded) {
        mkdirSync(join(staging, file.name), { mode: 0o700 })
        for (const v of file.versions) {
          const path = join(staging, file.name, v.id)
          writeDurable(path, v.content)
          if (v.saved) utimesSync(path, v.saved, v.saved)
        }
        syncDir(join(staging, file.name))
      }
      const target = join(workspacesDir, workspace)
      if (existsSync(target)) trash(target, `workspace-${workspace}`)
      renameSync(staging, target)
      syncDir(workspacesDir)
    } finally {
      rmSync(staging, { recursive: true, force: true })
    }
    return decoded.length
  }

  // ---- HTTP ----

  const send = (res: ServerResponse, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'Content-Type': type, 'Content-Length': String(Buffer.byteLength(body)), ...headers })
    res.end(res.req.method === 'HEAD' ? undefined : body)
  }
  const json = (res: ServerResponse, status: number, value: unknown, headers?: Record<string, string>) => send(res, status, TYPES['.json'], JSON.stringify(value), headers)
  const html = (res: ServerResponse, status: number, body: string) => send(res, status, TYPES['.html'], body)
  const redirect = (res: ServerResponse, to: string, headers: Record<string, string> = {}) => {
    res.writeHead(303, { Location: to, 'Content-Length': '0', ...headers })
    res.end()
  }

  const readBody = (req: IncomingMessage, limit: number) =>
    new Promise<Buffer>((done, fail) => {
      const tooLarge = () => {
        // What is left is read and thrown away, so that the sender gets to see the answer.
        req.removeAllListeners('data')
        req.resume()
        fail(new HttpError(413, 'The request is too large.'))
      }
      if (Number(req.headers['content-length'] ?? 0) > limit) return tooLarge()
      const chunks: Buffer[] = []
      let size = 0
      req.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > limit) tooLarge()
        else chunks.push(chunk)
      })
      req.on('end', () => done(Buffer.concat(chunks)))
      req.on('error', fail)
      req.on('aborted', () => fail(new HttpError(400, 'The request was cut off.')))
    })
  const readJson = async (req: IncomingMessage, limit = SMALL_BODY) => {
    const body = await readBody(req, limit)
    if (tooManyValues(body)) throw new HttpError(413, 'The request holds more values than can be read.')
    let value: unknown
    try {
      value = JSON.parse(body.toString('utf8'))
    } catch {
      throw new HttpError(400, 'The request is not valid JSON.')
    }
    if (!isPlain(value)) throw new HttpError(400, 'A JSON object is expected.')
    return value
  }

  /** A write must say where it comes from, and it must be here (CSRF). */
  const checkOrigin = (req: IncomingMessage) => {
    const origin = req.headers.origin
    const allowed = origins.length > 0 ? origins : [`${secure ? 'https' : 'http'}://${req.headers.host}`]
    if (typeof origin !== 'string' || !allowed.includes(origin)) throw new HttpError(403, 'The request does not come from this server (Origin).')
  }
  /** Refuses names this server does not go by, which is how a rebound DNS name would reach it. */
  const checkHost = (req: IncomingMessage) => {
    const host = req.headers.host ?? ''
    if (hosts.size > 0) {
      if (!hosts.has(host)) throw new HttpError(421, 'This server is not known by that name.')
    } else if (LOOPBACK.has(req.socket.localAddress ?? '')) {
      const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
      if (!LOOPBACK.has(name)) throw new HttpError(421, 'This server is not known by that name.')
    }
  }

  const serveEditor = (res: ServerResponse, parts: string[]) => {
    const notFound = new HttpError(404, webDir && existsSync(webDir) ? 'Not found.' : 'The web editor has not been built.')
    if (!webDir || !existsSync(webDir)) throw notFound
    const names = parts.filter((part, i) => part !== '' || i < parts.length - 1)
    if (names.length === 0) names.push('index.html')
    if (names.some((part) => part === '' || part.startsWith('.') || /[/\\\0]/.test(part))) throw notFound
    // The service worker would keep a copy of the editor that outlives the session.
    if (names.join('/').toLowerCase() === 'sw.js') throw notFound
    const path = join(webDir, ...names)
    if (!existsSync(path) || !lstatSync(realpathSync(path)).isFile()) throw notFound
    if (!realpathSync(path).startsWith(realpathSync(webDir) + sep)) throw notFound
    const hashed = names[0] === 'assets'
    send(res, 200, TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream', readFileSync(path), {
      'Content-Security-Policy': EDITOR_CSP,
      'Cache-Control': hashed ? 'private, max-age=31536000, immutable' : 'no-store',
    })
  }

  const listPage = (name: string, user: User) => {
    const sections = store.workspaces
      .filter((workspace) => own(user.roles, workspace))
      .map((workspace) => {
        const role = user.roles[workspace]
        const base = `/api/workspaces/${workspace}`
        const items = namesIn(workspace)
          .map((file) => {
            const info = describe(workspace, file)
            const url = `${base}/files/${encodeURIComponent(file)}`
            return `<li><a href="${url}">${escapeHtml(file)}</a> (${info.size} bytes, saved ${escapeHtml(info.saved)}, <a href="${url}/versions">${info.versions} version(s)</a>)</li>`
          })
          .join('')
        const upload = RANK[role] >= RANK.editor ? `<form data-workspace="${workspace}"><input type="file" accept=".opencalque,.opencad,.json,.csv" required> <button>Upload</button> <output></output></form>` : ''
        const save = role === 'admin' ? `<p><a href="${base}/backup">Download a backup</a></p>` : ''
        return `<h2>${escapeHtml(workspace)} (${role})</h2>${items ? `<ul>${items}</ul>` : '<p>No files.</p>'}${upload}${save}`
      })
      .join('')
    return page(
      'HomeOS files',
      `<p>Signed in as ${escapeHtml(name)}. <a href="/editor/">Open the editor</a>. The editor does not read or save here by itself: download a file to open it, and upload what you save.</p>` +
        `<form method="post" action="/logout"><button>Sign out</button></form>${sections}<script src="/ui.js"></script>`,
    )
  }

  const login = async (req: IncomingMessage, res: ServerResponse) => {
    const form = String(req.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded')
    let username: unknown
    let password: unknown
    if (form) {
      const fields = new URLSearchParams((await readBody(req, SMALL_BODY)).toString('utf8'))
      username = fields.get('username')
      password = fields.get('password')
    } else ({ username, password } = await readJson(req))
    const wrong = 'Wrong user name or password.'
    if (typeof username !== 'string' || typeof password !== 'string' || password.length > MAX_PASSWORD) throw new HttpError(401, wrong)
    let ok: boolean
    try {
      ok = await limitedVerify(req, username, password)
    } catch (error) {
      if (form && error instanceof HttpError) return html(res, error.status, loginPage(error.message))
      throw error
    }
    if (!ok) return form ? html(res, 401, loginPage(wrong)) : json(res, 401, { error: wrong })
    const before = sessionOf(req)
    if (before) sessions.delete(before.key)
    for (const [key, session] of sessions) if (now() - session.seen > idleMs || now() - session.created > maxMs) sessions.delete(key)
    const token = randomBytes(32).toString('base64url')
    sessions.set(sha256(token), { user: username, created: now(), seen: now() })
    const headers = { 'Set-Cookie': cookie(token, Math.floor(maxMs / 1000)) }
    if (form) redirect(res, '/', headers)
    else json(res, 200, { user: username }, headers)
  }

  const workspaceRoute = async (req: IncomingMessage, res: ServerResponse, name: string, user: User, parts: string[]) => {
    const [workspace, section, ...rest] = parts
    const role = own(user.roles, workspace)
    // A workspace one is not of answers as one that does not exist.
    if (!WORKSPACE.test(workspace) || !store.workspaces.includes(workspace) || !role) throw new HttpError(404, 'Not found.')
    const need = (wanted: Role) => {
      if (RANK[role] < RANK[wanted]) throw new HttpError(403, `This needs the role "${wanted}" in the workspace.`)
    }
    /** Asked again after a body has been read, during which the role may have been taken away. */
    const still = (wanted: Role) => {
      const held = own(store.users, name)?.roles
      const role = held && own(held, workspace)
      if (!role || RANK[role] < RANK[wanted]) throw new HttpError(403, 'Access was withdrawn.')
    }
    const method = req.method === 'HEAD' ? 'GET' : req.method

    if (section === 'backup' && rest.length === 0 && method === 'GET') {
      need('admin')
      return send(res, 200, TYPES['.json'], backup(workspace), { 'Content-Disposition': `attachment; filename="${workspace}-backup.json"` })
    }
    if (section === 'restore' && rest.length === 0 && method === 'POST') {
      need('admin')
      const body = await readJson(req, maxBackup)
      still('admin')
      return json(res, 200, { restored: restore(workspace, body) })
    }
    if (section === 'members') {
      need('admin')
      if (rest.length === 0 && method === 'GET') {
        const members = Object.entries(store.users).flatMap(([who, u]) => (own(u.roles, workspace) ? [{ username: who, role: u.roles[workspace] }] : []))
        return json(res, 200, { members })
      }
      if (rest.length !== 1 || (method !== 'PUT' && method !== 'DELETE')) throw new HttpError(404, 'Not found.')
      const wanted = method === 'PUT' ? (await readJson(req)).role : undefined
      still('admin')
      if (method === 'PUT' && wanted !== 'viewer' && wanted !== 'editor' && wanted !== 'admin') throw new HttpError(400, 'A role is viewer, editor or admin.')
      const member = own(store.users, rest[0])
      if (!member) throw new HttpError(404, 'There is no such account.')
      const admins = Object.values(store.users).filter((u) => own(u.roles, workspace) === 'admin').length
      if (own(member.roles, workspace) === 'admin' && wanted !== 'admin' && admins === 1) throw new HttpError(409, 'A workspace keeps at least one admin.')
      if (method === 'PUT') member.roles[workspace] = wanted as Role
      else delete member.roles[workspace]
      saveStore()
      return json(res, 200, { username: rest[0], role: wanted ?? null })
    }
    if (section !== 'files') throw new HttpError(404, 'Not found.')
    if (rest.length === 0) {
      if (method !== 'GET') throw new HttpError(405, 'Not allowed.')
      return json(res, 200, { role, files: namesIn(workspace).map((file) => describe(workspace, file)) })
    }
    const [file, sub, id, action, ...more] = rest
    if (!isFileName(file)) throw new HttpError(400, 'A file name has letters, digits, spaces, ".", "_" and "-", and ends in .opencalque, .opencad, .json or .csv.')
    if (more.length > 0 || (sub !== undefined && sub !== 'versions') || (id !== undefined && !VERSION.test(id))) throw new HttpError(404, 'Not found.')
    const download = (content: Buffer) =>
      send(res, 200, file.endsWith('.csv') ? 'text/csv; charset=utf-8' : TYPES['.json'], content, {
        'Content-Disposition': `attachment; filename="${file}"`,
        ETag: `"${sha256(content)}"`,
      })

    if (sub === undefined) {
      if (method === 'GET') return download(current(workspace, file))
      if (method === 'PUT') {
        need('editor')
        const content = await readBody(req, maxFile)
        still('editor')
        validated(file, content)
        // With If-Match, a save over someone else's newer one is refused.
        const match = req.headers['if-match']
        const exists = versionsIn(fileDir(workspace, file)).length > 0
        if (match !== undefined && (!exists || match !== `"${sha256(current(workspace, file))}"`)) throw new HttpError(412, 'The file has changed since it was read.')
        if (req.headers['if-none-match'] === '*' && exists) throw new HttpError(412, 'The file exists already.')
        const version = save(workspace, file, content)
        return json(res, exists ? 200 : 201, { name: file, version }, { ETag: `"${sha256(content)}"` })
      }
      if (method === 'DELETE') {
        need('editor')
        describe(workspace, file)
        trash(fileDir(workspace, file), `file-${workspace}`, file)
        return json(res, 200, { deleted: file })
      }
      throw new HttpError(405, 'Not allowed.')
    }
    const dir = fileDir(workspace, file)
    if (id === undefined && method === 'GET') {
      const versions = versionsIn(dir).map((v) => {
        const stat = lstatSync(join(dir, v))
        return { id: v, size: stat.size, saved: stat.mtime.toISOString() }
      })
      if (versions.length === 0) throw new HttpError(404, 'Not found.')
      return json(res, 200, { versions })
    }
    if (id !== undefined && action === undefined && method === 'GET') return download(readRegular(join(dir, id)))
    if (id !== undefined && action === 'restore' && method === 'POST') {
      need('editor')
      return json(res, 200, { name: file, version: save(workspace, file, readRegular(join(dir, id))) })
    }
    throw new HttpError(404, 'Not found.')
  }

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    // Not no-referrer: browsers then send "Origin: null" with a form, which the Origin check refuses.
    res.setHeader('Referrer-Policy', 'same-origin')
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
    // With the header above, the page may share memory between threads (the flow simulation's).
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
    res.setHeader('Content-Security-Policy', PAGE_CSP)
    res.setHeader('Cache-Control', 'no-store')
    if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000')

    // The path is split as sent, never normalised: ".." stays a segment, and is refused as a name.
    const raw = (req.url ?? '').split('?')[0]
    if (!raw.startsWith('/')) throw new HttpError(400, 'Bad request.')
    let parts: string[]
    try {
      parts = raw.slice(1).split('/').map(decodeURIComponent)
    } catch {
      throw new HttpError(400, 'Bad request.')
    }
    const method = req.method === 'HEAD' ? 'GET' : req.method
    const path = parts.join('/')
    const exact = parts.every((part) => !part.includes('/'))
    if (path === 'healthz' && method === 'GET') return send(res, 200, TYPES['.txt'], 'ok')
    checkHost(req)
    if (method !== 'GET') checkOrigin(req)
    if (!exact) throw new HttpError(400, 'Bad request.')

    if (path === 'login' && method === 'GET') return html(res, 200, loginPage())
    if (path === 'login' && method === 'POST') return login(req, res)

    const session = sessionOf(req)
    if (!session) {
      if (method === 'GET' && parts[0] !== 'api') return redirect(res, '/login')
      throw new HttpError(401, 'Sign in first.')
    }
    const { key, name, user } = session
    if (path === '' && method === 'GET') return html(res, 200, listPage(name, user))
    if (path === 'ui.js' && method === 'GET') return send(res, 200, TYPES['.js'], UI_SCRIPT)
    if (path === 'editor' && method === 'GET') return redirect(res, '/editor/')
    if (parts[0] === 'editor' && method === 'GET') return serveEditor(res, parts.slice(1))
    if (path === 'logout' && method === 'POST') {
      sessions.delete(key)
      return redirect(res, '/login', { 'Set-Cookie': cookie('', 0), 'Clear-Site-Data': '"cache"' })
    }
    if (parts[0] !== 'api') throw new HttpError(404, 'Not found.')

    if (path === 'api/me' && method === 'GET') return json(res, 200, { user: name, owner: user.owner, workspaces: { ...user.roles } })
    if (path === 'api/password' && method === 'POST') {
      const body = await readJson(req)
      const next = checkPassword(body.password)
      if (typeof body.current !== 'string' || !(await limitedVerify(req, name, body.current))) throw new HttpError(403, 'The current password is wrong.')
      const changed = await makeUser(next, user.owner)
      if (own(store.users, name) !== user || !sessions.has(key)) throw new HttpError(401, 'Sign in first.')
      Object.assign(user, { salt: changed.salt, hash: changed.hash, n: changed.n })
      saveStore()
      endSessions(name, key)
      return json(res, 200, { changed: true })
    }
    const needOwner = () => {
      if (!user.owner) throw new HttpError(403, 'Only the server owner may do this.')
    }
    if (path === 'api/users' && method === 'POST') {
      needOwner()
      const body = await readJson(req)
      const who = body.username
      if (typeof who !== 'string' || !USERNAME.test(who)) throw new HttpError(400, 'A user name has lower-case letters, digits, ".", "_" and "-".')
      const made = await makeUser(checkPassword(body.password), false)
      if (own(store.users, who)) throw new HttpError(409, 'That account exists already.')
      store.users[who] = made
      saveStore()
      return json(res, 201, { username: who })
    }
    if (parts[1] === 'users' && parts.length === 3 && method === 'DELETE') {
      needOwner()
      const who = parts[2]
      const gone = own(store.users, who)
      if (!gone) throw new HttpError(404, 'There is no such account.')
      if (gone.owner) throw new HttpError(409, 'The server owner cannot be removed.')
      const orphans = Object.keys(gone.roles).filter((w) => gone.roles[w] === 'admin' && !Object.entries(store.users).some(([u, other]) => u !== who && own(other.roles, w) === 'admin'))
      if (orphans.length > 0) throw new HttpError(409, `This account is the only admin of: ${orphans.join(', ')}.`)
      delete store.users[who]
      saveStore()
      endSessions(who)
      return json(res, 200, { deleted: who })
    }
    if (path === 'api/workspaces' && method === 'POST') {
      needOwner()
      const workspace = (await readJson(req)).name
      if (typeof workspace !== 'string' || !WORKSPACE.test(workspace)) throw new HttpError(400, 'A workspace name has lower-case letters, digits and "-".')
      if (store.workspaces.includes(workspace)) throw new HttpError(409, 'That workspace exists already.')
      store.workspaces.push(workspace)
      user.roles[workspace] = 'admin'
      saveStore()
      return json(res, 201, { name: workspace })
    }
    if (parts[1] === 'workspaces' && parts.length >= 4) return workspaceRoute(req, res, name, user, parts.slice(2))
    throw new HttpError(404, 'Not found.')
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      const status = error instanceof HttpError ? error.status : 500
      // Details of a failure of the server's own stay in its log.
      if (status === 500) console.error(error)
      if (res.headersSent) return res.destroy()
      if (status === 413) res.setHeader('Connection', 'close')
      json(res, status, { error: error instanceof HttpError ? error.message : 'The server failed.' })
    })
  })
  server.headersTimeout = 20_000
  server.requestTimeout = 5 * 60_000

  return {
    server,
    listen: (port = 8787, host = '127.0.0.1') =>
      new Promise((done, fail) => {
        server.once('error', fail)
        server.listen(port, host, () => {
          server.off('error', fail)
          const bound = (server.address() as AddressInfo).port
          done({ host, port: bound, url: `http://${host.includes(':') ? `[${host}]` : host}:${bound}` })
        })
      }),
    close: () =>
      new Promise((done, fail) => {
        server.close((error) => (error ? fail(error) : done()))
        server.closeAllConnections()
      }),
  }
}

/**
 * The options and address said by the environment: HOMEOS_DATA, HOMEOS_WEB, HOMEOS_HOST, HOMEOS_PORT,
 * HOMEOS_ORIGIN (comma separated), HOMEOS_SECURE, HOMEOS_TRUST_PROXY, HOMEOS_ADMIN_USER and
 * HOMEOS_ADMIN_PASSWORD. Throws on a value that makes no sense.
 */
export function optionsFromEnv(env: Record<string, string | undefined>): { options: ServerOptions; host: string; port: number } {
  const port = Number(env.HOMEOS_PORT || 8787)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`HOMEOS_PORT is not a port: ${env.HOMEOS_PORT}`)
  const flag = (name: string) => {
    const value = env[name] ?? ''
    if (!['', '0', '1', 'true', 'false'].includes(value)) throw new Error(`${name} is 1 or 0, not ${value}`)
    return value === '1' || value === 'true'
  }
  const username = env.HOMEOS_ADMIN_USER
  const password = env.HOMEOS_ADMIN_PASSWORD
  return {
    host: env.HOMEOS_HOST || '127.0.0.1',
    port,
    options: {
      dataDir: env.HOMEOS_DATA || 'homeos-data',
      webDir: env.HOMEOS_WEB || 'apps/web/dist',
      origins: (env.HOMEOS_ORIGIN ?? '').split(',').map((origin) => origin.trim()).filter(Boolean),
      secureCookies: flag('HOMEOS_SECURE'),
      trustProxy: flag('HOMEOS_TRUST_PROXY'),
      firstAdmin: username && password ? { username, password } : undefined,
    },
  }
}

/** Starts the server as the environment says. */
export async function startFromEnv(env: Record<string, string | undefined> = process.env): Promise<HomeosServer> {
  const { options, host, port } = optionsFromEnv(env)
  const homeos = await createHomeosServer(options)
  const at = await homeos.listen(port, host)
  console.log(`HomeOS server on ${at.url}, data in ${resolve(options.dataDir)}`)
  if (!LOOPBACK.has(host) && !options.secureCookies) console.warn('Listening beyond this machine without HOMEOS_SECURE=1: put a TLS proxy in front, or passwords cross the network readable.')
  return homeos
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startFromEnv().then(
    (homeos) => {
      for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void homeos.close().then(() => process.exit(0)))
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error)
      process.exit(1)
    },
  )
}
