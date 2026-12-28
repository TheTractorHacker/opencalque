import { useMemo, useState } from 'react'
import { compareEstimates, estimate, type EstimateResult, type Load } from '@opencalque/homeos/estimates'
import { createScenario, DEFAULTS, ENVELOPE_PRESETS, parseScenario, updateScenario, type InputItem, type Scenario } from '@opencalque/homeos/scenario'
import { pagesOf, levelsOn, childrenOf } from '@opencalque/core'
import { registry } from '../extensions'
import { t } from '../i18n'
import { useStore } from '../store'
import { formatArea } from '../units'
import { toast } from '../windows'
import { number } from './Chart'
import { fileStem, openText, saveFile } from './files'
import { Choice, NumberInput, Section, Table, TextInput } from './parts'
import { addScenario, newScenario, replaceScenario, useHomeos } from './state'
import { BASIS, ESTIMATE_WORDS, inputLabel, noteText, PRESETS, VERDICTS } from './words'

/** A patch from a dotted path: "outdoor.tempC" to `{ outdoor: { tempC } }`; no value removes it. */
function patchOf(path: string, value: unknown): Record<string, unknown> {
  const [first, ...rest] = path.split('.')
  return { [first]: rest.length ? patchOf(rest.join('.'), value) : (value ?? null) }
}

function useChange(scenario: Scenario) {
  return (path: string, value: unknown) => {
    try {
      replaceScenario(updateScenario(scenario, patchOf(path, value)))
    } catch (error) {
      toast((error as Error).message)
    }
  }
}

const shown = (item: Pick<InputItem, 'key' | 'value' | 'unit'>) => {
  if (item.value === null) return '—'
  if (typeof item.value === 'boolean') return item.value ? t('Yes') : t('No')
  if (item.key === 'envelope.preset') return t(PRESETS[String(item.value)] ?? String(item.value))
  if (item.value === 'open') return t('Open')
  if (item.value === 'closed') return t('Closed')
  return `${typeof item.value === 'number' ? number(item.value, 2) : item.value === 'top level only' ? t('top level only') : item.value}${item.unit === 'air changes per hour' || item.unit === 'people' ? '' : ` ${item.unit}`}`
}

const kBtuh = (value: number | null) => (value === null ? '—' : `${number(value, 0)} BTU/h`)

function loadCell(load: Load) {
  if (load.btuh === null) return '—'
  return `${load.complete ? '' : '≥ '}${kBtuh(load.btuh)} (${number(load.watts!, 0)} W)`
}

function Results({ result }: { result: EstimateResult }) {
  const verdict = (c: EstimateResult['totals']['heating']) => (
    <span className={`homeos-verdict ${c.verdict}`} title={noteText(c.note)}>
      {t(VERDICTS[c.verdict])}
    </span>
  )
  const missing = result.inputs.filter((i) => i.status === 'missing' && i.required)
  const row = (name: string, r: { floorAreaM2: number | null; volumeM3: number | null; heatingLoss: Load; coolingGain: Load; heating: EstimateResult['totals']['heating']; cooling: EstimateResult['totals']['cooling'] }, ach: string) => [
    name,
    r.floorAreaM2 === null ? '—' : formatArea(r.floorAreaM2 * 1e6),
    loadCell(r.heatingLoss),
    loadCell(r.coolingGain),
    ach,
    verdict(r.heating),
    verdict(r.cooling),
  ]
  const exclusions = [...new Set([...result.totals.heatingLoss.excluded, ...result.totals.coolingGain.excluded])]
  return (
    <Section title={t('Results')}>
      <p className="homeos-banner">{t(ESTIMATE_WORDS)}</p>
      {missing.map((i) => (
        <p key={i.key} className="homeos-error">
          {t('Missing: {name}. Loads are not computed until you give it.', { name: inputLabel(i.label) })}
        </p>
      ))}
      <Table
        label={t('Results')}
        head={[t('Room'), t('Floor area'), t('Heat loss'), t('Cooling load'), t('Air changes per hour'), t('Heating'), t('Cooling')]}
        numeric={[1, 2, 3, 4]}
        rows={[
          ...result.rooms.map((r) => row(r.name, r, r.airChangesPerHour === null ? '—' : `${r.airChangesComplete ? '' : '≥ '}${number(r.airChangesPerHour, 2)}`)),
          row(t('Whole building'), { ...result.totals }, '—'),
        ]}
      />
      <p className="hint">{t('“≥” marks a lower bound: something is left out. Point at a verdict to see why.')}</p>
      <details>
        <summary>{t('Assumptions and what is left out')}</summary>
        <p className="hint">{t('These technical notes are written in English.')}</p>
        <ul className="homeos-list" lang="en">
          {[...result.assumptions, ...result.warnings, ...result.rooms.flatMap((r) => r.warnings.map((w) => `${r.name}: ${w}`)), ...exclusions.map((x) => `Left out: ${x}`)].map((a, i) => (
            <li key={i}>{a}</li>
          ))}
        </ul>
      </details>
    </Section>
  )
}

export function HvacTab() {
  const doc = useStore((s) => s.doc)
  const { scenarios, current, compareWith } = useHomeos()
  const scenario = scenarios[current]
  if (!scenario)
    return (
      <div className="homeos-empty">
        <p>{t('A scenario records the weather and the use you assume. The drawing gives the rooms, walls, windows and equipment.')}</p>
        <div className="homeos-actions">
          <button className="pill active" onClick={() => addScenario(newScenario())}>
            {t('Start an estimate')}
          </button>
          <button className="pill" onClick={() => void load()}>
            {t('Open a scenario file…')}
          </button>
        </div>
      </div>
    )
  return <Wizard key={current} doc={doc} scenario={scenario} others={scenarios} current={current} compareWith={compareWith} />
}

async function load() {
  const file = await openText(['json'])
  if (!file) return
  try {
    addScenario(parseScenario(file.content))
  } catch (error) {
    toast((error as Error).message)
  }
}

function Wizard({ doc, scenario, others, current, compareWith }: { doc: ReturnType<typeof useStore.getState>['doc']; scenario: Scenario; others: Scenario[]; current: number; compareWith: number | null }) {
  const change = useChange(scenario)
  const [all, setAll] = useState(false)
  const result = useMemo(() => estimate(doc, registry, scenario), [doc, scenario])
  const other = compareWith !== null && compareWith !== current ? others[compareWith] : undefined
  const before = useMemo(() => (other ? estimate(doc, registry, other) : null), [doc, other])
  const comparison = useMemo(() => (before ? compareEstimates(before, result) : null), [before, result])
  // A load with something left out is a lower bound here too, as in the results.
  const compared = (of: EstimateResult, id: string | undefined, key: 'heatingLoss' | 'coolingGain', btuh: number | null) =>
    `${btuh !== null && !(id === undefined ? of.totals : of.rooms.find((r) => r.roomId === id))?.[key].complete ? '≥ ' : ''}${kBtuh(btuh)}`
  const plans = pagesOf(doc).flatMap((page) => [page, ...levelsOn(doc, page.id)]).filter((p) => childrenOf(doc, p.id).some((n) => n.type === 'room'))
  const number_ = (label: string, path: string, value: number | undefined, fallback?: number) => <NumberInput label={label} value={value} onChange={(v) => change(path, v)} placeholder={fallback === undefined ? t('required') : t('default {value}', { value: fallback })} />
  const inputs = result.inputs
  const equipment = result.equipment.filter((e) => e.role !== 'dehumidifier')

  return (
    <>
      <Section
        title={t('Scenario')}
        actions={
          <>
            <button className="pill" onClick={() => addScenario(createScenario(t('Scenario {n}', { n: others.length + 1 }), (({ kind: _k, version: _v, name: _n, ...rest }) => rest)(scenario)))}>
              {t('Duplicate')}
            </button>
            <button className="pill" onClick={() => void load()}>
              {t('Open a scenario file…')}
            </button>
            <button className="pill" onClick={() => saveFile(JSON.stringify(scenario, null, 2) + '\n', `${fileStem(scenario.name)}.scenario.json`)}>
              {t('Save the scenario…')}
            </button>
          </>
        }
      >
        {others.length > 1 && <Choice label={t('Shown')} value={String(current)} onChange={(v) => useHomeos.setState({ current: Number(v) })} options={others.map((s, i) => ({ value: String(i), label: s.name }))} />}
        <TextInput label={t('Name')} value={scenario.name} onChange={(name) => name.trim() && change('name', name)} />
        {plans.length > 1 && <Choice label={t('Plan')} value={scenario.planId ?? ''} onChange={(v) => change('planId', v || undefined)} options={[{ value: '', label: t('Every plan with rooms') }, ...plans.map((p) => ({ value: p.id, label: p.name ?? p.id }))]} />}
      </Section>
      <Section title={t('1. Weather and comfort')} hint={t('One outdoor temperature per scenario: a cold one to size heating, a hot one to size cooling. Duplicate the scenario to try both.')}>
        {number_(t('Outdoor °C'), 'outdoor.tempC', scenario.outdoor?.tempC)}
        {number_(t('Heating to °C'), 'indoor.heatingC', scenario.indoor?.heatingC, DEFAULTS.heatingC)}
        {number_(t('Cooling to °C'), 'indoor.coolingC', scenario.indoor?.coolingC, DEFAULTS.coolingC)}
      </Section>
      <Section title={t('2. The building')} hint={t('Pick the closest. These are rough assumptions, not measurements of your walls.')}>
        <Choice label={t('Insulation')} value={scenario.envelope?.preset ?? DEFAULTS.preset} onChange={(v) => change('envelope.preset', v)} options={Object.keys(ENVELOPE_PRESETS).map((value) => ({ value, label: t(PRESETS[value]) }))} />
        {number_(t('Air leaks per hour'), 'infiltrationAch', scenario.infiltrationAch, DEFAULTS.infiltrationAch)}
      </Section>
      <Section title={t('3. Rooms')} hint={t('Who and what gives off heat. Leave empty what you do not know: it is left out and said so.')}>
        <Table
          label={t('3. Rooms')}
          head={[t('Room'), t('People'), t('Lighting W'), t('Equipment W'), t('Servers W')]}
          rows={result.rooms.map((r) => [
            r.name,
            ...(['people', 'lightingW', 'equipmentW', 'serverW'] as const).map((key) => <NumberInput key={key} bare label={`${r.name}: ${key === 'people' ? t('People') : key === 'lightingW' ? t('Lighting W') : key === 'equipmentW' ? t('Equipment W') : t('Servers W')}`} value={scenario.loads?.[r.roomId]?.[key]} onChange={(v) => change(`loads.${r.roomId}.${key}`, v)} />),
          ])}
        />
        {result.rooms.length === 0 && <p className="homeos-error">{t('No rooms: draw walls and name a room inside them.')}</p>}
      </Section>
      <Section title={t('4. Equipment')} hint={t('Capacity and airflow from data sheets. What the drawing already says is shown faintly.')}>
        {equipment.length === 0 ? (
          <p className="hint">{t('No heating or cooling equipment is placed.')}</p>
        ) : (
          <Table
            label={t('4. Equipment')}
            head={[t('Equipment'), t('Capacity BTU/h'), t('Airflow CFM')]}
            rows={equipment.map((e) => [
              e.name,
              <NumberInput bare label={`${e.name}: ${t('Capacity BTU/h')}`} value={scenario.equipment?.[e.id]?.capacityBtuh} placeholder={e.capacityBtuh === null ? '' : number(e.capacityBtuh, 0)} onChange={(v) => change(`equipment.${e.id}.capacityBtuh`, v)} />,
              <NumberInput bare label={`${e.name}: ${t('Airflow CFM')}`} value={scenario.equipment?.[e.id]?.airflowCfm} placeholder={e.airflowCfm === null ? '' : number(e.airflowCfm, 0)} onChange={(v) => change(`equipment.${e.id}.airflowCfm`, v)} />,
            ])}
          />
        )}
      </Section>
      <Section
        title={t('Where each number comes from')}
        hint={t('Tick “Measured” only for values you read from an instrument.')}
        actions={
          <button className="pill" onClick={() => setAll(!all)}>
            {all ? t('Show fewer') : t('Show all {n}', { n: inputs.length })}
          </button>
        }
      >
        <Table
          label={t('Where each number comes from')}
          head={[t('Input'), t('Value'), t('Source'), t('Measured')]}
          rows={(all ? inputs : inputs.filter((i) => i.basis === 'measured' || i.basis === 'entered' || (i.status === 'missing' && i.required) || i.key.startsWith('indoor') || i.key === 'envelope.preset')).map((i) => [
            inputLabel(i.label),
            shown(i),
            <span className={`homeos-badge ${i.basis ?? 'missing'}`}>{t(BASIS[i.basis ?? 'missing'])}</span>,
            i.basis === 'entered' || i.basis === 'measured' ? (
              <input type="checkbox" aria-label={t('Measured: {name}', { name: inputLabel(i.label) })} checked={i.basis === 'measured'} onChange={(e) => change('measured', e.target.checked ? [...(scenario.measured ?? []), i.key] : (scenario.measured ?? []).filter((k) => k !== i.key))} />
            ) : (
              ''
            ),
          ])}
        />
      </Section>
      <Results result={result} />
      <Section title={t('Compare two scenarios')}>
        {others.length < 2 ? (
          <p className="hint">{t('Duplicate this scenario, change something, then compare the two here.')}</p>
        ) : (
          <Choice label={t('Compare with')} value={other ? String(compareWith) : ''} onChange={(v) => useHomeos.setState({ compareWith: v === '' ? null : Number(v) })} options={[{ value: '', label: t('Nothing') }, ...others.flatMap((s, i) => (i === current ? [] : [{ value: String(i), label: s.name }]))]} />
        )}
        {comparison && (
          <>
            <Table
              label={t('Compare two scenarios')}
              head={[t('Room'), t('Heat loss: {name}', { name: comparison.a }), t('Heat loss: {name}', { name: comparison.b }), t('Difference'), t('Cooling load: {name}', { name: comparison.a }), t('Cooling load: {name}', { name: comparison.b }), t('Difference')]}
              numeric={[1, 2, 3, 4, 5, 6]}
              rows={[...comparison.rooms, { roomId: undefined, name: t('Whole building'), ...comparison.totals }].map((r) => [
                r.name,
                compared(before!, r.roomId, 'heatingLoss', r.heatingBtuh.before),
                compared(result, r.roomId, 'heatingLoss', r.heatingBtuh.after),
                kBtuh(r.heatingBtuh.delta),
                compared(before!, r.roomId, 'coolingGain', r.coolingBtuh.before),
                compared(result, r.roomId, 'coolingGain', r.coolingBtuh.after),
                kBtuh(r.coolingBtuh.delta),
              ])}
            />
            {comparison.inputs.length > 0 && <Table label={t('What differs')} head={[t('Input'), comparison.a, comparison.b]} rows={comparison.inputs.map((i) => {
              const unit = inputs.find((x) => x.key === i.key)?.unit ?? ''
              return [inputLabel(i.label), shown({ key: i.key, unit, value: i.a }), shown({ key: i.key, unit, value: i.b })]
            })} />}
            {comparison.warnings.map((w) => (
              <p key={w} className="hint" lang="en">
                {w}
              </p>
            ))}
          </>
        )}
      </Section>
    </>
  )
}
