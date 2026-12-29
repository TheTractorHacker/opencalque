import type { Tariff } from '@opencalque/homeos/analytics'
import type { FlowThresholds } from '@opencalque/homeos/flow-types'
import type { ColourBy, LayerId } from './layers/types'

/* What is chosen about the picture, and what of it is kept between runs. */

export interface FlowViewOptions {
  layers: Record<LayerId, boolean>
  /** Of particles, streamlines and vectors. The heatmap is of temperature, the section has its own. */
  colourBy: ColourBy
  /** Ends of a colour scale; one left out is taken from the field. Temperature in °C. */
  ranges: Partial<Record<ColourBy, [number, number]>>
  particles: { count: number; sizePx: number; opacity: number; trailS: number; dispersion: boolean }
  heatmap: { opacity: number; heightMm: number }
  /** `positionMm` is a plan coordinate for x and y, the height above the floor for z; kept within the field when drawn. */
  section: { axis: 'x' | 'y' | 'z'; positionMm: number; quantity: ColourBy }
  vectors: { spacingMm: number }
  thresholds: FlowThresholds
  walls: 'auto' | 'clear' | 'solid'
  showFloor: boolean
  showCeiling: boolean
  /** Whether the eye may go under the floor. */
  below: boolean
  /** Device ids not drawn. */
  hidden: string[]
  isolatedRoom: string | null
  playing: boolean
  /** Seconds of the air's time shown in a second. */
  rate: number
  quality: 'low' | 'standard' | 'high'
  /** Whether particles are thinned when frames come slowly. */
  adaptive: boolean
  temperatureUnit: 'auto' | 'C' | 'F'
}

/** What is kept of them, with the tariff of the analytics. */
export type FlowPrefs = Omit<FlowViewOptions, 'playing' | 'isolatedRoom'> & { tariff?: Tariff }

export const DEFAULT_FLOW_PREFS: FlowPrefs = {
  layers: { particles: true, streamlines: false, heatmap: true, vectors: false, stagnation: false, section: false },
  colourBy: 'speed',
  ranges: {},
  particles: { count: 8000, sizePx: 2.5, opacity: 0.85, trailS: 0.6, dispersion: false },
  heatmap: { opacity: 0.4, heightMm: 1100 },
  section: { axis: 'z', positionMm: 1100, quantity: 'temperature' },
  vectors: { spacingMm: 400 },
  thresholds: { stagnantMs: 0.05, draughtMs: 0.2, occupiedMm: 1800 },
  walls: 'auto',
  showFloor: true,
  showCeiling: false,
  below: false,
  hidden: [],
  rate: 1,
  quality: 'standard',
  adaptive: true,
  temperatureUnit: 'auto',
}

export const DEFAULT_FLOW_VIEW: FlowViewOptions = { ...DEFAULT_FLOW_PREFS, playing: true, isolatedRoom: null }
