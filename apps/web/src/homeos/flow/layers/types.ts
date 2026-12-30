import type { Vec2 } from '@opencalque/core'
import type { FlowDiagnostics } from '@opencalque/homeos/airflow'
import type { FlowField, FlowOpening, FlowSetup } from '@opencalque/homeos/flow-types'
import type * as THREE from 'three'
import type { FlowViewOptions } from '../options'

/* The contracts between the flow window, its picture's layers and its solver's worker. */

export type LayerId = 'particles' | 'streamlines' | 'heatmap' | 'vectors' | 'stagnation' | 'section'
export type ColourBy = 'speed' | 'temperature' | 'pressure' | 'age'

export interface FlowLayerData {
  setup: FlowSetup
  field: FlowField
  /** The plan point at the middle of the picture. */
  centre: Vec2
  /** The ends of the colour scale of what this layer is coloured by. */
  range: [number, number]
}

export interface FlowLayer {
  readonly object: THREE.Object3D
  setData(data: FlowLayerData): void
  setOptions(o: FlowViewOptions): void
  tick(dt: number, camera: THREE.Camera): void
  dispose(): void
}

export type FlowWorkerRequest = { type: 'start'; setup: FlowSetup; quality: FlowViewOptions['quality']; longestS?: number } | { type: 'pause' } | { type: 'resume' }

export type FlowWorkerReply =
  | { type: 'field'; field: FlowField; maxSpeedMs: number; change: number; settled: boolean; done: boolean; assumptions: string[]; diagnostics: FlowDiagnostics; added: FlowOpening[]; cores: number }
  | { type: 'error'; message: string }
