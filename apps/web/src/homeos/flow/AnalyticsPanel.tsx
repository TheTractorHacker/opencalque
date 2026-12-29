import { energyReport, costOf } from '@opencalque/homeos/analytics'
import { estimate } from '@opencalque/homeos/estimates'
import { compareMeasured, flowMetrics, roomSpreadC, type FlowMeasuredPoint } from '@opencalque/homeos/flow-metrics'
import type { FlowMetrics, FlowSetup } from '@opencalque/homeos/flow-types'
import type { FlowLive } from '@opencalque/homeos/flow-live'
import { createScenario, updateScenario } from '@opencalque/homeos/scenario'
import { isTimezone, seriesOf } from '@opencalque/homeos/telemetry'
import type { Document } from '@opencalque/core'
import { useMemo } from 'react'
import { sampleField } from '@opencalque/homeos/airflow'
import { registry } from '../../extensions'
import { t } from '../../i18n'
import { setPrefs, usePrefs } from '../../prefs'
import { useStore } from '../../store'
import { number, when } from '../Chart'
import { localZone } from '../HistoryTab'
import { LengthInput, NumberInput, Table, TextInput } from '../parts'
import { useHomeos } from '../state'
import { Badge, useUnits } from './format'
import { runtimeOf } from './pipeline'
import { useFlow, type FlowResult } from './state'

/* Figures of the air shown, and what the drawing and the history say of heat and energy. Nothing here is promised: a model's figures are estimates. */

const dash = '—'

/** A point, then a little to each side of it, mm. */
const BESIDE = [[0, 0], ...[250, 500, 750].flatMap((d) => [[0, d], [0, -d], [d, 0], [-d, 0]])]

/** Where each temperature sensor read is, in plan mm; without a height of its own it takes the one chosen. */
export function sensorPoints(doc: Document, live: FlowLive | null, sensorZ: number | undefined): FlowMeasuredPoint[] {
  return (live?.readings ?? []).flatMap((r) => {
    if (r.quantity !== 'temperature' || !r.air || typeof r.value !== 'number') return []
    const node = (r.nodeId ? doc.nodes[r.nodeId] : undefined) ?? Object.values(doc.nodes).find((n) => n.type === 'room' && n.name === r.room)
    if (!node || !('x' in node) || !('y' in node)) return []
    const z = 'z' in node && typeof node.z === 'number' ? node.z : sensorZ
    if (z === undefined) return []
    return [{ id: r.entityId, name: r.entityId, positionMm: { x: node.x as number, y: node.y as number, z }, measuredC: r.value, at: r.at ?? 0 }]
  })
}

function useRows(setup: FlowSetup) {
  const units = useUnits()
  const scope = (m: FlowMetrics) => (m.roomId === null ? (setup.rooms ? t('Whole house') : t('Room')) : (setup.rooms?.find((r) => r.id === m.roomId)?.name ?? m.roomId))
  const watts = (v: number | null) => (v === null ? dash : `${number(v, 0)} W`)
  const rows: [string, (m: FlowMetrics) => string][] = [
    [t('Average temperature'), (m) => units.temperature(m.meanC)],
    [t('Lowest temperature'), (m) => units.temperature(m.minC)],
    [t('Highest temperature'), (m) => units.temperature(m.maxC)],
    [t('Ceiling less floor'), (m) => (m.floorCeilingDeltaC === null ? dash : units.difference(m.floorCeilingDeltaC))],
    [t('Average air speed'), (m) => units.speed(m.meanSpeedMs)],
    [t('Stagnant, occupied zone'), (m) => `${number(m.stagnantPct, 0)} %`],
    [t('Draughty, occupied zone'), (m) => `${number(m.draughtPct, 0)} %`],
    [t('Average air age'), (m) => (m.meanAgeS === null ? dash : m.agedPct < 99 ? t('{seconds} s, of {percent} % of the air', { seconds: number(m.meanAgeS, 0), percent: number(m.agedPct, 0) }) : `${number(m.meanAgeS, 0)} s`)],
    [t('Heat put in by supplies'), (m) => watts(m.supplyOutputW)],
    [t('Heat through surfaces'), (m) => watts(m.surfaceW)],
    [t('Heat from leaking air'), (m) => watts(m.leakW)],
    [t('Heat of sources'), (m) => watts(m.heatSourcesW)],
  ]
  return { rows, scope, units }
}

function Metrics({ result }: { result: FlowResult }) {
  const thresholds = useFlow((s) => s.view.thresholds)
  const metrics = useMemo(() => flowMetrics(result.field, result.setup, thresholds, result.diagnostics ?? undefined), [result, thresholds])
  const { rows, scope, units } = useRows(result.setup)
  const spread = roomSpreadC(metrics)
  return (
    <section>
      <h4>
        {t('Air')} <Badge basis="simulated" />
      </h4>
      <Table label={t('Figures of the simulated air')} head={[t('Figure'), ...metrics.map(scope)]} numeric={metrics.map((_, i) => i + 1)} rows={rows.map(([name, read]) => [name, ...metrics.map(read)])} />
      {spread !== null && <p>{t('Between the warmest and the coldest room: {value}', { value: units.difference(spread).replace('+', '') })}</p>}
    </section>
  )
}

/** The kept result against the one now shown. */
function Compare({ kept, result }: { kept: FlowResult; result: FlowResult }) {
  const thresholds = useFlow((s) => s.view.thresholds)
  const [a, b] = useMemo(() => [kept, result].map((r) => flowMetrics(r.field, r.setup, thresholds, r.diagnostics ?? undefined)), [kept, result, thresholds])
  const { rows, scope, units } = useRows(result.setup)
  const [whole, other] = [a[0], b[0]]
  if (!whole || !other) return null
  const power = (r: FlowResult) => `${number(r.watts, 0)} W`
  const table = rows.map(([name, read]) => [name, read(whole), read(other)])
  table.push([t('Rated electrical draw'), power(kept), power(result)])
  for (const m of a.slice(1)) {
    const match = b.find((x) => x.roomId === m.roomId)
    if (match) table.push([t('{room}: average temperature', { room: scope(m) }), units.temperature(m.meanC), units.temperature(match.meanC)])
  }
  return (
    <section>
      <h4>
        {t('Comparison')} <Badge basis="simulated" />
      </h4>
      <Table label={t('Comparison')} head={[t('Figure'), 'A', 'B']} numeric={[1, 2]} rows={table} />
      <p>{t('Average temperature, B less A: {value}', { value: units.difference(other.meanC - whole.meanC) })}</p>
      <p className="hint">{t('Differences between two model runs, not promised savings. A run that has not settled is still changing.')}</p>
    </section>
  )
}

function Measured({ result, live }: { result: FlowResult; live: FlowLive | null }) {
  const doc = useStore((s) => s.doc)
  const sensorZ = useFlow((s) => s.sensorZ)
  const units = useUnits()
  // An object's own point can lie in the wall it hangs on: the air just beside it is compared then.
  const points = sensorPoints(doc, live, sensorZ).map((p) => {
    const at = BESIDE.map(([x, y]) => ({ ...p.positionMm, x: p.positionMm.x + x, y: p.positionMm.y + y })).find((q) => sampleField(result.field, q).inside)
    return at ? { ...p, positionMm: at } : p
  })
  const { rows } = compareMeasured(result.field, points)
  if (!live?.readings.length) return null
  return (
    <section>
      <h4>
        {t('Sensors')} <Badge basis="measured" />
      </h4>
      <LengthInput label={t('Sensor height above the floor')} value={sensorZ} placeholder={t('needed to compare')} onChange={(v) => useFlow.setState({ sensorZ: v })} />
      <Table
        label={t('Sensors')}
        head={[t('Entity'), t('Reading'), t('Simulated there'), t('Read at')]}
        numeric={[1, 2]}
        rows={live.readings.map((r) => {
          const row = rows.find((x) => x.id === r.entityId && r.quantity === 'temperature')
          const value = typeof r.value !== 'number' ? r.value : r.quantity === 'temperature' || r.quantity === 'setpoint' ? units.temperature(r.value) : r.quantity === 'power' ? `${number(r.value, 0)} W` : `${number(r.value, 0)} %`
          return [r.entityId, value, row?.simulatedC == null ? dash : units.temperature(row.simulatedC), r.at === null ? dash : when(r.at, localZone())]
        })}
      />
      <p className="hint">{t('Readings also set the starting temperature, so the two are not independent. Humidity is measured only: the simulation has no moisture model.')}</p>
    </section>
  )
}

function HeatLoss({ outdoorC }: { outdoorC: number | undefined }) {
  const doc = useStore((s) => s.doc)
  const { planId, room } = useFlow()
  const hvac = useHomeos((s) => s.scenarios[s.current])
  const found = useMemo(() => {
    if (!planId) return null
    try {
      const base = hvac ?? createScenario('flow')
      const scenario = updateScenario(base, { planId, ...(outdoorC !== undefined ? { outdoor: { tempC: outdoorC } } : {}) })
      const rooms = estimate(doc, registry, scenario).rooms
      return room.startsWith('home:') ? rooms : rooms.filter((r) => r.roomId === room)
    } catch {
      return null
    }
  }, [doc, planId, room, hvac, outdoorC])
  const load = (l: { watts: number | null; complete: boolean }) => (l.watts === null ? t('unavailable') : `${l.complete ? '' : '≥ '}${number(l.watts, 0)} W`)
  return (
    <section>
      <h4>
        {t('Heat loss and gain')} <Badge basis="derived" />
      </h4>
      {!found?.length ? (
        <p className="hint">{t('Unavailable: it needs a room of the drawing.')}</p>
      ) : (
        <>
          <Table label={t('Heat loss and gain')} head={[t('Room'), t('Heating loss'), t('Cooling gain')]} numeric={[1, 2]} rows={found.map((r) => [r.name, load(r.heatingLoss), load(r.coolingGain)])} />
          <p className="hint">{t('The simplified estimate of the HVAC tab, not from the airflow. Without an outdoor temperature there is no figure.')}</p>
        </>
      )}
    </section>
  )
}

function Energy({ result }: { result: FlowResult | null }) {
  const tariff = usePrefs((p) => p.flow.tariff)
  const { datasets, datasetId } = useHomeos()
  const devices = useFlow((s) => s.devices)
  const stored = datasets.find((d) => d.id === datasetId)
  const zone = typeof stored?.dataset.timezone === 'string' && isTimezone(stored.dataset.timezone) ? stored.dataset.timezone : localZone()
  const report = useMemo(() => {
    try {
      return stored ? energyReport(stored.dataset, { timezone: zone }) : null
    } catch {
      return null
    }
  }, [stored, zone])
  const ran = devices.flatMap((d) => {
    if (!stored) return []
    const id = d.haEntity ?? Object.entries(stored.dataset.mappings).find(([, m]) => m.nodeId === d.id)?.[0]
    if (!id) return []
    try {
      const r = runtimeOf(seriesOf(stored.dataset, id), id)
      return r.knownMs ? [[d.name, `${number(r.onMs / 36e5)} h`, `${number(r.knownMs / 36e5)} h`, r.starts]] : []
    } catch {
      return []
    }
  })
  const setTariff = (change: { currency?: string; ratePerKwh?: number }) => {
    const { tariff: was, ...rest } = usePrefs.getState().flow
    const next = { currency: was?.currency ?? '', ratePerKwh: was?.ratePerKwh, ...change }
    setPrefs({ flow: next.ratePerKwh === undefined ? rest : { ...rest, tariff: { currency: next.currency, ratePerKwh: next.ratePerKwh } } })
  }
  let cost: ReturnType<typeof costOf> | null = null
  if (tariff && report?.sources.length) {
    try {
      cost = costOf({ pieces: report.sources.flatMap((s) => s.pieces), unallocated: report.sources.flatMap((s) => s.unallocated), estimated: report.estimated }, tariff, zone)
    } catch {
      cost = null
    }
  }
  const money = (v: number) => `${number(v, 2)} ${tariff?.currency ?? ''}`
  return (
    <section>
      <h4>{t('Energy, runtime and cost')}</h4>
      {result && (
        <p>
          {t('Rated draw of what was on in this run: {value}', { value: `${number(result.watts, 0)} W` })} <Badge basis="derived" />
          {tariff && ` · ${t('{cost} per hour at full draw', { cost: money((result.watts / 1000) * tariff.ratePerKwh) })}`}
          {result.unknownDraw > 0 && ` · ${t('Left out, with no known draw: {n}', { n: result.unknownDraw })}`}
        </p>
      )}
      <p>
        {t('Energy in the imported history')}: {report?.totalWh == null ? t('unavailable') : `${number(report.totalWh / 1000, 2)} kWh`}
        {report?.totalWh != null && <Badge basis={report.estimated ? 'derived' : 'measured'} />}
        {cost?.total != null && ` · ${money(cost.total)}`}
      </p>
      {ran.length > 0 ? <Table label={t('Equipment runtime')} head={[t('Equipment'), t('On'), t('Hours covered'), t('Starts')]} numeric={[1, 2, 3]} rows={ran} /> : <p className="hint">{t('Equipment runtime: unavailable without the history of an entity tied to it.')}</p>}
      <NumberInput label={t('Price per kWh')} value={tariff?.ratePerKwh} onChange={(ratePerKwh) => setTariff({ ratePerKwh })} />
      {tariff && <TextInput label={t('Currency')} value={tariff.currency} onChange={(currency) => setTariff({ currency })} placeholder="USD" />}
    </section>
  )
}

export function AnalyticsPanel(props: { result: FlowResult | null; kept: FlowResult | null; current: FlowResult | null; live: FlowLive | null; outdoorC: number | undefined }) {
  const { result, kept, current } = props
  return (
    <div className="flow-analytics-body">
      {result ? <Metrics result={result} /> : <p className="hint">{t('Run the simulation to see figures of the air.')}</p>}
      {kept && current && <Compare kept={kept} result={current} />}
      {result && <Measured result={result} live={props.live} />}
      <HeatLoss outdoorC={props.outdoorC} />
      <Energy result={result} />
    </div>
  )
}
