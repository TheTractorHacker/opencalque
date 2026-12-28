/**
 * Copies Home Assistant's raw history of chosen entities into a CSV file, and remembers in a state
 * file how far it got. Read-only; not tried against a real Home Assistant.
 *
 *   HA_TOKEN=... pnpm exec tsx packages/homeos/src/node/ha-sync.ts \
 *     --url http://homeassistant.local:8123 --entity sensor.example_power --out history.csv
 */
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { HA_CSV_HEADER, HaClient, haRecordKey, haRecordsToCsvRows, parseHaCsv, type HaFetch, type HaSocket, type HaWatermarks } from '../ha'

const USAGE = `Usage: HA_TOKEN=... ha-sync --url <address> --entity <id> [--entity <id>...] --out <file.csv>
  --url <address>        or HA_URL
  --entity <id>          repeatable, or separated by commas
  --out <file.csv>       appended to
  --state <file.json>    default: <out>.state.json
  --since <ISO time>     where to begin for a new entity; default: 10 days ago
  --chunk-hours <n>      default 24
  --allow-insecure-http  send the token over plain http to a public address
  --test                 only try the connection
  --list                 only list the entities
The token is read from the environment variable HA_TOKEN only.`

export interface SyncIo {
  fetch?: HaFetch
  webSocket?: (url: string) => HaSocket
  log?: (line: string) => void
  now?: () => number
  signal?: AbortSignal
}

interface SyncState {
  version: 1
  server: string
  watermarks: HaWatermarks
}

function readState(path: string, server: string): SyncState {
  if (!existsSync(path)) return { version: 1, server, watermarks: {} }
  let state: SyncState
  try {
    state = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new Error(`${path} is not JSON; fix it or delete it`)
  }
  if (state?.version !== 1 || typeof state.watermarks !== 'object' || !state.watermarks) throw new Error(`${path} is not a ha-sync state file`)
  if (state.server !== server) throw new Error(`${path} belongs to ${state.server}, not ${server}: use another state file`)
  return state
}

function writeState(path: string, state: SyncState) {
  writeFileSync(`${path}.tmp`, JSON.stringify(state, null, 2) + '\n')
  renameSync(`${path}.tmp`, path)
}

/** The command; returns its exit code */
export async function runSync(argv: string[], env: Record<string, string | undefined>, io: SyncIo = {}): Promise<number> {
  const log = io.log ?? ((line: string) => console.log(line))
  try {
    if (argv.some((a) => a === '--token' || a.startsWith('--token='))) {
      throw new Error('A token on the command line would be kept in the shell history: set HA_TOKEN instead')
    }
    const { values } = parseArgs({
      args: argv,
      options: {
        url: { type: 'string' },
        entity: { type: 'string', multiple: true },
        out: { type: 'string' },
        state: { type: 'string' },
        since: { type: 'string' },
        'chunk-hours': { type: 'string' },
        'allow-insecure-http': { type: 'boolean' },
        test: { type: 'boolean' },
        list: { type: 'boolean' },
        help: { type: 'boolean' }
      }
    })
    if (values.help) {
      log(USAGE)
      return 0
    }
    const url = values.url ?? env.HA_URL
    if (!url) throw new Error(`No address.\n${USAGE}`)
    if (!env.HA_TOKEN) throw new Error('HA_TOKEN is not set')
    const client = new HaClient({
      url,
      token: env.HA_TOKEN,
      fetch: io.fetch ?? fetch,
      webSocket: io.webSocket,
      allowInsecureHttp: values['allow-insecure-http'],
      now: io.now
    })

    if (values.test) {
      const result = await client.testConnection(io.signal)
      log(result.ok ? `Connected (version ${result.version ?? 'not reported'})` : result.message)
      return result.ok ? 0 : 1
    }
    if (values.list) {
      const { states, skipped } = await client.listStates(io.signal)
      for (const s of states) log([s.entity_id, s.state, s.unit ?? ''].join('\t').trimEnd())
      if (skipped) log(`${skipped} unreadable entries left out`)
      return 0
    }

    const entityIds = (values.entity ?? []).flatMap((e) => e.split(',')).filter(Boolean)
    const out = values.out
    if (!entityIds.length || !out) throw new Error(`Give --entity and --out.\n${USAGE}`)
    const statePath = values.state ?? `${out}.state.json`
    if (resolve(statePath) === resolve(out)) throw new Error('--state and --out must be two files')
    const state = readState(statePath, client.url)

    // rows already written, so that a run stopped between CSV and state repeats none
    const written = new Set<string>()
    const hasCsv = existsSync(out) && readFileSync(out, 'utf8') !== ''
    if (hasCsv) for (const r of parseHaCsv(readFileSync(out, 'utf8'))) written.add(haRecordKey(r))
    else if (Object.keys(state.watermarks).length) log(`Note: ${out} is new, but the state file resumes where an earlier run stopped`)

    const now = (io.now ?? Date.now)()
    const since = values.since ?? new Date(now - 10 * 86_400_000).toISOString()
    if (!values.since) log('New entities are read from 10 days ago (the recorder keeps 10 days unless set otherwise)')

    // older than the recorder keeps by default: whatever it has purged since is gone
    for (const id of new Set(entityIds)) {
      const covered = state.watermarks[id]?.coveredTo
      if (covered && Date.parse(covered) < now - 10 * 86_400_000) {
        log(`${id}: last read up to ${covered}, more than 10 days ago: there may be a gap if the recorder has purged since`)
      }
    }

    if (!hasCsv) writeFileSync(out, HA_CSV_HEADER + '\n')
    let count = 0
    let skipped = 0
    for await (const chunk of client.history({
      entityIds,
      start: since,
      watermarks: state.watermarks,
      chunkHours: values['chunk-hours'] === undefined ? undefined : Number(values['chunk-hours']),
      signal: io.signal
    })) {
      const fresh = chunk.records.filter((r) => !written.has(haRecordKey(r)))
      if (fresh.length) appendFileSync(out, haRecordsToCsvRows(fresh))
      for (const r of fresh) written.add(haRecordKey(r))
      state.watermarks[chunk.entityId] = chunk.watermark
      writeState(statePath, state)
      count += fresh.length
      skipped += chunk.skipped
    }
    log(`${count} new records in ${out}`)
    if (skipped) log(`${skipped} unreadable entries left out`)
    for (const id of new Set(entityIds)) {
      if (!state.watermarks[id]?.last) log(`${id}: no record yet (wrong id, excluded from the recorder, or nothing kept for this time)`)
    }
    return 0
  } catch (error) {
    const message = (error as Error).message
    log(env.HA_TOKEN ? message.split(env.HA_TOKEN).join('[token]') : message)
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController()
  process.once('SIGINT', () => controller.abort())
  runSync(process.argv.slice(2), process.env, { signal: controller.signal }).then((code) => {
    process.exitCode = code
  })
}
