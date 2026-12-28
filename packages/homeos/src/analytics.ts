/**
 * What is worked out from a telemetry dataset. Deterministic and pure (no Node, no DOM).
 *
 * A reading holds until the next one, but no longer than `maxHoldMs`, and never past the last
 * sample unless a window end (`to`) says how far to look. A gap sample ends it. What is not
 * covered is missing: it is never zero, and never filled in. Results that had to be apportioned
 * or that rest on estimated data say so, and list their assumptions.
 */
import { localDayKey, localInstant, localToUtc, nextDayKey, seriesOf, zonedParts, type DataKind, type Dataset, type Quantity, type Sample } from './telemetry'

export interface Window {
  /** UTC ms, inclusive. */
  from?: number
  /** UTC ms, exclusive. */
  to?: number
}

export interface HoldOptions extends Window {
  /** Longest a numeric reading is taken to hold. Default 1 hour. */
  maxHoldMs?: number
  /** The same for binary states, which are written only when they change. Default 24 hours. */
  binaryMaxHoldMs?: number
}

export interface Segment {
  start: number
  end: number
  value: number
}

const HOUR = 36e5
const DEFAULT_HOLD = HOUR
const DEFAULT_BINARY_HOLD = 24 * HOUR
/** Caps the day loops a window from a file could drive. */
const MAX_DAYS = 20000

function positive(v: number, name: string): number {
  if (!Number.isFinite(v) || v <= 0) throw new Error(`${name} must be a positive number`)
  return v
}

const SERIES = new Set(['', 'mean', 'average', 'avg', 'instant', 'last', 'state', 'delta'])
const BOUNDS = new Set(['min', 'minimum', 'max', 'maximum'])

/** One series of one entity: drops the min, max and sum rows of statistics, and checks one quantity. */
function usable(samples: readonly Sample[]): { samples: Sample[]; quantity: Quantity; unit: string } {
  const list = samples
    .filter((s) => {
      const how = s.aggregation ?? ''
      if (SERIES.has(how) || (how === 'sum' && s.quantity === 'energy')) return true
      if (how === 'sum' || BOUNDS.has(how)) return false
      throw new Error(`${s.entityId}: aggregation "${how}" is not one the analytics read`)
    })
    .sort((a, b) => a.t - b.t)
  if (new Set(list.map((s) => s.entityId)).size > 1) throw new Error('One entity at a time')
  const read = list.filter((s) => !s.gap && s.value !== null)
  const kinds = new Set(read.map((s) => `${s.quantity}\u0000${s.unit}`))
  if (kinds.size > 1) throw new Error(`${list[0].entityId} mixes units or quantities: ${read.map((s) => s.unit || s.quantity).filter((u, i, a) => a.indexOf(u) === i).join(', ')}`)
  return { samples: list, quantity: read[0]?.quantity ?? list[0]?.quantity ?? 'other', unit: read[0]?.unit ?? '' }
}

const holdOf = (quantity: Quantity, o: HoldOptions) =>
  quantity === 'binary' ? positive(o.binaryMaxHoldMs ?? DEFAULT_BINARY_HOLD, 'binaryMaxHoldMs') : positive(o.maxHoldMs ?? DEFAULT_HOLD, 'maxHoldMs')

/** The stretches of time over which a value is known. */
export function toSegments(samples: readonly Sample[], options: HoldOptions = {}): Segment[] {
  return segmentsOf(samples, options).map(({ start, end, value }) => ({ start, end, value }))
}

/** `toSegments` with the kind of data each stretch rests on, a reading carried into the window included. */
function segmentsOf(samples: readonly Sample[], options: HoldOptions): (Segment & { kind: DataKind })[] {
  const { samples: list, quantity } = usable(samples)
  const hold = holdOf(quantity, options)
  const { from = -Infinity, to } = options
  const out: (Segment & { kind: DataKind })[] = []
  list.forEach((s, i) => {
    if (s.gap || s.value === null) return
    const next = list[i + 1]?.intervalStart ?? list[i + 1]?.t
    let start = s.t
    let end = Math.min(next ?? to ?? s.t, s.t + hold)
    if (s.intervalStart !== undefined && s.intervalEnd !== undefined) {
      start = s.intervalStart
      end = Math.min(s.intervalEnd, next ?? Infinity)
    }
    start = Math.max(start, from)
    end = Math.min(end, to ?? Infinity)
    if (end > start) out.push({ start, end, value: s.value, kind: s.dataKind })
  })
  return out
}

const duration = (segments: readonly Segment[]) => segments.reduce((sum, s) => sum + s.end - s.start, 0)

/** Time-weighted percentile: the lowest value at or under which `p` percent of the known time lies. */
function percentile(sorted: readonly Segment[], total: number, p: number): number {
  let seen = 0
  for (const s of sorted) {
    seen += s.end - s.start
    if (seen >= (total * p) / 100) return s.value
  }
  return sorted[sorted.length - 1].value
}

export interface Summary {
  quantity: Quantity
  unit: string
  /** Readings in the window, gaps not counted. */
  count: number
  min: number | null
  max: number | null
  /** Time-weighted. `null` when no time is covered. */
  mean: number | null
  percentiles: Record<string, number> | null
  validMs: number
  /** `null` without both ends of a window (given, or the first and last samples). */
  windowMs: number | null
  missingPercent: number | null
  dataKinds: DataKind[]
  assumptions: string[]
}

export function summarize(samples: readonly Sample[], options: HoldOptions & { percentiles?: number[] } = {}): Summary {
  const { samples: list, quantity, unit } = usable(samples)
  const wanted = options.percentiles ?? [5, 50, 95]
  if (wanted.some((p) => !Number.isFinite(p) || p < 0 || p > 100)) throw new Error('Percentiles are between 0 and 100')
  const from = options.from ?? list[0]?.intervalStart ?? list[0]?.t
  const to = options.to ?? list[list.length - 1]?.intervalEnd ?? list[list.length - 1]?.t
  const inside = list.filter((s) => !s.gap && s.value !== null && (options.from === undefined || s.t >= options.from) && (options.to === undefined || s.t < options.to))
  const segments = segmentsOf(list, options)
  const validMs = duration(segments)
  const sorted = [...segments].sort((a, b) => a.value - b.value)
  const windowMs = from === undefined || to === undefined || to <= from ? null : to - from
  // A value carried into the window counts towards its extremes; so does a reading too short-lived to hold.
  const values = [...inside.map((s) => s.value!), ...segments.map((s) => s.value)]
  return {
    quantity,
    unit,
    count: inside.length,
    min: values.length ? values.reduce((a, b) => Math.min(a, b)) : null,
    max: values.length ? values.reduce((a, b) => Math.max(a, b)) : null,
    mean: validMs ? segments.reduce((sum, s) => sum + s.value * (s.end - s.start), 0) / validMs : null,
    percentiles: validMs ? Object.fromEntries(wanted.map((p) => [`p${p}`, percentile(sorted, validMs, p)])) : null,
    validMs,
    windowMs,
    missingPercent: windowMs ? (100 * Math.max(0, windowMs - validMs)) / windowMs : null,
    dataKinds: [...new Set([...segments.map((s) => s.kind), ...inside.map((s) => s.dataKind)])],
    assumptions: [`A reading holds until the next, at most ${holdOf(quantity, options) / 60000} minutes`],
  }
}

export interface Runtime {
  onMs: number
  knownMs: number
  /** Changes from off to on seen without a gap between. */
  starts: number
}

/** Time a binary entity is on, or a numeric one above `threshold`. */
export function runtime(samples: readonly Sample[], options: HoldOptions & { threshold?: number } = {}): Runtime {
  const { quantity } = usable(samples)
  if (options.threshold === undefined && quantity !== 'binary') throw new Error('A numeric entity needs a threshold to have a runtime')
  const threshold = options.threshold ?? 0.5
  const out: Runtime = { onMs: 0, knownMs: 0, starts: 0 }
  let previous: Segment | undefined
  for (const s of toSegments(samples, options)) {
    const on = s.value > threshold
    out.knownMs += s.end - s.start
    if (on) out.onMs += s.end - s.start
    if (on && previous && previous.end === s.start && previous.value <= threshold) out.starts++
    previous = s
  }
  return out
}

type LocalDay = { day: string; start: number; end: number }
/** The last day worked out in each zone: most pieces of a history lie in the day of the one before. */
const lastDay = new Map<string, LocalDay>()

/** The local days from the first instant to the last, with where each begins and ends. */
function localDays(from: number, to: number, timezone: string): LocalDay[] {
  const out: LocalDay[] = []
  if (!(to > from)) return out
  const last = lastDay.get(timezone)
  if (last && from >= last.start && to <= last.end) return [last]
  let day = localDayKey(from, timezone)
  let start = localInstant(day, 0, timezone)
  while (start < to) {
    if (out.length >= MAX_DAYS) throw new Error(`The window is longer than ${MAX_DAYS} days`)
    const next = nextDayKey(day)
    const end = localInstant(next, 0, timezone)
    out.push({ day, start, end })
    day = next
    start = end
  }
  if (out.length) lastDay.set(timezone, out[out.length - 1])
  return out
}

const clip = (segments: readonly Segment[], start: number, end: number): Segment[] =>
  segments.filter((s) => s.end > start && s.start < end).map((s) => ({ start: Math.max(s.start, start), end: Math.min(s.end, end), value: s.value }))

export interface DaySummary {
  /** Local date. */
  day: string
  /** 23 or 25 hours on the days clocks change. */
  dayMs: number
  validMs: number
  missingPercent: number
  min: number | null
  max: number | null
  mean: number | null
}

export function dailySummary(samples: readonly Sample[], timezone: string, options: HoldOptions = {}): DaySummary[] {
  const segments = toSegments(samples, options)
  if (!segments.length) return []
  const from = options.from ?? segments[0].start
  const to = options.to ?? segments.reduce((max, s) => Math.max(max, s.end), from)
  return localDays(from, to, timezone).map(({ day, start, end }) => {
    const part = clip(segments, start, end)
    const validMs = duration(part)
    return {
      day,
      dayMs: end - start,
      validMs,
      missingPercent: (100 * (end - start - validMs)) / (end - start),
      min: part.length ? part.reduce((m, s) => Math.min(m, s.value), Infinity) : null,
      max: part.length ? part.reduce((m, s) => Math.max(m, s.value), -Infinity) : null,
      mean: validMs ? part.reduce((sum, s) => sum + s.value * (s.end - s.start), 0) / validMs : null,
    }
  })
}

// ---------------------------------------------------------------------------------------------
// Energy
// ---------------------------------------------------------------------------------------------

export interface EnergyOptions extends HoldOptions {
  /** A meter that wraps to zero at this many Wh. A drop from the top tenth to the bottom tenth is a rollover. */
  rolloverAtWh?: number
  /** What a drop that is no rollover counts for: nothing (default), or the new reading as counted from zero. */
  resetPolicy?: 'exclude' | 'from-zero'
}

/** Energy used over a stretch of time, evenly as far as anyone knows. */
export interface EnergyPiece {
  start: number
  end: number
  wh: number
}

export interface EnergyIssue {
  t: number
  kind: 'reset' | 'rollover' | 'decrease' | 'boundary-excluded'
  detail: string
}

export interface Energy {
  method: 'integrated-power' | 'cumulative-meter' | 'interval-energy' | 'none'
  /** `null` when nothing can be said, never zero for that. */
  totalWh: number | null
  pieces: EnergyPiece[]
  /** Metered across a silence longer than the hold: part of the total, of no known day or hour. */
  unallocated: EnergyPiece[]
  coveredMs: number
  /** Something was apportioned, or the input was not measured. */
  estimated: boolean
  dataKinds: DataKind[]
  issues: EnergyIssue[]
  assumptions: string[]
}

/** Energy of one power or energy entity. */
export function energyOf(samples: readonly Sample[], options: EnergyOptions = {}): Energy {
  const { samples: list, quantity, unit } = usable(samples)
  const hold = positive(options.maxHoldMs ?? DEFAULT_HOLD, 'maxHoldMs')
  if (options.rolloverAtWh !== undefined) positive(options.rolloverAtWh, 'rolloverAtWh')
  const { from = -Infinity, to = Infinity } = options
  const out: Energy = { method: 'none', totalWh: null, pieces: [], unallocated: [], coveredMs: 0, estimated: false, dataKinds: [], issues: [], assumptions: [] }
  const used = new Set<DataKind>()
  if (quantity === 'power') {
    out.method = 'integrated-power'
    out.pieces = segmentsOf(list, options).map((s) => {
      used.add(s.kind)
      return { start: s.start, end: s.end, wh: (s.value * (s.end - s.start)) / HOUR }
    })
    out.assumptions.push(`Power holds until the next reading, at most ${hold / 60000} minutes; time not covered is left out`)
  } else if (quantity === 'energy' && unit === 'Wh') {
    // A sum over a stated interval is that interval's use; without one it is a meter's running total.
    const interval = list.some((s) => s.statisticType === 'delta' || s.aggregation === 'delta' || (s.aggregation === 'sum' && s.intervalStart !== undefined))
    out.method = interval ? 'interval-energy' : 'cumulative-meter'
    const add = (piece: EnergyPiece) => {
      if (piece.end <= from || piece.start >= to) return
      if (piece.start >= from && piece.end <= to) {
        ;(piece.end - piece.start > hold && !interval ? out.unallocated : out.pieces).push(piece)
      } else if (piece.end - piece.start <= hold) {
        const start = Math.max(piece.start, from)
        const end = Math.min(piece.end, to)
        out.pieces.push({ start, end, wh: (piece.wh * (end - start)) / (piece.end - piece.start) })
        out.estimated = true
      } else out.issues.push({ t: piece.end, kind: 'boundary-excluded', detail: `${piece.wh} Wh spans the window edge after a long silence and is not counted` })
    }
    if (interval) {
      let counted = -Infinity
      for (const s of [...list].sort((a, b) => (a.intervalStart ?? a.t) - (b.intervalStart ?? b.t))) {
        if (s.gap || s.value === null) continue
        if (s.intervalStart === undefined || s.intervalEnd === undefined) throw new Error(`${s.entityId}: interval energy needs interval_start and interval_end`)
        if (s.intervalStart < counted) throw new Error(`${s.entityId}: intervals overlap, so adding them would count energy twice`)
        counted = s.intervalEnd
        used.add(s.dataKind)
        add({ start: s.intervalStart, end: s.intervalEnd, wh: s.value })
      }
    } else {
      // `baseline` is the reading deltas are counted from; `top` stays at the high-water mark after a
      // small drop, so that climbing back to it is not counted twice.
      let baseline: Sample | undefined
      let top = 0
      for (const s of list) {
        if (s.gap || s.value === null) continue
        used.add(s.dataKind)
        if (!baseline) {
          baseline = s
          top = s.value
          continue
        }
        let wh: number | null = s.value - top
        const signed = s.statisticType === 'total'
        if (wh < 0 && !signed) {
          const max = options.rolloverAtWh
          if (max !== undefined && top > 0.9 * max && s.value < 0.1 * max) {
            wh = max - top + s.value
            out.issues.push({ t: s.t, kind: 'rollover', detail: `The meter wrapped from ${top} to ${s.value} Wh` })
          } else if (s.value >= 0.9 * top) {
            out.issues.push({ t: s.t, kind: 'decrease', detail: `The reading fell from ${top} to ${s.value} Wh; counted as no use` })
            add({ start: baseline.t, end: s.t, wh: 0 })
            baseline = s
            continue
          } else {
            wh = options.resetPolicy === 'from-zero' ? s.value : null
            out.issues.push({ t: s.t, kind: 'reset', detail: `The meter was reset (${top} to ${s.value} Wh); ${wh === null ? 'use across the reset is unknown and not counted' : 'counted from zero'}` })
            if (wh !== null) out.estimated = true
          }
        }
        if (wh !== null) add({ start: baseline.t, end: s.t, wh })
        baseline = s
        top = s.value
      }
      out.assumptions.push('Meter use is the difference between successive readings; over more than the hold it counts to the total but to no day')
    }
  } else if (list.some((s) => !s.gap)) {
    throw new Error(`${list[0].entityId} is neither power nor energy (${unit || quantity})`)
  }
  out.pieces = out.pieces.filter((p) => p.end > p.start)
  const all = [...out.pieces, ...out.unallocated]
  out.totalWh = all.length ? all.reduce((sum, p) => sum + p.wh, 0) : null
  out.coveredMs = out.pieces.reduce((sum, p) => sum + p.end - p.start, 0)
  out.dataKinds = [...used]
  out.estimated ||= out.dataKinds.some((k) => k !== 'measured')
  return out
}

export interface DayEnergy {
  day: string
  wh: number
  coveredMs: number
  dayMs: number
  /** Part of this day's figure was split from a stretch crossing midnight. */
  estimated: boolean
}

/** Local days of the pieces. A day with no piece is not listed: it is unknown, not zero. */
export function dailyEnergy(pieces: readonly EnergyPiece[], timezone: string): DayEnergy[] {
  const days = new Map<string, DayEnergy>()
  for (const p of pieces) {
    for (const { day, start, end } of localDays(p.start, p.end, timezone)) {
      const overlap = Math.min(p.end, end) - Math.max(p.start, start)
      if (overlap <= 0) continue
      const d = days.get(day) ?? { day, wh: 0, coveredMs: 0, dayMs: end - start, estimated: false }
      d.wh += (p.wh * overlap) / (p.end - p.start)
      d.coveredMs += overlap
      d.estimated ||= overlap < p.end - p.start && p.wh !== 0
      days.set(day, d)
    }
  }
  return [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1))
}

export interface EnergySource extends Energy {
  key: string
  used: string[]
  /** Entities of the same source left out so that nothing counts twice. */
  excluded: string[]
}

export interface EnergyReport {
  sources: EnergySource[]
  totalWh: number | null
  estimated: boolean
  days: DayEnergy[]
  warnings: string[]
}

/**
 * Energy of a whole dataset. Entities of one source (the same `device`, else `nodeId`, in their
 * mapping, else the same name before `_power` / `_energy`) are counted once: from the meter if it
 * says anything, otherwise from power.
 */
export function energyReport(dataset: Dataset, options: EnergyOptions & { timezone: string; entityIds?: string[] }): EnergyReport {
  const warnings: string[] = []
  const groups = new Map<string, { id: string; samples: Sample[]; quantity: Quantity }[]>()
  const devices = new Map<string, string>()
  const nodes = new Map<string, string>()
  const stem = (id: string) => id.replace(/_(power|energy|kwh|watts?)$/i, '')
  const ids = options.entityIds ?? [...new Set(dataset.samples.map((s) => s.entityId))]
  for (const id of ids) {
    const m = dataset.mappings[id]
    if (m?.device) devices.set(stem(id), m.device)
    if (m?.nodeId) nodes.set(stem(id), m.nodeId)
  }
  for (const id of ids) {
    const samples = seriesOf(dataset, id)
    const quantity = samples.find((s) => !s.gap)?.quantity
    if (quantity !== 'power' && quantity !== 'energy') continue
    const m = dataset.mappings[id]
    const key = m?.device ?? devices.get(stem(id)) ?? m?.nodeId ?? nodes.get(stem(id)) ?? stem(id)
    const group = groups.get(key) ?? []
    group.push({ id, samples, quantity })
    groups.set(key, group)
  }
  const sources: EnergySource[] = []
  // A bad option is the caller's mistake and throws; a bad series is left out with a warning.
  energyOf([], options)
  for (const [key, members] of groups) {
    const failed: string[] = []
    const worked = members.flatMap((m) => {
      try {
        return [{ ...m, energy: energyOf(m.samples, options) }]
      } catch (error) {
        failed.push(m.id)
        warnings.push(`${m.id} not counted: ${(error as Error).message}`)
        return []
      }
    })
    if (!worked.length) continue
    const meters = worked.filter((w) => w.quantity === 'energy' && w.energy.totalWh !== null)
    const chosen = meters.length ? meters : worked.filter((w) => w.quantity === 'power')
    const used = chosen.length ? chosen : worked
    const excluded = worked.filter((w) => !used.includes(w)).map((w) => w.id)
    if (used.length > 1) warnings.push(`${key}: ${used.map((u) => u.id).join(' and ')} are added together; give them different \`device\` mappings if they are separate meters, or leave one out if they measure the same`)
    if (excluded.length) warnings.push(`${key}: ${excluded.join(', ')} not counted, being the same source as ${used.map((u) => u.id).join(', ')}`)
    const span = (e: Energy) => e.coveredMs + e.unallocated.reduce((s, p) => s + p.end - p.start, 0)
    const counted = Math.max(0, ...used.map((u) => span(u.energy)))
    for (const w of worked) {
      if (excluded.includes(w.id) && span(w.energy) > 1.5 * counted) warnings.push(`${key}: the meter counted covers ${(counted / HOUR).toFixed(1)} h but ${w.id}, left out, covers ${(span(w.energy) / HOUR).toFixed(1)} h: the total may be far too low`)
    }
    const parts = used.map((u) => u.energy)
    const known = parts.filter((p) => p.totalWh !== null)
    sources.push({
      key,
      used: used.map((u) => u.id),
      excluded: [...excluded, ...failed],
      method: parts[0].method,
      totalWh: known.length ? known.reduce((s, p) => s + p.totalWh!, 0) : null,
      pieces: parts.flatMap((p) => p.pieces),
      unallocated: parts.flatMap((p) => p.unallocated),
      coveredMs: parts.reduce((s, p) => s + p.coveredMs, 0),
      estimated: parts.some((p) => p.estimated),
      dataKinds: [...new Set(parts.flatMap((p) => p.dataKinds))],
      issues: parts.flatMap((p) => p.issues),
      assumptions: [...new Set(parts.flatMap((p) => p.assumptions))],
    })
  }
  const known = sources.filter((s) => s.totalWh !== null)
  if (known.length < sources.length) warnings.push('Some sources have too little data for any energy: the total leaves them out')
  if (sources.length > 1) warnings.push('Sources are added as independent: a whole-house meter and the loads behind it would count twice')
  // Coverage of a day is that of the best-covered source: adding sources' times would exceed the day.
  const days = new Map<string, DayEnergy>()
  for (const source of sources) {
    for (const d of dailyEnergy(source.pieces, options.timezone)) {
      const sum = days.get(d.day)
      if (!sum) days.set(d.day, { ...d })
      else days.set(d.day, { ...sum, wh: sum.wh + d.wh, coveredMs: Math.max(sum.coveredMs, d.coveredMs), estimated: sum.estimated || d.estimated })
    }
  }
  return { sources, totalWh: known.length ? known.reduce((s, p) => s + p.totalWh!, 0) : null, estimated: sources.some((s) => s.estimated), days: [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1)), warnings }
}

// ---------------------------------------------------------------------------------------------
// Cost
// ---------------------------------------------------------------------------------------------

export interface Tariff {
  currency: string
  /** Per kWh, outside every period. */
  ratePerKwh: number
  /** Local times 'HH:MM'; one that ends before it starts runs over midnight. */
  periods?: { from: string; to: string; ratePerKwh: number }[]
  dailyStandingCharge?: number
}

export interface Cost {
  currency: string
  energyCost: number | null
  standingCharge: number
  total: number | null
  pricedWh: number
  /** Energy of no known hour under a time-of-use tariff. */
  unpricedWh: number
  estimated: boolean
  assumptions: string[]
}

const clock = (text: string): number => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$|^24:00$/.exec(text)
  if (!m) throw new Error(`Tariff times are HH:MM, not "${text}"`)
  return m[1] === undefined ? 1440 : Number(m[1]) * 60 + Number(m[2])
}

/** Minutes past local midnight shown by the clock at an instant. */
const minuteOfDay = (t: number, timezone: string) => {
  const p = zonedParts(t, timezone)
  return p.hour * 60 + p.minute + p.second / 60
}

/**
 * The instants of a local day at which the period in force can change: every time the clock shows a
 * boundary (twice in a repeated hour), and the moment the clock itself jumps.
 */
function tariffCuts(day: string, start: number, end: number, boundaries: readonly number[], timezone: string): number[] {
  const [year, month, date] = day.split('-').map(Number)
  const cuts = boundaries.flatMap((m) => (m >= 1440 ? [end] : localToUtc({ year, month, day: date, hour: Math.floor(m / 60), minute: m % 60, second: 0 }, timezone)))
  if (end - start !== 24 * HOUR) {
    const offset = (t: number) => {
      const p = zonedParts(t, timezone)
      return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - t
    }
    const before = offset(start)
    let low = 0
    let high = (end - start) / 60000 - 1
    while (low < high) {
      const mid = Math.floor((low + high) / 2)
      if (offset(start + mid * 60000) === before) low = mid + 1
      else high = mid
    }
    cuts.push(start + low * 60000)
  }
  return cuts
}

/** Cost of energy under a tariff the person gives; taxes and tiers are not modelled. */
export function costOf(energy: Pick<Energy, 'pieces' | 'unallocated' | 'estimated'>, tariff: Tariff, timezone: string): Cost {
  const rate = (v: number, name: string) => {
    if (!Number.isFinite(v)) throw new Error(`Tariff: ${name} must be a number`)
    return v
  }
  rate(tariff.ratePerKwh, 'ratePerKwh')
  const standing = rate(tariff.dailyStandingCharge ?? 0, 'dailyStandingCharge')
  const periods = (tariff.periods ?? []).map((p) => ({ from: clock(p.from), to: clock(p.to), rate: rate(p.ratePerKwh, 'period ratePerKwh') }))
  const minutes = periods.flatMap((p) => (p.from < p.to ? [[p.from, p.to, p.rate]] : [[p.from, 1440, p.rate], [0, p.to, p.rate]]))
  const sorted = [...minutes].sort((a, b) => a[0] - b[0])
  if (sorted.some((p, i) => i > 0 && p[0] < sorted[i - 1][1])) throw new Error('Tariff periods overlap')
  let cost = 0
  let pricedWh = 0
  let unpricedWh = 0
  let estimated = energy.estimated
  const days = new Set<string>()
  const boundaries = minutes.flatMap(([a, b]) => [a, b])
  const cutsOf = new Map<string, number[]>()
  for (const p of energy.pieces) {
    for (const { day, start, end } of localDays(p.start, p.end, timezone)) {
      if (Math.min(p.end, end) <= Math.max(p.start, start)) continue
      days.add(day)
      let cuts = cutsOf.get(day)
      if (!cuts) cutsOf.set(day, (cuts = [start, end, ...(periods.length ? tariffCuts(day, start, end, boundaries, timezone) : [])]))
      const times = [...new Set(cuts.map((t) => Math.min(Math.max(t, p.start, start), p.end, end)))].sort((a, b) => a - b)
      for (let i = 1; i < times.length; i++) {
        const wh = (p.wh * (times[i] - times[i - 1])) / (p.end - p.start)
        const minute = periods.length ? minuteOfDay((times[i - 1] + times[i]) / 2, timezone) : 0
        const inPeriod = minutes.find(([a, b]) => minute >= a && minute < b)
        cost += (wh / 1000) * (inPeriod ? inPeriod[2] : tariff.ratePerKwh)
        pricedWh += wh
        if (periods.length && wh !== 0 && times[i] - times[i - 1] < p.end - p.start) estimated = true
      }
    }
  }
  for (const p of energy.unallocated) {
    if (periods.length) unpricedWh += p.wh
    else (cost += (p.wh / 1000) * tariff.ratePerKwh), (pricedWh += p.wh)
  }
  const any = energy.pieces.length > 0 || (!periods.length && energy.unallocated.length > 0)
  return {
    currency: tariff.currency,
    energyCost: any ? cost : null,
    standingCharge: standing * days.size,
    total: any ? cost + standing * days.size : null,
    pricedWh,
    unpricedWh,
    estimated,
    assumptions: ['The tariff is as entered; taxes and tiers are not modelled', ...(standing ? [`Standing charge for the ${days.size} local days that have data`] : [])],
  }
}

// ---------------------------------------------------------------------------------------------
// Temperature
// ---------------------------------------------------------------------------------------------

export interface DegreeHours {
  /** °C·h below the heating base and above the cooling base, over the covered time only. */
  heating: number | null
  cooling: number | null
  coveredHours: number
  heatingBaseC: number
  coolingBaseC: number
}

export function degreeHours(temperature: readonly Sample[], options: HoldOptions & { heatingBaseC: number; coolingBaseC: number }): DegreeHours {
  const { heatingBaseC, coolingBaseC } = options
  if (!Number.isFinite(heatingBaseC) || !Number.isFinite(coolingBaseC)) throw new Error('Base temperatures must be numbers')
  if (temperature.some((s) => !s.gap && s.quantity !== 'temperature')) throw new Error('Degree hours need a temperature')
  const segments = toSegments(temperature, options)
  const sum = (excess: (v: number) => number) => (segments.length ? segments.reduce((t, s) => t + (Math.max(0, excess(s.value)) * (s.end - s.start)) / HOUR, 0) : null)
  return { heating: sum((v) => heatingBaseC - v), cooling: sum((v) => v - coolingBaseC), coveredHours: duration(segments) / HOUR, heatingBaseC, coolingBaseC }
}

/** Stretches where every series is known, with the value of each. */
function together(series: readonly Segment[][]): { start: number; end: number; values: number[] }[] {
  const times = [...new Set(series.flatMap((list) => list.flatMap((s) => [s.start, s.end])))].sort((a, b) => a - b)
  const at = series.map(() => 0)
  const out: { start: number; end: number; values: number[] }[] = []
  for (let i = 1; i < times.length; i++) {
    const start = times[i - 1]
    const values: number[] = []
    for (let k = 0; k < series.length; k++) {
      while (at[k] < series[k].length && series[k][at[k]].end <= start) at[k]++
      const s = series[k][at[k]]
      if (s && s.start <= start) values.push(s.value)
    }
    if (values.length === series.length) out.push({ start, end: times[i], values })
  }
  return out
}

export interface DoorComparison {
  bands: { fromC: number; toC: number; openHours: number; closedHours: number; openMean: number | null; closedMean: number | null; difference: number | null }[]
  /** Open minus closed, over bands with enough of both, weighted by the lesser time. `null` if none. */
  difference: number | null
  unit: string
  note: string
}

/** A response (a power, an indoor temperature) with the door open and closed, at like outdoor temperatures. */
export function compareDoorStates(input: { door: readonly Sample[]; response: readonly Sample[]; outdoor: readonly Sample[] }, options: HoldOptions & { bandWidthC?: number; minHoursPerState?: number } = {}): DoorComparison {
  const width = positive(options.bandWidthC ?? 5, 'bandWidthC')
  const least = positive(options.minHoursPerState ?? 1, 'minHoursPerState')
  if (input.door.some((s) => !s.gap && s.quantity !== 'binary')) throw new Error('The door must be a binary entity')
  if (input.response.some((s) => !s.gap && s.quantity === 'energy')) throw new Error('A meter total cannot be compared between door states: use power or a temperature')
  if (input.outdoor.some((s) => !s.gap && s.quantity !== 'temperature')) throw new Error('The outdoor series must be a temperature')
  const stretches = together([toSegments(input.door, options), toSegments(input.response, options), toSegments(input.outdoor, options)])
  const bands = new Map<number, { hours: [number, number]; sums: [number, number] }>()
  for (const { start, end, values: [door, value, outdoor] } of stretches) {
    const key = Math.floor(outdoor / width)
    const band = bands.get(key) ?? { hours: [0, 0], sums: [0, 0] }
    const state = door > 0.5 ? 0 : 1
    const hours = (end - start) / HOUR
    band.hours[state] += hours
    band.sums[state] += value * hours
    bands.set(key, band)
  }
  let weight = 0
  let total = 0
  const rows = [...bands.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([key, { hours, sums }]) => {
      const openMean = hours[0] ? sums[0] / hours[0] : null
      const closedMean = hours[1] ? sums[1] / hours[1] : null
      const enough = hours[0] >= least && hours[1] >= least
      const difference = enough ? openMean! - closedMean! : null
      if (difference !== null) {
        const w = Math.min(hours[0], hours[1])
        weight += w
        total += difference * w
      }
      return { fromC: key * width, toC: (key + 1) * width, openHours: hours[0], closedHours: hours[1], openMean, closedMean, difference }
    })
  return {
    bands: rows,
    difference: weight ? total / weight : null,
    unit: usable(input.response).unit,
    note: `This is an association within ${width} °C bands of outdoor temperature, not proof that the door causes it: time of day, sun, occupancy and equipment are not controlled for.`,
  }
}

// ---------------------------------------------------------------------------------------------
// Server heat
// ---------------------------------------------------------------------------------------------

export const BTU_PER_HOUR_PER_WATT = 3.412142

export interface HeatMeter {
  entityId: string
  /** The entity of the meter that already includes this one (a server behind a UPS), or null. */
  fedBy?: string | null
}

export interface ServerHeat {
  /** Time-weighted over the time every counted meter reads; `null` if there is none. */
  meanW: number | null
  meanBtuPerHour: number | null
  maxBtuPerHour: number | null
  hours: number
  counted: string[]
  excluded: string[]
  estimated: boolean
  assumptions: string[]
}

/** Heat of server equipment from its measured watts, counting each watt at the meter furthest upstream. */
export function serverHeat(dataset: Dataset, meters: readonly HeatMeter[], options: HoldOptions = {}): ServerHeat {
  const ids = new Set(meters.map((m) => m.entityId))
  if (ids.size !== meters.length) throw new Error('A meter is listed twice')
  if (meters.length > 1 && meters.some((m) => m.fedBy === undefined)) throw new Error('Say for every meter what feeds it (`fedBy`, null if no listed meter), so that a UPS and its server are not both counted')
  for (const m of meters) {
    const seen = new Set([m.entityId])
    for (let up = m.fedBy; up; up = meters.find((x) => x.entityId === up)!.fedBy) {
      if (!ids.has(up)) throw new Error(`${up} is not one of the meters`)
      if (seen.has(up)) throw new Error('`fedBy` goes in a circle')
      seen.add(up)
    }
  }
  const counted = meters.filter((m) => !m.fedBy).map((m) => m.entityId)
  const series = counted.map((id) => seriesOf(dataset, id))
  series.forEach((s, i) => {
    if (s.some((x) => !x.gap && x.quantity !== 'power')) throw new Error(`${counted[i]} is not a power in watts`)
  })
  const stretches = counted.length ? together(series.map((s) => toSegments(s, options))) : []
  let time = 0
  let sum = 0
  let max: number | null = null
  for (const s of stretches) {
    const w = s.values.reduce((a, b) => a + b, 0)
    time += s.end - s.start
    sum += w * (s.end - s.start)
    max = max === null ? w : Math.max(max, w)
  }
  const meanW = time ? sum / time : null
  return {
    meanW,
    meanBtuPerHour: meanW === null ? null : meanW * BTU_PER_HOUR_PER_WATT,
    maxBtuPerHour: max === null ? null : max * BTU_PER_HOUR_PER_WATT,
    hours: time / HOUR,
    counted,
    excluded: meters.filter((m) => m.fedBy).map((m) => m.entityId),
    estimated: series.some((s) => s.some((x) => !x.gap && x.dataKind !== 'measured')),
    assumptions: ['All electrical power drawn becomes heat where the meter is; power sent elsewhere (PoE to other rooms) is not subtracted', `1 W = ${BTU_PER_HOUR_PER_WATT} BTU/h`, 'Only time when every counted meter reads is used'],
  }
}
