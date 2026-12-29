import { useEffect, useMemo, useState } from 'react'
import { costOf, degreeHours, energyReport, summarize, toSegments, type Tariff } from '@opencalque/homeos/analytics'
import { createDataset, exportCsv, exportJson, entityIds, isTimezone, mergeSamples, planNodeRefs, previewImport, seriesOf, setMapping, suggestMappings, type DataKind, type Dataset, type ImportOptions, type ImportPreview } from '@opencalque/homeos/telemetry'
import type { Document } from '@opencalque/core'
import { msg, t, tn } from '../i18n'
import { Select } from '../Select'
import { useStore } from '../store'
import { labelOf } from '../ui'
import { ask } from '../windows'
import { DayBars, number, TimeChart, when } from './Chart'
import { fileStem, openText, saveFile } from './files'
import { HomeAssistant } from './HomeAssistant'
import { Choice, NumberInput, Section, Table, TextInput } from './parts'
import { dropDataset, keepDataset, loadDatasets, useHomeos, type StoredDataset } from './state'

export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
export const zones = (): { value: string; label: string }[] => [...new Set<string>(['UTC', localZone(), ...((Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.('timeZone') ?? [])])].map((value) => ({ value, label: value }))

const KINDS: [DataKind, string][] = [
  ['unknown', msg('Not known')],
  ['measured', msg('Measured')],
  ['estimated', msg('Estimated')],
  ['manual', msg('Typed by hand')],
]
const UNITS = ['°C', '°F', 'W', 'kW', 'Wh', 'kWh', '%']
const FORMATS: Record<ImportPreview['format'], string> = {
  'ha-history-csv': msg('Home Assistant history (CSV)'),
  csv: msg('CSV file'),
  json: msg('JSON file'),
  'homeos-json': msg('HomeOS dataset (JSON)'),
  unrecognised: msg('Not recognised'),
}
const REASONS: Record<string, string> = {
  'wrong number of columns': msg('wrong number of columns'),
  'record is not an object': msg('not a record'),
}

/** What a mapping of an entity to an object or a room is chosen from. */
function places(doc: Document) {
  const refs = planNodeRefs(doc)
  return [{ value: '', label: t('Not placed on the plan') }, ...refs.map((r) => ({ value: r.id, label: `${labelOf(doc, doc.nodes[r.id])}${doc.nodes[r.id].type === 'room' ? ` (${t('Room')})` : ''}` }))]
}

const mappingOf = (doc: Document, nodeId: string) => (nodeId ? { nodeId, ...(doc.nodes[nodeId]?.type === 'room' ? { room: doc.nodes[nodeId].name ?? nodeId } : {}) } : null)

function ImportForm(props: { file: { name: string; content: string }; onDone: () => void }) {
  const doc = useStore((s) => s.doc)
  const datasets = useHomeos((s) => s.datasets)
  const [timezone, setTimezone] = useState(localZone)
  const [dataKind, setDataKind] = useState<DataKind>('unknown')
  const [units, setUnits] = useState<Record<string, string>>({})
  const [chosen, setChosen] = useState<Record<string, string>>({})
  const [into, setInto] = useState('')
  const options: ImportOptions = { timezone, dataKind, units, source: props.file.name }
  const read = useMemo((): { preview?: ImportPreview; error?: string } => {
    try {
      return { preview: previewImport(props.file.content, options) }
    } catch (error) {
      return { error: (error as Error).message }
    }
  }, [props.file, timezone, dataKind, units])
  const preview = read.preview
  const suggested = useMemo(() => {
    const out: Record<string, { nodeId: string; exact: boolean }> = {}
    for (const s of suggestMappings(preview?.entities.map((e) => e.entityId) ?? [], planNodeRefs(doc))) out[s.entityId] ??= { nodeId: s.nodeId, exact: s.confidence === 'exact' }
    return out
  }, [preview, doc])
  if (!preview) return <p className="homeos-error">{read.error}</p>
  const node = (entityId: string) => chosen[entityId] ?? preview.mappings[entityId]?.nodeId ?? suggested[entityId]?.nodeId ?? ''

  const run = async () => {
    const target = datasets.find((d) => d.id === into)
    let dataset: Dataset = mergeSamples(target?.dataset ?? createDataset(), preview.samples).dataset
    for (const { entityId } of preview.entities) {
      const mapping = preview.mappings[entityId] && chosen[entityId] === undefined ? preview.mappings[entityId] : mappingOf(doc, node(entityId))
      dataset = setMapping(dataset, entityId, mapping)
    }
    await keepDataset({ id: target?.id ?? crypto.randomUUID(), name: target?.name ?? props.file.name.replace(/\.(csv|json)$/i, ''), dataset: { ...dataset, timezone } })
    props.onDone()
  }

  return (
    <Section title={t('Check before importing: {name}', { name: props.file.name })} hint={t('Nothing is kept until you press Import.')}>
      <Choice label={t('Time zone of the file')} value={timezone} onChange={setTimezone} options={zones()} search={t('Search…')} />
      <Choice label={t('These values are')} value={dataKind} onChange={(v) => setDataKind(v as DataKind)} options={KINDS.map(([value, label]) => ({ value, label: t(label) }))} />
      <p>
        {t(FORMATS[preview.format])} · {t('{valid} of {total} rows can be read', { valid: preview.validRows, total: preview.totalRows })} · {t('{n} without a value', { n: preview.gapRows })} · {t('{n} duplicates', { n: preview.duplicates })} · {t('{n} conflicts', { n: preview.conflicts })}
      </p>
      {preview.coverage && <p>{t('From {from} to {to}', { from: when(preview.coverage.from, timezone), to: when(preview.coverage.to, timezone) })}</p>}
      {Object.entries(preview.reasons).map(([reason, n]) => (
        <p key={reason} className="homeos-error">
          {t('{n} rows left out: {reason}', { n, reason: REASONS[reason] ? t(REASONS[reason]) : reason })}
        </p>
      ))}
      {preview.warnings.map((w) => (
        <p key={w} className="homeos-error">
          {w}
        </p>
      ))}
      <Table
        label={t('Entities found')}
        head={[t('Entity'), t('Readings'), t('Gaps'), t('Unit'), t('Place on the plan')]}
        numeric={[1, 2]}
        rows={preview.entities.map((e) => [
          e.entityId,
          e.rows,
          e.gapRows,
          units[e.entityId] !== undefined || (!e.originalUnits.length && e.quantities.includes('other')) ? (
            <Select
              aria-label={t('Unit of {name}', { name: e.entityId })}
              className="homeos-select"
              value={units[e.entityId] ?? ''}
              onChange={(v) => setUnits(({ [e.entityId]: _, ...rest }) => (v ? { ...rest, [e.entityId]: v } : rest))}
              options={[{ value: '', label: e.suggestedUnit ? t('No unit (perhaps {unit})', { unit: e.suggestedUnit }) : t('No unit') }, ...UNITS.map((u) => ({ value: u, label: u }))]}
            />
          ) : (
            e.originalUnits.join(', ') || '—'
          ),
          <span className="homeos-mapping">
            <Select aria-label={t('Place of {name}', { name: e.entityId })} className="homeos-select" value={node(e.entityId)} onChange={(v) => setChosen((c) => ({ ...c, [e.entityId]: v }))} options={places(doc)} />
            {chosen[e.entityId] === undefined && suggested[e.entityId] && !preview.mappings[e.entityId] && <span className="faint">{suggested[e.entityId].exact ? t('names this entity') : t('guessed from the name')}</span>}
          </span>,
        ])}
      />
      <Choice label={t('Add to')} value={into} onChange={setInto} options={[{ value: '', label: t('A new dataset') }, ...datasets.map((d) => ({ value: d.id, label: d.name }))]} />
      <div className="homeos-actions">
        <button className="pill" onClick={props.onDone}>
          {t('Cancel')}
        </button>
        <button className="pill active" disabled={preview.samples.length === 0} onClick={() => void run()}>
          {t('Import')}
        </button>
      </div>
    </Section>
  )
}

/** Why a calculation could not be done, in place of its result. */
function attempt<T>(work: () => T): { value?: T; error?: string } {
  try {
    return { value: work() }
  } catch (error) {
    return { error: (error as Error).message }
  }
}

function DatasetView({ stored }: { stored: StoredDataset }) {
  const doc = useStore((s) => s.doc)
  const { dataset } = stored
  const timezone = typeof dataset.timezone === 'string' && isTimezone(dataset.timezone) ? dataset.timezone : localZone()
  const ids = useMemo(() => entityIds(dataset), [dataset])
  const [picked, setPicked] = useState('')
  const entity = ids.includes(picked) ? picked : ids[0]
  const [currency, setCurrency] = useState('')
  const [rate, setRate] = useState<number>()
  const [standing, setStanding] = useState<number>()
  const [night, setNight] = useState<number>()
  const [nightFrom, setNightFrom] = useState('22:00')
  const [nightTo, setNightTo] = useState('06:00')
  const [heatingBase, setHeatingBase] = useState<number | undefined>(18)
  const [coolingBase, setCoolingBase] = useState<number | undefined>(22)

  const series = useMemo(() => (entity ? seriesOf(dataset, entity) : []), [dataset, entity])
  const stats = useMemo(() => attempt(() => ({ summary: summarize(series), lines: [{ name: entity, spans: toSegments(series) }] })), [series])
  const energy = useMemo(() => attempt(() => energyReport(dataset, { timezone })), [dataset, timezone])
  const report = energy.value
  const temperatures = ids.filter((id) => seriesOf(dataset, id).some((s) => !s.gap && s.quantity === 'temperature'))
  const temperature = temperatures.includes(entity) ? entity : temperatures[0]
  const degrees = temperature && heatingBase !== undefined && coolingBase !== undefined ? attempt(() => degreeHours(seriesOf(dataset, temperature), { heatingBaseC: heatingBase, coolingBaseC: coolingBase })) : null

  let cost: ReturnType<typeof attempt<ReturnType<typeof costOf>>> | null = null
  if (report && report.sources.length && rate !== undefined) {
    const tariff: Tariff = { currency: currency || '', ratePerKwh: rate, ...(standing !== undefined ? { dailyStandingCharge: standing } : {}), ...(night !== undefined ? { periods: [{ from: nightFrom, to: nightTo, ratePerKwh: night }] } : {}) }
    cost = attempt(() => costOf({ pieces: report.sources.flatMap((s) => s.pieces), unallocated: report.sources.flatMap((s) => s.unallocated), estimated: report.estimated }, tariff, timezone))
  }

  // Every day from the first with data to the last, those without left empty.
  const days: { day: string; value: number | null; partial: boolean }[] = []
  if (report?.days.length) {
    const by = new Map(report.days.map((d) => [d.day, d]))
    for (let at = Date.parse(report.days[0].day); at <= Date.parse(report.days[report.days.length - 1].day) && days.length < 1500; at += 864e5) {
      const day = new Date(at).toISOString().slice(0, 10)
      const d = by.get(day)
      days.push({ day, value: d ? d.wh / 1000 : null, partial: !!d && d.coveredMs < d.dayMs * 0.99 })
    }
  }
  const place = (id: string) => {
    const nodeId = dataset.mappings[id]?.nodeId
    return nodeId && doc.nodes[nodeId] ? labelOf(doc, doc.nodes[nodeId]) : '—'
  }
  const value = (v: number | null, unit: string) => (v === null ? '—' : `${number(v, 2)} ${unit}`)

  return (
    <>
      <Section title={t('Readings')}>
        <Choice label={t('Entity')} value={entity ?? ''} onChange={setPicked} options={ids.map((id) => ({ value: id, label: id }))} />
        <Choice label={t('Place on the plan')} value={dataset.mappings[entity]?.nodeId ?? ''} onChange={(v) => void keepDataset({ ...stored, dataset: setMapping(dataset, entity, mappingOf(doc, v)) })} options={places(doc)} />
        {stats.value ? (
          <>
            <TimeChart label={t('Readings of {name}', { name: entity })} lines={stats.value.lines} unit={stats.value.summary.unit} timezone={timezone} />
            <Table
              label={t('Summary')}
              head={[t('Lowest'), t('Average'), t('Highest'), t('Readings'), t('Time with no data')]}
              numeric={[0, 1, 2, 3, 4]}
              rows={[[value(stats.value.summary.min, stats.value.summary.unit), value(stats.value.summary.mean, stats.value.summary.unit), value(stats.value.summary.max, stats.value.summary.unit), stats.value.summary.count, stats.value.summary.missingPercent === null ? '—' : `${number(stats.value.summary.missingPercent)} %`]]}
            />
            <p className="hint">{t('A reading is held until the next one, for at most an hour (a day for on/off states). Times are shown in {zone}.', { zone: timezone })}</p>
          </>
        ) : (
          <p className="homeos-error">{stats.error}</p>
        )}
      </Section>
      <Section title={t('Energy')}>
        {!report || report.sources.length === 0 ? (
          <p className="hint">{energy.error ?? t('This dataset has no power or energy entity.')}</p>
        ) : (
          <>
            <p className="homeos-figure">
              {report.totalWh === null ? '—' : `${number(report.totalWh / 1000, 2)} kWh`}
              {report.estimated && <span className="homeos-badge">{t('Estimated')}</span>}
            </p>
            <Table label={t('Energy by source')} head={[t('Source'), t('Energy'), t('Place on the plan')]} numeric={[1]} rows={report.sources.map((s) => [s.used.join(', '), s.totalWh === null ? '—' : `${number(s.totalWh / 1000, 2)} kWh`, place(s.used[0])])} />
            {days.length > 0 && <DayBars label={t('Energy by day')} days={days} unit="kWh" />}
            {report.warnings.map((w) => (
              <p key={w} className="hint">
                {w}
              </p>
            ))}
          </>
        )}
      </Section>
      {report && report.sources.length > 0 && (
        <Section title={t('Cost')} hint={t('Type your own tariff. Taxes and price tiers are not counted.')}>
          <TextInput label={t('Currency')} value={currency} onChange={setCurrency} placeholder="USD" />
          <NumberInput label={t('Price per kWh')} value={rate} onChange={setRate} />
          <NumberInput label={t('Charge per day')} value={standing} onChange={setStanding} />
          <NumberInput label={t('Night price per kWh')} value={night} onChange={setNight} placeholder={t('none')} />
          {night !== undefined && (
            <>
              <TextInput label={t('Night from')} value={nightFrom} onChange={setNightFrom} />
              <TextInput label={t('Night to')} value={nightTo} onChange={setNightTo} />
            </>
          )}
          {cost?.error && <p className="homeos-error">{cost.error}</p>}
          {cost?.value && (
            <p className="homeos-figure">
              {cost.value.total === null ? '—' : `${number(cost.value.total, 2)} ${cost.value.currency}`}
              {cost.value.estimated && <span className="homeos-badge">{t('Estimated')}</span>}
            </p>
          )}
          {cost?.value && cost.value.unpricedWh > 0 && <p className="homeos-error">{t('{n} kWh is of no known hour and is not priced.', { n: number(cost.value.unpricedWh / 1000, 2) })}</p>}
        </Section>
      )}
      <Section title={t('Degree hours')} hint={t('How far and how long the temperature was under the heating base or over the cooling base, over the covered time only.')}>
        {!temperature ? (
          <p className="hint">{t('This dataset has no temperature entity.')}</p>
        ) : (
          <>
            <NumberInput label={t('Heating base °C')} value={heatingBase} onChange={setHeatingBase} />
            <NumberInput label={t('Cooling base °C')} value={coolingBase} onChange={setCoolingBase} />
            {degrees?.value && (
              <Table label={t('Degree hours')} head={[t('Entity'), t('Heating °C·h'), t('Cooling °C·h'), t('Hours covered')]} numeric={[1, 2, 3]} rows={[[temperature, degrees.value.heating === null ? '—' : number(degrees.value.heating), degrees.value.cooling === null ? '—' : number(degrees.value.cooling), number(degrees.value.coveredHours)]]} />
            )}
          </>
        )}
      </Section>
    </>
  )
}

export function HistoryTab() {
  const { datasets, datasetId, storageWorks, assistantFirst } = useHomeos()
  const [file, setFile] = useState<{ name: string; content: string } | null>(null)
  useEffect(() => void loadDatasets(), [])
  const stored = datasets.find((d) => d.id === datasetId)
  const open = async () => {
    const opened = await openText(['csv', 'json'])
    if (opened) setFile({ name: opened.name, content: opened.content })
  }
  return (
    <>
      {assistantFirst && <HomeAssistant />}
      <Section
        title={t('Datasets')}
        hint={t('History is kept in this app’s own storage, not in the drawing. Export a dataset to keep or move it.')}
        actions={
          <button className="pill active" onClick={() => void open()}>
            {t('Import a file…')}
          </button>
        }
      >
        {!storageWorks && <p className="homeos-error">{t('This browser keeps no storage here: datasets are lost when you close the app.')}</p>}
        {!stored ? (
          <p className="homeos-empty">{t('No history yet. Export it as CSV from Home Assistant’s History page, then import the file here.')}</p>
        ) : (
          <>
            <Choice label={t('Dataset')} value={stored.id} onChange={(id) => useHomeos.setState({ datasetId: id })} options={datasets.map((d) => ({ value: d.id, label: d.name }))} />
            <p>
              {tn(stored.dataset.samples.length, '{n} reading', '{n} readings')}
            </p>
            <div className="homeos-actions">
              <button className="pill" onClick={() => saveFile(exportCsv(stored.dataset), `${fileStem(stored.name)}.csv`)}>
                {t('Export CSV…')}
              </button>
              <button className="pill" onClick={() => saveFile(exportJson(stored.dataset), `${fileStem(stored.name)}.json`)}>
                {t('Export JSON…')}
              </button>
              <button className="pill danger" onClick={() => ask({ title: t('Delete this dataset?'), message: t('“{name}” is removed from this app’s storage. The drawing is not changed.', { name: stored.name }), action: t('Delete'), run: () => void dropDataset(stored.id) })}>
                {t('Delete')}
              </button>
            </div>
          </>
        )}
      </Section>
      {!assistantFirst && <HomeAssistant />}
      {file && <ImportForm key={file.name + file.content.length} file={file} onDone={() => setFile(null)} />}
      {stored && !file && <DatasetView key={stored.id} stored={stored} />}
    </>
  )
}
