import type { Basis } from '@opencalque/homeos/flow-types'
import { t } from '../../i18n'
import { usePrefs } from '../../prefs'
import { imperialUnit } from '../../units'
import { number } from '../Chart'
import { NumberInput } from '../parts'
import { basisKind } from './pipeline'
import { useFlow } from './state'

/* How the flow window writes temperatures and speeds, and says where a figure comes from. */

export function useUnits() {
  const chosen = useFlow((s) => s.view.temperatureUnit)
  const imperial = imperialUnit(usePrefs((p) => p.unit))
  return unitsOf(chosen, imperial)
}

export function unitsOf(chosen: 'auto' | 'C' | 'F', imperial: boolean) {
  const f = chosen === 'F' || (chosen === 'auto' && imperial)
  const temperatureUnit = f ? '°F' : '°C'
  const speedUnit = imperial ? 'ft/min' : 'm/s'
  /** °C as the number shown. */
  const shown = (c: number) => (f ? (c * 9) / 5 + 32 : c)
  /** A number typed as °C. */
  const celsius = (v: number) => (f ? ((v - 32) * 5) / 9 : v)
  return {
    imperial,
    temperatureUnit,
    speedUnit,
    shown,
    celsius,
    /** A note of the solver, written in English with "C", in the unit chosen. */
    note: (text: string) => (f ? text.replace(/(-?\d+(?:\.\d+)?) C\b/g, (_, c: string) => `${Math.round(shown(Number(c)) * 10) / 10} °F`) : text),
    temperature: (c: number, digits = 1) => `${number(shown(c), digits)} ${temperatureUnit}`,
    /** A difference of temperatures, signed. */
    difference: (k: number) => `${k > 0 ? '+' : ''}${number(f ? k * 1.8 : k)} ${temperatureUnit}`,
    speed: (ms: number) => (imperial ? `${Math.round(ms * 196.85)} ft/min` : `${number(ms, 2)} m/s`),
  }
}

export function TemperatureInput(props: { label: string; value: number | undefined; onChange: (celsius: number | undefined) => void; placeholder?: string }) {
  const units = useUnits()
  const value = props.value === undefined ? undefined : Math.round(units.shown(props.value) * 10) / 10
  return <NumberInput label={`${props.label} (${units.temperatureUnit})`} value={value} placeholder={props.placeholder} onChange={(v) => props.onChange(v === undefined ? undefined : units.celsius(v))} />
}

export function Badge({ basis }: { basis: Basis }) {
  const kind = basisKind(basis)
  const words = { measured: t('Measured'), configured: t('Configured'), estimated: t('Estimated'), entered: t('Entered'), simulated: t('Simulated') }
  return <span className={`flow-badge ${kind}`}>{words[kind]}</span>
}
