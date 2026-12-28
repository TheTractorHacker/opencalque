import { leavesOf, rootOf, type Cable, type Document, type NodeOf } from '@opencalque/core'
import { cableLength, cableRuns, cableWarnings, isCableDevice, updateCableRunOps, type CableRun } from '@opencalque/homeos/cables'
import { Plus, TriangleAlert, X } from 'lucide-react'
import { pathwayChoices, statusChoices, typeChoices, warningText } from '../../cableWords'
import { t } from '../../i18n'
import { Select } from '../../Select'
import { apply, useStore } from '../../store'
import { toast } from '../../windows'
import { Field, IconButton, labelOf } from '../../ui'
import { formatLength } from '../../units'

/*
 * What a cable run is, in Properties: its cable's data, what it runs from and to, and what is worked
 * out of them, each length said as an estimate or as not known. The sums are HomeOS's
 * (`packages/homeos/src/cables.ts`); changes go through `updateCableRunOps`.
 */

type Change = { [K in keyof Cable]?: Cable[K] | null }

function write(node: NodeOf<'polyline'>, cable: Change, points?: NodeOf<'polyline'>['points']): void {
  try {
    apply(updateCableRunOps(useStore.getState().doc, node.id, { cable, points }).ops)
  } catch (error) {
    toast((error as Error).message)
  }
}

/** A device as the lists and warnings call it: its name or its kind's, and its asset ID when it has one. */
function deviceName(doc: Document, id: string): string {
  const device = doc.nodes[id]
  if (!device) return t('(no longer in the drawing)')
  const asset = device.type === 'parametric' ? device.props.assetId : undefined
  return typeof asset === 'string' && asset ? `${labelOf(doc, device)} ${asset}` : labelOf(doc, device)
}

/** One end of the run: the device it is on and the port there. Choosing a device brings the end of the route to it. */
function End({ node, side }: { node: NodeOf<'polyline'>; side: 'from' | 'to' }) {
  const doc = useStore((s) => s.doc)
  const end = node.cable![side]
  const root = rootOf(doc, node.id)?.id
  const devices = root ? leavesOf(doc, root).filter((n) => n.type === 'parametric' && isCableDevice(n)) : []
  const named = (id: string) => deviceName(doc, id)
  // Devices of one name are told apart by where they are in the list.
  const names = devices.map((d) => named(d.id))
  const options = devices.map((d, i) => ({ value: d.id, label: names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : `${names[i]} (${names.slice(0, i + 1).filter((n) => n === names[i]).length})` }))
  if (end && !options.some((o) => o.value === end.node)) options.push({ value: end.node, label: named(end.node) })
  const choose = (id: string) => {
    if (!id) return write(node, { [side]: null })
    const device = doc.nodes[id]
    const points = [...node.points]
    if (device?.type === 'parametric' && device.parent === node.parent) points[side === 'from' ? 0 : points.length - 1] = { x: device.x, y: device.y }
    write(node, { [side]: { node: id } }, points)
  }
  return (
    <>
      <div className="field">
        <span>{side === 'from' ? t('From') : t('To')}</span>
        <Select aria-label={side === 'from' ? t('From') : t('To')} value={end?.node ?? ''} options={[{ value: '', label: t('Not connected') }, ...options]} onChange={choose} />
      </div>
      {end && (
        <div className="field-nest">
          <Field key={`${node.id}-${side}`} label={t('Port')} optional value={end.port ?? ''} onCommit={(port?: string) => write(node, { [side]: port?.trim() ? { node: end.node, port: port.trim() } : { node: end.node } })} />
        </div>
      )}
    </>
  )
}

/** The vertical runs: at which point of the route, and how long. */
function Drops({ node }: { node: NodeOf<'polyline'> }) {
  const drops = node.cable!.drops ?? []
  const set = (next: NonNullable<Cable['drops']>) => write(node, { drops: next.length > 0 ? next : null })
  const points = node.points.map((_, i) => ({ value: String(i), label: t('Point {n}', { n: i + 1 }) }))
  return (
    <>
      <div className="field">
        <span>{t('Drops')}</span>
        <button className="text-button" onClick={() => set([...drops, { at: node.points.length - 1, length: 1000 }])}>
          <Plus size={13} aria-hidden /> {t('Add a drop')}
        </button>
      </div>
      {drops.map((drop, i) => (
        <div className="cable-drop" key={i}>
          <Select aria-label={t('Point of the drop')} value={String(drop.at)} options={points} onChange={(at) => set(drops.map((d, j) => (j === i ? { ...d, at: Number(at) } : d)))} />
          <Field label={t('Drop length')} numeric length min={0} value={drop.length} onCommit={(length: number) => length >= 0 && set(drops.map((d, j) => (j === i ? { ...d, length } : d)))} />
          <IconButton title={t('Remove the drop')} onClick={() => set(drops.filter((_, j) => j !== i))}>
            <X size={13} />
          </IconButton>
        </div>
      ))}
    </>
  )
}

/** A length worked out; what is not known says so, never zero. */
function Worked({ label, mm, atLeast }: { label: string; mm: number | null; atLeast?: boolean }) {
  const value = mm === null ? t('Not known') : atLeast ? t('at least {value}', { value: formatLength(mm) }) : formatLength(mm)
  return <Field label={label} readOnly value={value} onCommit={() => {}} />
}

export function CableSettings({ node }: { node: NodeOf<'polyline'> }) {
  const doc = useStore((s) => s.doc)
  const cable = node.cable!
  const run: CableRun = cableRuns(doc).find((r) => r.id === node.id)!
  const length = cableLength(doc, run)
  const warnings = cableWarnings(doc).filter((w) => w.runId === node.id)
  const select = (label: string, value: string, options: { value: string; label: string }[], onChange: (value: string) => void) => (
    <div className="field">
      <span>{label}</span>
      <Select aria-label={label} value={value} options={options} onChange={onChange} />
    </div>
  )
  // A field left empty takes its property away.
  const optional = (key: 'measuredLength' | 'serviceLoop' | 'waste', label: string, asLength: boolean) => (
    <Field key={`${node.id}-${key}`} label={label} numeric length={asLength} optional min={0} suffix={asLength ? undefined : '%'} value={cable[key] ?? ''} onCommit={(v?: number) => (v === undefined || v >= 0) && write(node, { [key]: v === undefined || (key === 'measuredLength' && v === 0) ? null : v })} />
  )
  return (
    <>
      <Field key={`${node.id}-id`} label={t('Cable ID')} value={cable.id} onCommit={(id: string) => id.trim() && write(node, { id: id.trim() })} />
      {select(t('Cable type'), cable.type ?? '', typeChoices(cable.type), (type) => write(node, { type }))}
      {cable.type === 'custom' && (
        <div className="field-nest">
          <Field key={`${node.id}-custom`} label={t('Cable name')} optional value={cable.customType ?? ''} onCommit={(v?: string) => write(node, { customType: v?.trim() || null })} />
        </div>
      )}
      <Field key={`${node.id}-count`} label={t('Cables')} numeric min={1} value={cable.count ?? 1} onCommit={(n: number) => Number.isInteger(n) && n >= 1 && n <= 1000 && write(node, { count: n === 1 ? null : n })} />
      {select(t('Status'), cable.status ?? '', statusChoices(cable.status), (status) => write(node, { status }))}
      {select(t('Pathway'), cable.pathway ?? 'unknown', pathwayChoices(cable.pathway), (pathway) => write(node, { pathway }))}
      <End node={node} side="from" />
      <End node={node} side="to" />
      <Drops node={node} />
      {optional('measuredLength', t('Measured'), true)}
      {optional('serviceLoop', t('Service loop'), true)}
      {optional('waste', t('Waste'), false)}
      <Field key={`${node.id}-notes`} label={t('Notes')} multiline value={cable.notes ?? ''} onCommit={(v: string) => write(node, { notes: v.trim() ? v : null })} />
      <p className="hint">{t('Estimated from the plan and the drops:')}</p>
      <Worked label={t('Horizontal')} mm={length.horizontalMm} />
      <Worked label={t('Vertical')} mm={length.verticalMm} atLeast={length.partial} />
      <Worked label={t('Routed')} mm={length.routedMm} atLeast={length.partial} />
      <Worked label={t('To buy')} mm={length.purchaseMm} atLeast={length.partial && length.basis === 'estimated'} />
      <p className="hint">{length.basis === 'measured' ? t('What to buy is worked from the measured length, waste added, for every cable of the run.') : t('What to buy is the estimated route and the service loop, waste added, for every cable of the run.')}</p>
      {warnings.length > 0 && (
        <ul className="cable-warnings" aria-label={t('Warnings')}>
          {warnings.map((warning, i) => (
            <li key={i}>
              <TriangleAlert size={13} aria-hidden /> <span>{warningText(warning, (id) => deviceName(doc, id))}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  )
}
