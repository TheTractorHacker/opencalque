import type { FlowField } from '@opencalque/homeos/flow-types'
import * as THREE from 'three'
import { NO_VALUE, Ribbons, type Shared } from '../ribbons'
import type { FlowViewOptions } from '../options'
import { DETAIL, seedsOf, trace, type Seed, type Trace } from '../trails'
import type { FieldTextures } from './field'
import type { FlowLayer, FlowLayerData } from './types'

/*
 * The flow trajectories. A newer state of the air does not take the place of the one shown at once:
 * its lines are worked out a few a frame, and then blended to.
 */

/** Seconds from one state of the air to the next. */
const BLEND = 0.7
/** Milliseconds of a frame given to working out lines. */
const BUDGET = 5

export class StreamlineLayer implements FlowLayer {
  readonly object = new THREE.Group()
  private ribbons: Ribbons | null = null
  private building: { seeds: Seed[]; traces: Trace[]; field: FlowField; points: number; by: FlowViewOptions['colourBy'] } | null = null
  private data: FlowLayerData | null = null
  private options: FlowViewOptions | null = null
  private waiting = false

  constructor(
    private textures: FieldTextures,
    private shared: Shared,
  ) {}

  /** Whether lines are still to be traced or blended to. */
  get busy(): boolean {
    return this.object.visible && !!this.data && (this.waiting || !!this.building)
  }

  setData(data: FlowLayerData): void {
    const was = this.data
    this.data = data
    // A range alone moves no line.
    if (!was || was.field !== data.field || was.setup !== data.setup) this.waiting = true
  }

  setOptions(options: FlowViewOptions): void {
    const was = this.options
    this.options = options
    if (!was || was.quality !== options.quality || was.colourBy !== options.colourBy) this.waiting = true
    // Lines that hold another quantity's values would be read on this one's scale: they are made anew at once.
    if (was && was.colourBy !== options.colourBy) {
      this.ribbons?.dispose()
      this.ribbons = null
      this.building = null
    }
  }

  /** The room shown is another: the lines through the rest are taken out. */
  refresh(): void {
    this.waiting = true
  }

  /** Lets go of the lines of the air before. */
  clear(): void {
    this.ribbons?.dispose()
    this.ribbons = null
    this.building = null
    this.data = null
    this.waiting = false
  }

  tick(dt: number): void {
    const { data, options } = this
    if (!options) return
    const { playing, rate } = options
    const first = !this.ribbons
    this.shared.uBlend.value = playing ? Math.min(1, this.shared.uBlend.value + dt / rate / BLEND) : 1
    // Nothing is traced for lines nobody sees.
    if (!data || !this.object.visible) return
    if (this.waiting && !this.building) {
      this.waiting = false
      this.building = { seeds: seedsOf(data.setup, data.field.cellMm, options.quality), traces: [], field: data.field, points: DETAIL[options.quality].points, by: options.colourBy }
    }
    const job = this.building
    if (!job) return
    // Every line of one job is as long, though the quality is changed while they are worked out.
    const { points } = job
    const start = performance.now()
    for (let done = 0; job.traces.length < job.seeds.length; done++) {
      // Paused, nothing moves that a longer frame would be seen in.
      if (!first && (playing ? done >= 24 || performance.now() - start > BUDGET : performance.now() - start > 40)) return
      const line = trace(job.field, job.seeds[job.traces.length], points, data.setup.openings, undefined, this.textures.walled)
      this.fit(line, job.field, job.by)
      job.traces.push(line)
    }
    if (!first && this.shared.uBlend.value < 1) return
    this.building = null
    if (this.ribbons && (this.ribbons.lines !== job.seeds.length || this.ribbons.points !== points)) {
      this.ribbons.dispose()
      this.ribbons = null
    }
    if (!this.ribbons && job.seeds.length) {
      this.ribbons = new Ribbons(job.seeds.length, points, this.shared)
      this.object.add(this.ribbons.mesh)
    }
    this.ribbons?.set(job.traces, data.centre)
    this.shared.uBlend.value = first || !playing ? 1 : 0
  }

  /** Puts the other quantities where the ribbons look for a temperature, and hides what is not shown. */
  private fit(line: Trace, field: FlowField, by: FlowViewOptions['colourBy']): void {
    const scalar = by === 'pressure' ? field.pressure : by === 'age' ? field.age : undefined
    for (let n = 0; n < line.speed.length; n++) {
      const [x, y, z] = [line.points[n * 3], line.points[n * 3 + 1], line.points[n * 3 + 2]]
      if (!this.textures.shows(x, y)) line.alpha[n] = 0
      if (by !== 'pressure' && by !== 'age') continue
      const i = Math.floor((x - field.originMm.x) / field.cellMm)
      const j = Math.floor((y - field.originMm.y) / field.cellMm)
      const k = Math.floor((z - field.originMm.z) / field.cellMm)
      const v = scalar?.[i + field.nx * (j + field.ny * k)]
      line.temperature[n] = v !== undefined && Number.isFinite(v) ? v : NO_VALUE
    }
  }

  dispose(): void {
    this.clear()
    this.object.removeFromParent()
  }
}
