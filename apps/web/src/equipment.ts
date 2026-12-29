import type { ParametricKind } from '@opencalque/core'
import { msg } from './i18n'

/*
 * What the equipment palette (`EquipmentPalette.tsx`) offers: the devices among the parametric
 * objects in use, sorted into groups. Read from the registry, so a kind added by an extension
 * appears by itself: by its own name where it is listed here, else by the category it says.
 */

export const EQUIPMENT_GROUPS = [
  { id: 'climate', title: msg('Cooling and heating') },
  { id: 'fans', title: msg('Fans') },
  { id: 'network', title: msg('Rack and network') },
  { id: 'power', title: msg('Power') },
  { id: 'sensing', title: msg('Cameras and sensors') },
  { id: 'smart', title: msg('Smart home and access') },
] as const

export type EquipmentGroup = (typeof EQUIPMENT_GROUPS)[number]['id']

/** The built-in objects that are equipment although their category (electrical, heating) does not alone say which. */
const BY_KIND: Record<string, EquipmentGroup> = {
  'tech.ceilingfan': 'fans',
  'elec.fan': 'fans',
  'elec.board': 'power',
  'elec.socket': 'power',
  'elec.socket32': 'power',
  'elec.network': 'network',
  'elec.radiator': 'climate',
  'elec.thermostat': 'climate',
  'elec.motion': 'sensing',
  'elec.smoke': 'sensing',
}

const BY_CATEGORY: Record<string, EquipmentGroup> = {
  HVAC: 'climate',
  heating: 'climate',
  Fans: 'fans',
  Networking: 'network',
  Cabling: 'network',
  Power: 'power',
  Surveillance: 'sensing',
  Sensors: 'sensing',
  'Smart home': 'smart',
  'Access and alarm': 'smart',
}

/** The group a kind of object is listed in; null for what is not equipment. */
export function equipmentGroup(kind: Pick<ParametricKind, 'kind' | 'category' | 'drawnBy'>): EquipmentGroup | null {
  if (kind.drawnBy) return null
  if (kind.kind.startsWith('tech.fan.')) return 'fans'
  return BY_KIND[kind.kind] ?? BY_CATEGORY[kind.category ?? ''] ?? null
}

/** One thing the palette offers: a kind of object, or one of its ready configurations. */
export interface EquipmentItem {
  /** What it is remembered by among the recent ones. */
  key: string
  group: EquipmentGroup
  kind: ParametricKind
  label: string
  keywords?: string
  props?: Record<string, unknown>
}

export function equipmentItems(kinds: Iterable<ParametricKind>): EquipmentItem[] {
  return [...kinds].flatMap((kind): EquipmentItem[] => {
    const group = equipmentGroup(kind)
    if (!group) return []
    return [
      { key: kind.kind, group, kind, label: kind.label, keywords: kind.keywords },
      ...(kind.models ?? []).map((model) => ({ key: `${kind.kind}#${model.id}`, group, kind, label: model.label, keywords: model.keywords, props: model.props })),
    ]
  })
}

/** How many of the things taken last are kept. */
export const RECENT_EQUIPMENT = 6

/** The recent ones once `key` has been taken: it first, each once, no more than are kept. */
export const withRecent = (recent: readonly string[], key: string): string[] => [key, ...recent.filter((one) => one !== key)].slice(0, RECENT_EQUIPMENT)
