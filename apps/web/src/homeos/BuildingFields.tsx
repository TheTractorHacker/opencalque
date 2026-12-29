import { useState } from 'react'
import { AIR_LEAKAGE, DEFAULTS, ENVELOPE_PRESETS, leakageOf, type AirLeakage, type Scenario } from '@opencalque/homeos/scenario'
import { t } from '../i18n'
import { Check } from './flow/controls'
import { Choice, NumberInput } from './parts'
import { PRESETS } from './words'

/* How the building holds heat and air: the same choices for the estimate and the flow simulation. */

export function BuildingFields({ scenario, change }: { scenario: Scenario | undefined; change: (path: string, value: unknown) => void }) {
  const ach = scenario?.infiltrationAch ?? DEFAULTS.infiltrationAch
  const [custom, setCustom] = useState(false)
  const level = custom ? 'custom' : leakageOf(ach)
  const names: Record<AirLeakage, string> = { tight: t('Tight'), average: t('Average'), leaky: t('Somewhat leaky'), veryLeaky: t('Very leaky') }
  return (
    <>
      <Choice label={t('Insulation')} value={scenario?.envelope?.preset ?? DEFAULTS.preset} onChange={(v) => change('envelope.preset', v)} options={Object.keys(ENVELOPE_PRESETS).map((value) => ({ value, label: t(PRESETS[value]) }))} />
      <Choice
        label={t('Air leakage')}
        value={level}
        onChange={(v) => {
          setCustom(v === 'custom')
          if (v !== 'custom') change('infiltrationAch', AIR_LEAKAGE[v as AirLeakage])
        }}
        options={[...(Object.keys(AIR_LEAKAGE) as AirLeakage[]).map((k) => ({ value: k, label: `${names[k]} (${AIR_LEAKAGE[k].toFixed(1)})` })), { value: 'custom', label: t('Custom') }]}
      />
      {level === 'custom' && <NumberInput label={t('Air changes per hour')} value={scenario?.infiltrationAch} onChange={(v) => change('infiltrationAch', v)} placeholder={t('default {value}', { value: DEFAULTS.infiltrationAch })} />}
      <p className="hint">{t('Air changes per hour with outdoor air. The four levels are rules of thumb, not a test of your home.')}</p>
      <Check label={t('Manufactured home or raised floor (outdoor air under the floor)')} checked={scenario?.envelope?.floorExposed ?? DEFAULTS.floorExposed} onChange={(on) => change('envelope.floorExposed', on)} />
    </>
  )
}
