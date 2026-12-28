/**
 * Writes a copy of a drawing with the private fields emptied, to hand to a client:
 *
 *   pnpm exec tsx extensions/homeos/redact.ts plan.opencalque client-copy.opencalque
 *
 * What is emptied is what `redactDocument` takes off (packages/homeos/src/inventory.ts): the Home
 * Assistant entity, UniFi ID, IP address, MAC address, serial number, uplink and notes of objects,
 * and the notes of cable runs and of their tests. Names, layers and texts written on the plan are
 * yours to check.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseDocument, serializeDocument } from '../../packages/core/src'
import { PRIVATE_FIELDS, redactDocument } from '../../packages/homeos/src/inventory'

export const PRIVATE_KEYS: readonly string[] = PRIVATE_FIELDS

/** A copy of a drawing's JSON with the private fields taken off. */
export const redact = (drawing: unknown) => redactDocument(parseDocument(drawing)).doc

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [from, to] = process.argv.slice(2)
  if (!from || !to || resolve(from) === resolve(to)) {
    console.error('Usage: redact.ts <drawing> <copy>  (the copy must be another file)')
    process.exit(1)
  }
  writeFileSync(to, serializeDocument(redact(JSON.parse(readFileSync(from, 'utf8')))))
}
