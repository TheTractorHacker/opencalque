import { msg, t } from '../i18n'

/* The words of the estimate, whose labels and notes come from HomeOS in English. */

const LABELS: Record<string, string> = Object.fromEntries(
  [
    msg('Outdoor temperature'),
    msg('Outdoor relative humidity (recorded only)'),
    msg('Indoor heating setpoint'),
    msg('Indoor cooling setpoint'),
    msg('Envelope preset'),
    msg('Wall U-value'),
    msg('Window U-value'),
    msg('Door U-value'),
    msg('Roof or exposed ceiling U-value'),
    msg('Exposed floor U-value'),
    msg('Floor exposed to outdoor air'),
    msg('Infiltration'),
    msg('Solar allowance per window area'),
    msg('Sensible heat per person'),
    msg('Ceiling exposed to outdoors'),
  ].map((label) => [label, label]),
)

/** An input of a room, a door or a piece of equipment: "{name}: what". */
const OF: Record<string, string> = {
  'ceiling height': msg('{name}: ceiling height'),
  people: msg('{name}: people'),
  lighting: msg('{name}: lighting'),
  equipment: msg('{name}: equipment'),
  servers: msg('{name}: servers'),
  capacity: msg('{name}: capacity'),
  'capacity (estimated from watts)': msg('{name}: capacity (estimated from watts)'),
  airflow: msg('{name}: airflow'),
  'open or closed': msg('{name}: open or closed'),
}

export function inputLabel(label: string): string {
  if (LABELS[label]) return t(LABELS[label])
  const at = label.lastIndexOf(': ')
  const what = label.slice(at + 2)
  return at > 0 && OF[what] ? t(OF[what], { name: label.slice(0, at) }) : label
}

const NOTES: Record<string, string> = Object.fromEntries(
  [
    msg('load not computed: an input is missing'),
    msg('no heating load at this outdoor temperature'),
    msg('no cooling load at this outdoor temperature'),
    msg('known capacity alone covers the estimated load'),
    msg('placed capacity covers the estimated load'),
    msg('placed capacity is below the estimated load'),
    msg('short by at least this much'),
    msg('no heating equipment placed'),
    msg('no cooling equipment placed'),
    msg('walls do not enclose this room'),
    msg('served by supply vents: the capacity of a central unit is not shared out between rooms'),
    msg('a central unit is placed but no supply vents say which rooms it serves'),
  ].map((note) => [note, note]),
)

/** A note of a capacity verdict; one with figures of its own in it is left as written. */
export const noteText = (note: string) => (NOTES[note] ? t(NOTES[note]) : note)

export const PRESETS: Record<string, string> = { poor: msg('Uninsulated'), below: msg('Slightly below average'), average: msg('Average insulation'), good: msg('Well insulated') }
export const BASIS: Record<string, string> = { measured: msg('Measured'), entered: msg('Typed by you'), drawing: msg('From the drawing'), default: msg('Default assumption'), missing: msg('Missing') }
export const VERDICTS: Record<string, string> = { meets: msg('Enough'), short: msg('Short'), unknown: msg('Cannot tell') }
export const ESTIMATE_WORDS = msg('Simplified estimate, not CFD and not a code-compliant sizing calculation')
