import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { aimJet, anglesOf, type FlowFan, type FlowHeat, type FlowOpening, type FlowSetup } from '@opencalque/homeos/airflow'
import { t } from '../../i18n'
import { formatLength } from '../../units'
import { Choice, LengthInput, NumberInput, TextInput } from '../parts'
import { boundsOf, DIRECTIONS, directionName, M3S, newFan, newHeat, newOpening, place, placementOf, wallsOf, withHeight, type FlowUnit, type Surface, type Wall } from './setup'
import { TemperatureInput, useUnits } from './format'
import { changeDevice, LouvreFields } from './ScenarioPanel'
import { changeSetup, useFlow } from './state'

/* The left side of the flow window: what is in the room, each of it editable. */

const CELLS = [400, 300, 200, 150, 100]

const round = (v: number) => Math.round(v * 1000) / 1000

function Item(props: { name: string; detail: string; onRemove: () => void; children: ReactNode }) {
  return (
    <details className="flow-item">
      <summary>
        <span className="flow-item-name">{props.name}</span>
        <span className="flow-item-detail">{props.detail}</span>
        <button
          type="button"
          className="icon-button"
          title={t('Remove')}
          aria-label={t('Remove {name}', { name: props.name })}
          onClick={(e) => {
            e.preventDefault()
            props.onRemove()
          }}
        >
          <X size={14} aria-hidden />
        </button>
      </summary>
      {props.children}
    </details>
  )
}

function Group(props: { title: string; add: string; onAdd: () => void; children: ReactNode }) {
  return (
    <section>
      <div className="homeos-head">
        <h3>{props.title}</h3>
        <button type="button" className="pill" onClick={props.onAdd}>
          {props.add}
        </button>
      </div>
      {props.children}
    </section>
  )
}

const sideName = (side: Wall['side']) => ({ top: t('top wall'), bottom: t('bottom wall'), left: t('left wall'), right: t('right wall'), angled: t('angled wall') })[side]

/** How far right and down of the room's corner a point is, and how high. */
function Position(props: { setup: FlowSetup; at: FlowOpening['centreMm']; onChange: (at: FlowOpening['centreMm']) => void }) {
  const b = boundsOf(props.setup.outline)
  const { at } = props
  return (
    <>
      <LengthInput label={t('From the left')} value={at.x - b.minX} onChange={(v) => v !== undefined && props.onChange({ ...at, x: b.minX + v })} />
      <LengthInput label={t('From the top')} value={at.y - b.minY} onChange={(v) => v !== undefined && props.onChange({ ...at, y: b.minY + v })} />
      <LengthInput label={t('Height above the floor')} value={at.z} onChange={(v) => v !== undefined && props.onChange({ ...at, z: Math.max(0, Math.min(props.setup.heightMm, v)) })} />
    </>
  )
}

/** The louvres of an opening. Those of a drawn device are set as the scenario sets them, so that there is one setting of each. */
function Louvres({ opening, set }: { opening: FlowOpening; set: (next: FlowOpening) => void }) {
  const { devices, own } = useFlow()
  const louvres = opening.louvres!
  const device = devices.find((d) => d.id === opening.deviceId && d.tiltDeg !== undefined)
  const now = anglesOf(opening)
  const asked = device ? own.devices?.[device.id] : undefined
  const tiltDeg = asked?.tiltDeg ?? now.tiltDeg
  const panDeg = asked?.panDeg ?? now.panDeg
  return (
    <LouvreFields
      tiltDeg={tiltDeg}
      panDeg={panDeg}
      onChange={(angles) => (device ? changeDevice(device.id, angles) : set({ ...opening, normal: aimJet(louvres, angles.tiltDeg ?? tiltDeg, angles.panDeg ?? panDeg) }))}
    />
  )
}

function OpeningFields({ setup, opening, unit }: { setup: FlowSetup; opening: FlowOpening; unit: FlowUnit }) {
  const set = (next: FlowOpening) => changeSetup((s) => ({ ...s, openings: s.openings.map((o) => (o.id === opening.id ? next : o)) }))
  const placement = placementOf(setup, opening)
  const b = boundsOf(setup.outline)
  const c = opening.centreMm
  const size = (change: Partial<FlowOpening>) => {
    const next = { ...opening, ...change }
    set(typeof placement.surface === 'number' ? place(setup, next, {}) : next)
  }
  return (
    <>
      <TextInput label={t('Name')} value={opening.name} onChange={(name) => set({ ...opening, name })} />
      <Choice
        label={t('On')}
        value={String(placement.surface)}
        onChange={(v) => set(place(setup, opening, { surface: (v === 'ceiling' || v === 'floor' ? v : Number(v)) as Surface }))}
        options={[
          { value: 'ceiling', label: t('Ceiling') },
          { value: 'floor', label: t('Floor') },
          ...wallsOf(setup.outline).map((wall, i) => ({ value: String(i), label: t('Wall {n}: {side}, {length}', { n: i + 1, side: sideName(wall.side), length: formatLength(wall.lengthMm) }) })),
          ...(placement.surface === 'free' ? [{ value: 'free', label: t('Away from the walls') }] : []),
        ]}
      />
      {typeof placement.surface === 'number' ? (
        <>
          <LengthInput label={t('Along the wall')} value={placement.alongMm} onChange={(v) => v !== undefined && set(place(setup, opening, { alongMm: v }))} />
          <LengthInput label={t('Height above the floor')} value={c.z} onChange={(v) => v !== undefined && set(place(setup, opening, { upMm: v }))} />
        </>
      ) : placement.surface === 'free' ? (
        <Position setup={setup} at={c} onChange={(centreMm) => set({ ...opening, centreMm })} />
      ) : (
        <>
          <LengthInput label={t('From the left')} value={c.x - b.minX} onChange={(v) => v !== undefined && set(place(setup, opening, { xMm: b.minX + v }))} />
          <LengthInput label={t('From the top')} value={c.y - b.minY} onChange={(v) => v !== undefined && set(place(setup, opening, { yMm: b.minY + v }))} />
        </>
      )}
      <LengthInput label={t('Width')} value={opening.widthMm} onChange={(widthMm) => widthMm && widthMm > 0 && size({ widthMm })} />
      <LengthInput label={t('Height of the opening')} value={opening.heightMm} onChange={(heightMm) => heightMm && heightMm > 0 && size({ heightMm })} />
      {opening.kind === 'supply' && (
        <>
          <NumberInput label={t('Airflow ({unit})', { unit })} value={round(opening.flowM3s / M3S[unit])} onChange={(v) => v !== undefined && set({ ...opening, flowM3s: Math.max(0, v) * M3S[unit] })} />
          <TemperatureInput label={t('Supply air')} value={opening.temperatureC} onChange={(v) => v !== undefined && set({ ...opening, temperatureC: v })} />
          {opening.louvres && <Louvres opening={opening} set={set} />}
          {!opening.louvres && typeof placement.surface === 'number' && <NumberInput label={t('Blows down by (degrees)')} value={placement.downDeg} onChange={(v) => set(place(setup, opening, { downDeg: Math.max(-75, Math.min(75, v ?? 0)) }))} />}
        </>
      )}
    </>
  )
}

function FanFields({ setup, fan }: { setup: FlowSetup; fan: FlowFan }) {
  const set = (change: Partial<FlowFan>) => changeSetup((s) => ({ ...s, fans: s.fans.map((f) => (f.id === fan.id ? { ...f, ...change } : f)) }))
  const direction = directionName(fan.direction)
  return (
    <>
      <TextInput label={t('Name')} value={fan.name} onChange={(name) => set({ name })} />
      <Position setup={setup} at={fan.centreMm} onChange={(centreMm) => set({ centreMm })} />
      <LengthInput label={t('Radius')} value={fan.radiusMm} onChange={(radiusMm) => radiusMm && radiusMm > 0 && set({ radiusMm })} />
      <NumberInput label={t('Air speed at the fan (m/s)')} value={Math.round(fan.speedMs * 100) / 100} onChange={(v) => v !== undefined && set({ speedMs: Math.max(0, v) })} />
      <Choice
        label={t('Blows')}
        value={direction}
        onChange={(v) => v !== 'custom' && set({ direction: DIRECTIONS[v as keyof typeof DIRECTIONS] })}
        options={[
          { value: 'down', label: t('Down') },
          { value: 'up', label: t('Up') },
          { value: 'top', label: t('Towards the top of the plan') },
          { value: 'bottom', label: t('Towards the bottom of the plan') },
          { value: 'left', label: t('Towards the left') },
          { value: 'right', label: t('Towards the right') },
          ...(direction === 'custom' ? [{ value: 'custom', label: t('As drawn') }] : []),
        ]}
      />
    </>
  )
}

function HeatFields({ setup, heat }: { setup: FlowSetup; heat: FlowHeat }) {
  const set = (change: Partial<FlowHeat>) => changeSetup((s) => ({ ...s, heat: s.heat.map((h) => (h.id === heat.id ? { ...h, ...change } : h)) }))
  const size = (label: string, key: 'x' | 'y' | 'z') => <LengthInput label={label} value={heat.sizeMm[key]} onChange={(v) => v && v > 0 && set({ sizeMm: { ...heat.sizeMm, [key]: v } })} />
  return (
    <>
      <TextInput label={t('Name')} value={heat.name} onChange={(name) => set({ name })} />
      <NumberInput label={t('Heat given off (W)')} value={heat.watts} onChange={(v) => v !== undefined && set({ watts: v })} />
      <Position setup={setup} at={heat.centreMm} onChange={(centreMm) => set({ centreMm })} />
      {size(t('Width'), 'x')}
      {size(t('Depth'), 'y')}
      {size(t('Height'), 'z')}
    </>
  )
}

export function SetupPanel() {
  const { setup, unit } = useFlow()
  const units = useUnits()
  if (!setup) return null
  // Of a whole house only what applies to every room is set here: an opening is placed on the walls of one.
  const home = !!setup.rooms
  const openings = (kind: 'supply' | 'return', title: string, add: string, name: (n: number) => string) => (
    <Group title={title} add={add} onAdd={() => changeSetup((s) => ({ ...s, openings: [...s.openings, newOpening(s, kind, name)] }))}>
      {setup.openings
        // The fans of equipment go by its watts, not by hand.
        .filter((o) => o.kind === kind && !o.gear)
        .map((o) => (
          <Item key={o.id} name={o.name} detail={kind === 'supply' ? `${Math.round(o.flowM3s / M3S[unit])} ${unit}, ${units.temperature(o.temperatureC)}` : ''} onRemove={() => changeSetup((s) => ({ ...s, openings: s.openings.filter((x) => x.id !== o.id) }))}>
            <OpeningFields setup={setup} opening={o} unit={unit} />
          </Item>
        ))}
    </Group>
  )
  return (
    <>
      <LengthInput label={t('Room height')} value={setup.heightMm} onChange={(v) => v && v > 500 && changeSetup((s) => withHeight(s, Math.min(v, 20000)))} />
      <Choice
        label={t('Cell size')}
        value={String(setup.cellMm)}
        onChange={(v) => changeSetup((s) => ({ ...s, cellMm: Number(v) }))}
        options={[...new Set([...CELLS, setup.cellMm])].sort((a, b) => b - a).map((v) => ({ value: String(v), label: formatLength(v) }))}
      />
      <p className="hint">{t('Smaller cells show more detail and take much longer.')}</p>
      <TemperatureInput label={t('Room air at the start')} value={setup.initialTemperatureC} onChange={(v) => v !== undefined && changeSetup((s) => ({ ...s, initialTemperatureC: v }))} />
      <NumberInput label={t('Heat through surfaces (W/m²K)')} value={setup.surfaceWm2K ?? 0} onChange={(v) => v !== undefined && changeSetup((s) => ({ ...s, surfaceWm2K: Math.max(0, Math.min(25, v)) }))} />
      {home ? (
        <p className="hint">{t('To add or move equipment, choose one room, or change the drawing.')}</p>
      ) : (
        <>
          <Choice label={t('Airflow unit')} value={unit} onChange={(v) => useFlow.setState({ unit: v as FlowUnit })} options={Object.keys(M3S).map((u) => ({ value: u, label: u }))} />
      {setup.openings.some((o) => o.gear) && <p className="hint">{t('Equipment with fans blows by its watts: set them in the drawing, or under Equipment in the scenario.')}</p>}
      {openings('supply', t('Supplies'), t('Add a supply'), (n) => t('Supply {n}', { n }))}
      {openings('return', t('Returns'), t('Add a return'), (n) => t('Return {n}', { n }))}
      <Group title={t('Fans')} add={t('Add a fan')} onAdd={() => changeSetup((s) => ({ ...s, fans: [...s.fans, newFan(s, (n) => t('Fan {n}', { n }))] }))}>
        {setup.fans.map((fan) => (
          <Item key={fan.id} name={fan.name} detail={units.speed(fan.speedMs)} onRemove={() => changeSetup((s) => ({ ...s, fans: s.fans.filter((x) => x.id !== fan.id) }))}>
            <FanFields setup={setup} fan={fan} />
          </Item>
        ))}
      </Group>
      <Group title={t('Heat sources')} add={t('Add a heat source')} onAdd={() => changeSetup((s) => ({ ...s, heat: [...s.heat, newHeat(s, (n) => t('Heat source {n}', { n }))] }))}>
        {setup.heat.map((heat) => (
          <Item key={heat.id} name={heat.name} detail={`${heat.watts} W`} onRemove={() => changeSetup((s) => ({ ...s, heat: s.heat.filter((x) => x.id !== heat.id) }))}>
            <HeatFields setup={setup} heat={heat} />
          </Item>
        ))}
      </Group>
        </>
      )}
    </>
  )
}
