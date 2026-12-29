import { add, faceFrame, flipThroughOps, hostWall, isEndFace, leavesOf, mountAt, mountedOn, mountOf, offSill, openingSpan, roomAt, rootOf, scale, windowOfUnit, type Document, type NodeOf } from '@opencalque/core'
import { registry } from '../../extensions'
import { t } from '../../i18n'
import { Select } from '../../Select'
import { apply, select, useStore } from '../../store'
import { labelOf } from '../../ui'
import { formatLength } from '../../units'

/*
 * A unit that goes through a wall (a window air conditioner) in Properties: the window it is in,
 * which way its front faces, and putting it in a window or turning it over without dragging.
 */

type Item = NodeOf<'parametric'>

/** Whether the front of a unit on a wall looks into a room, out of the house, or neither can be told. */
function facing(doc: Document, unit: Item): 'indoors' | 'outdoors' | null {
  const on = mountedOn(doc, unit, registry)
  if (!on || isEndFace(on.face)) return null
  const room = (face: 'left' | 'right') => {
    const { at, out } = faceFrame(on.wall, face, on.along)
    return roomAt(doc, unit.parent, add(at, scale(out, 50))) !== null
  }
  const [mine, other] = [room(on.face as 'left' | 'right'), room(on.face === 'left' ? 'right' : 'left')]
  return mine === other ? null : mine ? 'indoors' : 'outdoors'
}

/** The windows of the unit's page that are in a wall. */
function windowsBeside(doc: Document, unit: Item): Item[] {
  const root = rootOf(doc, unit.id)
  return root ? leavesOf(doc, root.id).filter((n): n is Item => n.type === 'parametric' && !!registry.parametric.get(n.kind)?.sill && !!hostWall(doc, n, registry)) : []
}

/** Puts a unit in the middle of a window; it then goes to the sill, facing indoors (`throughFollowOps`). */
function putIn(unit: Item, window: Item): void {
  const doc = useStore.getState().doc
  const wall = hostWall(doc, window, registry)
  const span = openingSpan(window, registry)
  const mount = mountOf(unit, registry)
  if (!wall || !span || !mount) return
  const dx = wall.b.x - wall.a.x
  const dy = wall.b.y - wall.a.y
  const along = (((span[0].x + span[1].x) / 2 - wall.a.x) * dx + ((span[0].y + span[1].y) / 2 - wall.a.y) * dy) / Math.hypot(dx, dy)
  const at = mountAt(unit, mount, wall, 'right', along)
  apply([{ op: 'update_node', id: unit.id, patch: { x: at.x, y: at.y, rotation: at.rotation } }])
}

/** The units of the drawing that are in a window and not on its sill, with what puts each there. */
function offTheirSills(doc: Document, unit: Item): { id: string; z: number }[] {
  const root = rootOf(doc, unit.id)
  return (root ? leavesOf(doc, root.id) : []).flatMap((n) => {
    const z = n.type === 'parametric' ? offSill(doc, n, registry) : null
    return z === null ? [] : [{ id: n.id, z }]
  })
}

const sit = (units: { id: string; z: number }[]) => apply(units.map(({ id, z }) => ({ op: 'update_node', id, patch: { z } })))

export function ThroughUnit({ unit }: { unit: Item }) {
  const doc = useStore((s) => s.doc)
  const on = mountedOn(doc, unit, registry)
  const held = windowOfUnit(doc, unit, registry)
  const front = facing(doc, unit)
  const kind = registry.parametric.get(unit.kind)!
  const width = Number(kind.through!(registry.resolveProps(kind, unit.props)).width) || 0
  const windows = held ? [] : windowsBeside(doc, unit)
  const off = held ? offTheirSills(doc, unit) : []
  const mine = off.find((u) => u.id === unit.id)
  return (
    <div className="through-unit">
      {held ? (
        <div className="field">
          <span>{t('In window')}</span>
          <button type="button" className="text-button" onClick={() => select([held.window.id])}>
            {labelOf(doc, held.window)}
          </button>
        </div>
      ) : (
        <p className="hint">{on ? t('It goes through the wall, in no window. Drag it onto a window to sit it on the sill.') : t('It is in no window or wall, so its heat stays in the room. Drag it onto a window.')}</p>
      )}
      {held && mine && (
        <>
          <p className="hint">{t('It is not on the sill: its underside is {height} above the floor, the sill {sill}.', { height: formatLength(held.sill + (unit.z ?? mountOf(unit, registry)!.height ?? 0) - mine.z), sill: formatLength(held.sill) })}</p>
          <button type="button" className="text-button" onClick={() => sit([mine])}>
            {t('Sit on the sill')}
          </button>
          {off.length > 1 && (
            <button type="button" className="text-button" onClick={() => sit(off)}>
              {t('Sit all {n} units on their sills', { n: off.length })}
            </button>
          )}
        </>
      )}
      {front === 'outdoors' && <p className="hint">{t('Its front is outdoors and its hot end is in the room, so it heats the room. Turn it around.')}</p>}
      {held && width > held.to - held.from && <p className="hint">{t('The unit is wider than this window: it cuts into the wall beside it.')}</p>}
      {windows.length > 0 && (
        <div className="field">
          <span>{t('Put in window')}</span>
          <Select
            value=""
            placeholder={t('A window…')}
            aria-label={t('Put in window')}
            options={windows.map((n, i) => ({ value: n.id, label: n.name ?? `${labelOf(doc, n)} ${i + 1}` }))}
            onChange={(id) => putIn(unit, useStore.getState().doc.nodes[id] as Item)}
          />
        </div>
      )}
      {on && !isEndFace(on.face) && (
        <div className="field">
          <span>{front === 'indoors' ? t('Front indoors') : front === 'outdoors' ? t('Front outdoors') : t('Front')}</span>
          <button type="button" className="text-button" title={t('Turn it to the other side of the wall')} onClick={() => apply(flipThroughOps(useStore.getState().doc, unit, registry))}>
            {t('Turn around')}
          </button>
        </div>
      )}
    </div>
  )
}
