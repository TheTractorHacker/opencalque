import { useEffect, useMemo, useState } from 'react'
import { childrenOf, levelsOn, pagesOf, type Document } from '@opencalque/core'
import { toSegments } from '@opencalque/homeos/analytics'
import { entityIds, seriesOf, isTimezone, type Sample } from '@opencalque/homeos/telemetry'
import { align, metricsOf } from '@opencalque/homeos/calibration'
import { EnergyInputError, energyPlusSamples, ENERGYPLUS_VERSION, generateEpjson, parseEnergyPlusCsv, summarizeZones, type DesignDay, type EnergyModel } from '@opencalque/homeos/energyplus'
import { buildOpenFoamCase, CFD_SOLVER, CFD_SURFACES, CfdInputError, rectangularRoomFromDocument, type CfdHeat, type CfdRoomInput, type CfdSurface, type CfdWall } from '@opencalque/homeos/cfd'
import { registry } from '../extensions'
import { msg, t } from '../i18n'
import { useStore } from '../store'
import { formatArea, formatLength } from '../units'
import { zip } from '../zip'
import { toast } from '../windows'
import { number, TimeChart, type Line } from './Chart'
import { fileStem, openText, saveFile } from './files'
import { localZone, zones } from './HistoryTab'
import { RunEnergyPlus } from './RunEnergyPlus'
import { Choice, LengthInput, NumberInput, Section, Table } from './parts'
import { loadDatasets, useHomeos } from './state'

const temperature = (v: number | null) => (v === null ? '—' : `${number(v)} °C`)
const kwh = (v: number | null) => (v === null ? '—' : `${number(v)} kWh`)

function EnergyPlus() {
  const doc = useStore((s) => s.doc)
  const made = useHomeos((s) => s.model)
  const results = useHomeos((s) => s.results)
  const [page, setPage] = useState('')
  const [begin, setBegin] = useState<[number, number]>([1, 1])
  const [end, setEnd] = useState<[number, number]>([1, 31])
  const [latitude, setLatitude] = useState<number>()
  const [longitude, setLongitude] = useState<number>()
  const [problems, setProblems] = useState<string[]>([])
  const [weather, setWeather] = useState<'epw' | 'designDay'>('epw')
  const [design, setDesign] = useState<Partial<DesignDay>>({ type: 'WinterDesignDay', month: 1, day: 21, pressurePa: 101325, windSpeed: 0, windDirection: 0, clearness: 0 })
  const field = (key: 'month' | 'day' | 'maxDryBulbC' | 'dailyRangeK' | 'wetBulbC' | 'pressurePa' | 'windSpeed' | 'windDirection' | 'clearness', label: string) => (
    <NumberInput label={label} value={design[key]} onChange={(v) => setDesign((d) => ({ ...d, [key]: v }))} placeholder={t('required')} />
  )
  const pages = pagesOf(doc).filter((p) => [p, ...levelsOn(doc, p.id)].some((c) => childrenOf(doc, c.id).some((n) => n.type === 'room')))
  const pageId = pages.find((p) => p.id === page)?.id ?? pages[0]?.id
  const site = doc.settings?.site

  const make = () => {
    setProblems([])
    try {
      const model = generateEpjson(doc, { pageId, weather: weather === 'epw' ? { kind: 'epw', begin, end } : { kind: 'designDay', days: [{ name: design.type === 'SummerDesignDay' ? 'Summer design day' : 'Winter design day', ...design } as DesignDay] }, registry, ...(!site && latitude !== undefined && longitude !== undefined ? { site: { latitude, longitude } } : {}) })
      useHomeos.setState({ model: { model, doc }, results: null })
    } catch (error) {
      useHomeos.setState({ model: null, results: null })
      setProblems(error instanceof EnergyInputError ? error.problems : [(error as Error).message])
    }
  }
  const model: EnergyModel | undefined = made?.model
  const assumptions = () => [`EnergyPlus ${ENERGYPLUS_VERSION}. Assumed, not measured:`, ...model!.assumptions, ...(model!.warnings.length ? ['', 'Warnings:', ...model!.warnings] : [])].join('\n') + '\n'
  const importResults = async () => {
    const file = await openText(['csv'])
    if (!file) return
    try {
      useHomeos.setState({ results: { name: file.name, results: parseEnergyPlusCsv(file.content) } })
    } catch (error) {
      toast((error as Error).message)
    }
  }
  const summaries = results && model ? summarizeZones(results.results, model.zones) : []
  const day = (label: string, value: [number, number], set: (v: [number, number]) => void) => (
    <>
      <NumberInput label={t('{label}: month', { label })} value={value[0]} onChange={(v) => set([v ?? 1, value[1]])} />
      <NumberInput label={t('{label}: day', { label })} value={value[1]} onChange={(v) => set([value[0], v ?? 1])} />
    </>
  )

  return (
    <>
      <Section title={t('Building energy model (EnergyPlus)')} hint={t('Makes an EnergyPlus {version} input file from the rooms. It is run with a weather file (EPW) for your area, or for a design day you describe.', { version: ENERGYPLUS_VERSION })}>
        {pages.length > 1 && <Choice label={t('Page')} value={pageId ?? ''} onChange={setPage} options={pages.map((p) => ({ value: p.id, label: p.name ?? p.id }))} />}
        <Choice
          label={t('Weather')}
          value={weather}
          onChange={(v) => setWeather(v as typeof weather)}
          options={[
            { value: 'epw', label: t('A weather file') },
            { value: 'designDay', label: t('A design day you type') },
          ]}
        />
        {weather === 'epw' ? (
          <>
            {day(t('First day'), begin, setBegin)}
            {day(t('Last day'), end, setEnd)}
          </>
        ) : (
          <>
            <Choice
              label={t('Design day')}
              value={design.type!}
              onChange={(type) => setDesign((d) => ({ ...d, type: type as DesignDay['type'], month: type === 'SummerDesignDay' ? 7 : 1, clearness: type === 'SummerDesignDay' ? 1 : 0 }))}
              options={[
                { value: 'WinterDesignDay', label: t('Winter') },
                { value: 'SummerDesignDay', label: t('Summer') },
              ]}
            />
            {field('month', t('{label}: month', { label: t('Design day') }))}
            {field('day', t('{label}: day', { label: t('Design day') }))}
            {field('maxDryBulbC', t('Highest air temperature °C'))}
            {field('dailyRangeK', t('Daily temperature swing, K'))}
            {field('wetBulbC', t('Wet-bulb temperature °C'))}
            {field('pressurePa', t('Air pressure, Pa'))}
            {field('windSpeed', t('Wind speed, m/s'))}
            {field('windDirection', t('Wind direction, degrees'))}
            {field('clearness', t('Sky clearness, 0 to 1.2'))}
          </>
        )}
        {!site && (
          <>
            <NumberInput label={t('Latitude')} value={latitude} onChange={setLatitude} placeholder={t('optional')} />
            <NumberInput label={t('Longitude')} value={longitude} onChange={setLongitude} placeholder={t('optional')} />
          </>
        )}
        <div className="homeos-actions">
          <button className="pill active" onClick={make}>
            {t('Make the model')}
          </button>
          {model && (
            <>
              <button className="pill" onClick={() => saveFile(JSON.stringify(model.epjson, null, 2) + '\n', `${fileStem(doc.name)}.epJSON`)}>
                {t('Save the epJSON…')}
              </button>
              <button className="pill" onClick={() => saveFile(assumptions(), `${fileStem(doc.name)}-assumptions.txt`)}>
                {t('Save the assumptions…')}
              </button>
            </>
          )}
        </div>
        {problems.length > 0 && (
          <div className="homeos-error">
            <p>{t('The drawing cannot be modelled yet:')}</p>
            <ul lang="en">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}
        {made && made.doc !== doc && <p className="homeos-error">{t('The drawing changed since this model was made. Make it again.')}</p>}
        {model && (
          <>
            <Table label={t('Zones')} head={[t('Zone'), t('Room'), t('Floor area'), t('Height')]} numeric={[2, 3]} rows={model.zones.map((z) => [z.zone, z.roomName, formatArea(z.floorAreaM2 * 1e6), formatLength(z.heightM * 1000)])} />
            <details>
              <summary>{t('Assumptions and what is left out')}</summary>
              <p className="hint">{t('These technical notes are written in English.')}</p>
              <ul className="homeos-list" lang="en">
                {[...model.assumptions, ...model.warnings].map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </details>
          </>
        )}
      </Section>
      <RunEnergyPlus model={model} stale={!!made && made.doc !== doc} name={doc.name} />
      <Section title={t('EnergyPlus results')} hint={t('A run made here shows its results below. For a run of your own, use the option -r and open its eplusout.csv here.')}>
        <div className="homeos-actions">
          <button className="pill" disabled={!model} title={model ? undefined : t('Make the model first, so that zones are matched to rooms.')} onClick={() => void importResults()}>
            {t('Import results CSV…')}
          </button>
        </div>
        {!model && <p className="hint">{t('Make the model first, so that zones are matched to rooms.')}</p>}
        {results && (
          <>
            <p>{results.name}</p>
            <Table
              label={t('Zone results')}
              head={[t('Room'), t('Lowest'), t('Highest'), t('Heating delivered'), t('Cooling delivered'), t('Rows')]}
              numeric={[1, 2, 3, 4, 5]}
              rows={summaries.map((s) => [s.roomName, temperature(s.minTemperatureC), temperature(s.maxTemperatureC), kwh(s.heatingKwh), kwh(s.coolingKwh), s.hours])}
            />
            <p className="hint">{t('These are the model’s figures, not readings. A dash means the file does not hold the value. The heat delivered is not the energy bought.')}</p>
          </>
        )}
      </Section>
      {results && model && <Comparison model={model} />}
    </>
  )
}

function Comparison({ model }: { model: EnergyModel }) {
  const results = useHomeos((s) => s.results)!
  const datasets = useHomeos((s) => s.datasets)
  const [zone, setZone] = useState('')
  const [datasetId, setDataset] = useState('')
  const [entity, setEntity] = useState('')
  const [year, setYear] = useState<number>(new Date().getFullYear())
  const [timezone, setTimezone] = useState(localZone)
  const [tolerance, setTolerance] = useState<number>(30)
  useEffect(() => void loadDatasets(), [])
  const chosenZone = model.zones.find((z) => z.zone === zone) ?? model.zones[0]
  const stored = datasets.find((d) => d.id === datasetId) ?? datasets[0]
  const temperatures = useMemo(() => (stored ? entityIds(stored.dataset).filter((id) => seriesOf(stored.dataset, id).some((s) => !s.gap && s.quantity === 'temperature')) : []), [stored])
  const chosen = temperatures.includes(entity) ? entity : (temperatures.find((id) => stored?.dataset.mappings[id]?.nodeId === chosenZone?.roomId) ?? temperatures[0])

  const compared = useMemo(() => {
    if (!stored || !chosen || !chosenZone || !isTimezone(timezone)) return null
    try {
      const predicted = energyPlusSamples(results.results, [chosenZone], { year, timezone, roomOf: () => 'room' })
      // One reading an instant: statistics rows of the same time (min, max) are left out.
      const at = new Map<number, Sample>()
      for (const s of seriesOf(stored.dataset, chosen)) if (s.quantity === 'temperature' || s.gap) if (!['min', 'max', 'minimum', 'maximum'].includes(s.aggregation ?? '')) at.set(s.t, s)
      const measured = [...at.values()].map((s) => ({ time: s.t, room: 'room', value: s.value }))
      const alignment = align(measured, predicted, { toleranceMs: tolerance * 60000 })
      const spans = (pairs: { time: number; value: number | null }[]) =>
        toSegments(
          pairs.map((p) => ({ entityId: 'x', t: p.time, value: p.value, unit: '°C', quantity: 'temperature' as const, originalValue: '', originalTimestamp: '', dataKind: 'unknown' as const, source: '', ...(p.value === null ? { gap: 'unknown' as const } : {}) })),
        )
      const lines: Line[] = [
        { name: t('Measured'), spans: spans(alignment.pairs.map((p) => ({ time: p.time, value: p.measured }))) },
        { name: t('Predicted'), spans: spans(alignment.pairs.map((p) => ({ time: p.time, value: p.predicted }))) },
      ]
      return { alignment, metrics: metricsOf(alignment.pairs), lines }
    } catch (error) {
      return { error: (error as Error).message }
    }
  }, [results, stored, chosen, chosenZone, year, timezone, tolerance])

  return (
    <Section title={t('Measured against predicted')} hint={t('Compares the air temperature of a zone with readings from the History tab.')}>
      {!stored || !chosen ? (
        <p className="hint">{t('Import a temperature history in the History tab first.')}</p>
      ) : (
        <>
          <Choice label={t('Zone')} value={chosenZone.zone} onChange={setZone} options={model.zones.map((z) => ({ value: z.zone, label: z.roomName }))} />
          <Choice label={t('Dataset')} value={stored.id} onChange={setDataset} options={datasets.map((d) => ({ value: d.id, label: d.name }))} />
          <Choice label={t('Measured by')} value={chosen} onChange={setEntity} options={temperatures.map((id) => ({ value: id, label: id }))} />
          <NumberInput label={t('Year of the results')} value={year} onChange={(v) => v !== undefined && setYear(v)} />
          <Choice label={t('Time zone')} value={timezone} onChange={setTimezone} options={zones()} search={t('Search…')} />
          <NumberInput label={t('Match within (minutes)')} value={tolerance} onChange={(v) => v !== undefined && v >= 0 && setTolerance(v)} />
          {compared && 'error' in compared && <p className="homeos-error">{compared.error}</p>}
          {compared && 'metrics' in compared && compared.metrics && (
            <>
              <Table
                label={t('Errors')}
                head={[t('Bias (predicted − measured)'), 'MAE', 'RMSE', t('Readings matched'), t('Share matched')]}
                numeric={[0, 1, 2, 3, 4]}
                rows={[[`${number(compared.metrics.meanBias, 2)} °C`, `${number(compared.metrics.mae, 2)} °C`, `${number(compared.metrics.rmse, 2)} °C`, compared.metrics.n, compared.alignment.coverage === null ? '—' : `${number(compared.alignment.coverage * 100)} %`]]}
              />
              <TimeChart label={t('Measured against predicted')} lines={compared.lines} unit="°C" timezone={timezone} />
            </>
          )}
          {compared && 'metrics' in compared && !compared.metrics && <p className="homeos-error">{t('No reading falls at the same time as a result. Check the year and the time zone.')}</p>}
        </>
      )}
    </Section>
  )
}

const WALLS: [CfdWall, string][] = [
  ['left', msg('Left wall')],
  ['right', msg('Right wall')],
  ['top', msg('Top wall')],
  ['bottom', msg('Bottom wall')],
]
const SURFACES: Record<CfdSurface, string> = { left: msg('Left wall'), right: msg('Right wall'), top: msg('Top wall'), bottom: msg('Bottom wall'), floor: msg('Floor'), ceiling: msg('Ceiling') }

type Opening = { wall: CfdWall; offsetMm?: number; widthMm?: number; bottomMm?: number; heightMm?: number }

/** The rooms of the drawing that are a plain rectangle, and why the others are not. */
function rooms(doc: Document) {
  return pagesOf(doc)
    .flatMap((page) => [page, ...levelsOn(doc, page.id)])
    .flatMap((plan) =>
      childrenOf(doc, plan.id).flatMap((room) => {
        if (room.type !== 'room') return []
        const shape = rectangularRoomFromDocument(doc, plan.id, room)
        return [{ id: room.id, name: room.name ?? room.id, shape, ceiling: typeof room.ceiling === 'number' ? room.ceiling : plan.type === 'level' ? plan.height : undefined }]
      }),
    )
}

const readme = (input: CfdRoomInput, topoSet: boolean) =>
  `OpenFOAM case of one rectangular room: ${input.name}

This is an estimate that has not been validated against measurements. Not a design calculation.
It was written for ${CFD_SOLVER} (tested with Ubuntu's OpenFOAM 1912 package).

In an OpenFOAM shell, in this folder:

  blockMesh${topoSet ? '\n  topoSet' : ''}
  checkMesh
  ${CFD_SOLVER}

Check that the run converged and that mass balances before reading any result. See assumptions.txt.
`

function OpenFoam() {
  const doc = useStore((s) => s.doc)
  const list = useMemo(() => rooms(doc), [doc])
  const [roomId, setRoom] = useState('')
  const room = list.find((r) => r.id === roomId) ?? list.find((r) => r.shape.ok) ?? list[0]
  const [height, setHeight] = useState<number>()
  const [inlet, setInlet] = useState<Opening>({ wall: 'left' })
  const [outlet, setOutlet] = useState<Opening>({ wall: 'right' })
  const [airflow, setAirflow] = useState<number>()
  const [unit, setUnit] = useState<'cfm' | 'L/s' | 'm3/h'>('cfm')
  const [supply, setSupply] = useState<number>()
  const [heat, setHeat] = useState<Partial<Record<CfdSurface, { kind: CfdHeat['kind']; value?: number }>>>({})
  const [errors, setErrors] = useState<string[]>([])
  if (!room) return <Section title={t('Airflow in one room (OpenFOAM)')} hint={t('Draw walls and name a room inside them first.')} children={null} />
  const heightMm = height ?? room.ceiling

  const opening = (label: string, o: Opening, set: (o: Opening) => void) => (
    <>
      <h4>{label}</h4>
      <Choice label={t('{label}: wall', { label })} value={o.wall} onChange={(wall) => set({ ...o, wall: wall as CfdWall })} options={WALLS.map(([value, name]) => ({ value, label: t(name) }))} />
      <LengthInput label={t('{label}: from the wall’s end', { label })} value={o.offsetMm} onChange={(offsetMm) => set({ ...o, offsetMm })} />
      <LengthInput label={t('{label}: width', { label })} value={o.widthMm} onChange={(widthMm) => set({ ...o, widthMm })} />
      <LengthInput label={t('{label}: above the floor', { label })} value={o.bottomMm} onChange={(bottomMm) => set({ ...o, bottomMm })} />
      <LengthInput label={t('{label}: height', { label })} value={o.heightMm} onChange={(heightMm) => set({ ...o, heightMm })} />
    </>
  )

  const make = () => {
    if (!room.shape.ok) return
    const input = {
      name: room.name,
      widthMm: room.shape.widthMm,
      depthMm: room.shape.depthMm,
      heightMm,
      inlet: { ...inlet, airflow: airflow === undefined ? undefined : { value: airflow, unit }, temperatureC: supply },
      outlet,
      heat: Object.fromEntries(CFD_SURFACES.flatMap((s) => (heat[s] ? [[s, heat[s]!.kind === 'adiabatic' ? { kind: 'adiabatic' } : heat[s]!.kind === 'temperature' ? { kind: 'temperature', celsius: heat[s]!.value } : { kind: 'heat', watts: heat[s]!.value }]] : []))),
    } as unknown as CfdRoomInput
    try {
      const made = buildOpenFoamCase(input)
      const encoder = new TextEncoder()
      const text = (name: string, content: string) => ({ name, bytes: encoder.encode(content) })
      setErrors([])
      useHomeos.setState({ cfdInput: input })
      void saveFile(
        zip([...Object.entries(made.files).map(([name, content]) => text(name, content)), text('README.txt', readme(input, !!made.files['system/topoSetDict'])), text('assumptions.txt', made.assumptions.join('\n') + '\n'), text('input.json', JSON.stringify(input, null, 2) + '\n')]),
        `${fileStem(room.name)}-openfoam.zip`,
      )
    } catch (error) {
      setErrors(error instanceof CfdInputError ? error.errors : [(error as Error).message])
    }
  }

  return (
    <Section title={t('Airflow in one room (OpenFOAM)')} hint={t('Writes a case for one empty rectangular room, with one supply and one return. You run it in OpenFOAM. The result is an estimate that has not been validated.')}>
      <Choice label={t('Room')} value={room.id} onChange={setRoom} options={list.map((r) => ({ value: r.id, label: r.name, disabled: !r.shape.ok }))} />
      {room.shape.ok ? <p className="hint">{t('Inside {width} × {depth}, from the drawing.', { width: formatLength(room.shape.widthMm), depth: formatLength(room.shape.depthMm) })}</p> : <p className="homeos-error">{room.shape.error}</p>}
      <LengthInput label={t('Room height')} value={heightMm} onChange={setHeight} placeholder={t('required')} />
      {opening(t('Supply'), inlet, setInlet)}
      <NumberInput label={t('Supply airflow')} value={airflow} onChange={setAirflow} placeholder={t('required')} />
      <Choice label={t('Airflow unit')} value={unit} onChange={(v) => setUnit(v as typeof unit)} options={['cfm', 'L/s', 'm3/h'].map((u) => ({ value: u, label: u }))} />
      <NumberInput label={t('Supply air °C')} value={supply} onChange={setSupply} placeholder={t('required')} />
      {opening(t('Return'), outlet, setOutlet)}
      <h4>{t('Heat through each surface')}</h4>
      <div className="homeos-actions">
        <button className="pill" onClick={() => setHeat((h) => Object.fromEntries(CFD_SURFACES.map((s) => [s, h[s] ?? { kind: 'adiabatic' as const }])))}>
          {t('Set the rest to no heat flow')}
        </button>
      </div>
      {CFD_SURFACES.map((s) => (
        <div key={s} className="homeos-pair">
          <Choice
            label={t(SURFACES[s])}
            value={heat[s]?.kind ?? ''}
            placeholder={t('Choose…')}
            onChange={(kind) => setHeat((h) => ({ ...h, [s]: { kind: kind as CfdHeat['kind'] } }))}
            options={[
              { value: 'adiabatic', label: t('No heat flow') },
              { value: 'temperature', label: t('Fixed temperature (°C)') },
              { value: 'heat', label: t('Heat put in (W)') },
            ]}
          />
          {heat[s] && heat[s]!.kind !== 'adiabatic' && <NumberInput bare label={`${t(SURFACES[s])}: ${heat[s]!.kind === 'heat' ? 'W' : '°C'}`} value={heat[s]!.value} onChange={(value) => setHeat((h) => ({ ...h, [s]: { ...h[s]!, value } }))} />}
        </div>
      ))}
      {errors.length > 0 && (
        <ul className="homeos-error" lang="en">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      <div className="homeos-actions">
        <button className="pill active" disabled={!room.shape.ok} onClick={make}>
          {t('Save the case as a zip…')}
        </button>
      </div>
    </Section>
  )
}

export function SimulationTab() {
  return (
    <>
      <EnergyPlus />
      <OpenFoam />
    </>
  )
}
