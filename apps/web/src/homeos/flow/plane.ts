import type { FlowField, FlowSetup } from '@opencalque/homeos/flow-types'
import * as THREE from 'three'
import { KINDS } from './colors'
import { SAMPLE, type FieldTextures } from './layers/field'
import type { Look } from './layers/particles'
import type { FlowLayer, FlowLayerData } from './layers/types'
import type { FlowViewOptions } from './options'
import { shownRooms } from './room'

/*
 * A flat cut through the air: the heatmap (temperature at a height) and the cross-section (any
 * quantity, across x, y or z). The card reads the field's own textures at every pixel, so the colours
 * run smoothly, the plane stops at solid cells and nothing is copied when it is moved.
 */

export type Axis = 'x' | 'y' | 'z'

const VERTEX = /* glsl */ `
  uniform vec2 uOffset;
  uniform float uBase, uFocus;
  varying vec3 vAir;
  varying float vDepth;
  void main() {
    // The vertex is in the air's metres: plan x, plan y, up.
    vAir = position;
    vec4 mv = modelViewMatrix * vec4(position.x + uOffset.x, position.z + uBase, position.y + uOffset.y, 1.0);
    vDepth = -mv.z - uFocus;
    gl_Position = projectionMatrix * mv;
  }
`

const FRAGMENT = /* glsl */ `
  ${SAMPLE}
  uniform sampler2D uLut;
  uniform float uKind, uOpacity;
  uniform vec2 uRange;
  uniform vec3 uBg;
  varying vec3 vAir;
  varying float vDepth;
  void main() {
    vec3 p = clamp(vAir, vec3(0.001), uCell * uSize - 0.001);
    // Up to the walls' faces, and no further: the cells alone would stop short of them or run into them.
    if (walled(p) || shownAt(p) < 0.5) discard;
    // Between the last cell and a wall's face, the value of the air next to it, across the cut.
    if (textureLod(uVel, uvw(p), 0.0).a < 0.5) {
      vec3 found = p;
      for (int n = 0; n < 8; n++) {
        vec3 step = vec3(n % 2 == 0 ? uCell : -uCell, 0.0, 0.0) * (n < 4 ? 0.7 : 1.3);
        if ((n / 2) % 2 == 1) step = step.yxz;
        if (textureLod(uVel, uvw(p + step), 0.0).a >= 0.5 && !walled(p + step)) { found = p + step; break; }
      }
      p = found;
    }
    float air = textureLod(uVel, uvw(p), 0.0).a;
    float v = valueAt(p, uKind);
    if (air < 0.01 || v < -1e8) discard;
    float value = clamp((v - uRange.x) / max(1e-4, uRange.y - uRange.x), 0.0, 1.0);
    vec3 colour = texture2D(uLut, vec2(value, 0.5)).rgb;
    // Contours at each tenth of the scale: the eye reads a value by them.
    float band = fract(value * 10.0);
    float line = 1.0 - smoothstep(0.0, fwidth(value * 10.0) * 1.2 + 1e-5, min(band, 1.0 - band));
    colour = mix(colour, vec3(1.0), line * 0.2 * step(0.05, value) * step(value, 0.95));
    colour = mix(colour, uBg, clamp(vDepth * 0.1, 0.0, 0.3));
    gl_FragColor = vec4(colour, uOpacity * smoothstep(0.5, 0.6, air));
  }
`

/** Where a cut lies, in plan mm (height for z), kept within the air. */
export function cutAt(field: FlowField, axis: Axis, mm: number): number {
  const low = field.originMm[axis]
  const cells = axis === 'x' ? field.nx : axis === 'y' ? field.ny : field.nz
  return Math.max(low + field.cellMm / 2, Math.min(low + (cells - 0.5) * field.cellMm, mm))
}

/** The heights of floor level, the occupied zone and ceiling level, mm above the floor. */
export const levelHeights = (heightMm: number) => ({ floor: 100, occupied: Math.min(1100, heightMm / 2), ceiling: Math.max(100, heightMm - 100) })

/** The least and the greatest temperature of the air shown in the cut at a height, and where (plan mm). */
export function extremesAt(field: FlowField, mm: number, shows: (x: number, y: number) => boolean) {
  const { nx, ny, cellMm, originMm: o } = field
  const k = Math.max(0, Math.min(field.nz - 1, Math.floor((cutAt(field, 'z', mm) - o.z) / cellMm)))
  type Spot = { x: number; y: number; z: number; value: number }
  let cold = null as Spot | null
  let hot = null as Spot | null
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const c = i + nx * (j + ny * k)
      if (field.solid[c]) continue
      const at = { x: o.x + (i + 0.5) * cellMm, y: o.y + (j + 0.5) * cellMm }
      if (!shows(at.x, at.y)) continue
      const value = field.temperature[c]
      if (!cold || value < cold.value) cold = { ...at, z: mm, value }
      if (!hot || value > hot.value) hot = { ...at, z: mm, value }
    }
  }
  return { cold, hot }
}

export class SliceLayer implements FlowLayer {
  readonly object = new THREE.Group()
  /** What the plane is dragged by. */
  readonly handles: THREE.Mesh[] = []
  private material: THREE.ShaderMaterial
  private sheet: THREE.Mesh
  private frame = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xdfe8f5, transparent: true, opacity: 0.5 }))
  private knob = new THREE.SphereGeometry(0.033, 16, 12)
  private knobPaint = new THREE.MeshBasicMaterial({ color: 0xf2f6ff, fog: false })
  private data: FlowLayerData | null = null
  private options: FlowViewOptions | null = null
  private built = ''
  /** The cut's place now: axis, and plan mm (height for z). */
  axis: Axis = 'z'
  atMm = 0

  constructor(
    private kind: 'heatmap' | 'section',
    textures: FieldTextures,
    look: Look,
    private lut: (by: string) => THREE.Texture,
  ) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      uniforms: { ...textures.uniforms, uBg: look.uBg, uFocus: look.uFocus, uLut: { value: lut('temperature') }, uRange: { value: new THREE.Vector2(0, 1) }, uKind: { value: 1 }, uOpacity: { value: 0.4 }, uOffset: { value: new THREE.Vector2() }, uBase: { value: 0 } },
      transparent: true,
      side: THREE.DoubleSide,
      depthWrite: false,
    })
    const quad = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3))
    quad.setIndex([0, 1, 2, 0, 2, 3])
    this.sheet = new THREE.Mesh(quad, this.material)
    this.sheet.frustumCulled = false
    this.sheet.renderOrder = kind === 'heatmap' ? 1 : 2
    this.frame.renderOrder = 2
    this.object.add(this.sheet, this.frame)
  }

  /** `range` is of the quantity the plane shows. */
  setData(data: FlowLayerData): void {
    this.data = data
    this.material.uniforms.uRange.value.set(...data.range)
    this.place()
  }

  setOptions(options: FlowViewOptions): void {
    this.options = options
    this.place()
  }

  tick(): void {}

  private place(): void {
    const { data, options } = this
    if (!data || !options) return
    const { setup, field, centre } = data
    const section = this.kind === 'section'
    const quantity = section ? options.section.quantity : 'temperature'
    this.axis = section ? options.section.axis : 'z'
    this.atMm = cutAt(field, this.axis, section ? options.section.positionMm : options.heatmap.heightMm)
    const u = this.material.uniforms
    u.uKind.value = KINDS.indexOf(quantity)
    u.uLut.value = this.lut(quantity)
    u.uOpacity.value = section ? (options.layers.heatmap ? 0.85 : 0.62) : options.heatmap.opacity
    const o = field.originMm
    u.uOffset.value.set((o.x - centre.x) / 1000, (o.y - centre.y) / 1000)
    u.uBase.value = o.z / 1000
    const [w, d, h] = [field.nx, field.ny, field.nz].map((n) => (n * field.cellMm) / 1000)
    const at = (this.atMm - o[this.axis]) / 1000
    const corners: [number, number, number][] =
      this.axis === 'z' ? [[0, 0, at], [w, 0, at], [w, d, at], [0, d, at]] : this.axis === 'x' ? [[at, 0, 0], [at, d, 0], [at, d, h], [at, 0, h]] : [[0, at, 0], [w, at, 0], [w, at, h], [0, at, h]]
    const position = this.sheet.geometry.getAttribute('position') as THREE.BufferAttribute
    corners.forEach((c, i) => position.setXYZ(i, ...c))
    position.needsUpdate = true
    this.outline(setup, centre, corners.map(([x, y, z]) => new THREE.Vector3(x + u.uOffset.value.x, z + u.uBase.value, y + u.uOffset.value.y)))
    // A knob is picked where it stands even before the next picture is drawn.
    this.object.updateMatrixWorld(true)
  }

  /** The line round the cut, and the knobs it is dragged by. */
  private outline(setup: FlowSetup, centre: { x: number; y: number }, corners: THREE.Vector3[]): void {
    const rings = shownRooms(setup, this.options!.isolatedRoom).flatMap((r) => [r.outline, ...r.holes])
    const level = this.axis === 'z'
    const y = this.atMm / 1000
    const flat = (p: { x: number; y: number }) => new THREE.Vector3((p.x - centre.x) / 1000, y, (p.y - centre.y) / 1000)
    const lines = level ? rings.flatMap((ring) => ring.flatMap((p, i) => [flat(p), flat(ring[(i + 1) % ring.length])])) : corners.flatMap((c, i) => [c, corners[(i + 1) % 4]])
    const key = JSON.stringify([this.axis, setup.outline.length, lines.length])
    if (key !== this.built) {
      this.built = key
      this.frame.geometry.dispose()
      this.frame.geometry = new THREE.BufferGeometry()
      for (const knob of this.handles.splice(0)) knob.removeFromParent()
    }
    this.frame.geometry.setFromPoints(lines)
    // At the corners of the outline (of a room with very many, every so many); across, at the two lower corners.
    const every = Math.ceil(setup.outline.length / 8)
    const places = level ? setup.outline.filter((_, i) => !(i % every)).map(flat) : corners.slice(0, 2)
    places.forEach((place, i) => {
      if (!this.handles[i]) {
        const knob = new THREE.Mesh(this.knob, this.knobPaint)
        knob.renderOrder = 5
        this.handles.push(knob)
        this.object.add(knob)
      }
      this.handles[i].position.copy(place)
      this.handles[i].visible = this.kind === 'section'
    })
  }

  dispose(): void {
    this.object.removeFromParent()
    this.sheet.geometry.dispose()
    this.frame.geometry.dispose()
    ;(this.frame.material as THREE.Material).dispose()
    this.material.dispose()
    this.knob.dispose()
    this.knobPaint.dispose()
  }
}
