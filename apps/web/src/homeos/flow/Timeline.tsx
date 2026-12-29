import { Pause, Play } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '../../i18n'
import { Select } from '../../Select'
import { when } from '../Chart'
import { localZone } from '../HistoryTab'
import { useHomeos } from '../state'
import { useFlow } from './state'

/* The imported history: an instant is chosen and solved, or several are solved one after another and played. Each is a steady state of its own, not a passage of time. */

/** Shows a solved moment, the equipment listed being that of its instant. */
const showMoment = (frame: number) => useFlow.setState((s) => ({ frame, at: s.frames[frame]?.at ?? s.at }))

export function Timeline({ onPlayback, onCancel, disabled }: { onPlayback: (instants: number[]) => void; onCancel: () => void; disabled: boolean }) {
  const { at, frames, frame, playback } = useFlow()
  const stored = useHomeos((s) => s.datasets.find((d) => d.id === s.datasetId))
  const [count, setCount] = useState(3)
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    if (!playing || frames.length < 2) return
    const timer = setInterval(() => showMoment((useFlow.getState().frame + 1) % useFlow.getState().frames.length), 2000)
    return () => clearInterval(timer)
  }, [playing, frames.length])
  const samples = stored?.dataset.samples ?? []
  if (!samples.length) return null
  let from = Infinity
  let to = -Infinity
  for (const s of samples) {
    from = Math.min(from, s.t)
    to = Math.max(to, s.t)
  }
  const now = Math.max(from, Math.min(to, at ?? to))
  const zone = localZone()
  const instants = () => Array.from({ length: count }, (_, i) => Math.round(from + ((to - from) * i) / (count - 1)))

  return (
    <div className="flow-timeline" role="group" aria-label={t('History timeline')}>
      <div className="flow-bar">
        <input type="range" aria-label={t('Instant of the history')} min={from} max={to} step={Math.max(1, Math.round((to - from) / 1000))} value={now} disabled={!!playback} onChange={(e) => useFlow.setState({ at: Number(e.target.value), frames: [], frame: 0 })} />
        <span className="flow-status">{when(now, zone)}</span>
      </div>
      <div className="flow-bar">
        {playback ? (
          <>
            <span className="flow-status">{t('Solving moment {n} of {total}', { n: playback.done + 1, total: playback.total })}</span>
            <button type="button" className="pill" onClick={onCancel}>
              {t('Cancel')}
            </button>
          </>
        ) : (
          <>
            <Select aria-label={t('Moments to solve')} value={String(count)} onChange={(v) => setCount(Number(v))} options={[3, 6, 12].map((n) => ({ value: String(n), label: t('{n} moments', { n }) }))} />
            <button type="button" className="pill" disabled={disabled || to <= from} onClick={() => onPlayback(instants())}>
              {t('Solve a playback')}
            </button>
          </>
        )}
        {frames.length > 0 && (
          <>
            <button type="button" className="icon-button" aria-label={playing ? t('Pause the playback') : t('Play the playback')} title={playing ? t('Pause the playback') : t('Play the playback')} disabled={frames.length < 2} onClick={() => setPlaying(!playing)}>
              {playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
            </button>
            <input type="range" aria-label={t('Solved moment')} min={0} max={Math.max(0, frames.length - 1)} step={1} value={Math.min(frame, frames.length - 1)} onChange={(e) => showMoment(Number(e.target.value))} />
            <span className="flow-status">
              {when(frames[Math.min(frame, frames.length - 1)].at!, zone)}
              {frames[Math.min(frame, frames.length - 1)].settled ? '' : ` · ${t('not settled')}`}
            </span>
          </>
        )}
      </div>
      <p className="hint">{t('Each moment is solved on its own as a steady state; how the air changed between them is not simulated.')}</p>
    </div>
  )
}
