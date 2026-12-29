import { LOUVRE_MOST } from '@opencalque/homeos/airflow'
import { FAN_KINDS, FAN_SPEED_PCT } from '@opencalque/homeos/fans'
import type { FlowDevice } from '@opencalque/homeos/flow-types'
import { FLOW_PRESETS, flowScenarioOf } from '@opencalque/homeos/flow-scenario'
import { createScenario, updateScenario } from '@opencalque/homeos/scenario'
import { entityIds } from '@opencalque/homeos/telemetry'
import { useEffect, useState } from 'react'
import { t } from '../../i18n'
import { platform } from '../../platform'
import { toast } from '../../windows'
import { BuildingFields } from '../BuildingFields'
import { when } from '../Chart'
import { Choice, NumberInput } from '../parts'
import { addScenario, loadDatasets, newScenario, replaceScenario, useHomeos } from '../state'
import { localZone } from '../HistoryTab'
import { Check, Fold } from './controls'
import { Badge, TemperatureInput, useUnits } from './format'
import type { Applied } from './pipeline'
import { changeOwn, useFlow, type Choice as Source, type OwnScenario } from './state'

/* What state the equipment and the doors are in: as drawn, read, or asked as a what-if. It never switches anything. */

type Change = NonNullable<OwnScenario['devices']>[string]

const change = (id: string, patch: Change) => changeOwn((own) => ({ ...own, devices: { ...own.devices, [id]: { ...own.devices?.[id], ...patch } } }))

function Field(props: { device: FlowDevice; name: 'capacityBtuh' | 'airflowCfm' | 'watts' | 'fanPct' | 'cop'; label: string }) {
  const { device, name } = props
  const value = device[name]
  return (
    <div className="flow-field">
      <NumberInput label={props.label} value={value === undefined ? undefined : Math.round(value * 100) / 100} placeholder={t('Not known')} onChange={(v) => change(device.id, { [name]: v === undefined ? undefined : Math.max(name === 'cop' ? 0.1 : 0, name === 'fanPct' ? Math.min(100, v) : v) })} />
      {value !== undefined && <Badge basis={device.basis[name] ?? 'assumed'} />}
    </div>
  )
}

/**
 * A pedestal, desk, tower or box fan: its speed and, of one whose head turns, whether it does. An
 * airflow said of it was said of the speed it was on, and goes when another is chosen.
 */
function RoomFan({ device }: { device: FlowDevice }) {
  const names = { Low: t('Low'), Medium: t('Medium'), High: t('High') }
  const speeds = (Object.keys(FAN_SPEED_PCT) as (keyof typeof FAN_SPEED_PCT)[]).map((name) => ({ value: String(FAN_SPEED_PCT[name]), label: names[name] }))
  const pct = device.fanPct ?? FAN_SPEED_PCT.Medium
  // Home Assistant says a speed in per cent, which may be none of the three.
  const options = speeds.some((o) => o.value === String(pct)) ? speeds : [...speeds, { value: String(pct), label: `${pct}%` }]
  const set = (value: string) =>
    changeOwn((own) => {
      const { airflowCfm: _, ...rest } = own.devices?.[device.id] ?? {}
      return { ...own, devices: { ...own.devices, [device.id]: { ...rest, fanPct: Number(value) } } }
    })
  return (
    <>
      <div className="flow-field">
        <Choice label={t('Speed')} value={String(pct)} onChange={set} options={options} />
        <Badge basis={device.basis.fanPct ?? 'assumed'} />
      </div>
      {device.oscillate !== undefined && (
        <>
          <Check label={t('Oscillate')} checked={device.oscillate} onChange={(oscillate) => change(device.id, { oscillate })} />
          {device.oscillate && (
            <div className="flow-nested">
              <div className="flow-field">
                <NumberInput label={t('Oscillation angle (degrees)')} value={device.sweepDeg} onChange={(v) => v !== undefined && change(device.id, { sweepDeg: Math.max(0, Math.min(150, v)) })} />
                <Badge basis={device.basis.sweepDeg ?? 'assumed'} />
              </div>
              <p className="hint">{t('The air shown is the average over its sweep; the head and particles turn only to show it.')}</p>
            </div>
          )}
        </>
      )}
    </>
  )
}

/** Where louvres point, as a person says it: up and to the right (seen from in front) above zero. */
export function LouvreFields({ tiltDeg, panDeg, onChange }: { tiltDeg: number; panDeg: number; onChange: (angles: { tiltDeg?: number; panDeg?: number }) => void }) {
  const held = (v: number) => Math.max(-LOUVRE_MOST, Math.min(LOUVRE_MOST, v)) || 0
  return (
    <>
      <NumberInput label={t('Louvres up or down (degrees, down below zero)')} value={-tiltDeg || 0} onChange={(v) => v !== undefined && onChange({ tiltDeg: -held(v) || 0 })} />
      <NumberInput label={t('Louvres left or right (degrees, right above zero)')} value={panDeg} onChange={(v) => v !== undefined && onChange({ panDeg: held(v) })} />
    </>
  )
}

export const changeDevice = change

function Device({ device, unfed }: { device: FlowDevice; unfed: boolean }) {
  // A central unit moves nothing but through supply vents: with none here there is nothing to set.
  if (unfed)
    return (
      <p className="hint">
        <strong>{device.name}</strong>: {t('Its air comes through supply vents, and there is none here: nothing to set.')}
      </p>
    )
  const air = device.role === 'ac' || device.role === 'supply' || device.role === 'central'
  const fan = device.role === 'fan'
  const roomFan = fan && !!FAN_KINDS[device.kind]
  return (
    <details className="flow-item flow-device">
      <summary>
        <input type="checkbox" checked={device.on} aria-label={t('{name} is on', { name: device.name })} onClick={(e) => e.stopPropagation()} onChange={(e) => change(device.id, { on: e.target.checked })} />
        <span className="flow-item-name">{device.name}</span>
        <span className="flow-item-detail">
          {device.on ? t('On') : t('Off')} <Badge basis={device.basis.on ?? 'assumed'} />
        </span>
      </summary>
      {air && (
        <Choice
          label={t('Mode')}
          value={device.mode ?? 'cooling'}
          onChange={(v) => change(device.id, { mode: v as 'heating' | 'cooling' })}
          options={[
            { value: 'cooling', label: t('Cooling') },
            { value: 'heating', label: t('Heating') },
          ]}
        />
      )}
      {roomFan && <RoomFan device={device} />}
      {fan && !roomFan && device.kind !== 'hand.fan.level' && (
        <Choice
          label={t('Blows')}
          value={device.direction ?? 'down'}
          onChange={(v) => change(device.id, { direction: v as 'up' | 'down' })}
          options={[
            { value: 'down', label: t('Down') },
            { value: 'up', label: t('Up') },
          ]}
        />
      )}
      {(air || device.role === 'heater') && <Field device={device} name="capacityBtuh" label={t('Capacity (BTU/h)')} />}
      {(air || fan || device.airflowCfm !== undefined) && <Field device={device} name="airflowCfm" label={t('Airflow (CFM)')} />}
      {(air || (fan && !roomFan)) && <Field device={device} name="fanPct" label={t('Fan speed (%)')} />}
      {device.tiltDeg !== undefined && (
        <div className="flow-field">
          {/* One over the other: their labels are too long to stand side by side. */}
          <div className="flow-stack">
            <LouvreFields tiltDeg={device.tiltDeg} panDeg={device.panDeg ?? 0} onChange={(angles) => change(device.id, angles)} />
          </div>
          <Badge basis={device.basis.tiltDeg ?? 'assumed'} />
        </div>
      )}
      {device.role !== 'supply' && <Field device={device} name="watts" label={t('Electrical draw (W)')} />}
      {(device.role === 'ac' || device.role === 'central') && (device.watts === undefined || device.cop !== undefined) && <Field device={device} name="cop" label={t('Efficiency (COP)')} />}
    </details>
  )
}

export function ScenarioPanel({ applied, onRefresh, reading }: { applied: Applied; onRefresh: () => void; reading: string | null }) {
  const units = useUnits()
  const { choice, own, readAt, outdoorEntity, entities, planId, setup: base } = useFlow()
  const { datasets, datasetId, scenarios, current } = useHomeos()
  const hvac = scenarios[current]
  const [loaded, setLoaded] = useState('')
  useEffect(() => void loadDatasets(), [])
  const dataset = datasets.find((d) => d.id === datasetId)
  const link = platform.homeAssistant
  const { model, flow, live } = applied
  const devices = model.devices.filter((d) => d.role !== 'return')
  // Ceiling fans (and those added by hand) turn with the season; a room fan does not.
  const fans = devices.some((d) => d.role === 'fan' && !FAN_KINDS[d.kind])
  const doors = model.setup.doorways ?? []
  const names: Record<(typeof FLOW_PRESETS)[number], string> = { live: t('Home Assistant now'), heating: t('Heating'), cooling: t('Cooling'), passive: t('Passive circulation'), custom: t('As drawn') }
  const outdoorIds = choice === 'live' ? (entities ?? []).filter((e) => e.id.startsWith('weather.') || e.id.startsWith('sensor.')).map((e) => e.id) : dataset ? entityIds(dataset.dataset) : []
  const changed = Object.keys(own).length > 0

  const keep = () => {
    const name = t('Airflow {n}', { n: scenarios.length + 1 })
    // It is the same building as before: what was said of it is kept with it.
    const { envelope, infiltrationAch, indoor, outdoor, loads } = hvac ?? {}
    addScenario(createScenario(name, { envelope, infiltrationAch, indoor, outdoor, loads, ...(planId ? { planId } : {}), flow: { ...flow, preset: flow.preset } }))
    toast(t('“{name}” was added to the HVAC scenarios. Save it to a file from the HomeOS window.', { name }))
  }
  // The same record the estimate reads, so that the two never differ.
  const changeBuilding = (path: string, value: unknown) => {
    if (!hvac) addScenario(newScenario())
    const { scenarios, current } = useHomeos.getState()
    const [group, key] = path.split('.')
    try {
      replaceScenario(updateScenario(scenarios[current], { [group]: key ? { [key]: value } : (value ?? null) }))
    } catch (error) {
      toast((error as Error).message)
    }
    useFlow.setState({ frames: [], frame: 0, error: null })
  }
  const load = (index: string) => {
    setLoaded(index)
    const kept = scenarios[Number(index)]
    if (!kept) return
    const { preset, season, devices, doors, indoorC, outdoorC } = flowScenarioOf(kept)
    useFlow.setState({
      choice: preset === 'live' ? 'custom' : preset,
      own: { ...(season ? { season } : {}), ...(Object.keys(devices ?? {}).length ? { devices } : {}), ...(Object.keys(doors ?? {}).length ? { doors } : {}), ...(indoorC !== undefined ? { indoorC } : {}), ...(outdoorC !== undefined ? { outdoorC } : {}) },
    })
  }

  return (
    <Fold title={t('Scenario')} open>
      <p className="hint">{t('A what-if only: nothing is switched in your home.')}</p>
      <Choice
        label={t('Equipment state')}
        value={choice}
        onChange={(v) => {
          useFlow.setState({ choice: v as Source, frames: [], frame: 0 })
          if (v === 'live' && !entities) onRefresh()
        }}
        options={[
          { value: 'custom', label: names.custom },
          { value: 'live', label: names.live, disabled: !link, title: link ? undefined : t('Only the desktop app can read Home Assistant. Import its history instead.') },
          { value: 'history', label: t('From imported history'), disabled: !dataset?.dataset.samples.length, title: dataset?.dataset.samples.length ? undefined : t('No history is imported. Import it in the HomeOS window, History tab.') },
          { value: 'heating', label: names.heating },
          { value: 'cooling', label: names.cooling },
          { value: 'passive', label: names.passive },
        ]}
      />
      {choice === 'live' && (
        <>
          <div className="homeos-actions">
            <button type="button" className="pill" onClick={onRefresh}>
              {t('Read again')}
            </button>
            {readAt !== null && <span className="hint">{t('Read at {time}', { time: when(readAt, localZone()) })}</span>}
          </div>
          {reading && (
            <p className="homeos-error" role="alert">
              {reading}
            </p>
          )}
        </>
      )}
      {(choice === 'live' || choice === 'history') && (
        <>
          {datasets.length > 0 && <Choice label={t('Dataset')} value={datasetId ?? ''} onChange={(id) => useHomeos.setState({ datasetId: id })} options={datasets.map((d) => ({ value: d.id, label: d.name }))} />}
          <Choice label={t('Outdoor sensor')} value={outdoorEntity} onChange={(v) => useFlow.setState({ outdoorEntity: v })} search={t('Search…')} options={[{ value: '', label: t('None') }, ...outdoorIds.map((id) => ({ value: id, label: id }))]} />
          {live && Object.keys(live.basis).length === 0 && live.readings.length === 0 && <p className="hint">{t('Nothing read is tied to this space. Name an entity on an object, or map it in the History tab.')}</p>}
          {live && live.unused.length > 0 && (
            <details className="flow-assumptions">
              <summary>{t('Not used ({n})', { n: live.unused.length })}</summary>
              <ul className="hint">
                {live.unused.map((u, i) => (
                  <li key={i}>
                    {u.entityId}: <span lang="en">{u.reason}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      <div className="flow-field">
        <TemperatureInput label={t('Indoor temperature')} value={flow.indoorC} placeholder={t('automatic')} onChange={(indoorC) => changeOwn(({ indoorC: _, ...rest }) => (indoorC === undefined ? rest : { ...rest, indoorC }))} />
        {flow.indoorC !== undefined && <Badge basis={own.indoorC !== undefined ? 'entered' : (live?.readings.filter((r) => r.air).length ?? 0) > 1 ? 'derived' : 'measured'} />}
      </div>
      <div className="flow-field">
        <TemperatureInput label={t('Outdoor temperature')} value={flow.outdoorC} placeholder={t('automatic')} onChange={(outdoorC) => changeOwn(({ outdoorC: _, ...rest }) => (outdoorC === undefined ? rest : { ...rest, outdoorC }))} />
        {flow.outdoorC !== undefined && <Badge basis={own.outdoorC !== undefined || live?.scenario.outdoorC === undefined ? 'entered' : 'measured'} />}
      </div>
      <h4>{t('The building')}</h4>
      <BuildingFields scenario={hvac} change={changeBuilding} />
      <p className="hint">{flow.outdoorC === undefined ? t('Give an outdoor temperature: without one, insulation and air leakage have no effect.') : t('Leaking air is worked out as heat gained or lost in every room, not as draughts you can see.')}</p>
      {fans && (
        <Choice
          label={t('Ceiling fans')}
          value={own.season ?? ''}
          onChange={(v) => changeOwn(({ season: _, ...rest }) => (v ? { ...rest, season: v as 'summer' | 'winter' } : rest))}
          options={[
            { value: '', label: t('As each is set') },
            { value: 'summer', label: t('Summer: blowing down') },
            { value: 'winter', label: t('Winter: blowing up') },
          ]}
        />
      )}
      {doors.length > 0 && (
        <>
          <h4>{t('Open doors')}</h4>
          <p className="hint">{t('Or press a door in the picture. Green doors are open, amber ones shut.')}</p>
          {doors.map((door) => (
            <Check key={door.id} label={door.name} checked={door.open} onChange={(open) => changeOwn((o) => ({ ...o, doors: { ...o.doors, [door.id]: open ? 'open' : 'closed' } }))} />
          ))}
        </>
      )}
      {base && !base.rooms && <p className="hint">{t('In one room every door is shut. Choose the whole house to open doors.')}</p>}
      <h4>{t('Equipment')}</h4>
      {devices.length === 0 ? <p className="hint">{t('No equipment of the drawing is here to switch.')}</p> : devices.map((device) => <Device key={device.id} device={device} unfed={device.role === 'central' && !devices.some((d) => d.role === 'supply')} />)}
      {scenarios.some((s) => s.flow) && (
        <Choice label={t('Load a kept scenario')} value={loaded} onChange={load} placeholder={t('Choose…')} options={scenarios.flatMap((s, i) => (s.flow ? [{ value: String(i), label: s.name }] : []))} />
      )}
      <div className="homeos-actions">
        <button type="button" className="pill" onClick={keep}>
          {t('Keep this scenario')}
        </button>
        <button
          type="button"
          className="pill"
          disabled={!changed}
          onClick={() => {
            setLoaded('')
            useFlow.setState({ own: {} })
          }}
        >
          {t('Undo my changes')}
        </button>
      </div>
      {model.notes.length > 0 && (
        <details className="flow-assumptions">
          <summary>{t('Read from the drawing')}</summary>
          <ul className="hint" lang="en">
            {model.notes.map((note, i) => (
              <li key={i}>{units.note(note)}</li>
            ))}
          </ul>
        </details>
      )}
    </Fold>
  )
}
