import { CABLE_PATHWAYS, CABLE_STATUSES, CABLE_TYPES, type CableWarning, type WarningCode } from '@opencalque/homeos/cables'
import { msg, t } from './i18n'
import { formatLength } from './units'

/* The words of a cable run's choices and warnings, whose codes and sentences come from HomeOS in English. */

const TYPES: Record<(typeof CABLE_TYPES)[number], string> = { Cat5e: 'Cat5e', Cat6: 'Cat6', Cat6A: 'Cat6A', fiber: msg('Optical fibre'), coax: msg('Coaxial cable'), alarm: msg('Alarm cable'), audio: msg('Audio cable'), custom: msg('Custom') }
const STATUSES: Record<(typeof CABLE_STATUSES)[number], string> = { planned: msg('Planned'), installed: msg('Installed'), tested: msg('Tested'), failed: msg('Failed'), retired: msg('Retired') }
const PATHWAYS: Record<(typeof CABLE_PATHWAYS)[number], string> = { accessible: msg('Accessible'), attic: msg('Attic'), ceiling: msg('Ceiling'), wall: msg('In a wall'), unknown: msg('Unknown') }

/** The choices of one of a run's lists, with the value it holds when this version does not know it. */
function choices<T extends string>(of: readonly T[], words: Record<T, string>, held: string | undefined): { value: string; label: string }[] {
  const known = of.map((value) => ({ value: value as string, label: t(words[value]) }))
  return held === undefined || of.includes(held as T) ? known : [...known, { value: held, label: held }]
}
export const typeChoices = (held?: string) => choices(CABLE_TYPES, TYPES, held)
export const statusChoices = (held?: string) => choices(CABLE_STATUSES, STATUSES, held)
export const pathwayChoices = (held?: string) => choices(CABLE_PATHWAYS, PATHWAYS, held)

const WARNINGS: Record<WarningCode, string | Record<string, string>> = {
  'missing-endpoint': { from: msg('Its start is not connected.'), to: msg('Its end is not connected.') },
  'endpoint-deleted': { from: msg('The object it starts on is no longer in the drawing.'), to: msg('The object it ends on is no longer in the drawing.'), switch: msg('The switch of its switch port is no longer in the drawing.') },
  'endpoint-other-level': { from: msg('Its start is on another level: give the height between floors as a drop.'), to: msg('Its end is on another level: give the height between floors as a drop.') },
  'endpoint-other-page': { from: msg('Its start is on another page.'), to: msg('Its end is on another page.') },
  'duplicate-id': msg('Another run has the same cable ID.'),
  'unresolved-length': { scale: msg('The scale of the plan is not known: no length can be estimated.'), measured: msg('The scale of the plan is not known: the measured length is used.'), '': msg('The route has no length.') },
  'scale-unverified': { approximate: msg('The scale of the plan is approximate: lengths are rough.'), unverified: msg('The plan holds a picture: check its scale before relying on lengths.') },
  'z-mismatch': msg('The heights do not match the points of the route: they are ignored.'),
  'z-incomplete': msg('Some heights are missing: the length is a lower bound.'),
  'z-on-curve': msg('Heights are not applied to a curved route: give vertical runs as drops.'),
  'drop-invalid': msg('The drop at point {point} cannot be used and is not counted.'),
  'drop-overlaps-z': msg('A segment next to a drop also changes height: it is counted flat. Check it.'),
  'copper-length': msg('{length} is over the {most} usually allowed for a copper Ethernet link (advisory, not a test).'),
  'port-double-use': msg('Port {port} of {device} is claimed by {cables}.'),
  'port-out-of-range': msg('{device} has no port {port} (it has {ports}).'),
  'bundle-ports': msg('A bundle of {count} cables names {ports} port(s) at one end.'),
  'invalid-value': { '': msg('“{value}” is not a value this version knows.'), date: msg('“{value}” is not a date written YYYY-MM-DD.') },
  'run-in-component': msg('It is drawn inside a component: it is counted once, not once for each placement.'),
  'run-in-view': msg('It is drawn in a view: its length is not to be relied on.'),
}

/** A warning in the user's language and units; `name` says what a device is called, by its node id. */
export function warningText({ code, variant, values, message }: CableWarning, name: (id: string) => string): string {
  const words = WARNINGS[code]
  const text = typeof words === 'string' ? words : words?.[variant ?? '']
  if (!text) return message
  const said = code === 'copper-length' ? { length: formatLength(Number(values?.length)), most: formatLength(Number(values?.most)) } : values?.node === undefined ? values : { ...values, device: name(String(values.node)) }
  return t(text, said)
}
