import { useMemo, useState } from 'react'
import { cableScheduleCsv, cableSchedule, cableTotals, cableWarnings, patchPanelReport, endpointName, type CableTotal } from '@opencalque/homeos/cables'
import { statusChoices, typeChoices, warningText, pathwayChoices } from '../cableWords'
import { registry } from '../extensions'
import { t, tn } from '../i18n'
import { usePrefs } from '../prefs'
import { useStore } from '../store'
import { imperialUnit } from '../units'
import { fileStem, saveFile } from './files'
import { Choice, Section, Table } from './parts'

export function CablesTab() {
  const doc = useStore((s) => s.doc)
  // Feet for every imperial unit, feet and inches too: a cable is not bought by the inch.
  const feet = imperialUnit(usePrefs((p) => p.unit))
  // A device with no name is called by its type, as the lists of the editor call it.
  const named = { kindName: (kind: string) => t(registry.parametric.get(kind)?.label ?? kind) }
  const [by, setBy] = useState<'byType' | 'byStatus' | 'byFloor' | 'byRoom' | 'byRack'>('byType')
  const [includePrivate, setIncludePrivate] = useState(false)
  const rows = useMemo(() => cableSchedule(doc, named), [doc])
  const totals = useMemo(() => cableTotals(doc, named), [doc])
  const panels = useMemo(() => patchPanelReport(doc, named), [doc])
  const warnings = useMemo(() => cableWarnings(doc), [doc])
  if (rows.length === 0 && panels.length === 0) return <p className="homeos-empty">{t('There are no cable runs yet. Close this window, press N and click from one device to another.')}</p>

  const length = (mm: number | null) => (mm === null ? '—' : feet ? `${(mm / 304.8).toFixed(1)} ft` : `${(mm / 1000).toFixed(1)} m`)
  const word = (choices: { value: string; label: string }[], value: string | null) => (value === null ? '—' : (choices.find((c) => c.value === value)?.label ?? value))
  const type = (value: string | null) => word(typeChoices(value ?? undefined), value)
  const status = (value: string | null) => word(statusChoices(value ?? undefined), value)
  const groupLabel = ({ label }: CableTotal) => {
    if (label === 'unspecified') return t('Not specified')
    if (label === 'No room') return t('No room')
    if (by === 'byType') return label.startsWith('custom: ') ? label.slice(8) : type(label)
    if (by === 'byStatus') return status(label)
    return label
  }
  const total = (row: CableTotal, label: string) => [label, row.cables, length(row.estimatedMm) + (row.partialCables ? ' +' : ''), length(row.measuredMm), length(row.purchaseMm) + (row.partialCables ? ' +' : ''), row.unresolvedCables || '']
  const end = (name: string | null, port: string | null, room: string | null) => (name === null ? '—' : [name + (port ? ` · ${port}` : ''), room].filter(Boolean).join(', '))

  return (
    <>
      <Section
        title={t('Cable schedule')}
        hint={t('Estimated lengths come from the drawn route and are not measurements. A dash means the value is not known.')}
        actions={
          <button className="pill" disabled={rows.length === 0} onClick={() => saveFile(cableScheduleCsv(doc, { unit: feet ? 'ft' : 'm', includePrivate, ...named }), `${fileStem(doc.name)}-cables.csv`)}>
            {t('Export CSV…')}
          </button>
        }
      >
        <label className="homeos-check">
          <input type="checkbox" checked={includePrivate} onChange={(e) => setIncludePrivate(e.target.checked)} />
          {t('Include the notes of cable runs in the export')}
        </label>
        <Table
          label={t('Cable schedule')}
          head={[t('Cable'), t('Cable type'), t('Status'), t('Pathway'), t('From'), t('To'), t('Floor'), t('Estimated'), t('Measured'), t('To buy')]}
          numeric={[7, 8, 9]}
          rows={rows.map((r) => [
            r.label + (r.count > 1 ? ` ×${r.count}` : ''),
            r.type === 'custom' && r.customType ? r.customType : type(r.type),
            status(r.status),
            word(pathwayChoices(r.pathway ?? undefined), r.pathway),
            end(r.from, r.fromPort, r.fromRoom),
            end(r.to, r.toPort, r.toRoom),
            r.floor,
            length(r.length.routedMm) + (r.length.routedMm !== null && r.length.partial ? ' +' : ''),
            length(r.length.measuredMm),
            length(r.length.purchaseMm) + (r.length.purchaseMm !== null && r.length.basis !== 'measured' && r.length.partial ? ' +' : ''),
          ])}
        />
      </Section>
      <Section title={t('Totals')} hint={t('“+” marks a lower bound: a height is missing. “Unknown length” counts cables left out of the sums.')}>
        <Choice
          label={t('Totals by')}
          value={by}
          onChange={(v) => setBy(v as typeof by)}
          options={[
            { value: 'byType', label: t('Cable type') },
            { value: 'byStatus', label: t('Status') },
            { value: 'byFloor', label: t('Floor') },
            { value: 'byRoom', label: t('Room') },
            { value: 'byRack', label: t('Rack') },
          ]}
        />
        <Table label={t('Totals')} head={['', t('Cables'), t('Estimated'), t('Measured'), t('To buy'), t('Unknown length')]} numeric={[1, 2, 3, 4, 5]} rows={[...totals[by].map((r) => total(r, groupLabel(r))), total(totals.all, t('All cables'))]} />
        {by === 'byRoom' && <p className="hint">{t('A cable counts once in each room it ends in, so rooms need not add up to the total.')}</p>}
      </Section>
      <Section title={t('Patch panels')}>
        {panels.length === 0 ? (
          <p className="hint">{t('No patch panel is placed.')}</p>
        ) : (
          <Table
            label={t('Patch panels')}
            head={[t('Patch panel'), t('Ports'), t('Used'), t('Free'), t('Ports in use'), t('Cables with no port')]}
            numeric={[1, 2, 3]}
            rows={panels.map((p) => [p.name, p.portsAssumed ? t('{n} (assumed)', { n: p.ports }) : p.ports, new Set(p.occupied.map((o) => o.port)).size, p.unassigned.length, p.occupied.map((o) => `${o.port}: ${o.cableId}`).join(', ') || '—', p.withoutPort.join(', ')])}
          />
        )}
      </Section>
      <Section title={tn(warnings.length, '{n} warning', '{n} warnings')}>
        {warnings.length === 0 ? (
          <p className="hint">{t('No warnings.')}</p>
        ) : (
          <ul className="homeos-list">
            {warnings.map((w, i) => (
              <li key={i}>
                <strong>{w.cableId}</strong> {warningText(w, (id) => endpointName(doc, id, named))}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  )
}
