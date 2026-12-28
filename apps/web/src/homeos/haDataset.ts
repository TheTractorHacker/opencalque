import type { HaRecord } from '@opencalque/homeos/ha'
import { createDataset, mergeSamples, planNodeRefs, previewImport, setMapping, suggestMappings, type Dataset } from '@opencalque/homeos/telemetry'

/* What a sync from Home Assistant adds to a history dataset kept by the app. */

/** Kept in the dataset, under `homeAssistant`: never the token. */
export interface HaSyncInfo {
  server: string
  /** ISO 8601, when it was last read. */
  syncedAt: string
  from: string
  to: string
  /** The entities asked for. */
  entities: string[]
}

export const syncInfo = (dataset: Dataset): HaSyncInfo | null => (dataset.homeAssistant as HaSyncInfo | undefined) ?? null

const cell = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text)

export interface HaMerge {
  dataset: Dataset
  added: number
  /** Readings that could not be read as what their unit says. */
  left: number
  /** A reading that differs from the one already kept for that time: the kept one stays. */
  conflicts: number
  /** Entities asked for of which nothing came. */
  empty: string[]
}

export function mergeHaRecords(into: Dataset | null, records: readonly HaRecord[], info: HaSyncInfo, doc: { nodes: Record<string, unknown> }): HaMerge {
  const csv = ['entity_id,timestamp,value,unit,source', ...records.map((r) => [r.entity_id, r.timestamp, r.value, r.unit ?? '', r.source].map(cell).join(','))].join('\n') + '\n'
  const preview = previewImport(csv)
  const merged = mergeSamples(into ?? createDataset(), preview.samples)
  let dataset: Dataset = { ...merged.dataset, homeAssistant: info }
  // Only a place the drawing itself names (an object's Home Assistant entity); a guess from a name is left to the person.
  for (const s of suggestMappings(info.entities, planNodeRefs(doc))) if (s.confidence === 'exact' && !dataset.mappings[s.entityId]) dataset = setMapping(dataset, s.entityId, { nodeId: s.nodeId, ...(s.room ? { room: s.room } : {}) })
  const read = new Set(records.map((r) => r.entity_id))
  return { dataset, added: merged.added, left: preview.invalidRows, conflicts: merged.conflicts.length, empty: info.entities.filter((id) => !read.has(id)) }
}
