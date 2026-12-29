/*
 * Thins the particles when frames come slowly and gives them back when there is time again. Frames
 * are paced by the screen, so a time at or under 60 a second says there may be room, not how much:
 * it is given back a little at a time, and only after several good seconds.
 */

/** Slower than this a frame, ms, is too slow (under about 45 a second). */
const SLOW = 22
/** At or under this a frame, ms, there is time (60 a second and more). */
const QUICK = 17.5
const WINDOW_MS = 1000

export class Governor {
  /** The share of the particles to show. */
  share = 1
  fps = 0
  private sum = 0
  private frames = 0
  private good = 0
  /** The frame time the screen is paced at, when it is slower than the particles can help. */
  private pace = 0
  /** Where a run of thinning began, and how many steps it has had. */
  private before: { mean: number; share: number; steps: number } | null = null

  /** Told each frame's time; true when the share changed. */
  push(frameMs: number): boolean {
    // A stall (a window come back, a dialog of the system) says nothing of the card.
    if (!(frameMs > 0) || frameMs > 250) return false
    this.sum += frameMs
    this.frames++
    if (this.sum < WINDOW_MS) return false
    const mean = this.sum / this.frames
    this.fps = 1000 / mean
    this.sum = this.frames = 0
    const was = this.share
    if (mean < this.pace * 0.9) this.pace = 0
    if (mean > Math.max(SLOW, this.pace * 1.15)) {
      this.good = 0
      if (this.before && this.before.steps >= 3 && mean > this.before.mean * 0.9) {
        // Far fewer particles and frames no quicker: they are not what is slow (a screen held to
        // 30 a second, a saver of power). They are given back, and this pace is taken as it is.
        this.share = this.before.share
        this.pace = mean
        this.before = null
      } else {
        this.before ??= { mean, share: this.share, steps: 0 }
        this.before.steps++
        this.share = Math.max(0.03, this.share * (mean > 33 ? 0.6 : 0.8))
      }
    } else {
      this.before = null
      const quick = mean <= Math.max(QUICK, this.pace * 1.03)
      if (!quick) this.good = 0
      else if (++this.good >= 3) {
        this.good = 0
        this.share = Math.min(1, this.share * 1.2)
      }
    }
    return this.share !== was
  }

  reset(): void {
    this.share = 1
    this.sum = this.frames = this.good = this.pace = 0
    this.before = null
  }
}
