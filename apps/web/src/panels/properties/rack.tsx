import { freeRackUnit, newId, nextRackUnit, rackAt, rackClashes, rackContents, rackSlot, rackSpec, rootOf, leavesOf, type Document, type NodeInput, type NodeOf, type ParametricKind } from '@opencalque/core'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ASSUMED_SERVER_W } from '@opencalque/homeos'
import { registry } from '../../extensions'
import { NumberInput } from '../../homeos/parts'
import { t } from '../../i18n'
import { Select } from '../../Select'
import { apply, select, useStore } from '../../store'
import { IconButton, labelOf } from '../../ui'
import { toast } from '../../windows'

/*
 * A rack in Properties: what is in its units as seen from the front, the lowest at the bottom, where
 * equipment is added, moved, and removed; and, on a device, the rack it is in. Nothing is put where
 * something else is. A device is in a rack by where it is (`racks.ts`): all that is written is the
 * device itself and the unit it starts at (`rackU`), the rest following (`rackFollowOps`).
 */

type Item = NodeOf<'parametric'>

/** How tall a unit is drawn, in CSS pixels (`.rack-unit` in styles.css, as tall). */
const ROW = 18

/** The kinds that go in a rack, as they are offered. */
const rackKinds = (): ParametricKind[] => [...registry.parametric.values()].filter((kind) => kind.racked)

/** How many units a kind takes as it comes. */
const unitsOf = (kind: ParametricKind) => Math.max(1, Math.floor(Number(registry.resolveProps(kind, {})[kind.racked!.units]) || 1))

/** The patch that gives a racked device another unit. */
const atUnit = (device: Item, u: number) => ({ props: { ...device.props, [registry.parametric.get(device.kind)!.racked!.at]: u } })

/** The watts a device states, 0 for none; null when its kind has no watts to state. */
function wattsOf(device: Item): number | null {
  const kind = registry.parametric.get(device.kind)!
  return kind.params.some((p) => p.key === 'watts') ? Math.max(0, Number(registry.resolveProps(kind, device.props).watts) || 0) : null
}

/** What is said of a device's heat beside it in the front view, as the flow simulation takes it (`readFlowModel`). */
function heatText(device: Item): string | null {
  const watts = wattsOf(device)
  if (watts === null) return null
  if (watts > 0) return t('{watts} W', { watts })
  return device.kind === 'tech.server' ? t('{watts} W assumed', { watts: ASSUMED_SERVER_W }) : t('no watts')
}

/** Gives a racked device unit `u`, unless something else is there or it would stick out of the rack: then says so. */
function moveTo(rack: Item, device: Item, u: number): void {
  const doc = useStore.getState().doc
  const slot = rackSlot(device, registry)!
  const units = rackSpec(rack, registry)!.units
  if (u < 1 || u + slot.size - 1 > units) return toast(t('It does not fit there: the rack has {n} units', { n: units }))
  const clash = rackClashes(doc, rack, registry, device.id, u, slot.size)[0]
  if (clash) return toast(t('{name} is already in that unit', { name: labelOf(doc, clash) }))
  apply([{ op: 'update_node', id: device.id, patch: atUnit(device, u) }])
}

/** Adds a new device of `kind` to a rack, from unit `at` when given and free, else at the lowest free units. */
function addTo(rack: Item, kind: ParametricKind, at: number | null): string | undefined {
  const doc = useStore.getState().doc
  const size = unitsOf(kind)
  const units = rackSpec(rack, registry)!.units
  const there = at !== null && at + size - 1 <= units && rackClashes(doc, rack, registry, null, at, size).length === 0
  if (at !== null && !there) return void toast(t('There is no room for it from U{u}: it takes {n} units', { u: at, n: size }))
  const u = at ?? freeRackUnit(doc, rack, registry, size)
  if (u === null) return void toast(t('The rack is full: nothing this size fits'))
  const id = newId('n')
  apply([{ op: 'add_node', node: { id, type: 'parametric', parent: rack.parent, ...(rack.layer ? { layer: rack.layer } : {}), kind: kind.kind, props: { [kind.racked!.at]: u }, x: rack.x, y: rack.y } as NodeInput }])
  return id
}

/** What lies in a rack's footprint with no unit of its own (put there with no room, or given unit 0). */
function looseIn(doc: Document, rack: Item): Item[] {
  return leavesOf(doc, rootOf(doc, rack.id)!.id).filter((n): n is Item => n.type === 'parametric' && rackSlot(n, registry)?.u === 0 && rackAt(doc, n, registry)?.id === rack.id)
}

/** The units a thing takes, as said beside it: "U3" or "U3–4". */
const span = (u: number, size: number) => (size > 1 ? `U${u}–${u + size - 1}` : `U${u}`)

export function RackFront({ rack }: { rack: Item }) {
  const doc = useStore((s) => s.doc)
  const [chosen, setChosen] = useState<number | null>(null)
  const [drag, setDrag] = useState<{ id: string; u: number } | null>(null)
  const press = useRef<{ id: string; y: number; u: number; moved: boolean } | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const [added, setAdded] = useState<string | null>(null)
  // A tall rack scrolls in a box of its own, from unit 1 where equipment goes first; what is added is brought into view.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [])
  useEffect(() => {
    if (added) scroller.current?.querySelector(`[data-rack-id="${CSS.escape(added)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [added])
  /** Selects a device, its fields shown from the top. */
  const open = (id: string) => {
    for (let el: HTMLElement | null = scroller.current; el; el = el.parentElement) if (el.scrollTop > 0) el.scrollTop = 0
    select([id])
  }
  const spec = rackSpec(rack, registry)
  if (!spec) return null
  const { units } = spec
  const held = rackContents(doc, rack, registry)
  const taken = new Set(held.flatMap(({ u, size }) => Array.from({ length: size }, (_, i) => u + i)))
  const used = [...taken].filter((u) => u <= units).length
  const unit = chosen !== null && chosen <= units && !taken.has(chosen) ? chosen : null
  const loose = looseIn(doc, rack)
  const dragged = drag && held.find((c) => c.node.id === drag.id)
  const clashes = dragged && rackClashes(doc, rack, registry, dragged.node.id, drag.u, dragged.size).length > 0
  return (
    <div className="rack-front">
      <p className="hint">{t('{used} of {units} units used. Seen from the front, unit 1 at the bottom. Drag a device to another unit.', { used, units })}</p>
      <div className="field">
        <span>{unit === null ? t('Add') : t('Add at U{u}', { u: unit })}</span>
        <Select
          value=""
          placeholder={t('Equipment…')}
          aria-label={t('Add equipment to the rack')}
          options={rackKinds().map((kind) => ({ value: kind.kind, label: `${t(kind.label)} (${unitsOf(kind)} U)` }))}
          onChange={(key) => {
            const kind = registry.parametric.get(key)
            if (kind) setAdded(addTo(rack, kind, unit) ?? null)
            setChosen(null)
          }}
        />
      </div>
      <div ref={scroller} className="rack-scroll">
      <div className="rack-units" style={{ height: units * ROW }} role="list" aria-label={t('Rack front view')}>
        {Array.from({ length: units }, (_, i) => i + 1).map((u) => (
          <button
            key={u}
            type="button"
            className={`rack-unit${unit === u ? ' chosen' : ''}`}
            style={{ bottom: (u - 1) * ROW }}
            disabled={taken.has(u)}
            aria-label={t('Unit {u}, empty', { u })}
            aria-pressed={unit === u}
            onClick={() => setChosen(unit === u ? null : u)}
          >
            <span>{u}</span>
          </button>
        ))}
        {held.map(({ node, u, size }) => {
          const name = labelOf(doc, node)
          const clash = u + size - 1 > units || rackClashes(doc, rack, registry, node.id, u, size).length > 0
          const up = nextRackUnit(doc, rack, registry, node, 1)
          const down = nextRackUnit(doc, rack, registry, node, -1)
          return (
            <div
              key={node.id}
              role="listitem"
              data-rack-item={node.kind}
              data-rack-id={node.id}
              data-rack-u={u}
              className={`rack-item${clash ? ' clash' : ''}${drag?.id === node.id ? ' dragged' : ''}`}
              style={{ bottom: (u - 1) * ROW, height: size * ROW }}
              title={`${name}, ${span(u, size)}`}
              onPointerDown={(e) => {
                if ((e.target as Element).closest('.icon-button')) return
                e.currentTarget.setPointerCapture(e.pointerId)
                press.current = { id: node.id, y: e.clientY, u, moved: false }
              }}
              onPointerMove={(e) => {
                const from = press.current
                if (!from || from.id !== node.id) return
                if (!from.moved && Math.abs(e.clientY - from.y) < 4) return
                from.moved = true
                // Down the screen is down the rack.
                setDrag({ id: node.id, u: Math.max(1, Math.min(units - size + 1, from.u - Math.round((e.clientY - from.y) / ROW))) })
              }}
              onPointerUp={() => {
                const from = press.current
                press.current = null
                if (!from || from.id !== node.id) return
                const to = drag
                setDrag(null)
                if (!from.moved) return open(node.id)
                if (to && to.u !== u) moveTo(rack, node, to.u)
              }}
              onPointerCancel={() => {
                press.current = null
                setDrag(null)
              }}
            >
              <button type="button" className="rack-item-name" onClick={(e) => e.detail === 0 && open(node.id)}>
                <span>{name}</span>
                <em>{[span(u, size), heatText(node)].filter(Boolean).join(' · ')}</em>
              </button>
              <IconButton title={t('Move up')} disabled={up === null} onClick={() => up !== null && moveTo(rack, node, up)}>
                <ChevronUp size={13} />
              </IconButton>
              <IconButton title={t('Move down')} disabled={down === null} onClick={() => down !== null && moveTo(rack, node, down)}>
                <ChevronDown size={13} />
              </IconButton>
              <IconButton title={t('Remove from the drawing')} onClick={() => apply([{ op: 'remove_node', id: node.id }])}>
                <X size={13} />
              </IconButton>
            </div>
          )
        })}
        {dragged && <div className={`rack-ghost${clashes ? ' clash' : ''}`} style={{ bottom: (drag.u - 1) * ROW, height: dragged.size * ROW }} />}
      </div>
      </div>
      {held.some(({ node }) => wattsOf(node) !== null) && (
        <div className="rack-heat">
          <p className="hint">{t('Watts of each device, all given off as heat. A server that states none is taken to draw {watts} W (assumed).', { watts: ASSUMED_SERVER_W })}</p>
          {held.map(({ node, u, size }) => {
            const watts = wattsOf(node)
            if (watts === null) return null
            const name = labelOf(doc, node)
            return (
              <div key={node.id} className="field">
                <span title={`${name}, ${span(u, size)}`}>{`${span(u, size)} ${name}`}</span>
                <NumberInput
                  bare
                  label={t('{name}: watts', { name: `${name} ${span(u, size)}` })}
                  value={watts > 0 ? watts : undefined}
                  placeholder={node.kind === 'tech.server' ? t('{watts} W assumed', { watts: ASSUMED_SERVER_W }) : t('No watts: no heat')}
                  onChange={(value) => apply([{ op: 'update_node', id: node.id, patch: { props: { ...node.props, watts: Math.max(0, value ?? 0) } } }])}
                />
              </div>
            )
          })}
        </div>
      )}
      {loose.map((node) => {
        const free = freeRackUnit(doc, rack, registry, rackSlot(node, registry)!.size)
        return (
          <div key={node.id} className="field">
            <span>{t('Not mounted')}</span>
            <div className="rack-loose">
              <button type="button" className="text-button" onClick={() => select([node.id])}>
                {labelOf(doc, node)}
              </button>
              <button type="button" className="text-button" disabled={free === null} onClick={() => free !== null && moveTo(rack, node, free)}>
                {t('Mount')}
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** On a device that goes in racks: the rack it is in, or the racks of its page it can be put in. */
export function RackedIn({ device }: { device: Item }) {
  const doc = useStore((s) => s.doc)
  const slot = rackSlot(device, registry)
  if (!slot) return null
  const rack = slot.u >= 1 ? rackAt(doc, device, registry) : null
  if (rack) {
    const up = nextRackUnit(doc, rack, registry, device, 1)
    const down = nextRackUnit(doc, rack, registry, device, -1)
    return (
      <div className="field">
        <span>{t('In rack')}</span>
        <div className="rack-loose">
          <button type="button" className="text-button" onClick={() => select([rack.id])}>
            {labelOf(doc, rack)} · {span(slot.u, slot.size)}
          </button>
          <IconButton title={t('Move up')} disabled={up === null} onClick={() => up !== null && moveTo(rack, device, up)}>
            <ChevronUp size={13} />
          </IconButton>
          <IconButton title={t('Move down')} disabled={down === null} onClick={() => down !== null && moveTo(rack, device, down)}>
            <ChevronDown size={13} />
          </IconButton>
        </div>
      </div>
    )
  }
  const root = rootOf(doc, device.id)
  const racks = root ? leavesOf(doc, root.id).filter((n): n is Item => n.type === 'parametric' && !!rackSpec(n, registry)) : []
  if (racks.length === 0) return <p className="hint">{t('Place an equipment rack and drag this onto it to mount it.')}</p>
  return (
    <div className="field">
      <span>{t('Mount in')}</span>
      <Select
        value=""
        placeholder={t('A rack…')}
        aria-label={t('Mount in')}
        options={racks.map((n, i) => ({ value: n.id, label: racks.length > 1 ? `${labelOf(doc, n)} ${i + 1}` : labelOf(doc, n) }))}
        onChange={(id) => {
          const now = useStore.getState().doc
          const to = now.nodes[id] as Item
          const u = freeRackUnit(now, to, registry, slot.size)
          if (u === null) return toast(t('The rack is full: nothing this size fits'))
          apply([{ op: 'update_node', id: device.id, patch: { x: to.x, y: to.y, ...atUnit(device, u) } }])
        }}
      />
    </div>
  )
}
