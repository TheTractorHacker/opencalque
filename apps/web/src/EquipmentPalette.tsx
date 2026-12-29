import { useMemo, useState } from 'react'
import { ChevronLeft, Server } from 'lucide-react'
import { carry } from './carry'
import { equipmentItems, EQUIPMENT_GROUPS, withRecent, type EquipmentItem } from './equipment'
import { registry, useExtensions } from './extensions'
import { t } from './i18n'
import { PanelSearch, SearchToggle } from './panelHead'
import { parametricPicture } from './pictures'
import { setPrefs, usePrefs } from './prefs'
import { objectWords, searchable } from './search'
import { setTool, useStore } from './store'
import { IconButton } from './ui'

/** Whether two sets of properties set the same things. */
const sameProps = (a: Record<string, unknown> = {}, b: Record<string, unknown> = {}) => Object.keys({ ...a, ...b }).every((key) => a[key] === b[key])

/** Puts a thing of the palette on the pointer: each click on the plan places one, until Escape. */
function take(item: EquipmentItem, carried?: boolean): void {
  setPrefs({ recentEquipment: withRecent(usePrefs.getState().recentEquipment, item.key) })
  setTool('place', { type: 'parametric', kind: item.kind.kind, ...(item.props ? { props: item.props } : {}), carried })
}

/** The equipment palette: the devices by group, with their pictures, floating at the side of the drawing while they are placed. */
export function EquipmentPalette() {
  const shown = usePrefs((p) => p.showEquipment)
  // Put away, its name stays at the side of the drawing: an icon in the toolbar alone was not found.
  return shown ? (
    <Palette />
  ) : (
    <button type="button" className="equipment-show" title={t('Equipment: air conditioning, fans, racks, power, cameras and sensors')} aria-expanded={false} onClick={() => setPrefs({ showEquipment: true })}>
      <Server size={15} />
      {t('Equipment')}
    </button>
  )
}

function Palette() {
  const version = useExtensions((s) => s.version)
  const recent = usePrefs((p) => p.recentEquipment)
  // What is on the pointer, to light its card.
  const placing = useStore((s) => (s.tool === 'place' && s.placing?.type === 'parametric' ? s.placing : null))
  const [searching, setSearching] = useState(false)
  const [search, setSearch] = useState('')

  const items = useMemo(() => equipmentItems(registry.parametric.values()), [version])
  // A camera is pictured without the view it casts, which would leave the camera itself a speck.
  const pictures = useMemo(
    () => new Map(items.map((item) => [item.key, parametricPicture(item.kind, item.kind.params.some((p) => p.key === 'showView') ? { ...item.props, showView: false } : item.props)])),
    [items],
  )

  const words = searchable(search).split(/\s+/).filter(Boolean)
  const titles = Object.fromEntries(EQUIPMENT_GROUPS.map((group) => [group.id, t(group.title)]))
  const found = items.filter((item) => words.every((word) => searchable(`${objectWords(item.label, item.keywords)} ${titles[item.group]}`).includes(word)))
  const groups = [
    // The ones taken last come first, while nothing is searched for.
    { id: 'recent', title: t('Recent'), items: words.length > 0 ? [] : recent.flatMap((key) => items.find((item) => item.key === key) ?? []) },
    ...EQUIPMENT_GROUPS.map((group) => ({ id: group.id as string, title: titles[group.id], items: found.filter((item) => item.group === group.id) })),
  ].filter((group) => group.items.length > 0)

  const closeSearch = () => {
    setSearch('')
    setSearching(false)
  }
  return (
    <aside className="equipment-palette" aria-label={t('Equipment')}>
      <header>
        <h2>{t('Equipment')}</h2>
        <SearchToggle open={searching} onToggle={(open) => (open ? setSearching(true) : closeSearch())} label={t('Search the equipment')} />
        <IconButton title={t('Hide the equipment palette')} onClick={() => setPrefs({ showEquipment: false })}>
          <ChevronLeft size={15} />
        </IconButton>
      </header>
      {/* Enter takes the first thing found. */}
      <div
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || found.length === 0 || words.length === 0) return
          take(found[0])
          ;(e.target as HTMLElement).blur()
        }}
      >
        <PanelSearch open={searching} value={search} onChange={setSearch} onClose={closeSearch} placeholder={t('Search the equipment…')} />
      </div>
      <p className="hint">{placing ? t('Click the plan to place it, again for another. Esc ends.') : t('Pick one, then click on the plan.')}</p>
      <div className="equipment-list">
        {groups.map((group) => (
          <section key={group.id} aria-label={group.title}>
            <h3>{group.title}</h3>
            <div className="equipment-grid">
              {group.items.map((item) => (
                // Not a button: one is left alone by `carry`, which drags the card onto the plan.
                <div
                  key={item.key}
                  role="button"
                  tabIndex={0}
                  className={`equipment-card${placing?.kind === item.kind.kind && sameProps(placing.props, item.props) ? ' active' : ''}`}
                  aria-pressed={placing?.kind === item.kind.kind && sameProps(placing.props, item.props)}
                  title={t(item.label)}
                  onClick={() => take(item)}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter') return
                    // Enter takes it, and is not the canvas's Enter too.
                    e.stopPropagation()
                    take(item)
                  }}
                  // Dragged, it is put down where it is let go.
                  onPointerDown={(e) => carry(e, (carried) => take(item, carried))}
                  onDragStart={(e) => e.preventDefault()}
                >
                  {pictures.get(item.key) ? <img src={pictures.get(item.key)} alt="" draggable={false} /> : <span />}
                  <span>{t(item.label)}</span>
                </div>
              ))}
            </div>
          </section>
        ))}
        {groups.length === 0 && <p className="hint">{t('Nothing matches.')}</p>}
      </div>
    </aside>
  )
}
