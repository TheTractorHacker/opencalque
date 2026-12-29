import * as THREE from 'three'
import { SCALES, type ColourBy } from './colors'
import type { Trace } from './trails'

/*
 * The flow trajectories as drawn: each a ribbon that faces the eye, shaded as a round tube, with
 * bright pulses travelling along it at the speed of the air. Each vertex holds where it is in the
 * state of the air before and in the newest one, and the card blends between them: the pulses and a
 * blend cost the window's thread nothing.
 */

/** A colour scale as a texture to look colours up in, its values as they are to be shown. */
export function scaleTexture(by: ColourBy): THREE.DataTexture {
  const stops = SCALES[by].map((s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16)))
  const data = new Uint8Array(256 * 4)
  for (let i = 0; i < 256; i++) {
    const x = (i / 255) * (stops.length - 1)
    const k = Math.min(stops.length - 2, Math.floor(x))
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round(stops[k][c] + (stops[k + 1][c] - stops[k][c]) * (x - k))
    data[i * 4 + 3] = 255
  }
  const texture = new THREE.DataTexture(data, 256, 1)
  texture.magFilter = texture.minFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

/** In place of a quantity where there is none (air never supplied has no age): drawn grey. */
export const NO_VALUE = -1e9

/** The uniforms that the trajectories and the cut plane share. */
export interface Shared {
  uBlend: { value: number }
  uTime: { value: number }
  uLut: { value: THREE.Texture }
  uRange: { value: THREE.Vector2 }
  /** 0 colours by speed, 1 by temperature. */
  uBy: { value: number }
  uViewport: { value: THREE.Vector2 }
  /** Width of a line in pixels of the picture, and the distance from the eye it is that wide at. */
  uWidth: { value: number }
  uFocus: { value: number }
  uBg: { value: THREE.Color }
}

const VERTEX = /* glsl */ `
  attribute vec3 aPosB;
  attribute vec3 aTanA;
  attribute vec3 aTanB;
  attribute vec4 aValA; // speed, temperature, time, alpha
  attribute vec4 aValB;
  attribute float aSide;
  attribute float aPhase;
  uniform float uBlend, uWidth, uFocus, uBy;
  uniform vec2 uViewport, uRange;
  varying float vSide, vTimeA, vTimeB, vPhase, vValue, vAlpha, vDepth;
  void main() {
    vec4 mv = modelViewMatrix * vec4(mix(position, aPosB, uBlend), 1.0);
    vec3 tangent = normalMatrix * mix(aTanA, aTanB, uBlend);
    vec4 clip = projectionMatrix * mv;
    vec4 ahead = projectionMatrix * (mv + vec4(normalize(tangent + vec3(1e-6)) * 0.01, 0.0));
    vec2 along = normalize((ahead.xy / ahead.w - clip.xy / clip.w) * uViewport + vec2(1e-6));
    vec4 value = mix(aValA, aValB, uBlend);
    // A line thins away at its loose end rather than fading: it stays whole to the depth test.
    float width = uWidth * clamp(uFocus / -mv.z, 0.6, 1.6) * sqrt(value.w);
    clip.xy += vec2(-along.y, along.x) * aSide * width / uViewport * clip.w;
    gl_Position = clip;
    vSide = aSide;
    vTimeA = aValA.z;
    vTimeB = aValB.z;
    vPhase = aPhase;
    float raw = uBy < 0.5 ? value.x : value.y;
    vValue = raw < -1e5 ? -1.0 : clamp((raw - uRange.x) / max(1e-4, uRange.y - uRange.x), 0.0, 1.0);
    vAlpha = value.w;
    vDepth = -mv.z - uFocus;
  }
`

const FRAGMENT = /* glsl */ `
  uniform float uBlend, uTime;
  uniform sampler2D uLut;
  uniform vec3 uBg;
  varying float vSide, vTimeA, vTimeB, vPhase, vValue, vAlpha, vDepth;
  const float PERIOD = 2.0;
  // 0 between pulses, 1 at the head of one; the sides lag, so that the head is pointed.
  float pulse(float time) {
    float p = fract((time - uTime) / PERIOD + vPhase + abs(vSide) * 0.045);
    return smoothstep(0.7, 0.96, p) * (1.0 - smoothstep(0.96, 0.99, p));
  }
  void main() {
    if (vAlpha < 0.03) discard;
    float round = sqrt(max(0.0, 1.0 - vSide * vSide * 0.9));
    vec3 base = vValue < 0.0 ? vec3(0.55, 0.58, 0.63) : texture2D(uLut, vec2(vValue, 0.5)).rgb;
    // The two states' pulses cross over, rather than racing from one's places to the other's.
    float head = mix(pulse(vTimeA), pulse(vTimeB), uBlend);
    vec3 colour = base * (0.3 + 0.62 * round) + vec3(0.1) * pow(round, 10.0);
    colour = mix(colour, mix(base, vec3(1.0), 0.72), head * (0.45 + 0.55 * round));
    colour = mix(colour, uBg, clamp(vDepth * 0.11, 0.0, 0.42));
    gl_FragColor = vec4(colour, 1.0);
  }
`

export class Ribbons {
  readonly mesh: THREE.Mesh
  private arrays: Record<'posA' | 'posB' | 'tanA' | 'tanB' | 'valA' | 'valB', THREE.BufferAttribute>
  private filled = false

  constructor(
    readonly lines: number,
    readonly points: number,
    shared: Shared,
  ) {
    const vertices = lines * points * 2
    const geometry = new THREE.BufferGeometry()
    const attribute = (name: string, size: number) => {
      const made = new THREE.BufferAttribute(new Float32Array(vertices * size), size).setUsage(THREE.DynamicDrawUsage)
      geometry.setAttribute(name, made)
      return made
    }
    this.arrays = { posA: attribute('position', 3), posB: attribute('aPosB', 3), tanA: attribute('aTanA', 3), tanB: attribute('aTanB', 3), valA: attribute('aValA', 4), valB: attribute('aValB', 4) }
    const side = attribute('aSide', 1)
    const phase = attribute('aPhase', 1)
    const index = new Uint32Array(lines * (points - 1) * 6)
    let at = 0
    for (let l = 0; l < lines; l++) {
      for (let k = 0; k < points; k++) {
        const v = (l * points + k) * 2
        side.array.set([-1, 1], v)
        phase.array.set([(l * 0.618034) % 1, (l * 0.618034) % 1], v)
        if (k < points - 1) {
          index.set([v, v + 1, v + 2, v + 1, v + 3, v + 2], at)
          at += 6
        }
      }
    }
    geometry.setIndex(new THREE.BufferAttribute(index, 1))
    const material = new THREE.ShaderMaterial({ uniforms: shared as unknown as Record<string, THREE.IUniform>, vertexShader: VERTEX, fragmentShader: FRAGMENT, side: THREE.DoubleSide })
    this.mesh = new THREE.Mesh(geometry, material)
    this.mesh.frustumCulled = false
    this.mesh.renderOrder = 1
  }

  /** Takes a newer state of every line: what was the newest becomes the one blended from. `world` turns plan millimetres into the scene's metres. */
  set(traces: Trace[], centre: { x: number; y: number }): void {
    const { posA, posB, tanA, tanB, valA, valB } = this.arrays
    if (this.filled) {
      posA.array.set(posB.array)
      tanA.array.set(tanB.array)
      valA.array.set(valB.array)
    }
    const n = this.points
    const world = new Float32Array(n * 3)
    traces.forEach((line, l) => {
      for (let k = 0; k < n; k++) {
        world[k * 3] = (line.points[k * 3] - centre.x) / 1000
        world[k * 3 + 1] = line.points[k * 3 + 2] / 1000
        world[k * 3 + 2] = (line.points[k * 3 + 1] - centre.y) / 1000
      }
      const last = Math.max(1, line.length - 1)
      for (let k = 0; k < n; k++) {
        const v = (l * n + k) * 2
        const a = Math.max(0, Math.min(k, last) - 1)
        const b = Math.min(last, k + 1)
        for (let end = 0; end < 2; end++) {
          for (let c = 0; c < 3; c++) {
            posB.array[(v + end) * 3 + c] = world[k * 3 + c]
            tanB.array[(v + end) * 3 + c] = world[b * 3 + c] - world[a * 3 + c]
          }
          valB.array.set([line.speed[k], line.temperature[k], line.time[k], line.alpha[k]], (v + end) * 4)
        }
      }
    })
    if (!this.filled) {
      posA.array.set(posB.array)
      tanA.array.set(tanB.array)
      valA.array.set(valB.array)
      this.filled = true
    }
    for (const a of Object.values(this.arrays)) a.needsUpdate = true
  }

  dispose(): void {
    this.mesh.removeFromParent()
    this.mesh.geometry.dispose()
    ;(this.mesh.material as THREE.Material).dispose()
  }
}
