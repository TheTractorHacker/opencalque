import * as THREE from 'three'
import type { FlowViewOptions } from '../options'
import { KINDS } from '../colors'
import { SAMPLE, type FieldTextures } from './field'
import { ACROSS, EMITTED, emittersOf, MAX_EMITTERS, MAX_SINKS, ParticleCpu, sinksOf, substepsFor, turnedEmitters, type Emitter, type Sink } from './particleCpu'
import type { FlowLayer, FlowLayerData } from './types'

/*
 * Live particles, carried through the field on the graphics card. Each particle's place is a texel of
 * a float texture, moved by a pass that reads the velocity's 3D texture; where it has been is kept in
 * a second texture, a ring of copies of the first, and drawn as a short fading tail. The window's
 * thread does nothing per particle. Where the card cannot write floats, `ParticleCpu` moves fewer of
 * them and the drawing is the same.
 *
 * Dispersion is a model, not the solver's: a random walk of the size sqrt(2k/3) of the field's
 * turbulent energy, with a correlation time of 0.3 s assumed. Without k it does nothing.
 */

export const MAX_PARTICLES = 30_000
const MAX_CPU = 4_000
/** Points of a tail for each quality. */
const SLOTS = { low: 8, standard: 14, high: 20 }
const TAU = 0.3

/** What the drawing shaders of the layers share with the rest of the picture. */
export interface Look {
  uLut: { value: THREE.Texture }
  uRange: { value: THREE.Vector2 }
  /** The quantity coloured by, as `KINDS`. */
  uKind: { value: number }
  uViewport: { value: THREE.Vector2 }
  uFocus: { value: number }
  uBg: { value: THREE.Color }
  /** Pixels of the picture to a CSS pixel. */
  uRatio: { value: number }
}

const PASS_VERTEX = /* glsl */ `
  void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`

const ADVECT = /* glsl */ `
  ${SAMPLE}
  uniform sampler2D uState, uCells;
  uniform sampler3D uTurb;
  uniform float uDt, uTime, uSeed, uReset, uDisperse;
  uniform int uSub, uCellCount, uEmitCount, uSinkCount;
  uniform vec4 uEmitC[${MAX_EMITTERS}], uEmitU[${MAX_EMITTERS}], uEmitV[${MAX_EMITTERS}];
  uniform vec4 uSinkC[${MAX_SINKS}], uSinkN[${MAX_SINKS}], uSinkU[${MAX_SINKS}], uSinkV[${MAX_SINKS}];

  uint seed;
  float random() {
    seed = seed * 747796405u + 2891336453u;
    uint w = ((seed >> ((seed >> 28u) + 4u)) ^ seed) * 277803737u;
    return float((w >> 22u) ^ w) / 4294967296.0;
  }

  vec3 anywhere() {
    int c = min(uCellCount - 1, int(random() * float(uCellCount)));
    vec3 cell = texelFetch(uCells, ivec2(c % 1024, c / 1024), 0).xyz;
    return (cell + 0.02 + 0.96 * vec3(random(), random(), random())) * uCell;
  }

  // Somewhere in the air: a cell by the walls reaches into them, so it is asked again.
  vec3 inAir() {
    vec3 p = anywhere();
    for (int i = 0; i < 8; i++) if (walled(p)) p = anywhere();
    return p;
  }

  vec3 born() {
    if (uEmitCount > 0 && random() < ${EMITTED}) {
      float pick = random();
      int e = uEmitCount - 1;
      for (int i = 0; i < uEmitCount; i++) if (pick <= uEmitC[i].w) { e = i; break; }
      float a = random() * 2.0 - 1.0, b = random() * 2.0 - 1.0;
      if (uEmitU[e].w > 0.5) {
        float r = sqrt(random()), turn = random() * 6.2831853;
        a = r * cos(turn);
        b = r * sin(turn);
      }
      vec3 q = uEmitC[e].xyz + uEmitU[e].xyz * a + uEmitV[e].xyz * b;
      if (!solidAt(q)) return q;
    }
    return inAir();
  }

  // Born within the step, not at its start: those born together do not travel as one sheet.
  vec3 entering() {
    vec3 p = born();
    vec3 d = velAt(p) * uDt * random();
    float l = length(d), longest = uCell * 0.5;
    if (l > longest) d *= longest / l;
    return open(p, d) ? p + d : p;
  }

  bool gone(vec3 p) {
    for (int i = 0; i < uSinkCount; i++) {
      vec3 d = p - uSinkC[i].xyz;
      if (abs(dot(d, uSinkN[i].xyz)) > uSinkC[i].w) continue;
      vec3 u = uSinkU[i].xyz, v = uSinkV[i].xyz;
      if (abs(dot(d, u)) <= dot(u, u) && abs(dot(d, v)) <= dot(v, v)) return true;
    }
    return false;
  }

  void main() {
    ivec2 at = ivec2(gl_FragCoord.xy);
    int index = at.x + ${ACROSS} * at.y;
    seed = uint(index) * 1973u + uint(uSeed) * 9277u + 26699u;
    random();
    vec4 state = texelFetch(uState, at, 0);
    float life = 4.0 + 6.0 * fract(float(index) * 0.618034);
    // At the start they are spread through the air, their ages over the whole of each life: born at
    // the supplies all at once, a quarter of them would travel as one crowd.
    if (uReset > 0.5) {
      gl_FragColor = vec4(inAir(), uTime - random() * life);
      return;
    }
    vec3 p = state.xyz;
    if (uTime - state.w > life || solidAt(p)) {
      gl_FragColor = vec4(entering(), uTime);
      return;
    }
    float part = uDt / float(uSub), longest = uCell * 0.5;
    for (int n = 0; n < uSub; n++) {
      vec3 a = velAt(p);
      vec3 mid = p + a * part * 0.5;
      vec3 d = (solidAt(mid) ? a : velAt(mid)) * part;
      if (uDisperse > 0.5) {
        float k = textureLod(uTurb, uvw(p), 0.0).r;
        float r = sqrt(-2.0 * log(max(1e-6, random()))), t = random() * 6.2831853;
        float s = sqrt(-2.0 * log(max(1e-6, random())));
        d += vec3(r * cos(t), r * sin(t), s * cos(random() * 6.2831853)) * sqrt(max(0.0, 2.0 * k / 3.0) * 2.0 * ${TAU} * part);
      }
      float l = length(d);
      if (l > longest) d *= longest / l;
      // Into a wall it does not go: it slides along it, or waits.
      if (open(p, d)) p += d;
      else if (open(p, d * vec3(0, 1, 1))) p += d * vec3(0, 1, 1);
      else if (open(p, d * vec3(1, 0, 1))) p += d * vec3(1, 0, 1);
      else if (open(p, d * vec3(1, 1, 0))) p += d * vec3(1, 1, 0);
      else if (open(p, d * vec3(1, 0, 0))) p += d * vec3(1, 0, 0);
      else if (open(p, d * vec3(0, 1, 0))) p += d * vec3(0, 1, 0);
      else if (open(p, d * vec3(0, 0, 1))) p += d * vec3(0, 0, 1);
      if (gone(p)) {
        gl_FragColor = vec4(entering(), uTime);
        return;
      }
    }
    gl_FragColor = vec4(p, state.w);
  }
`

const COPY = /* glsl */ `
  uniform sampler2D uState;
  uniform float uFrom;
  void main() { gl_FragColor = texelFetch(uState, ivec2(gl_FragCoord.x, gl_FragCoord.y - uFrom), 0); }
`

/** Where a particle is now (k 0) or was k records ago, and how it is coloured. */
const TRACE = /* glsl */ `
  ${SAMPLE}
  uniform sampler2D uState, uHistory;
  uniform int uHead, uSlots, uRows;
  uniform float uTail;
  uniform float uTime, uBase, uKind, uFocus, uOpacity, uSize1, uRatio;
  uniform vec2 uOffset, uRange, uViewport;
  ivec2 texel(int i) { return ivec2(i % ${ACROSS}, i / ${ACROSS}); }
  vec4 past(int i, int k) {
    if (k == 0) return texelFetch(uState, texel(i), 0);
    int slot = (uHead - (k - 1) + uSlots) % uSlots;
    return texelFetch(uHistory, texel(i) + ivec2(0, slot * uRows), 0);
  }
  vec3 world(vec3 p) { return vec3(p.x + uOffset.x, p.z + uBase, p.y + uOffset.y); }
  float fade(int i, float born) {
    float age = uTime - born, life = 4.0 + 6.0 * fract(float(i) * 0.618034);
    return clamp(min(age / 0.5, (life - age) / 1.0), 0.0, 1.0);
  }
  float shade(vec3 p) {
    float v = valueAt(p, uKind);
    return v < -1e8 ? -1.0 : clamp((v - uRange.x) / max(1e-4, uRange.y - uRange.x), 0.0, 1.0);
  }
`

const TAIL_VERTEX = /* glsl */ `
  ${TRACE}
  // The piece of the tail (from the record before it in time), which of its two ends, which side.
  attribute vec3 aCorner;
  varying float vValue, vAlpha, vSide, vDepth;
  void main() {
    int i = gl_InstanceID, piece = int(aCorner.x), k = piece + int(aCorner.y);
    vec4 head = past(i, 0);
    vec4 near = past(i, piece), far = past(i, piece + 1);
    // A record from before it was born is another life's: the tail ends at the last of its own. And a
    // straight piece that would cut through a wall or the corner of one is left out, both its ends.
    if (far.w != head.w || !clearChord(near.xyz, far.xyz)) {
      vValue = vAlpha = vSide = vDepth = 0.0;
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    vec4 here = k == piece ? near : far;
    vec4 next = k < uSlots ? past(i, k + 1) : here;
    vec4 before = k > 0 ? past(i, k - 1) : here;
    if (next.w != head.w) next = here;
    vec3 along = before.xyz - next.xyz;
    vec4 mv = modelViewMatrix * vec4(world(here.xyz), 1.0);
    vec4 clip = projectionMatrix * mv;
    vec4 ahead = projectionMatrix * (mv + vec4(normalize(mat3(modelViewMatrix) * along.xzy + vec3(1e-9)) * 0.01, 0.0));
    vec2 dir = normalize((ahead.xy / ahead.w - clip.xy / clip.w) * uViewport + vec2(1e-6));
    // How far along the tail asked for: it may be shorter than the records kept.
    float t = min(1.0, float(k) / uTail);
    float width = uSize1 * uRatio * mix(0.9, 0.3, t);
    clip.xy += vec2(-dir.y, dir.x) * aCorner.z * width / uViewport * clip.w;
    gl_Position = clip;
    vValue = shade(here.xyz);
    vAlpha = uOpacity * fade(i, head.w) * pow(1.0 - t, 1.4) * shownAt(here.xyz);
    vSide = aCorner.z;
    vDepth = -mv.z - uFocus;
  }
`

const HEAD_VERTEX = /* glsl */ `
  ${TRACE}
  varying float vValue, vAlpha, vSide, vDepth;
  void main() {
    int i = gl_VertexID;
    vec4 head = past(i, 0);
    vec4 mv = modelViewMatrix * vec4(world(head.xyz), 1.0);
    gl_Position = projectionMatrix * mv;
    vDepth = -mv.z - uFocus;
    gl_PointSize = uSize1 * uRatio * 1.45 * clamp(uFocus / -mv.z, 0.6, 1.7);
    vValue = shade(head.xyz);
    vAlpha = uOpacity * fade(i, head.w) * shownAt(head.xyz);
    vSide = 0.0;
  }
`

const DRAW = (round: boolean) => /* glsl */ `
  uniform sampler2D uLut;
  uniform vec3 uBg;
  varying float vValue, vAlpha, vSide, vDepth;
  void main() {
    ${round ? 'vec2 d = gl_PointCoord * 2.0 - 1.0; float soft = 1.0 - smoothstep(0.55, 1.0, length(d));' : 'float soft = 1.0 - smoothstep(0.4, 1.0, abs(vSide));'}
    float alpha = vAlpha * soft;
    if (alpha < 0.01) discard;
    // Grey where the quantity coloured by has no value.
    vec3 colour = vValue < 0.0 ? vec3(0.55, 0.58, 0.63) : texture2D(uLut, vec2(vValue, 0.5)).rgb;
    ${round ? 'colour = mix(colour, vec3(1.0), 0.28 * (1.0 - smoothstep(0.0, 0.7, length(d))));' : ''}
    colour = mix(colour, uBg, clamp(vDepth * 0.1, 0.0, 0.35));
    gl_FragColor = vec4(colour, alpha);
  }
`

function target(height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(ACROSS, height, { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, stencilBuffer: false })
}

function floats(data: Float32Array<ArrayBufferLike>): THREE.DataTexture {
  const made = new THREE.DataTexture(data as Float32Array<ArrayBuffer>, ACROSS, data.length / 4 / ACROSS, THREE.RGBAFormat, THREE.FloatType)
  made.needsUpdate = true
  return made
}

interface Buffers {
  count: number
  rows: number
  slots: number
  /** On the card: the two states, read from one and written to the other, and the records. */
  gpu: { states: THREE.WebGLRenderTarget[]; history: THREE.WebGLRenderTarget } | null
  cpu: { sim: ParticleCpu; state: THREE.DataTexture; history: THREE.DataTexture } | null
}

export class ParticleLayer implements FlowLayer {
  readonly object = new THREE.Group()
  /** Whether the card moves them. */
  readonly gpu: boolean
  private buffers: Buffers | null = null
  private options: FlowViewOptions | null = null
  private emitters: Emitter[] = []
  /** Seconds into the sweeping of the oscillating fans. */
  private swung = 0
  private sinks: Sink[] = []
  private time = 0
  private since = 0
  /** Seconds from one record to the next, as it comes: no less than a frame. */
  private step = 0
  private head = 0
  private now = 0
  private frame = 0
  /** The share of the particles drawn and moved, as the frame rate allows. */
  private share = 1
  private fresh = true
  private pass = new THREE.Scene()
  private eye = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private quad: THREE.Mesh
  private advect: THREE.ShaderMaterial
  private copy: THREE.ShaderMaterial
  private tail: THREE.ShaderMaterial
  private heads: THREE.ShaderMaterial
  private trace: Record<string, THREE.IUniform>
  private tailMesh: THREE.Mesh | null = null
  private headPoints: THREE.Points | null = null

  constructor(
    private renderer: THREE.WebGLRenderer,
    private textures: FieldTextures,
    look: Look,
    cpu = false,
  ) {
    this.gpu = !cpu && renderer.extensions.has('EXT_color_buffer_float') && renderer.capabilities.maxVertexTextures >= 8
    const vectors = (n: number) => ({ value: Array.from({ length: n }, () => new THREE.Vector4()) })
    this.advect = new THREE.ShaderMaterial({
      vertexShader: PASS_VERTEX,
      fragmentShader: ADVECT,
      uniforms: {
        ...textures.uniforms,
        uState: { value: null },
        uDt: { value: 0 },
        uTime: { value: 0 },
        uSeed: { value: 0 },
        uReset: { value: 0 },
        uDisperse: { value: 0 },
        uSub: { value: 1 },
        uEmitCount: { value: 0 },
        uSinkCount: { value: 0 },
        uEmitC: vectors(MAX_EMITTERS),
        uEmitU: vectors(MAX_EMITTERS),
        uEmitV: vectors(MAX_EMITTERS),
        uSinkC: vectors(MAX_SINKS),
        uSinkN: vectors(MAX_SINKS),
        uSinkU: vectors(MAX_SINKS),
        uSinkV: vectors(MAX_SINKS),
      },
      depthTest: false,
      depthWrite: false,
    })
    this.copy = new THREE.ShaderMaterial({ vertexShader: PASS_VERTEX, fragmentShader: COPY, uniforms: { uState: { value: null }, uFrom: { value: 0 } }, depthTest: false, depthWrite: false })
    this.quad = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3)), this.advect)
    this.quad.frustumCulled = false
    this.pass.add(this.quad)
    this.trace = {
      ...textures.uniforms,
      ...(look as unknown as Record<string, THREE.IUniform>),
      uState: { value: null },
      uHistory: { value: null },
      uHead: { value: 0 },
      uSlots: { value: 1 },
      uTail: { value: 1 },
      uRows: { value: 1 },
      uTime: { value: 0 },
      uBase: { value: 0 },
      uOffset: { value: new THREE.Vector2() },
      uOpacity: { value: 0.85 },
      uSize1: { value: 2.5 },
    }
    const shared = { uniforms: this.trace, transparent: true, depthWrite: false }
    this.tail = new THREE.ShaderMaterial({ ...shared, vertexShader: TAIL_VERTEX, fragmentShader: DRAW(false), side: THREE.DoubleSide })
    this.heads = new THREE.ShaderMaterial({ ...shared, vertexShader: HEAD_VERTEX, fragmentShader: DRAW(true) })
  }

  /** How many are shown now, of how many asked for. */
  get count(): { shown: number; asked: number } {
    return { shown: Math.floor((this.buffers?.count ?? 0) * this.share), asked: this.options?.particles.count ?? 0 }
  }

  /** Sets the share drawn, kept at a thousand particles at least. */
  thin(share: number): void {
    this.share = share
    this.applyShare()
  }

  private applyShare(): void {
    const b = this.buffers
    if (!b || !this.tailMesh) return
    const shown = Math.min(b.count, Math.max(1000, Math.round(b.count * this.share)))
    this.share = shown / b.count
    ;(this.tailMesh.geometry as THREE.InstancedBufferGeometry).instanceCount = shown
    this.headPoints!.geometry.setDrawRange(0, shown)
  }

  /** Turns what oscillating fans give off to where their heads are, `timeS` into their sweeping. */
  swing(timeS: number): void {
    this.swung = timeS
    if (this.emitters.some((e) => e.sweep)) this.aim()
  }

  private aim(): void {
    const emitters = turnedEmitters(this.emitters, this.swung)
    const u = this.advect.uniforms
    u.uEmitCount.value = emitters.length
    emitters.forEach((e, i) => {
      u.uEmitC.value[i].set(...e.c, e.upTo)
      u.uEmitU.value[i].set(...e.u, e.disc ? 1 : 0)
      u.uEmitV.value[i].set(...e.v, 0)
    })
    this.buffers?.cpu?.sim.aim(emitters)
  }

  setData({ setup, field, centre }: FlowLayerData): void {
    this.emitters = emittersOf(setup, field)
    this.sinks = sinksOf(setup, field)
    const u = this.advect.uniforms
    u.uSinkCount.value = this.sinks.length
    this.sinks.forEach((s, i) => {
      u.uSinkC.value[i].set(...s.c, s.deep)
      u.uSinkN.value[i].set(...s.n, 0)
      u.uSinkU.value[i].set(...s.u, 0)
      u.uSinkV.value[i].set(...s.v, 0)
    })
    this.trace.uOffset.value.set((field.originMm.x - centre.x) / 1000, (field.originMm.y - centre.y) / 1000)
    this.trace.uBase.value = field.originMm.z / 1000
    this.buffers?.cpu?.sim.setAir(field, this.emitters, this.sinks, this.textures.cells, this.textures.cellCount, this.textures.walled)
    this.aim()
  }

  setOptions(options: FlowViewOptions): void {
    this.options = options
    const { particles } = options
    this.trace.uOpacity.value = particles.opacity
    this.trace.uSize1.value = particles.sizePx
    this.advect.uniforms.uDisperse.value = particles.dispersion && this.textures.uniforms.uHasTurb.value ? 1 : 0
  }

  /** Born anew at the next step: the room is another, or the card's memory was lost. */
  reset(): void {
    this.fresh = true
  }

  private allocate(): void {
    const options = this.options!
    const asked = Math.max(1000, Math.min(this.gpu ? MAX_PARTICLES : MAX_CPU, Math.round(options.particles.count)))
    const slots = SLOTS[options.quality]
    const was = this.buffers
    if (was && was.count === asked && was.slots === slots) return
    this.release()
    const rows = Math.ceil(asked / ACROSS)
    let gpu: Buffers['gpu'] = null
    let cpu: Buffers['cpu'] = null
    if (this.gpu) gpu = { states: [target(rows), target(rows)], history: target(rows * slots) }
    else {
      const sim = new ParticleCpu(asked, rows, slots)
      cpu = { sim, state: floats(sim.state), history: floats(sim.history) }
      sim.setAir(this.textures.field!, turnedEmitters(this.emitters, this.swung), this.sinks, this.textures.cells, this.textures.cellCount, this.textures.walled)
    }
    this.buffers = { count: asked, rows, slots, gpu, cpu }
    const tail = new THREE.InstancedBufferGeometry()
    const corners: number[] = []
    const index: number[] = []
    // Each piece has vertices of its own, so that it can be left out whole.
    for (let k = 0; k < slots; k++) {
      corners.push(k, 0, -1, k, 0, 1, k, 1, -1, k, 1, 1)
      index.push(k * 4, k * 4 + 1, k * 4 + 2, k * 4 + 1, k * 4 + 3, k * 4 + 2)
    }
    tail.setAttribute('aCorner', new THREE.Float32BufferAttribute(corners, 3))
    // three reads the number of vertices from `position`, which the shader does not use.
    tail.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(slots * 12), 3))
    tail.setIndex(index)
    this.tailMesh = new THREE.Mesh(tail, this.tail)
    const points = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(asked * 3), 3))
    this.headPoints = new THREE.Points(points, this.heads)
    for (const made of [this.tailMesh, this.headPoints]) {
      made.frustumCulled = false
      made.renderOrder = 4
      this.object.add(made)
    }
    this.trace.uSlots.value = slots
    this.trace.uRows.value = rows
    this.applyShare()
    this.fresh = true
  }

  private run(material: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget, from: number, rows: number): void {
    this.quad.material = material
    to.viewport.set(0, from, ACROSS, rows)
    to.scissor.set(0, from, ACROSS, rows)
    to.scissorTest = true
    this.renderer.setRenderTarget(to)
    this.renderer.render(this.pass, this.eye)
  }

  private move(dt: number, reset: boolean): void {
    const b = this.buffers!
    const field = this.textures.field!
    this.time += dt
    this.frame = (this.frame + 1) % 1_000_000
    if (b.cpu) {
      if (reset) b.cpu.sim.reset(this.time)
      else b.cpu.sim.step(dt, this.time)
      return
    }
    const u = this.advect.uniforms
    u.uState.value = b.gpu!.states[this.now].texture
    u.uDt.value = dt
    u.uTime.value = this.time
    u.uSeed.value = this.frame
    u.uReset.value = reset ? 1 : 0
    u.uSub.value = substepsFor(this.textures.maxSpeed, dt, field.cellMm)
    this.now = 1 - this.now
    this.run(this.advect, b.gpu!.states[this.now], 0, b.rows)
  }

  private record(): void {
    const b = this.buffers!
    this.head = (this.head + 1) % b.slots
    if (b.cpu) return b.cpu.sim.record(this.head)
    this.copy.uniforms.uState.value = b.gpu!.states[this.now].texture
    this.copy.uniforms.uFrom.value = this.head * b.rows
    this.run(this.copy, b.gpu!.history, this.head * b.rows, b.rows)
  }

  tick(dt: number): void {
    const options = this.options
    if (!options || !this.textures.field || !this.textures.cellCount) return
    this.allocate()
    const b = this.buffers!
    const every = Math.max(0.01, options.particles.trailS / b.slots)
    if (!this.fresh && dt <= 0) return this.show()
    const cleared = this.renderer.autoClear
    this.renderer.autoClear = false
    if (this.fresh) {
      this.fresh = false
      this.time = 10
      this.since = 0
      // The records of the life before are not this one's: none carries a birth of after now.
      this.move(0, true)
      // Run on a tail's length, so that there are tails to see at once, paused or not.
      for (let i = 0; i < b.slots; i++) {
        this.move(every, false)
        this.record()
      }
      this.step = every
    } else {
      this.move(dt, false)
      this.step += (Math.max(every, dt) - this.step) * 0.1
      this.since += dt
      if (this.since >= every) {
        this.since %= every
        this.record()
      }
    }
    this.renderer.setRenderTarget(null)
    this.renderer.autoClear = cleared
    if (b.cpu) b.cpu.state.needsUpdate = b.cpu.history.needsUpdate = true
    this.show()
  }

  private show(): void {
    const b = this.buffers!
    this.trace.uState.value = b.cpu ? b.cpu.state : b.gpu!.states[this.now].texture
    this.trace.uHistory.value = b.cpu ? b.cpu.history : b.gpu!.history.texture
    this.trace.uHead.value = this.head
    this.trace.uTail.value = Math.max(0.001, Math.min(b.slots, this.options!.particles.trailS / Math.max(0.001, this.step)))
    this.trace.uTime.value = this.time
    this.trace.uKind.value = KINDS.indexOf(this.options!.colourBy)
  }

  /** Where every particle is and was, read back from the card: for `straying`. Null before any is drawn. */
  read(): { state: Float32Array; history: Float32Array; count: number; rows: number; slots: number; head: number } | null {
    const b = this.buffers
    if (!b) return null
    const { rows, slots } = b
    const head = this.head
    const count = Math.floor(b.count * this.share)
    if (b.cpu) return { state: b.cpu.sim.state, history: b.cpu.sim.history, count, rows, slots, head }
    const state = new Float32Array(ACROSS * rows * 4)
    const history = new Float32Array(ACROSS * rows * slots * 4)
    this.renderer.readRenderTargetPixels(b.gpu!.states[this.now], 0, 0, ACROSS, rows, state)
    this.renderer.readRenderTargetPixels(b.gpu!.history, 0, 0, ACROSS, rows * slots, history)
    return { state, history, count, rows, slots, head }
  }

  private release(): void {
    const b = this.buffers
    this.buffers = null
    for (const made of [this.tailMesh, this.headPoints]) {
      made?.removeFromParent()
      made?.geometry.dispose()
    }
    this.tailMesh = null
    this.headPoints = null
    b?.gpu?.states.forEach((t) => t.dispose())
    b?.gpu?.history.dispose()
    b?.cpu?.state.dispose()
    b?.cpu?.history.dispose()
  }

  dispose(): void {
    this.release()
    this.object.removeFromParent()
    this.quad.geometry.dispose()
    for (const m of [this.advect, this.copy, this.tail, this.heads]) m.dispose()
  }
}
