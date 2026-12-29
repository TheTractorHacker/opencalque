/**
 * The contracts of the airflow preview, shared by the solver, the scenarios, the metrics and the
 * window. Types only. Plan coordinates as in `airflow.ts`: millimetres, x right, y down as drawn,
 * z up. Everything optional that is left out means what it meant before it existed.
 */
import type { Document, Registry, Vec2 } from '@opencalque/core'
import type { FlowDiagnostics } from './airflow'

export type P3 = { x: number; y: number; z: number }

/** A quantity of the field that can be shown or asked for. */
export type FlowQuantity = 'velocity' | 'temperature' | 'pressure' | 'turbulence' | 'age' | 'humidity'
/** Where a value comes from. */
export type Basis = 'measured' | 'configured' | 'drawing' | 'entered' | 'assumed' | 'derived' | 'simulated'
/** Whether a quantity is there, and why not when it is not. */
export interface FieldInfo {
  status: 'solved' | 'derived' | 'unavailable'
  reason?: string
}

export interface FlowOpeningExtras {
  /** Signed, W: the supply blows at T(return) + W / (rho * cp * flow), in place of `temperatureC`. */
  sensibleW?: number
  /** The return `sensibleW` takes its air from. */
  returnId?: string
  /** The drawing node it stands for. */
  deviceId?: string
  /** The middle of its device on the plan, on the device's own side of any wall it is drawn against or into. */
  atMm?: Vec2
  /** Of a grille with louvres: how it is set, so that its jet can be turned. It is placed by `facing`, and `normal` is the way its jet leaves. */
  louvres?: FlowLouvres
  /**
   * The fans of a piece of equipment: its `sensibleW` is heat it gives off, not what a unit puts
   * out. With `riseK`, its airflow is not stated and follows its watts by that temperature rise (assumed).
   */
  gear?: { riseK?: number }
}

/** Unit vectors: the way a grille faces, and where positive louvre angles turn its jet (up or down, and sideways). */
export interface FlowLouvres {
  facing: P3
  up: P3
  side: P3
}

/** A slab of a piece of equipment as 3D draws it, plan mm and height above the floor. */
export interface FlowSlab {
  outline: Vec2[]
  bottom: number
  top: number
  /** Of a sloped one: under and over each point of the outline. */
  bottoms?: number[]
  tops?: number[]
  finish?: string
}

/** A piece of equipment as it looks: for drawing only, the solver does not read it. */
export interface FlowBody {
  /** The drawing node. */
  id: string
  name: string
  centreMm: P3
  solids: FlowSlab[]
  /** Where its hot air leaves the building, for showing that it does. */
  outdoors?: { centreMm: P3; direction: P3 }
}

export interface FlowFanExtras {
  deviceId?: string
  /** A room fan (`fans.ts`): how it is drawn and how its push is laid. None: a ceiling fan. */
  style?: 'pedestal' | 'desk' | 'tower' | 'box'
  /** What it stands on, mm above the floor: for drawing its stand. */
  footMm?: number
  /** Of a tower's slot: how tall it is, `radiusMm` then being half its width. */
  tallMm?: number
  /** Degrees it sweeps, about the vertical through `centreMm`, `direction` its middle. */
  sweepDeg?: number
  /** Switched off: it is shown, and moves no air. */
  off?: boolean
}

export interface FlowHeatExtras {
  deviceId?: string
  /**
   * The condenser of an air conditioner whose heat stays in the air: its electrical draw, W. The
   * box gives off that and what the unit's supplies take out of the air.
   */
  condenserW?: number
}

export interface FlowOpening extends FlowOpeningExtras {
  id: string
  name: string
  kind: 'supply' | 'return'
  centreMm: P3
  /**
   * Its size in its plane: on a wall (normal mostly horizontal) `widthMm` along the wall and
   * `heightMm` up; on a floor or ceiling (normal mostly vertical) `widthMm` along x, `heightMm` along y.
   */
  widthMm: number
  heightMm: number
  /** Unit, pointing INTO the room; a supply jet leaves along it. */
  normal: P3
  /** Supply only; returns share the total, by their area. */
  flowM3s: number
  temperatureC: number
}

export interface FlowFan extends FlowFanExtras {
  id: string
  name: string
  centreMm: P3
  radiusMm: number
  direction: P3
  speedMs: number
}

export interface FlowHeat extends FlowHeatExtras {
  id: string
  name: string
  centreMm: P3
  sizeMm: P3
  watts: number
}

/** A door or an opening through a wall, as it is drawn: `a` to `b` along the middle of its wall. */
export interface FlowDoorLeaf {
  /** The drawing node; a doorway between rooms has the same. */
  id: string
  name: string
  a: Vec2
  b: Vec2
  wallMm: number
  sillMm: number
  heightMm: number
  leaf: 'hinged' | 'double' | 'sliding' | 'none'
  /** The end its hinges are at. */
  hinge: 'a' | 'b'
  /** How far it is drawn open, degrees. */
  angleDeg: number
  /** Unit, across the wall: the side its leaf opens to. */
  swing: Vec2
}

/** The building as it is drawn, for the picture only: the solver does not read it (`shell.ts`). */
export interface FlowShell {
  /** Walls at their thickness, floor to ceiling, and what stands under and over each door and window. */
  walls: FlowSlab[]
  /** Outlines that together floor all that walls and rooms stand on. */
  floors: Vec2[][]
  doors: FlowDoorLeaf[]
  windows: { a: Vec2; b: Vec2; wallMm: number; sillMm: number; heightMm: number }[]
}

export interface FlowSetupExtras {
  shell?: FlowShell
  /**
   * Whole home (one storey): the rooms whose union is the air space. `outline` of the setup is then
   * the bounding rectangle of them all, with no holes, so that the extent stays readable from it.
   */
  rooms?: { id: string; name: string; outline: Vec2[]; holes: Vec2[][] }[]
  /** Between rooms: `a` to `b` along the wall's centreline. Open ones pass air, closed ones are wall. */
  doorways?: { id: string; name: string; a: Vec2; b: Vec2; sillMm: number; heightMm: number; wallMm: number; open: boolean }[]
  /** The equipment as it looks. */
  bodies?: FlowBody[]
  /** Walls with their own U-value and the temperature behind them. */
  surfaces?: { a: Vec2; b: Vec2; uWm2K: number; outsideC: number }[]
  /** A floor over outdoor air (a raised floor), and a ceiling under the sky or an attic at its temperature. */
  floorBeyond?: { uWm2K: number; outsideC: number }
  ceilingBeyond?: { uWm2K: number; outsideC: number }
  /**
   * Air leakage as a heat exchange: this many air changes an hour with air at `outsideC`, alike in
   * every cell. No draught is resolved: no air moves for it.
   */
  leak?: { ach: number; outsideC: number }
  /** Whether no storey lies over this one. */
  underSky?: boolean
}

export interface FlowSetup extends FlowSetupExtras {
  outline: { x: number; y: number }[]
  holes: { x: number; y: number }[][]
  heightMm: number
  cellMm: number
  openings: FlowOpening[]
  fans: FlowFan[]
  heat: FlowHeat[]
  initialTemperatureC: number
  /**
   * Heat the walls, floor and ceiling pass to the air, W per m² and kelvin; they stay at
   * `initialTemperatureC`. None when left out.
   */
  surfaceWm2K?: number
}

/** One value per cell. A quantity that was not worked out is left out, never filled in. */
export interface FlowFieldExtras {
  /** Pa, relative to the zone's mean. */
  pressure?: Float32Array
  /** Turbulent kinetic energy k, m2/s2. */
  turbulence?: Float32Array
  /** Seconds since a supply or unit (not fresh-air age); NaN where not reached. */
  age?: Float32Array
  /** %RH, derived only; there is no moisture model. */
  humidity?: Float32Array
  /** Connected air space; -1 solid. */
  zone?: Int16Array
  info?: Partial<Record<FlowQuantity, FieldInfo>>
}

/** Index of a cell is i + nx*(j + ny*k); values are at cell centres. */
export interface FlowField extends FlowFieldExtras {
  nx: number
  ny: number
  nz: number
  cellMm: number
  /** Min corner. */
  originMm: P3
  solid: Uint8Array
  /** 3 per cell, m/s. */
  velocity: Float32Array
  /** °C. */
  temperature: Float32Array
  timeS: number
}

/** A piece of equipment of the drawing, as a scenario switches and sets it. */
export interface FlowDevice {
  /** The drawing node; openings, fans and heat boxes name it in `deviceId`. */
  id: string
  name: string
  kind: string
  role: 'ac' | 'heater' | 'fan' | 'supply' | 'return' | 'heat' | 'central'
  haEntity?: string
  roomId?: string
  on: boolean
  mode?: 'cooling' | 'heating'
  capacityBtuh?: number
  airflowCfm?: number
  watts?: number
  cop?: number
  /** 0 to 100. */
  fanPct?: number
  direction?: 'down' | 'up'
  /** Of the discharge, below horizontal (of a ceiling or floor vent: off straight, towards its own -Y when negative). */
  tiltDeg?: number
  /** Of the discharge, sideways, towards the unit's own +X when positive. */
  panDeg?: number
  /** Of a room fan with a head that turns: whether it does, and over how many degrees when it does. */
  oscillate?: boolean
  sweepDeg?: number
  basis: Partial<Record<'on' | 'mode' | 'capacityBtuh' | 'airflowCfm' | 'watts' | 'cop' | 'fanPct' | 'direction' | 'tiltDeg' | 'panDeg' | 'oscillate' | 'sweepDeg', Basis>>
}

/** A what-if, kept in the HVAC scenario as its optional `flow`. It never actuates anything. */
export interface FlowScenario {
  preset: 'live' | 'heating' | 'cooling' | 'passive' | 'custom'
  season?: 'summer' | 'winter'
  /** By device id. */
  devices?: Record<string, Partial<Omit<FlowDevice, 'id' | 'name' | 'kind' | 'role' | 'basis'>>>
  /** By doorway id; one left out falls back to the scenario's `openings`. */
  doors?: Record<string, 'open' | 'closed'>
  indoorC?: number
  outdoorC?: number
  /** U-value of the outer walls, W/m²K, for when `outdoorC` is given; assumed when left out. */
  wallU?: number
  /** As `wallU`, of the ceiling, when it is exposed (left out: as the drawing's storeys say). */
  roofU?: number
  ceilingExposed?: boolean
  /** Given only for a floor over outdoor air: its U-value, W/m²K. */
  floorU?: number
  /** Air changes an hour with outdoor air (`outdoorC`). */
  leakAch?: number
  /** UTC ms, for history playback. */
  at?: number
}

export interface FlowModel {
  setup: FlowSetup
  devices: FlowDevice[]
  notes: string[]
}

/** `readFlowModel`: a room (a point in it) or the whole storey of a drawing. */
export type ReadFlowModel = (doc: Document, planId: string, target: Vec2 | 'home', registry?: Registry) => { ok: true; model: FlowModel } | { ok: false; error: string }

/** `applyFlowScenario`: pure; gives a new model. */
export type ApplyFlowScenario = (model: FlowModel, scenario: FlowScenario) => FlowModel

/** Chosen, not the verdict of a standard. */
export interface FlowThresholds {
  /** Slower than this is stagnant, m/s. */
  stagnantMs: number
  /** Faster than this is draughty, m/s. */
  draughtMs: number
  /** Top of the occupied zone above the floor. */
  occupiedMm: number
}

export interface FlowMetrics {
  /** Null for the whole of what was solved. */
  roomId: string | null
  meanC: number
  minC: number
  maxC: number
  floorCeilingDeltaC: number | null
  meanSpeedMs: number
  stagnantPct: number
  draughtPct: number
  meanAgeS: number | null
  /** The share of the scope's air the mean age is of, %: the rest was never supplied and has none. */
  agedPct: number
  supplyOutputW: number | null
  surfaceW: number | null
  /** Heat leaking outdoor air gives (negative: takes), for the whole only; null with no leakage. */
  leakW: number | null
  heatSourcesW: number
}

/** `flowMetrics`. */
export type ComputeFlowMetrics = (field: FlowField, setup: FlowSetup, th: FlowThresholds, diag?: FlowDiagnostics) => FlowMetrics[]
