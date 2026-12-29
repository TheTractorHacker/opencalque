import type { FlowField, FlowSetup } from '@opencalque/homeos/flow-types'
import { t } from '../../i18n'
import { usePrefs } from '../../prefs'
import { formatLength } from '../../units'
import { number } from '../Chart'
import { Choice, NumberInput } from '../parts'
import { Check, Fold, Slider } from './controls'
import { useUnits } from './format'
import type { LayerId, ColourBy } from './layers/types'
import { DEFAULT_FLOW_PREFS, type FlowViewOptions } from './options'
import { layersOfMode, MODES, modeOf, thingsOf, type Mode } from './pipeline'
import { levelHeights } from './plane'
import { setView, useFlow } from './state'
import { available } from './trails'

/* What is drawn of the air, and how. */

const COLOURS: ColourBy[] = ['speed', 'temperature', 'pressure', 'age']

export function quantityNames(): Record<ColourBy, string> {
  return { speed: t('Speed'), temperature: t('Temperature'), pressure: t('Pressure'), age: t('Air age') }
}

/** The quantities to choose from, those the air shown does not hold switched off with why. */
function quantities(field: FlowField | null) {
  const names = quantityNames()
  return COLOURS.map((by) => {
    const there = field ? available(field, by) : by === 'speed' || by === 'temperature'
    const why = field?.info?.[by === 'speed' ? 'velocity' : by]?.reason
    return { value: by, label: there ? names[by] : t('{name} (unavailable)', { name: names[by] }), disabled: !there, title: there ? undefined : why }
  })
}

/** The ends of a colour scale; empty is taken from the air. */
function Range({ by }: { by: ColourBy }) {
  const range = useFlow((s) => s.view.ranges[by])
  const units = useUnits()
  const to = (v: number) => (by === 'temperature' ? units.shown(v) : by === 'speed' && units.imperial ? v * 196.85 : v)
  const from = (v: number) => (by === 'temperature' ? units.celsius(v) : by === 'speed' && units.imperial ? v / 196.85 : v)
  const unit = { speed: units.speedUnit, temperature: units.temperatureUnit, pressure: 'Pa', age: 's' }[by]
  const set = (end: 0 | 1, value: number | undefined) => {
    const { ranges } = useFlow.getState().view
    const { [by]: was, ...rest } = ranges
    if (value === undefined) return setView({ ranges: rest })
    const next: [number, number] = was ? [...was] : [from(value), from(value)]
    next[end] = from(value)
    // The other end is kept beyond this one.
    const span = by === 'temperature' ? 5 : by === 'age' ? 60 : by === 'pressure' ? 1 : 0.5
    if (next[1] <= next[0]) next[1 - end] = end === 0 ? next[0] + span : next[1] - span
    setView({ ranges: { ...ranges, [by]: next } })
  }
  const shown = (v: number | undefined) => (v === undefined ? undefined : Math.round(to(v) * 100) / 100)
  return (
    <>
      <NumberInput label={t('Scale from ({unit})', { unit })} value={shown(range?.[0])} placeholder={t('automatic')} onChange={(v) => set(0, v)} />
      <NumberInput label={t('Scale to ({unit})', { unit })} value={shown(range?.[1])} placeholder={t('automatic')} onChange={(v) => set(1, v)} />
    </>
  )
}

export function ViewPanel({ setup, field }: { setup: FlowSetup; field: FlowField | null }) {
  const view = useFlow((s) => s.view)
  const fewer = useFlow((s) => s.fewer)
  const units = useUnits()
  usePrefs((p) => p.unit)
  const { layers, particles, heatmap, section, vectors, thresholds } = view
  const set = <K extends 'particles' | 'heatmap' | 'section' | 'vectors' | 'thresholds'>(key: K, change: Partial<FlowViewOptions[K]>) => setView({ [key]: { ...useFlow.getState().view[key], ...change } })
  const modes: Record<Mode, string> = { particles: t('Live particles'), streamlines: t('Streamlines'), heatmap: t('Thermal heatmap'), vectors: t('Velocity vectors'), stagnation: t('Stagnation map'), section: t('Cross-section'), combined: t('Combined layers') }
  const layerNames: Record<LayerId, string> = { particles: t('Particles'), streamlines: t('Streamlines'), heatmap: t('Thermal heatmap'), vectors: t('Velocity vectors'), stagnation: t('Stagnation map'), section: t('Cross-section') }
  const mode = modeOf(layers)
  const turbulent = !field || !!field.turbulence
  const things = thingsOf(setup)
  const levels = levelHeights(setup.heightMm)
  const axisName = { x: t('Upright, left–right'), y: t('Upright, top–bottom'), z: t('Horizontal') }
  const xs = setup.outline.map((p) => p[section.axis === 'y' ? 'y' : 'x'])
  const [low, high] = section.axis === 'z' ? [0, setup.heightMm] : [Math.min(...xs), Math.max(...xs)]
  const position = Math.max(low, Math.min(high, section.positionMm))

  return (
    <>
      <Fold title={t('View and layers')} open>
        <Choice
          label={t('Visualization')}
          value={mode}
          onChange={(v) => v !== 'combined' && setView({ layers: layersOfMode(v as keyof typeof MODES) })}
          options={([...Object.keys(MODES), ...(mode === 'combined' ? ['combined'] : [])] as Mode[]).map((value) => ({ value, label: modes[value] }))}
        />
        <div className="flow-checks" role="group" aria-label={t('Layers')}>
          {(Object.keys(layerNames) as LayerId[]).map((id) => (
            <Check key={id} label={layerNames[id]} checked={layers[id]} onChange={(on) => setView({ layers: { ...layers, [id]: on } })} />
          ))}
        </div>
        <Choice label={t('Colour by')} value={view.colourBy} onChange={(v) => setView({ colourBy: v as ColourBy })} options={quantities(field)} />
        <Range by={view.colourBy} />
      </Fold>
      {layers.particles && (
        <Fold title={t('Particles')}>
          <Slider label={t('Density')} min={1000} max={30000} step={1000} value={particles.count} shown={number(particles.count, 0)} onChange={(count) => set('particles', { count })} />
          {fewer !== null && <p className="hint">{t('Drawing {shown} of {asked} just now: fewer keep the picture smooth, or are all this computer can move.', { shown: number(fewer, 0), asked: number(particles.count, 0) })}</p>}
          <Slider label={t('Size')} min={1} max={8} step={0.5} value={particles.sizePx} shown={`${number(particles.sizePx)} px`} onChange={(sizePx) => set('particles', { sizePx })} />
          <Slider label={t('Opacity')} min={0.1} max={1} step={0.05} value={particles.opacity} shown={`${Math.round(particles.opacity * 100)} %`} onChange={(opacity) => set('particles', { opacity })} />
          <Slider label={t('Trail length')} min={0} max={2} step={0.1} value={particles.trailS} shown={`${number(particles.trailS)} s`} onChange={(trailS) => set('particles', { trailS })} />
          <Check label={t('Turbulent spread (modelled)')} checked={particles.dispersion && turbulent} disabled={!turbulent} title={turbulent ? undefined : field?.info?.turbulence?.reason} onChange={(dispersion) => set('particles', { dispersion })} />
        </Fold>
      )}
      {layers.heatmap && (
        <Fold title={t('Thermal heatmap')}>
          {view.colourBy !== 'temperature' && <Range by="temperature" />}
          <Slider label={t('Opacity')} min={0.05} max={1} step={0.05} value={heatmap.opacity} shown={`${Math.round(heatmap.opacity * 100)} %`} onChange={(opacity) => set('heatmap', { opacity })} />
          <Slider label={t('Height')} min={0} max={setup.heightMm} step={50} value={Math.min(heatmap.heightMm, setup.heightMm)} shown={formatLength(Math.min(heatmap.heightMm, setup.heightMm))} onChange={(heightMm) => set('heatmap', { heightMm })} />
          <div className="homeos-actions">
            {(
              [
                ['floor', t('Floor level')],
                ['occupied', t('Occupied level')],
                ['ceiling', t('Ceiling level')],
              ] as const
            ).map(([key, label]) => (
              <button type="button" key={key} className={`pill${heatmap.heightMm === levels[key] ? ' active' : ''}`} onClick={() => set('heatmap', { heightMm: levels[key] })}>
                {label}
              </button>
            ))}
          </div>
        </Fold>
      )}
      {layers.section && (
        <Fold title={t('Cross-section')} open>
          <Choice
            label={t('Direction')}
            value={section.axis}
            onChange={(v) => {
              const axis = v as 'x' | 'y' | 'z'
              const along = setup.outline.map((p) => p[axis === 'y' ? 'y' : 'x'])
              set('section', { axis, positionMm: axis === 'z' ? levels.occupied : (Math.min(...along) + Math.max(...along)) / 2 })
            }}
            options={(['z', 'x', 'y'] as const).map((value) => ({ value, label: axisName[value] }))}
          />
          <Slider label={section.axis === 'z' ? t('Height') : t('Position')} min={low} max={high} step={10} value={position} shown={formatLength(Math.round(position - (section.axis === 'z' ? 0 : low)))} onChange={(positionMm) => set('section', { positionMm })} />
          <Choice label={t('Shows')} value={section.quantity} onChange={(v) => set('section', { quantity: v as ColourBy })} options={quantities(field)} />
          <p className="hint">{t('Drag a white knob in the picture to move the cut.')}</p>
        </Fold>
      )}
      {layers.vectors && (
        <Fold title={t('Velocity vectors')}>
          <Slider label={t('Spacing')} min={200} max={1000} step={50} value={vectors.spacingMm} shown={formatLength(vectors.spacingMm)} onChange={(spacingMm) => set('vectors', { spacingMm })} />
        </Fold>
      )}
      {layers.stagnation && (
        <Fold title={t('Stagnation map')} open>
          <Slider label={t('Stagnant below')} min={0.01} max={0.15} step={0.01} value={thresholds.stagnantMs} shown={units.speed(thresholds.stagnantMs)} onChange={(stagnantMs) => set('thresholds', { stagnantMs, draughtMs: Math.max(thresholds.draughtMs, stagnantMs + 0.01) })} />
          <Slider label={t('Draughty above')} min={0.1} max={1} step={0.01} value={thresholds.draughtMs} shown={units.speed(thresholds.draughtMs)} onChange={(draughtMs) => set('thresholds', { draughtMs, stagnantMs: Math.min(thresholds.stagnantMs, draughtMs - 0.01) })} />
          <Slider label={t('Occupied up to')} min={500} max={setup.heightMm} step={100} value={Math.min(thresholds.occupiedMm, setup.heightMm)} shown={formatLength(Math.min(thresholds.occupiedMm, setup.heightMm))} onChange={(occupiedMm) => set('thresholds', { occupiedMm })} />
          <p className="hint">{t('Limits chosen here, not the verdict of a comfort standard.')}</p>
        </Fold>
      )}
      <Fold title={t('Camera and room')}>
        {setup.rooms && (
          <Choice label={t('Show')} value={view.isolatedRoom ?? ''} onChange={(v) => setView({ isolatedRoom: v || null })} options={[{ value: '', label: t('All rooms') }, ...setup.rooms.map((r) => ({ value: r.id, label: r.name }))]} />
        )}
        <Choice
          label={t('Walls')}
          value={view.walls}
          onChange={(v) => setView({ walls: v as FlowViewOptions['walls'] })}
          options={[
            { value: 'auto', label: t('Clear towards you') },
            { value: 'clear', label: t('All clear') },
            { value: 'solid', label: t('All solid') },
          ]}
        />
        <Check label={t('Floor')} checked={view.showFloor} onChange={(showFloor) => setView({ showFloor })} />
        <Check label={t('Ceiling')} checked={view.showCeiling} onChange={(showCeiling) => setView({ showCeiling })} />
        <Check label={t('Look from underneath')} checked={view.below} onChange={(below) => setView({ below })} />
        {things.length > 0 && <h4>{t('Equipment in the picture')}</h4>}
        {things.map((thing) => (
          <Check key={thing.id} label={thing.name} checked={!view.hidden.includes(thing.id)} onChange={(shown) => setView({ hidden: shown ? view.hidden.filter((id) => id !== thing.id) : [...view.hidden, thing.id] })} />
        ))}
      </Fold>
      <Fold title={t('Graphics and units')}>
        <Choice
          label={t('Quality')}
          value={view.quality}
          onChange={(v) => setView({ quality: v as FlowViewOptions['quality'] })}
          options={[
            { value: 'low', label: t('Low') },
            { value: 'standard', label: t('Standard') },
            { value: 'high', label: t('High') },
          ]}
        />
        <p className="hint">{view.quality === 'high' ? t('Full resolution picture and finer cells: the next run takes much longer.') : view.quality === 'low' ? t('A coarser picture, for slower computers and tablets.') : t('For most computers.')}</p>
        <Check label={t('Fewer particles when frames come slowly')} checked={view.adaptive} onChange={(adaptive) => setView({ adaptive })} />
        <Choice
          label={t('Temperatures in')}
          value={view.temperatureUnit}
          onChange={(v) => setView({ temperatureUnit: v as FlowViewOptions['temperatureUnit'] })}
          options={[
            { value: 'auto', label: t('Automatic ({unit})', { unit: units.temperatureUnit }) },
            { value: 'C', label: '°C' },
            { value: 'F', label: '°F' },
          ]}
        />
        <div className="homeos-actions">
          <button
            type="button"
            className="pill"
            onClick={() => {
              const { tariff: _, ...defaults } = DEFAULT_FLOW_PREFS
              setView(defaults)
            }}
          >
            {t('Reset view settings')}
          </button>
        </div>
      </Fold>
    </>
  )
}
