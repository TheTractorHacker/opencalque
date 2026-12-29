import type { FlowField, FlowSetup } from '@opencalque/homeos/flow-types'
import * as THREE from 'three'
import { airTest } from './airPlan'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { fitRoom, lookOf, type Look, type Preset } from './camera'
import { KINDS, SCALES, type ColourBy } from './colors'
import { drawLabels, type Box } from './labels'
import { FieldTextures } from './layers/field'
import { Governor } from './layers/governor'
import { straying } from './layers/particleCpu'
import { ParticleLayer, type Look as Drawn } from './layers/particles'
import { STAGNATION_COLOURS, StagnationLayer } from './layers/stagnation'
import { StreamlineLayer } from './layers/streamlines'
import type { LayerId } from './layers/types'
import { VectorLayer } from './layers/vectors'
import type { FlowViewOptions } from './options'
import { extremesAt, SliceLayer } from './plane'
import { scaleTexture, type Shared } from './ribbons'
import { buildRoom, DOOR_OPEN, DOOR_SHUT, shownRooms, swingHeads, type Label, type Room } from './room'
import { available, beyondRange, rangeOf, type Quality } from './trails'

/*
 * The room and the air in it, in three.js. The plan's (x, y) and the height above the floor are
 * three.js's (x, height, y), in metres from the middle of the room: Y up, as the 3D of the editor.
 * The view is dark in both themes, for the colours of the air to show.
 *
 * What shows the air is a set of layers (`layers/types.ts`), all reading the one field's textures.
 * The camera is this view's alone: nothing a layer does moves it, and it is kept for each room while
 * the app runs.
 */

/** The words drawn over the picture, and in the pictures and clips saved from it. */
export interface Overlay {
  /** Of the quantity coloured by. */
  title: string
  notice: string
  /** A value of that quantity's scale as it is written. */
  format: (value: number) => string
  /**
   * The same of any quantity, for when two scales are shown at once (particles by speed over the
   * temperature's heatmap). Without it only the scale of `colourBy` is drawn.
   */
  legend?: (by: ColourBy) => { title: string; format: (value: number) => string }
  /** The names of stagnant, calm and draughty air, drawn under the scales with the stagnation map. */
  stagnation?: [string, string, string]
  /** What is said of the door the pointer is over. */
  door?: (name: string, open: boolean) => string
  /** A speed with its unit, as the settings write it; m/s when left out. */
  speed?: (ms: number) => string
  /** Measured readings named where their sensors are, plan mm. */
  sensors?: { text: string; at: { x: number; y: number; z: number } }[]
}

const BACKGROUND = 0x121826
const COLUMN = { width: 106, height: 214, gap: 6 }
const RATIO: Record<Quality, number> = { low: 1, standard: 1.5, high: 2 }
const HOT = 0xff6b5e
const COLD = 0x6fb4ff

/** Where the eye was left, for each room looked at while the app runs. */
const remembered = new Map<string, { preset: Preset; moved: boolean; eye: THREE.Vector3; target: THREE.Vector3 }>()

export class FlowView {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera = new THREE.PerspectiveCamera(36, 1, 0.05, 200)
  private controls: OrbitControls
  private room: Room | null = null
  private setup: FlowSetup | null = null
  private field: FlowField | null = null
  private centre = { x: 0, y: 0 }
  private options: FlowViewOptions
  private textures = new FieldTextures()
  private scales = Object.fromEntries(KINDS.map((by) => [by, scaleTexture(by)])) as Record<ColourBy, THREE.DataTexture>
  private shared: Shared
  /** The automatic range of each quantity of the field shown. */
  private ranges = new Map<ColourBy, [number, number]>()
  private particles: ParticleLayer
  private streamlines: StreamlineLayer
  private heatmap: SliceLayer
  private section: SliceLayer
  private vectors: VectorLayer
  private stagnation: StagnationLayer
  private air = new THREE.Group()
  private governor = new Governor()
  private marks: Label[] = []
  private preset: Preset = 'iso'
  /** Set once the eye is moved by hand: the window resized, it is left where it is. */
  private moved = false
  private tween: { from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3]; at: number } | null = null
  private drawn = ''
  private eyeWas = ''
  /** Set when the picture is to be drawn anew though nothing moves. */
  private redraw = true
  /** Seconds into the sweeping of the oscillating fans, which runs with the air. */
  private swung = 0
  private frame = 0
  private last = 0
  private onScreen = true
  private resize: ResizeObserver
  private seen: IntersectionObserver
  private raycaster = new THREE.Raycaster()
  private dragging: THREE.Vector3 | null = null
  private pressed: { x: number; y: number } | null = null
  /** The door the pointer is over. */
  private over: string | null = null
  /** Asked when a door is pressed in the picture: to be open, or shut. */
  onDoor: (id: string, open: boolean) => void = () => {}
  private recording: { recorder: MediaRecorder; canvas: HTMLCanvasElement } | null = null
  private background: THREE.CanvasTexture
  /** Told where the cross-section is dragged to: its height, or its x or y of the plan, mm. */
  onPlane: (mm: number) => void = () => {}
  /** Told how many particles are drawn when that is fewer than asked for; null when all are. */
  onFewer: (shown: number | null) => void = () => {}
  private fewer: number | null = null

  constructor(
    private box: HTMLElement,
    private legend: HTMLCanvasElement,
    private names: HTMLCanvasElement,
    options: FlowViewOptions,
    private overlay: Overlay,
    /** `cpu` moves the particles on the processor even where the card could. */
    host: { cpu?: boolean } = {},
  ) {
    this.options = options
    // The computer's faster graphics, where it has two.
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' })
    box.prepend(this.renderer.domElement)
    this.background = backdrop()
    this.scene.background = this.background
    this.scene.fog = new THREE.Fog(BACKGROUND, 5, 20)
    const sun = new THREE.DirectionalLight(0xffffff, 1.6)
    sun.position.set(2, 5, 3)
    this.scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x2a3348, 1.8), sun)
    this.shared = {
      uBlend: { value: 1 },
      uTime: { value: 0 },
      uLut: { value: this.scales[this.options.colourBy] },
      uRange: { value: new THREE.Vector2(0, 1) },
      uBy: { value: 0 },
      uViewport: { value: new THREE.Vector2(1, 1) },
      uWidth: { value: 3 },
      uFocus: { value: 6 },
      // As the shaders write it: not turned to linear light.
      uBg: { value: new THREE.Color().setHex(BACKGROUND, THREE.LinearSRGBColorSpace) },
    }
    const look: Drawn = { uLut: this.shared.uLut, uRange: this.shared.uRange, uKind: { value: 0 }, uViewport: this.shared.uViewport, uFocus: this.shared.uFocus, uBg: this.shared.uBg, uRatio: { value: 1 } }
    this.ratio = look.uRatio
    const lut = (by: string) => this.scales[by as ColourBy]
    this.particles = new ParticleLayer(this.renderer, this.textures, look, host.cpu)
    this.streamlines = new StreamlineLayer(this.textures, this.shared)
    this.heatmap = new SliceLayer('heatmap', this.textures, look, lut)
    this.section = new SliceLayer('section', this.textures, look, lut)
    this.vectors = new VectorLayer(this.textures)
    this.stagnation = new StagnationLayer(this.textures, look)
    this.air.add(this.heatmap.object, this.section.object, this.stagnation.object, this.streamlines.object, this.vectors.object, this.particles.object)
    this.air.visible = false
    this.scene.add(this.air)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.addEventListener('start', () => {
      this.moved = true
      this.tween = null
    })
    const canvas = this.renderer.domElement
    canvas.addEventListener('pointerdown', this.press, true)
    canvas.addEventListener('pointermove', this.move)
    canvas.addEventListener('pointerup', this.release)
    canvas.addEventListener('pointercancel', this.release)
    canvas.addEventListener('webglcontextrestored', this.restored)
    this.ratio.value = this.pixelRatio()
    this.renderer.setPixelRatio(this.ratio.value)
    this.resize = new ResizeObserver(() => this.fit())
    this.resize.observe(box)
    this.seen = new IntersectionObserver((entries) => {
      this.onScreen = entries[entries.length - 1].isIntersecting
      this.shown()
    })
    this.seen.observe(box)
    this.fit()
    this.applyOptions()
    document.addEventListener('visibilitychange', this.shown)
    this.shown()
  }

  private ratio!: { value: number }

  dispose(): void {
    cancelAnimationFrame(this.frame)
    this.stopRecording()
    this.remember()
    document.removeEventListener('visibilitychange', this.shown)
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.restored)
    this.resize.disconnect()
    this.seen.disconnect()
    this.controls.dispose()
    for (const layer of [this.particles, this.streamlines, this.heatmap, this.section, this.vectors, this.stagnation]) layer.dispose()
    free(this.scene)
    this.textures.dispose()
    this.background.dispose()
    for (const by of KINDS) this.scales[by].dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }

  /** For a report of how it runs: frames a second, the particles drawn and who moves them, the graphics used. */
  stats(): { fps: number; particles: number; asked: number; gpu: boolean; graphics: string; geometries: number; textures: number } {
    const gl = this.renderer.getContext()
    const named = gl.getExtension('WEBGL_debug_renderer_info')
    const { shown, asked } = this.particles.count
    const { geometries, textures } = this.renderer.info.memory
    return { fps: this.governor.fps, particles: shown, asked, gpu: this.particles.gpu, graphics: String(gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER)), geometries, textures }
  }

  /** What of the particles and their trails lies where no air is (`straying`); null with no air drawn. */
  check() {
    const read = this.field && this.particles.read()
    if (!read) return null
    const o = this.field!.originMm
    const exact = airTest(this.setup!)
    // Up to two centimetres into a wall counts as at its face: the grid of the walls the card reads is that fine.
    const inAir = (x: number, y: number, z: number) => [[0, 0], [20, 0], [-20, 0], [0, 20], [0, -20]].some(([dx, dy]) => exact(o.x + x * 1000 + dx, o.y + y * 1000 + dy, o.z + z * 1000))
    return straying(this.field!, read.state, read.history, read, inAir, this.textures.walled)
  }

  /** Puts the eye at an azimuth and elevation (degrees) round what it looks at, `zoom` times as near: for probes. */
  orbit(azimuthDeg: number, elevationDeg: number, zoom = 1): void {
    const off = this.camera.position.clone().sub(this.controls.target)
    const radius = off.length() / zoom
    const [a, e] = [(azimuthDeg * Math.PI) / 180, (elevationDeg * Math.PI) / 180]
    off.set(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)).multiplyScalar(radius)
    this.camera.position.copy(this.controls.target).add(off)
    this.tween = null
    this.moved = true
    this.controls.update()
    this.redraw = true
  }

  private restored = () => {
    this.particles.reset()
    this.redraw = true
  }

  /** Nothing is drawn while the window cannot be seen. */
  private shown = () => {
    cancelAnimationFrame(this.frame)
    this.last = 0
    this.redraw = true
    if (!document.hidden && this.onScreen) this.frame = requestAnimationFrame(this.tick)
  }

  private pixelRatio(): number {
    return Math.min(window.devicePixelRatio, RATIO[this.options.quality])
  }

  private fit(): void {
    const { clientWidth: w, clientHeight: h } = this.box
    if (!w || !h) return
    this.renderer.setSize(w, h)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.getDrawingBufferSize(this.shared.uViewport.value)
    this.shared.uWidth.value = 2.9 * this.renderer.getPixelRatio()
    this.drawn = ''
    this.redraw = true
    if (this.setup && !this.moved) this.frameRoom(this.preset, false)
  }

  /** The corners of what is shown, in the scene's metres. */
  private corners(): THREE.Vector3[] {
    const setup = this.setup!
    return shownRooms(setup, this.options.isolatedRoom)
      .flatMap((r) => r.outline)
      .flatMap((p) => [0, setup.heightMm].map((z) => new THREE.Vector3((p.x - this.centre.x) / 1000, z / 1000, (p.y - this.centre.y) / 1000)))
  }

  /** Puts the eye where the whole room is seen: from a corner, from above, from the front or from the side. */
  view(preset: Preset): void {
    this.preset = preset
    this.moved = false
    this.redraw = true
    if (this.setup) this.frameRoom(preset, true)
  }

  private frameRoom(preset: Preset, glide: boolean): void {
    const look: Look = lookOf(preset, this.setup!)
    // Room is left to the sides for the names and the legend.
    const wide = this.box.clientWidth || 800
    const margin = { x: Math.max(0.55, 1 - 250 / wide), y: 0.86 }
    const { target, distance } = fitRoom(this.corners(), look, this.camera.fov, this.camera.aspect, margin)
    const eye = new THREE.Vector3(Math.sin(look.azimuth) * Math.cos(look.elevation), Math.sin(look.elevation), Math.cos(look.azimuth) * Math.cos(look.elevation)).multiplyScalar(distance).add(target)
    if (glide) this.tween = { from: [this.camera.position.clone(), this.controls.target.clone()], to: [eye, target], at: 0 }
    else {
      this.tween = null
      this.camera.position.copy(eye)
      this.controls.target.copy(target)
      this.controls.update()
    }
  }

  /** Unless looking from underneath is allowed, neither the eye nor what it looks at goes under the floor. */
  private keepAbove(): void {
    if (this.options.below || !this.setup) return
    const target = this.controls.target
    const held = Math.max(0, Math.min(this.setup.heightMm / 1000, target.y))
    this.camera.position.y += held - target.y
    target.y = held
    if (this.camera.position.y < 0.08) this.camera.position.y = 0.08
  }

  private viewKey(): string {
    return JSON.stringify([this.setup!.outline, this.setup!.heightMm, this.setup!.rooms?.map((r) => r.id), this.options.isolatedRoom])
  }

  private remember(): void {
    if (this.setup) remembered.set(this.viewKey(), { preset: this.preset, moved: this.moved, eye: this.camera.position.clone(), target: this.controls.target.clone() })
  }

  /** The eye as it was left for this room, or from a corner of it. */
  private recall(glide: boolean): void {
    const was = remembered.get(this.viewKey())
    this.preset = was?.preset ?? 'iso'
    this.moved = was?.moved ?? false
    if (!was?.moved) return this.frameRoom(this.preset, glide)
    this.tween = null
    this.camera.position.copy(was.eye)
    this.controls.target.copy(was.target)
    this.controls.update()
  }

  private buildRoom(): void {
    if (this.room) {
      this.room.group.removeFromParent()
      free(this.room.group)
    }
    this.room = buildRoom(this.setup!, this.centre, this.options)
    swingHeads(this.room.swings, this.swung)
    this.scene.add(this.room.group)
    this.drawn = ''
  }

  /** The room, and what stands in it. The eye is moved only when the room itself is another. */
  setSetup(setup: FlowSetup): void {
    const key = (s: FlowSetup) => JSON.stringify([s.outline, s.heightMm, s.rooms?.map((r) => r.id)])
    const other = !this.setup || key(setup) !== key(this.setup)
    if (other) this.remember()
    this.setup = setup
    const xs = setup.outline.map((p) => p.x)
    const ys = setup.outline.map((p) => p.y)
    this.centre = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
    this.buildRoom()
    if (other) {
      this.recall(false)
      this.particles.reset()
      this.streamlines.clear()
      this.governor.reset()
    }
    this.applyData()
  }

  setField(field: FlowField | null): void {
    const was = this.field
    const same = field && was && field.nx === was.nx && field.ny === was.ny && field.nz === was.nz && field.cellMm === was.cellMm && field.originMm.x === was.originMm.x && field.originMm.y === was.originMm.y
    this.field = field
    this.ranges.clear()
    if (!same) {
      this.particles.reset()
      this.streamlines.clear()
    }
    if (field) this.textures.set(field)
    this.applyData()
  }

  private rangeFor(by: ColourBy): [number, number] {
    const set = this.options.ranges[by]
    if (set) return set
    let found = this.ranges.get(by)
    if (!found) this.ranges.set(by, (found = this.field ? rangeOf(this.field, by) : [0, 1]))
    return found
  }

  /** Hands every layer the air and the room. */
  private applyData(): void {
    const { setup, field, centre, options } = this
    this.air.visible = !!(setup && field)
    this.redraw = true
    if (setup && field) {
      this.textures.isolate(setup, options.isolatedRoom)
      this.textures.walls(setup)
      const of = (by: ColourBy) => ({ setup, field, centre, range: this.rangeFor(by) })
      this.particles.setData(of(options.colourBy))
      this.streamlines.setData(of(options.colourBy))
      this.vectors.setData(of(options.colourBy))
      this.heatmap.setData(of('temperature'))
      this.section.setData(of(options.section.quantity))
      this.stagnation.setData(of('speed'))
      if (!options.playing) this.shared.uRange.value.set(...this.rangeFor(options.colourBy))
    }
    this.mark()
    this.drawLegend()
    this.drawn = ''
  }

  /** The hottest and the coldest of the heatmap, to be named on the picture. */
  private mark(): void {
    this.marks = (this.overlay.sensors ?? []).map(({ text, at }) => ({ text, colour: 0xf2f6ff, at: new THREE.Vector3((at.x - this.centre.x) / 1000, at.z / 1000, (at.y - this.centre.y) / 1000) }))
    const { field, options } = this
    if (!field || !options.layers.heatmap) return
    const { hot, cold } = extremesAt(field, options.heatmap.heightMm, (x, y) => this.textures.shows(x, y))
    // A room of one temperature has no hot or cold spot.
    if (!hot || !cold || hot.value - cold.value < 0.3) return
    const format = this.overlay.legend?.('temperature').format ?? (options.colourBy === 'temperature' ? this.overlay.format : (v: number) => `${v.toFixed(1)} °C`)
    for (const [spot, colour, sign] of [[hot, HOT, '▲'], [cold, COLD, '▼']] as const) {
      this.marks.push({ text: `${sign} ${format(spot.value)}`, colour, at: new THREE.Vector3((spot.x - this.centre.x) / 1000, this.heatmap.atMm / 1000, (spot.y - this.centre.y) / 1000) })
    }
  }

  private layer(id: LayerId): THREE.Object3D {
    return { particles: this.particles, streamlines: this.streamlines, heatmap: this.heatmap, section: this.section, vectors: this.vectors, stagnation: this.stagnation }[id].object
  }

  private applyOptions(): void {
    const options = this.options
    // Level with what is looked at, at the lowest; the floor is under that.
    this.controls.maxPolarAngle = options.below ? Math.PI : Math.PI / 2 - 0.02
    for (const id of Object.keys(options.layers) as LayerId[]) this.layer(id).visible = options.layers[id]
    for (const layer of [this.particles, this.streamlines, this.heatmap, this.section, this.vectors, this.stagnation]) layer.setOptions(options)
    this.shared.uLut.value = this.scales[options.colourBy]
    this.shared.uBy.value = options.colourBy === 'speed' ? 0 : 1
    if (!options.adaptive) {
      this.governor.reset()
      this.particles.thin(1)
    }
  }

  setOptions(options: FlowViewOptions): void {
    const was = this.options
    this.options = options
    const differs = (of: (o: FlowViewOptions) => unknown) => JSON.stringify(of(was)) !== JSON.stringify(of(options))
    this.applyOptions()
    if (was.quality !== options.quality) {
      this.governor.reset()
      this.ratio.value = this.pixelRatio()
      this.renderer.setPixelRatio(this.ratio.value)
      this.fit()
    }
    if (this.setup && differs((o) => [o.walls, o.showFloor, o.showCeiling, o.hidden, o.isolatedRoom])) {
      if (was.isolatedRoom !== options.isolatedRoom) {
        this.options = was
        this.remember()
        this.options = options
      }
      this.buildRoom()
      if (was.isolatedRoom !== options.isolatedRoom) {
        this.recall(true)
        this.streamlines.refresh()
      }
    }
    if (was.colourBy !== options.colourBy) this.shared.uRange.value.set(...this.rangeFor(options.colourBy))
    this.applyData()
  }

  setOverlay(overlay: Overlay): void {
    this.overlay = overlay
    this.mark()
    this.drawLegend()
    this.drawn = ''
    this.redraw = true
  }

  private handles(): THREE.Mesh[] {
    return this.air.visible && this.options.layers.section ? this.section.handles : []
  }

  private aim(e: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.raycaster.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, 1 - ((e.clientY - rect.top) / rect.height) * 2), this.camera)
  }

  /** The door under the pointer. */
  private doorAt(): Room['doors'][number] | undefined {
    const doors = this.room?.doors ?? []
    const hit = this.raycaster.intersectObjects(doors.map((d) => d.hit), false)[0]
    return hit && doors.find((d) => d.hit === hit.object)
  }

  private press = (e: PointerEvent) => {
    this.aim(e)
    this.pressed = e.button === 0 ? { x: e.clientX, y: e.clientY } : null
    const hit = e.button === 0 ? this.raycaster.intersectObjects(this.handles())[0] : undefined
    if (!hit) return
    this.pressed = null
    // Before the orbit hears it: the drag is the plane's.
    this.controls.enabled = false
    this.dragging = hit.object.position.clone()
    this.renderer.domElement.setPointerCapture(e.pointerId)
  }

  private move = (e: PointerEvent) => {
    this.aim(e)
    const axis = this.section.axis
    if (!this.dragging) {
      const handle = this.raycaster.intersectObjects(this.handles()).length > 0
      const door = handle || e.buttons ? undefined : this.doorAt()
      this.renderer.domElement.style.cursor = handle ? (axis === 'z' ? 'ns-resize' : 'move') : door ? 'pointer' : ''
      this.hover(door)
      return
    }
    // Up and down: where the pointer's ray meets an upright plane through the knob, facing the eye. Across: a level one.
    const facing = axis === 'z' ? this.camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize() : new THREE.Vector3(0, 1, 0)
    const through = new THREE.Plane().setFromNormalAndCoplanarPoint(facing, this.dragging)
    const at = this.raycaster.ray.intersectPlane(through, new THREE.Vector3())
    if (!at || !this.setup) return
    const mm = axis === 'z' ? Math.max(0, Math.min(this.setup.heightMm, at.y * 1000)) : axis === 'x' ? this.centre.x + at.x * 1000 : this.centre.y + at.z * 1000
    this.onPlane(Math.round(mm / 10) * 10)
  }

  /** Names the door under the pointer, and says whether it is open. */
  private hover(door: Room['doors'][number] | undefined): void {
    const id = door?.id ?? null
    if (id === this.over) return
    this.over = id
    this.drawn = ''
    this.redraw = true
  }

  /** A press that went nowhere on a door asks for it to be opened or shut; one that moved turned the view. */
  private release = (e: PointerEvent) => {
    const from = this.pressed
    this.pressed = null
    this.dragging = null
    this.controls.enabled = true
    if (e.type !== 'pointerup' || !from || Math.hypot(e.clientX - from.x, e.clientY - from.y) > 4) return
    this.aim(e)
    const door = this.doorAt()
    if (door) this.onDoor(door.id, !door.open)
  }

  private tick = (time: number) => {
    this.frame = requestAnimationFrame(this.tick)
    const since = this.last ? time - this.last : 0
    this.last = time
    // A long gap (a stall, a window come back) is not made up.
    const real = Math.max(0, Math.min(0.05, since / 1000))
    const { playing, rate, adaptive, layers } = this.options
    const dt = playing ? real * rate : 0
    if (playing && adaptive && this.air.visible && this.governor.push(since)) this.particles.thin(this.governor.share)
    else if (!adaptive) this.governor.push(since)
    if (this.tween) {
      const { from, to } = this.tween
      this.tween.at = Math.min(1, this.tween.at + Math.max(real, 0.016) / 0.55)
      const t = this.tween.at
      const e = t * t * (3 - 2 * t)
      this.controls.target.lerpVectors(from[1], to[1], e)
      // Round the room, not through it: the direction and the distance are blended apart.
      const a = new THREE.Spherical().setFromVector3(from[0].clone().sub(from[1]))
      const b = new THREE.Spherical().setFromVector3(to[0].clone().sub(to[1]))
      const turn = Math.atan2(Math.sin(b.theta - a.theta), Math.cos(b.theta - a.theta))
      this.camera.position.setFromSphericalCoords(a.radius + (b.radius - a.radius) * e, a.phi + (b.phi - a.phi) * e, a.theta + turn * e).add(this.controls.target)
      if (t === 1) this.tween = null
    }
    this.controls.update()
    this.keepAbove()
    this.camera.updateMatrixWorld()
    const eye = this.camera.matrixWorld.elements.map((v) => v.toFixed(4)).join()
    const { shown, asked } = this.particles.count
    const fewer = layers.particles && shown && shown < asked ? shown : null
    if (fewer !== this.fewer) this.onFewer((this.fewer = fewer))
    // Paused and nothing changed: the picture stands as it was drawn, and the card rests.
    if (!playing && !this.redraw && !this.tween && !this.recording && !this.streamlines.busy && eye === this.eyeWas) return
    this.eyeWas = eye
    this.redraw = false
    this.shared.uTime.value += dt
    this.swung += dt
    if (dt) this.particles.swing(this.swung)
    const range = this.rangeFor(this.options.colourBy)
    const ranged = this.shared.uRange.value
    const glide = playing ? Math.min(1, real * 4) : 1
    ranged.set(ranged.x + (range[0] - ranged.x) * glide, ranged.y + (range[1] - ranged.y) * glide)
    const distance = this.camera.position.distanceTo(this.controls.target)
    this.shared.uFocus.value = distance
    const fog = this.scene.fog as THREE.Fog
    fog.near = distance - 0.5
    fog.far = distance + 11
    if (this.room) {
      for (const rotor of this.room.rotors) rotor.rotation.z += dt * 9
      swingHeads(this.room.swings, this.swung)
      const off = this.camera.position.clone().sub(this.controls.target)
      this.room.face(this.camera.position, off.y > off.length() * 0.95)
    }
    this.streamlines.tick(dt)
    if (this.air.visible) {
      if (layers.particles) this.particles.tick(dt)
      if (layers.vectors) this.vectors.tick()
      if (layers.stagnation) this.stagnation.tick(dt, this.camera)
    }
    this.renderer.render(this.scene, this.camera)
    this.drawNames()
    // At once, while the picture is still there to be read.
    if (this.recording) this.compose(this.recording.canvas)
  }

  /** The names are drawn anew only when the eye or what is named has moved. */
  private drawNames(): void {
    if (!this.room) return
    this.camera.updateMatrixWorld()
    const now = this.camera.matrixWorld.elements.map((v) => v.toFixed(4)).join()
    if (now === this.drawn) return
    this.drawn = now
    const size = { width: this.box.clientWidth, height: this.box.clientHeight }
    const room: Box = { left: size.width, top: size.height, right: 0, bottom: 0 }
    const p = new THREE.Vector3()
    for (const corner of this.corners()) {
      p.copy(corner).project(this.camera)
      const [x, y] = [((p.x + 1) / 2) * size.width, ((1 - p.y) / 2) * size.height]
      room.left = Math.min(room.left, x)
      room.right = Math.max(room.right, x)
      room.top = Math.min(room.top, y)
      room.bottom = Math.max(room.bottom, y)
    }
    const legend = parseFloat(this.legend.style.width) || 0
    const keep: Box[] = [
      { left: 0, top: 0, right: legend ? 10 + legend : 0, bottom: legend ? 10 + parseFloat(this.legend.style.height) : 0 },
      { left: size.width - 270, top: 0, right: size.width, bottom: 40 },
    ]
    const door = this.room.doors.find((d) => d.id === this.over)
    const named = door ? [{ text: this.overlay.door?.(door.name, door.open) ?? door.name, colour: door.open ? DOOR_OPEN : DOOR_SHUT, at: door.at }] : []
    // From under a solid floor, nothing above it can be seen, nor is named over it.
    const under = this.options.showFloor && this.camera.position.y < 0
    drawLabels(this.names, under ? [] : [...named, ...this.room.labels, ...this.marks], this.camera, size, room, keep)
  }

  /** The quantities whose colours are on the picture, that of particles and lines first. */
  private quantities(): ColourBy[] {
    const { layers, colourBy, section } = this.options
    const found: ColourBy[] = []
    if (layers.particles || layers.streamlines || layers.vectors) found.push(colourBy)
    if (layers.heatmap) found.push('temperature')
    if (layers.section) found.push(section.quantity)
    const unique = [...new Set(found)]
    return this.overlay.legend ? unique : unique.filter((by) => by === colourBy)
  }

  /** The legend, drawn on a canvas of its own so that it goes into saved pictures as it is shown. */
  private drawLegend(): void {
    const canvas = this.legend
    const scale = 2
    const quantities = this.field ? this.quantities() : []
    const chips = this.field && this.options.layers.stagnation ? this.overlay.stagnation : undefined
    const columns = quantities.length * COLUMN.width + Math.max(0, quantities.length - 1) * COLUMN.gap
    const w = Math.max(columns, chips ? COLUMN.width + 20 : 0)
    const h = (quantities.length ? COLUMN.height : 0) + (chips ? 3 * 17 + 12 + (quantities.length ? COLUMN.gap : 0) : 0)
    canvas.width = Math.max(1, w * scale)
    canvas.height = Math.max(1, h * scale)
    canvas.style.width = `${w}px`
    canvas.style.height = `${h}px`
    const g = canvas.getContext('2d')!
    g.scale(scale, scale)
    if (!w) return
    const card = (x: number, y: number, wide: number, high: number) => {
      g.fillStyle = 'rgba(12, 17, 27, 0.82)'
      g.beginPath()
      g.roundRect(x, y, wide, high, 6)
      g.fill()
    }
    quantities.forEach((by, column) => this.drawScale(g, column * (COLUMN.width + COLUMN.gap), by, card))
    if (!chips) return
    const top = quantities.length ? COLUMN.height + COLUMN.gap : 0
    card(0, top, w, 3 * 17 + 12)
    g.font = '11px system-ui, sans-serif'
    g.textBaseline = 'middle'
    const thresholds = this.options.thresholds
    const speed = this.overlay.speed ?? ((ms: number) => `${ms} m/s`)
    const [still, draught] = [speed(thresholds.stagnantMs), speed(thresholds.draughtMs)]
    const limits = [`< ${still}`, `${still.split(' ')[0]}–${draught}`, `> ${draught}`]
    ;[STAGNATION_COLOURS.stagnant, STAGNATION_COLOURS.calm, STAGNATION_COLOURS.draughty].forEach((colour, i) => {
      const y = top + 14 + i * 17
      g.fillStyle = colour
      g.fillRect(9, y - 5, 10, 10)
      g.fillStyle = '#e8eef8'
      g.fillText(`${chips[i]} ${limits[i]}`, 25, y, w - 32)
    })
  }

  private drawScale(g: CanvasRenderingContext2D, x: number, by: ColourBy, card: (x: number, y: number, w: number, h: number) => void): void {
    const { width: w, height: h } = COLUMN
    const { title, format } = this.overlay.legend?.(by) ?? this.overlay
    const there = !!this.field && available(this.field, by)
    card(x, 0, w, h)
    g.font = '600 11px system-ui, sans-serif'
    g.fillStyle = '#e8eef8'
    g.textBaseline = 'top'
    // The title over two lines: the words, then the unit.
    const [words, unit] = title.split(/\s*(?=[(（][^()（）]*[)）]$)/)
    g.fillText(words, x + 9, 8, w - 18)
    g.font = '11px system-ui, sans-serif'
    g.fillStyle = '#9fb0ca'
    if (unit) g.fillText(unit, x + 9, 22, w - 18)
    const [top, bottom] = [46, h - 14]
    const stops = there ? SCALES[by] : ['#8c94a1', '#8c94a1']
    const bar = g.createLinearGradient(0, bottom, 0, top)
    stops.forEach((colour, i) => bar.addColorStop(i / (stops.length - 1), colour))
    g.fillStyle = bar
    g.fillRect(x + 10, top, 13, bottom - top)
    g.textBaseline = 'middle'
    if (!there) {
      g.fillStyle = '#e8eef8'
      g.fillText('—', x + 31, (top + bottom) / 2)
      return
    }
    const [low, high] = this.rangeFor(by)
    const beyond = beyondRange(this.field!, by, [low, high])
    for (let i = 0; i <= 4; i++) {
      const y = bottom - ((bottom - top) * i) / 4
      g.fillStyle = '#9fb0ca'
      g.fillRect(x + 23, Math.min(bottom - 1, y), 4, 1)
      const value = low + ((high - low) * i) / 4
      const mark = i === 0 && beyond[0] ? '≤ ' : i === 4 && beyond[1] ? '≥ ' : ''
      g.fillStyle = '#e8eef8'
      g.fillText(mark + format(value), x + 31, y, w - 36)
    }
  }

  /** The picture as shown, with its names, its legend and the notice of what it is. */
  private compose(out: HTMLCanvasElement): void {
    const from = this.renderer.domElement
    if (!this.recording || out !== this.recording.canvas) {
      out.width = from.width
      out.height = from.height
    }
    const g = out.getContext('2d')!
    g.drawImage(from, 0, 0, out.width, out.height)
    g.drawImage(this.names, 0, 0, out.width, out.height)
    const ratio = out.width / Math.max(1, this.box.clientWidth)
    if (parseFloat(this.legend.style.width)) g.drawImage(this.legend, 10 * ratio, 10 * ratio, (this.legend.width / 2) * ratio, (this.legend.height / 2) * ratio)
    g.font = `${12 * ratio}px system-ui, sans-serif`
    g.fillStyle = '#ffd98a'
    g.textBaseline = 'bottom'
    g.fillText(this.overlay.notice, 10 * ratio, out.height - 8 * ratio, out.width - 20 * ratio)
  }

  async picture(): Promise<Uint8Array> {
    this.renderer.render(this.scene, this.camera)
    this.drawNames()
    const out = document.createElement('canvas')
    this.compose(out)
    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('No picture could be made')
    return new Uint8Array(await blob.arrayBuffer())
  }

  /** Records what is shown until `stopRecording`; `done` is given the clip. */
  record(done: (clip: Uint8Array) => void): void {
    const canvas = document.createElement('canvas')
    this.renderer.render(this.scene, this.camera)
    this.compose(canvas)
    const stream = canvas.captureStream(30)
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm', videoBitsPerSecond: 8_000_000 })
    const parts: Blob[] = []
    recorder.ondataavailable = (e) => parts.push(e.data)
    recorder.onstop = () => {
      stream.getTracks().forEach((track) => track.stop())
      void new Blob(parts, { type: 'video/webm' }).arrayBuffer().then((bytes) => done(new Uint8Array(bytes)))
    }
    recorder.start()
    this.recording = { recorder, canvas }
  }

  stopRecording(): void {
    const recording = this.recording
    this.recording = null
    if (recording && recording.recorder.state !== 'inactive') recording.recorder.stop()
  }
}

export const canRecord = () => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('video/webm') && 'captureStream' in HTMLCanvasElement.prototype

/** A dark ground, lighter where the eye rests. */
function backdrop(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 512
  const g = canvas.getContext('2d')!
  const fill = g.createRadialGradient(256, 210, 40, 256, 256, 420)
  fill.addColorStop(0, '#1b2437')
  fill.addColorStop(1, '#0b0f18')
  g.fillStyle = fill
  g.fillRect(0, 0, 512, 512)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

/** Gives back what the GPU holds for a thing and all under it. */
function free(object: THREE.Object3D | null): void {
  object?.traverse((child) => {
    const mesh = child as THREE.Mesh
    mesh.geometry?.dispose()
    for (const material of [mesh.material].flat()) {
      if (!material) continue
      ;(material as THREE.MeshBasicMaterial).map?.dispose()
      material.dispose()
    }
  })
}
