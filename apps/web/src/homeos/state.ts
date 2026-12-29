import type { CfdRoomInput } from '@opencalque/homeos/cfd'
import type { Dataset } from '@opencalque/homeos/telemetry'
import type { EnergyModel, EnergyPlusResults } from '@opencalque/homeos/energyplus'
import { createScenario, type Scenario } from '@opencalque/homeos/scenario'
import type { Document } from '@opencalque/core'
import { create } from 'zustand'
import { t } from '../i18n'
import type { EnergyPlusOutcome } from '../platform'

/* What the HomeOS window keeps while the app runs. Nothing here is part of the drawing. */

export type HomeosTab = 'cables' | 'devices' | 'history' | 'hvac' | 'simulation'

/** A history dataset, kept in the browser's (or app's) own storage, never in a drawing. */
export interface StoredDataset {
  id: string
  name: string
  dataset: Dataset
}

interface HomeosState {
  tab: HomeosTab
  /** The History tab shows Home Assistant at its top: the planner was opened for it. */
  assistantFirst: boolean
  scenarios: Scenario[]
  current: number
  /** The index of the scenario compared with the current one. */
  compareWith: number | null
  datasets: StoredDataset[]
  datasetId: string | null
  /** False where the browser keeps no database: datasets then last until the app is closed. */
  storageWorks: boolean
  /** The last EnergyPlus model made, and the drawing it was made from. */
  model: { model: EnergyModel; doc: Document } | null
  results: { name: string; results: EnergyPlusResults } | null
  /** The desktop app's work under way, which goes on while another tab is shown. */
  haSync: { done: number; total: number; records: number } | null
  run: { startedAt: number; line: string } | null
  /** The input of the last OpenFOAM case saved, for its results to be read back with. */
  cfdInput: CfdRoomInput | null
  outcome: { name: string; outcome: EnergyPlusOutcome } | null
}

export const useHomeos = create<HomeosState>(() => ({ tab: 'cables', assistantFirst: false, scenarios: [], current: 0, compareWith: null, datasets: [], datasetId: null, storageWorks: true, model: null, results: null, haSync: null, run: null, cfdInput: null, outcome: null }))

export const newScenario = () => createScenario(t('Scenario {n}', { n: useHomeos.getState().scenarios.length + 1 }))

export function addScenario(scenario: Scenario): void {
  useHomeos.setState((s) => ({ scenarios: [...s.scenarios, scenario], current: s.scenarios.length }))
}

export function replaceScenario(scenario: Scenario): void {
  useHomeos.setState((s) => ({ scenarios: s.scenarios.map((x, i) => (i === s.current ? scenario : x)) }))
}

const DATABASE = 'homeos-history'
const STORE = 'datasets'

let opening: Promise<IDBDatabase | null> | null = null

function database(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open(DATABASE, 1)
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' })
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
      request.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return opening
}

/** Runs one request and waits for its transaction; false in `ok` when it could not be kept. */
async function run<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<{ ok: boolean; value: T | null }> {
  const db = await database()
  if (!db) return { ok: false, value: null }
  return new Promise((resolve) => {
    try {
      const transaction = db.transaction(STORE, mode)
      const request = act(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve({ ok: true, value: request.result })
      transaction.onerror = transaction.onabort = () => resolve({ ok: false, value: null })
    } catch {
      resolve({ ok: false, value: null })
    }
  })
}

export async function loadDatasets(): Promise<void> {
  const { ok, value } = await run('readonly', (store) => store.getAll())
  if (!ok) return useHomeos.setState({ storageWorks: false })
  const kept = (value ?? []) as StoredDataset[]
  useHomeos.setState((s) => {
    const datasets = [...kept, ...s.datasets.filter((d) => !kept.some((k) => k.id === d.id))]
    return { datasets, datasetId: s.datasetId ?? datasets[0]?.id ?? null }
  })
}

export async function keepDataset(stored: StoredDataset): Promise<void> {
  useHomeos.setState((s) => ({ datasets: s.datasets.some((d) => d.id === stored.id) ? s.datasets.map((d) => (d.id === stored.id ? stored : d)) : [...s.datasets, stored], datasetId: stored.id }))
  const { ok } = await run('readwrite', (store) => store.put(stored))
  if (!ok) useHomeos.setState({ storageWorks: false })
}

export async function dropDataset(id: string): Promise<void> {
  useHomeos.setState((s) => {
    const datasets = s.datasets.filter((d) => d.id !== id)
    return { datasets, datasetId: datasets[0]?.id ?? null }
  })
  await run('readwrite', (store) => store.delete(id))
}
