/**
 * Comparing a model's predictions with measurements, and fitting a few physical parameters.
 *
 * Residuals are predicted minus measured: a positive bias means the model reads high. A missing
 * value (null, NaN) is left out and counted, never taken as zero. A search is judged on a time range
 * it never saw.
 */

export interface Sample {
  /** ISO 8601 with a time zone ('2027-01-05T14:00:00Z'), or milliseconds since 1970. */
  time: string | number
  room: string
  value: number | null
}

export interface Pair {
  /** Milliseconds since 1970, the measurement's. */
  time: number
  room: string
  measured: number
  predicted: number
  /** predicted - measured */
  residual: number
}

export interface Alignment {
  pairs: Pair[]
  /** Measurements with a value. */
  measured: number
  missingMeasured: number
  missingPredicted: number
  /** Share of the measurements with a value that got a prediction; null when there is none. */
  coverage: number | null
}

export interface Metrics {
  n: number
  meanBias: number
  mae: number
  rmse: number
  /** The largest residual, with its sign, and where it was. */
  peakError: { residual: number; time: number; room: string }
  /** Highest predicted minus highest measured value, whenever each happened. */
  peakValueError: number
}

export interface Residuals {
  byRoom: Record<string, Metrics>
  /** By hour of the day, UTC, '00' to '23'. */
  byHour: Record<string, Metrics>
  /** By month, 'YYYY-MM', UTC. */
  byMonth: Record<string, Metrics>
}

export function timeOf(time: string | number): number {
  if (typeof time === 'number') {
    if (!Number.isFinite(time)) throw new Error('A sample time is not a number.')
    return time
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(time)) throw new Error(`A sample time needs ISO 8601 with a time zone, got "${time}".`)
  const ms = Date.parse(time)
  // Date.parse rolls '02-30' into March.
  const [year, month, day] = time.slice(0, 10).split('-').map(Number)
  if (Number.isNaN(ms) || new Date(Date.UTC(year, month - 1, day)).getUTCDate() !== day) throw new Error(`Not a time: "${time}".`)
  return ms
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Measurements and predictions of each room paired within `toleranceMs` (default 0: the same instant), the closest pairs first; neither is used twice. */
export function align(measured: Sample[], predicted: Sample[], { toleranceMs = 0 }: { toleranceMs?: number } = {}): Alignment {
  if (!(toleranceMs >= 0)) throw new Error('toleranceMs must be 0 or more.')
  const prepare = (samples: Sample[], what: string) => {
    const rooms = new Map<string, { time: number; value: number | null }[]>()
    for (const s of samples) {
      const list = rooms.get(s.room) ?? []
      list.push({ time: timeOf(s.time), value: finite(s.value) ? s.value : null })
      rooms.set(s.room, list)
    }
    for (const [room, list] of rooms) {
      list.sort((a, b) => a.time - b.time)
      if (list.some((s, i) => i > 0 && s.time === list[i - 1].time)) throw new Error(`Two ${what} samples of room "${room}" at one time.`)
    }
    return rooms
  }
  const m = prepare(measured, 'measured')
  const p = prepare(predicted, 'predicted')
  const out: Alignment = { pairs: [], measured: 0, missingMeasured: 0, missingPredicted: 0, coverage: null }
  for (const list of p.values()) out.missingPredicted += list.filter((s) => s.value === null).length
  for (const [room, list] of m) {
    const theirs = (p.get(room) ?? []).filter((s): s is { time: number; value: number } => s.value !== null)
    const samples: { time: number; value: number }[] = []
    for (const s of list) {
      if (s.value === null) out.missingMeasured++
      else samples.push({ time: s.time, value: s.value })
    }
    out.measured += samples.length
    const near: { m: number; p: number; gap: number }[] = []
    let from = 0
    samples.forEach((sample, i) => {
      while (from < theirs.length && theirs[from].time < sample.time - toleranceMs) from++
      for (let k = from; k < theirs.length && theirs[k].time <= sample.time + toleranceMs; k++) near.push({ m: i, p: k, gap: Math.abs(theirs[k].time - sample.time) })
    })
    const done = new Set<number>()
    const used = new Set<number>()
    for (const { m: i, p: k } of near.sort((a, b) => a.gap - b.gap || a.m - b.m || a.p - b.p)) {
      if (done.has(i) || used.has(k)) continue
      done.add(i)
      used.add(k)
      const [sample, theirsAt] = [samples[i], theirs[k]]
      out.pairs.push({ time: sample.time, room, measured: sample.value, predicted: theirsAt.value, residual: theirsAt.value - sample.value })
    }
  }
  out.pairs.sort((a, b) => a.time - b.time || a.room.localeCompare(b.room))
  if (out.measured) out.coverage = out.pairs.length / out.measured
  return out
}

/** null when there is no pair: no figure is made up for nothing. */
export function metricsOf(pairs: Pair[]): Metrics | null {
  const n = pairs.length
  if (!n) return null
  let sum = 0
  let abs = 0
  let square = 0
  let peak = pairs[0]
  let maxMeasured = -Infinity
  let maxPredicted = -Infinity
  for (const p of pairs) {
    sum += p.residual
    abs += Math.abs(p.residual)
    square += p.residual ** 2
    if (Math.abs(p.residual) > Math.abs(peak.residual)) peak = p
    maxMeasured = Math.max(maxMeasured, p.measured)
    maxPredicted = Math.max(maxPredicted, p.predicted)
  }
  return { n, meanBias: sum / n, mae: abs / n, rmse: Math.sqrt(square / n), peakError: { residual: peak.residual, time: peak.time, room: peak.room }, peakValueError: maxPredicted - maxMeasured }
}

export function residualsBy(pairs: Pair[]): Residuals {
  const group = (key: (p: Pair) => string) => {
    const groups = new Map<string, Pair[]>()
    for (const p of pairs) {
      const list = groups.get(key(p))
      if (list) list.push(p)
      else groups.set(key(p), [p])
    }
    return Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b)).map(([k, list]) => [k, metricsOf(list)!]))
  }
  const iso = (p: Pair) => new Date(p.time).toISOString()
  return { byRoom: group((p) => p.room), byHour: group((p) => iso(p).slice(11, 13)), byMonth: group((p) => iso(p).slice(0, 7)) }
}

export interface Parameter {
  name: string
  min: number
  max: number
  /** The value the model has before calibration. */
  initial: number
  /** Values tried from min to max in each round; default 5. */
  steps?: number
}

export type Params = Record<string, number>
/** Half open: from `start` up to but not `end`. */
export interface TimeRange {
  start: string | number
  end: string | number
}

export interface CalibrationOptions {
  measured: Sample[]
  parameters: Parameter[]
  /** Runs the model with these values. A throw marks the candidate failed; it is not scored. */
  predict: (params: Params, signal?: AbortSignal) => Promise<Sample[]>
  training: TimeRange
  validation: TimeRange
  toleranceMs?: number
  /** Grid rounds, each narrowing round the best found; default 2, at most 5. */
  rounds?: number
  /** Most model runs; default 200. */
  maxEvaluations?: number
  /** A candidate with less training coverage is not scored; default 0.8. */
  minCoverage?: number
  signal?: AbortSignal
}

export interface Candidate {
  params: Params
  /** null when the run failed or covered too little. */
  trainingRmse: number | null
  error?: string
}

export interface Scored {
  params: Params
  training: Metrics
  validation: Metrics
  trainingCoverage: number
  validationCoverage: number
}

export interface Calibration {
  baseline: Scored
  best: Scored
  candidates: Candidate[]
  evaluations: number
  /** Whether it stopped at `maxEvaluations` before all rounds were done. */
  truncated: boolean
  /** True only when the best covers `minCoverage` of the held-out range and beats the baseline on the measurements both predict there. */
  improvedOnValidation: boolean
  notes: string[]
}

const MAX_PARAMETERS = 3

/** A bounded grid search, fitted on `training`, reported on `validation`. */
export async function calibrate(options: CalibrationOptions): Promise<Calibration> {
  const { parameters, toleranceMs = 0, rounds = 2, maxEvaluations = 200, minCoverage = 0.8, signal } = options
  if (!parameters.length || parameters.length > MAX_PARAMETERS) throw new Error(`Calibrate 1 to ${MAX_PARAMETERS} parameters at a time.`)
  if (new Set(parameters.map((p) => p.name)).size !== parameters.length) throw new Error('Parameter names must differ.')
  for (const p of parameters) {
    if (![p.min, p.max, p.initial].every(Number.isFinite) || !(p.min < p.max) || p.initial < p.min || p.initial > p.max) throw new Error(`Parameter "${p.name}" needs finite min < max and an initial value between them.`)
    if (p.steps !== undefined && (!Number.isInteger(p.steps) || p.steps < 2 || p.steps > 11)) throw new Error(`Parameter "${p.name}": steps must be 2 to 11.`)
  }
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 5) throw new Error('rounds must be 1 to 5.')
  if (!Number.isInteger(maxEvaluations) || maxEvaluations < 2 || maxEvaluations > 2000) throw new Error('maxEvaluations must be 2 to 2000.')
  const range = (r: TimeRange): [number, number] => {
    const out: [number, number] = [timeOf(r.start), timeOf(r.end)]
    if (!(out[0] < out[1])) throw new Error('A time range must start before it ends.')
    return out
  }
  const train = range(options.training)
  const held = range(options.validation)
  if (train[0] < held[1] && held[0] < train[1]) throw new Error('The validation range must not overlap the training range.')
  const within = (samples: Sample[], [from, to]: [number, number]) => samples.filter((s) => timeOf(s.time) >= from && timeOf(s.time) < to)
  const measuredTrain = within(options.measured, train)
  const measuredHeld = within(options.measured, held)
  for (const [name, samples] of [['training', measuredTrain], ['validation', measuredHeld]] as const) if (!samples.some((s) => finite(s.value))) throw new Error(`No measurement in the ${name} range.`)

  let evaluations = 0
  const candidates: Candidate[] = []
  const seen = new Map<string, Sample[] | null>()
  const score = (predicted: Sample[], samples: Sample[], span: [number, number]) => {
    // Predictions a little outside the range may match measurements at its edges.
    const alignment = align(samples, within(predicted, [span[0] - toleranceMs, span[1] + toleranceMs + 1]), { toleranceMs })
    return { metrics: metricsOf(alignment.pairs), coverage: alignment.coverage ?? 0 }
  }
  let best: { params: Params; rmse: number } | null = null
  const run = async (params: Params) => {
    const key = JSON.stringify(parameters.map((p) => params[p.name]))
    if (seen.has(key)) return
    signal?.throwIfAborted()
    evaluations++
    const candidate: Candidate = { params, trainingRmse: null }
    candidates.push(candidate)
    try {
      const predicted = await options.predict({ ...params }, signal)
      seen.set(key, predicted)
      const { metrics, coverage } = score(predicted, measuredTrain, train)
      if (!metrics || coverage < minCoverage) candidate.error = `Covers ${(coverage * 100).toFixed(0)}% of the training measurements.`
      else {
        candidate.trainingRmse = metrics.rmse
        if (!best || metrics.rmse < best.rmse) best = { params, rmse: metrics.rmse }
      }
    } catch (error) {
      signal?.throwIfAborted()
      seen.set(key, null)
      candidate.error = (error as Error).message
    }
  }

  const initial = Object.fromEntries(parameters.map((p) => [p.name, p.initial]))
  await run(initial)
  if (candidates[0].trainingRmse === null) throw new Error(`The uncalibrated model could not be scored: ${candidates[0].error}`)

  let bounds = parameters.map((p) => [p.min, p.max])
  let truncated = false
  search: for (let round = 0; round < rounds; round++) {
    const axes = parameters.map((p, i) => {
      const steps = p.steps ?? 5
      return Array.from({ length: steps }, (_, k) => bounds[i][0] + ((bounds[i][1] - bounds[i][0]) * k) / (steps - 1))
    })
    let grid: Params[] = [{}]
    parameters.forEach((p, i) => (grid = grid.flatMap((g) => axes[i].map((v) => ({ ...g, [p.name]: v })))))
    for (const params of grid) {
      if (evaluations >= maxEvaluations) {
        truncated = true
        break search
      }
      await run(params)
    }
    const found = best as { params: Params; rmse: number } | null
    bounds = parameters.map((p, i) => {
      const half = (bounds[i][1] - bounds[i][0]) / ((p.steps ?? 5) - 1)
      const at = found!.params[p.name]
      return [Math.max(p.min, at - half), Math.min(p.max, at + half)]
    })
  }

  const predictedBy = (params: Params) => seen.get(JSON.stringify(parameters.map((p) => params[p.name])))!
  const scored = (params: Params): Scored => {
    const predicted = predictedBy(params)
    const t = score(predicted, measuredTrain, train)
    const v = score(predicted, measuredHeld, held)
    if (!t.metrics || !v.metrics) throw new Error('The model gives no prediction for the validation range.')
    return { params, training: t.metrics, validation: v.metrics, trainingCoverage: t.coverage, validationCoverage: v.coverage }
  }
  const chosen = (best as unknown as { params: Params }).params
  const baseline = scored(initial)
  const winner = scored(chosen)
  // Compared on the same measurements: a model that skips the hard ones would otherwise look better.
  const heldPairs = (params: Params) => align(measuredHeld, within(predictedBy(params), [held[0] - toleranceMs, held[1] + toleranceMs + 1]), { toleranceMs }).pairs
  const key = (p: Pair) => JSON.stringify([p.time, p.room])
  const [before, after] = [heldPairs(initial), heldPairs(chosen)]
  const both = new Set(before.map(key))
  const common = after.filter((p) => both.has(key(p)))
  const shared = new Set(common.map(key))
  const improved = winner.validationCoverage >= minCoverage && common.length > 0 && metricsOf(common)!.rmse < metricsOf(before.filter((p) => shared.has(key(p))))!.rmse
  const notes: string[] = []
  if (!improved) notes.push('The fitted values are no better than the uncalibrated ones on the held-out range: do not adopt them.')
  for (const p of parameters) if (chosen[p.name] === p.min || chosen[p.name] === p.max) notes.push(`"${p.name}" ended at its bound: the range, or the model, may be wrong.`)
  if (winner.validationCoverage < minCoverage) notes.push(`Validation coverage is only ${(winner.validationCoverage * 100).toFixed(0)}%.`)
  if (truncated) notes.push('Stopped at maxEvaluations before the search was complete.')
  notes.push('Fitted parameters are effective values that reduce the mismatch, not measurements of the building.')
  return { baseline, best: winner, candidates, evaluations, truncated, improvedOnValidation: improved, notes }
}

export interface Dataset {
  schema: 'homeos.calibration.dataset'
  version: 1
  /** Given by the caller: nothing here reads the clock. */
  createdAt: string
  variable: string
  unit: string
  source: string
  samples: Sample[]
  /** FNV-1a 64 of the content: tells a changed dataset, proves nothing against tampering. */
  checksum: string
}

function checksum(d: Omit<Dataset, 'checksum'>): string {
  const text = JSON.stringify([d.schema, d.version, d.createdAt, d.variable, d.unit, d.source, d.samples.map((s) => [s.time, s.room, s.value])])
  let hash = 0xcbf29ce484222325n
  for (let i = 0; i < text.length; i++) hash = BigInt.asUintN(64, (hash ^ BigInt(text.charCodeAt(i))) * 0x100000001b3n)
  return hash.toString(16).padStart(16, '0')
}

/** A copy of the measurements as they were calibrated against, times in ms, sorted, gaps kept as null. */
export function snapshotDataset(input: { createdAt: string; variable: string; unit: string; source: string; samples: Sample[] }): Dataset {
  timeOf(input.createdAt)
  if (!input.variable || !input.unit) throw new Error('A dataset needs its variable and unit.')
  const samples = input.samples
    .map((s) => ({ time: timeOf(s.time), room: s.room, value: finite(s.value) ? s.value : null }))
    .sort((a, b) => a.time - b.time || a.room.localeCompare(b.room))
  const body = { schema: 'homeos.calibration.dataset', version: 1, createdAt: input.createdAt, variable: input.variable, unit: input.unit, source: input.source, samples } as const
  return { ...body, checksum: checksum(body) }
}

/** Reads a snapshot back, refusing another schema, a newer version or a changed content. */
export function loadDataset(json: string): Dataset {
  const d = JSON.parse(json) as Dataset
  if (d?.schema !== 'homeos.calibration.dataset') throw new Error('Not a calibration dataset.')
  if (d.version !== 1) throw new Error(`Calibration dataset version ${d.version} is not supported.`)
  if (!Array.isArray(d.samples) || checksum(d) !== d.checksum) throw new Error('The calibration dataset does not match its checksum.')
  return d
}
