import type { FlowDiagnostics } from '@opencalque/homeos/airflow'
import type { FlowDevice, FlowField, FlowOpening, FlowScenario, FlowSetup } from '@opencalque/homeos/flow-types'
import type { FlowEntity } from '@opencalque/homeos/flow-live'
import type { Document } from '@opencalque/core'
import { create } from 'zustand'
import { setPrefs, usePrefs } from '../../prefs'
import type { FlowPrefs, FlowViewOptions } from './options'
import type { FlowUnit } from './setup'

/* What the flow window keeps while the app runs: closed and opened again, the setup and the last air are there. Nothing of it is part of the drawing. */

/** Where the equipment's state comes from. */
export type Choice = 'custom' | 'live' | 'history' | 'heating' | 'cooling' | 'passive'

/** What one run worked out. */
export interface FlowResult {
  /** The setup asked for, as `signatureOf` says it: another now means this is out of date. */
  signature: string
  /** As it was solved, with the returns the solver added. */
  setup: FlowSetup
  devices: FlowDevice[]
  field: FlowField
  diagnostics: FlowDiagnostics | null
  assumptions: string[]
  settled: boolean
  /** Processor cores it is solved on. */
  cores: number
  choice: Choice
  /** The instant of history it stands for, UTC ms. */
  at?: number
  /** Rated electrical draw of what was on, W, and how many on had no figure. */
  watts: number
  unknownDraw: number
}

/** What a person changed over the choice. */
export type OwnScenario = Pick<FlowScenario, 'season' | 'devices' | 'doors' | 'indoorC' | 'outdoorC'>

export interface FlowState {
  /** The drawing the setup was read from: another, and it is read again. */
  doc: Document | null
  /** What was read then, to tell a change of the drawing that touches it from one that does not. */
  read: string
  /** A room of the drawing by its id, 'home:<plan id>', or 'sample'. */
  room: string
  planId: string | null
  /** As read from the drawing, with what was edited by hand; scenarios are laid over it. */
  setup: FlowSetup | null
  devices: FlowDevice[]
  notes: string[]
  error: string | null
  result: FlowResult | null
  /** The result kept to compare with, and which of the two is shown. */
  kept: FlowResult | null
  shown: 'current' | 'kept'
  /** Solved instants of history, and the one shown. */
  frames: FlowResult[]
  frame: number
  playback: { done: number; total: number } | null
  /** Set while the air shown is that of a solved OpenFOAM case. */
  openFoam: { setup: FlowSetup; field: FlowField } | null
  running: boolean
  paused: boolean
  unit: FlowUnit
  choice: Choice
  own: OwnScenario
  /** The states last read from Home Assistant. */
  entities: FlowEntity[] | null
  readAt: number | null
  /** The instant of the dataset asked for; null is its last. */
  at: number | null
  outdoorEntity: string
  /** Height above the floor of sensors the drawing gives none, mm; chosen by the person. */
  sensorZ: number | undefined
  view: FlowViewOptions
  /** How many particles are drawn, when fewer than asked for. */
  fewer: number | null
}

/** The picture shown, while the window is open: for tests and probes (`opencalque.flow()`, `debug.ts`). */
export const shownFlow: { view: import('./view').FlowView | null } = { view: null }

const viewOf = ({ tariff: _, ...kept }: FlowPrefs): FlowViewOptions => ({ ...kept, playing: true, isolatedRoom: null })

export const useFlow = create<FlowState>(() => ({ doc: null, read: '', room: '', planId: null, setup: null, devices: [], notes: [], error: null, result: null, kept: null, shown: 'current', frames: [], frame: 0, playback: null, openFoam: null, running: false, paused: false, unit: 'cfm', choice: 'custom', own: {}, entities: null, readAt: null, at: null, outdoorEntity: '', sensorZ: undefined, view: viewOf(usePrefs.getState().flow), fewer: null }))

/** Changes the picture's settings, and keeps those that are kept between runs. */
export function setView(change: Partial<FlowViewOptions>): void {
  const view = { ...useFlow.getState().view, ...change }
  useFlow.setState({ view })
  const { playing: _, isolatedRoom: __, ...kept } = view
  setPrefs({ flow: { ...usePrefs.getState().flow, ...kept } })
}

export const changeSetup = (change: (setup: FlowSetup) => FlowSetup) => useFlow.setState((s) => (s.setup ? { setup: change(s.setup), error: null } : {}))

export const changeOwn = (change: (own: OwnScenario) => OwnScenario) => useFlow.setState((s) => ({ own: change(s.own), frames: [], frame: 0, error: null }))

export const withAdded = (setup: FlowSetup, added: FlowOpening[]): FlowSetup => (added.length ? { ...setup, openings: [...setup.openings, ...added] } : setup)
