/**
 * Offline history import: CSV and JSON into a telemetry dataset, with a dry-run preview.
 *
 * Rules: times are kept as UTC milliseconds beside the text they were read from; values are kept
 * as written beside their canonical form (°C, W, Wh, %); `unknown` and `unavailable` are gaps
 * (value `null`), never zero; nothing is guessed silently. Which plan node or room an entity
 * belongs to lives in the dataset (`mappings`), not in the drawing's geometry.
 *
 * Pure: no Node and no DOM.
 */

import { guardFormula, unguardFormula } from './csv'
import { HA_CSV_HEADER } from './ha'

export type Quantity = 'temperature' | 'power' | 'energy' | 'humidity' | 'percent' | 'binary' | 'text' | 'other'
export type DataKind = 'measured' | 'estimated' | 'derived' | 'manual' | 'forecast' | 'unknown'
export type GapReason = 'unknown' | 'unavailable' | 'empty'

export interface Sample {
  entityId: string
  /** UTC, milliseconds since 1970. */
  t: number
  /** In the canonical unit of `quantity`; binary is 1 (on, open) or 0; `null` for a gap or a text state. */
  value: number | null
  /** Canonical unit: '°C', 'W', 'Wh', '%', or the original one for `other`; '' if none. */
  unit: string
  quantity: Quantity
  originalValue: string
  originalUnit?: string
  /** 'declared': the unit came from the import options, not from the file. */
  unitSource?: 'file' | 'declared'
  originalTimestamp: string
  /** IANA zone the source wrote its local times in, when one was given. */
  sourceTimezone?: string
  gap?: GapReason
  /** The state as written, for `text`. */
  state?: string
  dataKind: DataKind
  source: string
  intervalStart?: number
  intervalEnd?: number
  aggregation?: string
  statisticType?: string
  /** Columns this version does not know, kept as they were. */
  extra?: Record<string, unknown>
}

export interface EntityMapping {
  nodeId?: string
  room?: string
  /** The physical device or meter: entities of one device are one energy source. */
  device?: string
  [key: string]: unknown
}

export interface Dataset {
  format: 'homeos-history'
  version: 1
  /** Sorted by entity, then time. */
  samples: Sample[]
  mappings: Record<string, EntityMapping>
  [key: string]: unknown
}

export interface ImportOptions {
  /** IANA zone for timestamps without an offset. Without it such rows are invalid. */
  timezone?: string
  /** A local time that happens twice (clocks going back). Default 'reject'. */
  ambiguous?: 'reject' | 'earlier' | 'later'
  /** For numeric timestamps; without it they are invalid. */
  epoch?: 's' | 'ms'
  /** Label of this import, used where a row names no source. */
  source?: string
  /** Used where a row has no `data_kind`. Default 'unknown'. */
  dataKind?: DataKind
  /** Units of entities whose file gives none (Home Assistant History CSV). */
  units?: Record<string, string>
  /** Header names for generic files; `entityIdValue` names the one entity of a file without the column. */
  columns?: { entityId?: string; timestamp?: string; value?: string; unit?: string }
  entityIdValue?: string
}

export interface InvalidRow {
  /** 1-based; in CSV the header is row 1. */
  row: number
  reason: string
}

export interface EntityPreview {
  entityId: string
  rows: number
  gapRows: number
  from: number
  to: number
  quantities: Quantity[]
  originalUnits: string[]
  /** A unit its name suggests when the file gives none. Never applied by itself. */
  suggestedUnit?: string
}

export interface ImportPreview {
  format: 'ha-history-csv' | 'csv' | 'json' | 'homeos-json' | 'unrecognised'
  totalRows: number
  validRows: number
  invalidRows: number
  /** Valid rows that are gaps. */
  gapRows: number
  invalid: InvalidRow[]
  reasons: Record<string, number>
  warnings: string[]
  /** Same entity and time within this file, equal and differing. */
  duplicates: number
  conflicts: number
  coverage: { from: number; to: number } | null
  entities: EntityPreview[]
  /** What `mergeSamples` takes; duplicates are already dropped. */
  samples: Sample[]
  /** Mappings carried by a homeos JSON export. */
  mappings: Record<string, EntityMapping>
}

// ---------------------------------------------------------------------------------------------
// Time zones
// ---------------------------------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>()

/** The formatter of a zone; throws `RangeError` on a name Intl does not know. */
function formatter(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    formatters.set(timezone, f)
  }
  return f
}

export function isTimezone(timezone: string): boolean {
  try {
    formatter(timezone)
    return true
  } catch {
    return false
  }
}

export interface LocalTime {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

export function zonedParts(t: number, timezone: string): LocalTime {
  const out: Record<string, number> = {}
  for (const part of formatter(timezone).formatToParts(t)) if (part.type !== 'literal') out[part.type] = Number(part.value)
  return { year: out.year, month: out.month, day: out.day, hour: out.hour % 24, minute: out.minute, second: out.second }
}

/** The UTC instants showing this local time: none (skipped by DST), one, or two (repeated). */
export function localToUtc(local: LocalTime, timezone: string): number[] {
  const wall = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second)
  const found = new Set<number>()
  for (const probe of [wall - 864e5, wall, wall + 864e5]) {
    const p = zonedParts(probe, timezone)
    const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - probe
    const t = wall - offset
    const q = zonedParts(t, timezone)
    if (Date.UTC(q.year, q.month - 1, q.day, q.hour, q.minute, q.second) === wall) found.add(t)
  }
  return [...found].sort((a, b) => a - b)
}

/** 'YYYY-MM-DD' of an instant in a zone. */
export function localDayKey(t: number, timezone: string): string {
  const p = zonedParts(t, timezone)
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`
}

/**
 * When a local time of a local day happens, for boundaries: the earlier of two, and for one DST
 * skips, the first quarter hour after it that exists.
 */
export function localInstant(dayKey: string, minutes: number, timezone: string): number {
  const [year, month, day] = dayKey.split('-').map(Number)
  for (let m = minutes; m <= minutes + 1440; m += 15) {
    const d = new Date(Date.UTC(year, month - 1, day, 0, m))
    const found = localToUtc({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: 0 }, timezone)
    if (found.length) return found[0]
  }
  throw new Error(`No such local time: ${dayKey} in ${timezone}`)
}

export function nextDayKey(dayKey: string): string {
  const [year, month, day] = dayKey.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)
}

const TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i

function parseTimestamp(text: string, options: ImportOptions): number | string {
  if (!text) return 'missing timestamp'
  if (/^\d+(\.\d+)?$/.test(text)) {
    if (!options.epoch) return 'numeric timestamp, but no epoch unit given'
    const t = Math.round(Number(text) * (options.epoch === 's' ? 1000 : 1))
    return Math.abs(t) <= 8.64e15 ? t : 'timestamp out of range'
  }
  const m = TIMESTAMP.exec(text)
  if (!m) return 'unreadable timestamp (use ISO 8601)'
  const [year, month, day, hour, minute, second] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? '0'].map(Number)
  const wall = Date.UTC(year, month - 1, day, hour, minute, second)
  const back = new Date(wall)
  if (back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return 'no such date or time'
  const ms = m[7] ? Math.floor(Number(m[7]) * 1000) : 0
  if (m[8]) {
    if (m[8].toUpperCase() === 'Z') return wall + ms
    const digits = m[8].slice(1).replace(':', '')
    const offset = (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4) || '0')) * 60000
    return wall + ms - (m[8][0] === '-' ? -offset : offset)
  }
  if (!options.timezone) return 'timestamp has no offset and no source timezone was given'
  const found = localToUtc({ year, month, day, hour, minute, second }, options.timezone)
  if (!found.length) return 'local time does not exist (clocks went forward)'
  if (found.length > 1) {
    const choice = options.ambiguous ?? 'reject'
    if (choice === 'reject') return 'local time happens twice (clocks went back): give an offset or choose earlier/later'
    return found[choice === 'earlier' ? 0 : found.length - 1] + ms
  }
  return found[0] + ms
}

// ---------------------------------------------------------------------------------------------
// Values and units
// ---------------------------------------------------------------------------------------------

const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/
const GAPS: Record<string, GapReason> = { unknown: 'unknown', unavailable: 'unavailable', '': 'empty', none: 'unknown', null: 'unknown', nan: 'unknown' }
const STATES: Record<string, number> = { on: 1, open: 1, true: 1, off: 0, closed: 0, false: 0 }

interface Unit {
  quantity: Quantity
  unit: string
  convert: (v: number) => number
}

const same = (v: number) => v
const UNITS: Record<string, Unit> = {
  '°c': { quantity: 'temperature', unit: '°C', convert: same },
  c: { quantity: 'temperature', unit: '°C', convert: same },
  degc: { quantity: 'temperature', unit: '°C', convert: same },
  '°f': { quantity: 'temperature', unit: '°C', convert: (v) => ((v - 32) * 5) / 9 },
  f: { quantity: 'temperature', unit: '°C', convert: (v) => ((v - 32) * 5) / 9 },
  degf: { quantity: 'temperature', unit: '°C', convert: (v) => ((v - 32) * 5) / 9 },
  w: { quantity: 'power', unit: 'W', convert: same },
  kw: { quantity: 'power', unit: 'W', convert: (v) => v * 1000 },
  wh: { quantity: 'energy', unit: 'Wh', convert: same },
  kwh: { quantity: 'energy', unit: 'Wh', convert: (v) => v * 1000 },
  mwh: { quantity: 'energy', unit: 'Wh', convert: (v) => v * 1e6 },
  rh: { quantity: 'humidity', unit: '%', convert: same },
  'rh%': { quantity: 'humidity', unit: '%', convert: same },
  '%rh': { quantity: 'humidity', unit: '%', convert: same },
  '%': { quantity: 'percent', unit: '%', convert: same },
}

/** The canonical value, unit and quantity of a number in a unit; unknown units are left alone. */
export function toCanonical(value: number, unit: string, entityId = ''): { value: number; unit: string; quantity: Quantity } {
  const name = unit.trim()
  // `mWh` and `MWh` differ by a thousand million: case decides, and `mwh` alone is left as unknown.
  if (name === 'mWh') return { value: value / 1000, unit: 'Wh', quantity: 'energy' }
  const lower = name.toLowerCase()
  const known = name !== 'mwh' && Object.hasOwn(UNITS, lower) ? UNITS[lower] : undefined
  if (!known) return { value, unit: unit.trim(), quantity: 'other' }
  const quantity = known.quantity === 'percent' && /humid|_rh(_|$)/i.test(entityId) ? 'humidity' : known.quantity
  return { value: known.convert(value), unit: known.unit, quantity }
}

const BINARY_DOMAINS = /^(binary_sensor|switch|input_boolean|light|fan)\./

type Reading = Pick<Sample, 'value' | 'unit' | 'quantity' | 'gap' | 'state'>

function readValue(entityId: string, raw: string, unit: string): Reading | string {
  const lower = raw.toLowerCase()
  const known = unit ? toCanonical(0, unit, entityId) : undefined
  if (Object.hasOwn(GAPS, lower)) return { value: null, unit: known?.unit ?? '', quantity: known?.quantity ?? (BINARY_DOMAINS.test(entityId) ? 'binary' : 'other'), gap: GAPS[lower] }
  if (NUMBER.test(raw) && Number.isFinite(Number(raw))) {
    const v = Number(raw)
    if (!unit) {
      const binary = BINARY_DOMAINS.test(entityId) && (v === 0 || v === 1)
      return { value: v, unit: '', quantity: binary ? 'binary' : 'other' }
    }
    const out = toCanonical(v, unit, entityId)
    if (!Number.isFinite(out.value)) return 'value out of range'
    if (out.quantity === 'temperature' && out.value < -273.15) return 'temperature below absolute zero'
    if (out.quantity === 'humidity' && (out.value < 0 || out.value > 100)) return 'relative humidity outside 0 to 100'
    return out
  }
  if (unit) return 'value is not a number (use a point for decimals)'
  if (Object.hasOwn(STATES, lower)) return { value: STATES[lower], unit: '', quantity: 'binary' }
  return { value: null, unit: '', quantity: 'text', state: raw }
}

// ---------------------------------------------------------------------------------------------
// Reading files
// ---------------------------------------------------------------------------------------------

/** RFC 4180 CSV: quoted fields, doubled quotes, either line ending, a BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') field += c
      else if (text[i + 1] === '"') (field += '"'), i++
      else quoted = false
    } else if (c === '"' && field === '') quoted = true
    else if (c === ',') row.push(field), (field = '')
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (quoted) throw new Error('CSV ends inside a quoted field')
  if (field !== '' || row.length) rows.push([...row, field])
  return rows
}

const ALIASES = {
  entityId: ['entity_id', 'entityid', 'entity', 'sensor'],
  timestamp: ['timestamp', 'last_changed', 'time', 'datetime', 'date_time'],
  value: ['value', 'state'],
  unit: ['unit', 'unit_of_measurement'],
} as const

const KNOWN = ['data_kind', 'source', 'interval_start', 'interval_end', 'aggregation', 'statistic_type', 'original_timestamp', 'source_timezone', 'unit_source', 'canonical_value', 'canonical_unit']
const DATA_KINDS: Record<string, DataKind> = { measured: 'measured', measurement: 'measured', estimated: 'estimated', estimate: 'estimated', derived: 'derived', calculated: 'derived', manual: 'manual', forecast: 'forecast', unknown: 'unknown' }

type Raw = Record<string, unknown>

const textOf = (v: unknown): string => (v === undefined || v === null ? '' : String(v).trim())
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)

function column(record: Raw, field: keyof typeof ALIASES, options: ImportOptions): string | undefined {
  const named = options.columns?.[field]
  if (named) return named.toLowerCase() in record ? named.toLowerCase() : undefined
  return ALIASES[field].find((name) => name in record)
}

function readRecord(input: Raw, options: ImportOptions): Sample | string {
  const record: Raw = {}
  for (const [key, v] of Object.entries(input)) record[key.trim().toLowerCase()] = v
  const keys = { entityId: column(record, 'entityId', options), timestamp: column(record, 'timestamp', options), value: column(record, 'value', options), unit: column(record, 'unit', options) }
  const entityId = textOf(keys.entityId ? record[keys.entityId] : options.entityIdValue)
  if (!entityId) return 'missing entity_id'
  if (!keys.timestamp) return 'missing timestamp'
  if (!keys.value) return 'missing value or state'
  const originalTimestamp = textOf(record[keys.timestamp])
  const zone = textOf(record.source_timezone) || options.timezone
  if (zone && !isTimezone(zone)) return 'unknown timezone'
  const at = { ...options, timezone: zone }
  const t = parseTimestamp(originalTimestamp, at)
  if (typeof t === 'string') return t
  if (typeof record[keys.value] === 'object' && record[keys.value] !== null) return 'value is not a single reading'
  const originalValue = textOf(record[keys.value])
  const attributes = isObject(record.attributes) ? record.attributes : {}
  const fileUnit = textOf(keys.unit ? record[keys.unit] : attributes.unit_of_measurement)
  const declared = Object.hasOwn(options.units ?? {}, entityId) ? options.units![entityId] : ''
  const size = (unit: string) => {
    const one = toCanonical(1, unit)
    return `${one.value} ${one.unit}`
  }
  if (fileUnit && declared && size(fileUnit) !== size(declared)) return 'unit in the file differs from the declared unit'
  const originalUnit = fileUnit || declared
  const reading = readValue(entityId, originalValue, originalUnit)
  if (typeof reading === 'string') return reading
  const kindText = textOf(record.data_kind).toLowerCase()
  if (kindText && !Object.hasOwn(DATA_KINDS, kindText)) return 'unknown data_kind'
  const sample: Sample = {
    entityId,
    t,
    ...reading,
    originalValue,
    originalTimestamp: textOf(record.original_timestamp) || originalTimestamp,
    dataKind: kindText ? DATA_KINDS[kindText] : (options.dataKind ?? 'unknown'),
    source: textOf(record.source) || options.source || 'import',
  }
  if (originalUnit) {
    sample.originalUnit = originalUnit
    sample.unitSource = textOf(record.unit_source) === 'declared' || !fileUnit ? 'declared' : 'file'
  }
  if (zone) sample.sourceTimezone = zone
  for (const [name, key] of [['interval_start', 'intervalStart'], ['interval_end', 'intervalEnd']] as const) {
    const text = textOf(record[name])
    if (!text) continue
    const v = parseTimestamp(text, at)
    if (typeof v === 'string') return `${name}: ${v}`
    sample[key] = v
  }
  if ((sample.intervalStart === undefined) !== (sample.intervalEnd === undefined)) return 'interval needs both interval_start and interval_end'
  if (sample.intervalStart !== undefined && sample.intervalEnd! <= sample.intervalStart) return 'interval_end is not after interval_start'
  const aggregation = textOf(record.aggregation).toLowerCase()
  if (aggregation) sample.aggregation = aggregation
  const statisticType = textOf(record.statistic_type ?? record['statistic type']).toLowerCase()
  if (statisticType) sample.statisticType = statisticType
  const used = new Set<string>([...Object.values(keys).filter((k): k is string => !!k), ...KNOWN, 'statistic type', 'attributes'])
  const extra = Object.entries(record).filter(([k, v]) => !used.has(k) && v !== '' && v !== undefined)
  if (extra.length) sample.extra = Object.fromEntries(extra)
  return sample
}

/** Guesses a unit from an entity's name; a suggestion for the person, never applied. */
function suggestUnit(entityId: string): string | undefined {
  if (/temp/i.test(entityId)) return '°C or °F'
  if (/energy|kwh/i.test(entityId)) return 'kWh'
  if (/power|watt/i.test(entityId)) return 'W'
  if (/humid/i.test(entityId)) return '%'
  return undefined
}

/** Reads a file without changing anything: what would be imported, and why rows would not. */
export function previewImport(text: string, options: ImportOptions = {}): ImportPreview {
  if (options.timezone && !isTimezone(options.timezone)) throw new Error(`Unknown timezone: ${options.timezone}`)
  const preview: ImportPreview = { format: 'unrecognised', totalRows: 0, validRows: 0, invalidRows: 0, gapRows: 0, invalid: [], reasons: {}, warnings: [], duplicates: 0, conflicts: 0, coverage: null, entities: [], samples: [], mappings: {} }
  const reject = (row: number, reason: string) => {
    preview.invalid.push({ row, reason })
    preview.reasons[reason] = (preview.reasons[reason] ?? 0) + 1
  }
  const read: Sample[] = []
  const trimmed = text.replace(/^\ufeff/, '').trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let data: unknown
    try {
      data = JSON.parse(trimmed)
    } catch {
      preview.warnings.push('Not valid JSON')
      return preview
    }
    if (isObject(data) && data.format === 'homeos-history') {
      preview.format = 'homeos-json'
      let dataset: Dataset
      try {
        dataset = parseDataset(trimmed)
      } catch (error) {
        preview.warnings.push((error as Error).message)
        return preview
      }
      preview.totalRows = dataset.samples.length
      preview.mappings = dataset.mappings
      for (const s of dataset.samples) read.push(s)
    } else {
      const list = Array.isArray(data) ? data : isObject(data) ? (data.samples ?? data.records ?? data.data) : undefined
      if (!Array.isArray(list)) {
        preview.warnings.push('JSON holds no list of records (an array, or samples, records or data)')
        return preview
      }
      preview.format = 'json'
      // Home Assistant's history API nests one list per entity and names the entity on its first state only.
      const records: unknown[] = []
      for (const item of list) {
        if (!Array.isArray(item)) records.push(item)
        else for (const state of item) records.push(isObject(state) && isObject(item[0]) ? { entity_id: item[0].entity_id, attributes: item[0].attributes, ...state } : state)
      }
      preview.totalRows = records.length
      records.forEach((record, i) => {
        const out = isObject(record) ? readRecord(record, options) : 'record is not an object'
        if (typeof out === 'string') reject(i + 1, out)
        else read.push(out)
      })
    }
  } else {
    let rows: string[][]
    try {
      rows = parseCsv(text)
    } catch (error) {
      preview.warnings.push((error as Error).message)
      return preview
    }
    // Our own exports guard formulas with an apostrophe (`guardFormula`); other files are left as written.
    const fromHa = rows[0]?.join(',') === HA_CSV_HEADER
    const ours = fromHa || ['canonical_value', 'canonical_unit'].every((name) => rows[0]?.includes(name))
    const unguard = (s: string) => (ours ? unguardFormula(s) : s)
    const header = (rows[0] ?? []).map((h) => unguard(h).trim().toLowerCase())
    const probe: Raw = Object.fromEntries(header.map((h) => [h, '']))
    if (!column(probe, 'timestamp', options) || !column(probe, 'value', options) || (!column(probe, 'entityId', options) && !options.entityIdValue)) {
      preview.warnings.push('The header names no timestamp, value and entity_id columns: map them with `columns` and `entityIdValue`')
      return preview
    }
    if (new Set(header).size !== header.length) {
      preview.warnings.push('The header repeats a column name')
      return preview
    }
    preview.format = header.join(',') === 'entity_id,state,last_changed' ? 'ha-history-csv' : 'csv'
    rows.slice(1).forEach((cells, i) => {
      if (cells.length === 1 && cells[0].trim() === '') return
      preview.totalRows++
      if (cells.length !== header.length) return reject(i + 2, 'wrong number of columns')
      const record = Object.fromEntries(header.map((h, j) => [h, unguard(cells[j])]))
      // `ha-sync` writes "state" there, what a reading is in Home Assistant and no kind of data here.
      if (fromHa && record.data_kind === 'state') delete record.data_kind
      const out = readRecord(record, options)
      if (typeof out === 'string') reject(i + 2, out)
      else read.push(out)
    })
  }
  const merged = mergeSamples(createDataset(), read)
  preview.samples = merged.dataset.samples
  preview.duplicates = merged.duplicates
  preview.conflicts = merged.conflicts.length
  preview.invalidRows = preview.invalid.length
  preview.validRows = read.length
  preview.gapRows = read.filter((s) => s.gap).length
  const byEntity = new Map<string, Sample[]>()
  for (const s of preview.samples) {
    const list = byEntity.get(s.entityId)
    if (list) list.push(s)
    else byEntity.set(s.entityId, [s])
  }
  for (const [entityId, list] of byEntity) {
    const originalUnits = [...new Set(list.map((s) => s.originalUnit).filter((u): u is string => !!u))]
    const quantities = [...new Set(list.filter((s) => !s.gap).map((s) => s.quantity))]
    const entity: EntityPreview = { entityId, rows: list.length, gapRows: list.filter((s) => s.gap).length, from: list[0].t, to: list[list.length - 1].t, quantities, originalUnits }
    if (!originalUnits.length && quantities.includes('other')) {
      entity.suggestedUnit = suggestUnit(entityId)
      preview.warnings.push(`${entityId} has numbers without a unit: declare it in \`units\` before using them`)
    }
    preview.entities.push(entity)
    const c = preview.coverage
    preview.coverage = { from: Math.min(c?.from ?? entity.from, entity.from), to: Math.max(c?.to ?? entity.to, entity.to) }
  }
  if (preview.conflicts) preview.warnings.push(`${preview.conflicts} rows give a different value for a time already read; the first is kept`)
  return preview
}

// ---------------------------------------------------------------------------------------------
// The dataset
// ---------------------------------------------------------------------------------------------

export function createDataset(): Dataset {
  return { format: 'homeos-history', version: 1, samples: [], mappings: {} }
}

const sampleKey = (s: Sample) => JSON.stringify([s.entityId, s.t, s.aggregation ?? '', s.statisticType ?? '', s.intervalStart ?? '', s.intervalEnd ?? ''])

function sameReading(a: Sample, b: Sample): boolean {
  if (a.quantity !== b.quantity && !(a.gap && b.gap)) return false
  if (!!a.gap !== !!b.gap || a.state !== b.state) return false
  if (a.value === null || b.value === null) return a.value === b.value
  return a.unit === b.unit && Math.abs(a.value - b.value) <= 1e-9 * Math.max(1, Math.abs(a.value))
}

const order = (a: Sample, b: Sample) => (a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : a.t - b.t)

export interface MergeResult {
  dataset: Dataset
  added: number
  duplicates: number
  /** Same entity and time, another reading. */
  conflicts: { existing: Sample; incoming: Sample }[]
}

/** Adds samples without duplicating; a differing reading for a known time is kept or replaced. */
export function mergeSamples(dataset: Dataset, incoming: readonly Sample[], options: { onConflict?: 'keep' | 'replace' } = {}): MergeResult {
  const byKey = new Map(dataset.samples.map((s) => [sampleKey(s), s]))
  let added = 0
  let duplicates = 0
  const conflicts: MergeResult['conflicts'] = []
  for (const s of incoming) {
    const key = sampleKey(s)
    const existing = byKey.get(key)
    if (!existing) byKey.set(key, s), added++
    else if (sameReading(existing, s)) duplicates++
    else {
      conflicts.push({ existing, incoming: s })
      if (options.onConflict === 'replace') byKey.set(key, s)
    }
  }
  return { dataset: { ...dataset, samples: [...byKey.values()].sort(order) }, added, duplicates, conflicts }
}

export interface DeleteFilter {
  entityId?: string
  source?: string
  /** Inclusive. */
  from?: number
  /** Exclusive. */
  to?: number
  /** Needed to delete with no other filter. */
  all?: boolean
}

export function deleteSamples(dataset: Dataset, filter: DeleteFilter): { dataset: Dataset; removed: number } {
  const { entityId, source, from, to, all } = filter
  if (entityId === undefined && source === undefined && from === undefined && to === undefined && !all) throw new Error('Nothing to delete by: give a filter, or `all: true`')
  if ((from !== undefined && !Number.isFinite(from)) || (to !== undefined && !Number.isFinite(to))) throw new Error('`from` and `to` are UTC milliseconds')
  const kept = dataset.samples.filter((s) => !((entityId === undefined || s.entityId === entityId) && (source === undefined || s.source === source) && (from === undefined || s.t >= from) && (to === undefined || s.t < to)))
  return { dataset: { ...dataset, samples: kept }, removed: dataset.samples.length - kept.length }
}

/** An entity's samples in time order. */
export function seriesOf(dataset: Dataset, entityId: string): Sample[] {
  return dataset.samples.filter((s) => s.entityId === entityId)
}

export function entityIds(dataset: Dataset): string[] {
  return [...new Set(dataset.samples.map((s) => s.entityId))]
}

// ---------------------------------------------------------------------------------------------
// Mapping entities to the plan
// ---------------------------------------------------------------------------------------------

/** Sets or, with `null`, removes where an entity belongs. */
export function setMapping(dataset: Dataset, entityId: string, mapping: EntityMapping | null): Dataset {
  const mappings = { ...dataset.mappings }
  if (mapping) mappings[entityId] = mapping
  else delete mappings[entityId]
  return { ...dataset, mappings }
}

export interface PlanNodeRef {
  id: string
  name?: string
  haEntity?: string
  room?: string
}

/** The objects and rooms of a drawing that an entity could belong to. */
export function planNodeRefs(doc: { nodes: Record<string, unknown> }): PlanNodeRef[] {
  const out: PlanNodeRef[] = []
  for (const node of Object.values(doc.nodes)) {
    if (!isObject(node) || typeof node.id !== 'string' || (node.type !== 'parametric' && node.type !== 'room')) continue
    const props = isObject(node.props) ? node.props : {}
    const ref: PlanNodeRef = { id: node.id }
    if (typeof node.name === 'string') ref.name = node.name
    if (typeof props.haEntity === 'string' && props.haEntity) ref.haEntity = props.haEntity
    if (node.type === 'room' && ref.name) ref.room = ref.name
    out.push(ref)
  }
  return out
}

export interface MappingSuggestion {
  entityId: string
  nodeId: string
  room?: string
  confidence: 'exact' | 'name'
  reason: string
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

/** An object naming the entity is exact; a node whose whole name is in the entity's is a guess. */
export function suggestMappings(ids: readonly string[], nodes: readonly PlanNodeRef[]): MappingSuggestion[] {
  const out: MappingSuggestion[] = []
  for (const entityId of ids) {
    const exact = nodes.filter((n) => n.haEntity === entityId)
    for (const n of exact) out.push({ entityId, nodeId: n.id, ...(n.room ? { room: n.room } : {}), confidence: 'exact', reason: 'the object names this entity' })
    if (exact.length) continue
    const inName = new Set(words(entityId.slice(entityId.indexOf('.') + 1)))
    for (const n of nodes) {
      const name = words(n.name ?? '')
      if (name.length && name.every((w) => inName.has(w))) out.push({ entityId, nodeId: n.id, ...(n.room ? { room: n.room } : {}), confidence: 'name', reason: `the entity's name holds "${n.name}"` })
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------------------------

const CSV_COLUMNS = ['entity_id', 'timestamp', 'value', 'unit', 'data_kind', 'source', 'interval_start', 'interval_end', 'aggregation', 'statistic_type', 'original_timestamp', 'source_timezone', 'unit_source', 'canonical_value', 'canonical_unit']

const cell = (v: unknown) => {
  const text = v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v)
  const s = guardFormula(text)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/**
 * The reference format: `value` and `unit` as the source wrote them, `timestamp` in UTC. Text a
 * spreadsheet would run gets a leading apostrophe, which `previewImport` takes off again.
 */
export function exportCsv(dataset: Dataset): string {
  const extras = [...new Set(dataset.samples.flatMap((s) => Object.keys(s.extra ?? {})))].filter((k) => !CSV_COLUMNS.includes(k))
  const iso = (t?: number) => (t === undefined ? '' : new Date(t).toISOString())
  const lines = dataset.samples.map((s) =>
    [s.entityId, iso(s.t), s.originalValue, s.originalUnit, s.dataKind, s.source, iso(s.intervalStart), iso(s.intervalEnd), s.aggregation, s.statisticType, s.originalTimestamp, s.sourceTimezone, s.unitSource, s.value, s.unit, ...extras.map((k) => s.extra?.[k])].map(cell).join(','),
  )
  return [[...CSV_COLUMNS, ...extras].map(cell).join(','), ...lines].join('\n') + '\n'
}

/** The whole dataset, mappings and unknown properties included. */
export function exportJson(dataset: Dataset): string {
  return JSON.stringify(dataset, null, 2) + '\n'
}

/** Reads `exportJson`'s output, keeping unknown properties; throws on anything it cannot trust. */
export function parseDataset(text: string): Dataset {
  const data: unknown = JSON.parse(text)
  if (!isObject(data) || data.format !== 'homeos-history') throw new Error('Not a HomeOS history dataset')
  if (data.version !== 1) throw new Error(`History dataset version ${String(data.version)} is not one this version reads`)
  if (!Array.isArray(data.samples) || (data.mappings !== undefined && !isObject(data.mappings))) throw new Error('History dataset has no list of samples, or bad mappings')
  data.samples.forEach((s: unknown, i) => {
    const ok = isObject(s) && typeof s.entityId === 'string' && s.entityId !== '' && Number.isFinite(s.t) && Math.abs(s.t as number) <= 8.64e15 && (s.value === null || Number.isFinite(s.value)) && typeof s.unit === 'string' && typeof s.quantity === 'string' && typeof s.originalValue === 'string'
    if (!ok) throw new Error(`History dataset: sample ${i + 1} is malformed`)
  })
  const samples = [...(data.samples as Sample[])].sort(order)
  return { ...data, format: 'homeos-history', version: 1, samples, mappings: (data.mappings ?? {}) as Record<string, EntityMapping> }
}
