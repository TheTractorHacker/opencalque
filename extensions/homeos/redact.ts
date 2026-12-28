/**
 * Writes a copy of a drawing with the private device fields emptied, to hand to a client:
 *
 *   pnpm exec tsx extensions/homeos/redact.ts plan.opencalque client-copy.opencalque
 *
 * Emptied: the Home Assistant entity, UniFi ID, IP address, MAC address, serial number, uplink and
 * notes fields, on the HomeOS objects only. Names, layers and texts written on
 * the plan are yours to check.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEVICES } from './build'

export const PRIVATE_KEYS = ['haEntity', 'unifiId', 'ipAddress', 'macAddress', 'serialNumber', 'network', 'notes']

/** A drawing's JSON with those fields taken off every HomeOS object, wherever it is (in components too). */
export function redact(drawing: { nodes: Record<string, any> }): { nodes: Record<string, any> } {
  const kinds = new Set(DEVICES.map((device) => device.kind))
  const nodes = Object.fromEntries(
    Object.entries(drawing.nodes).map(([id, node]) => {
      if (node.type !== 'parametric' || !kinds.has(node.kind) || !node.props) return [id, node]
      return [id, { ...node, props: Object.fromEntries(Object.entries(node.props).filter(([key]) => !PRIVATE_KEYS.includes(key))) }]
    }),
  )
  return { ...drawing, nodes }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [from, to] = process.argv.slice(2)
  if (!from || !to || resolve(from) === resolve(to)) {
    console.error('Usage: redact.ts <drawing> <copy>  (the copy must be another file)')
    process.exit(1)
  }
  writeFileSync(to, JSON.stringify(redact(JSON.parse(readFileSync(from, 'utf8'))), null, 2) + '\n')
}
