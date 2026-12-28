import { useMemo, useState } from 'react'
import { language, t } from '../i18n'

/*
 * Small charts drawn as SVG. Where there is no data nothing is drawn but a shaded band: a line never
 * crosses a gap, and a day without data has no bar.
 */

export interface Span {
  start: number
  end: number
  value: number
}

export interface Line {
  name: string
  /** Stretches of known value, in time order. Where one does not begin where the last ended, there is a gap. */
  spans: Span[]
}

const W = 860
const H = 220
const LEFT = 52
const BOTTOM = 22
const TOP = 8
const COLOURS = ['var(--series-1)', 'var(--series-2)']

export function when(time: number, timezone: string, withTime = true): string {
  return new Intl.DateTimeFormat(language(), { timeZone: timezone, day: 'numeric', month: 'short', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : { year: 'numeric' }) }).format(time)
}

export const number = (value: number, digits = 1) => value.toLocaleString(language(), { maximumFractionDigits: digits })

/** Step lines of one or two series over the same time, the gaps shaded. */
export function TimeChart(props: { lines: Line[]; unit: string; timezone: string; label: string }) {
  const [at, setAt] = useState<number | null>(null)
  const scale = useMemo(() => {
    let from = Infinity
    let to = -Infinity
    let low = Infinity
    let high = -Infinity
    for (const line of props.lines)
      for (const s of line.spans) {
        from = Math.min(from, s.start)
        to = Math.max(to, s.end)
        low = Math.min(low, s.value)
        high = Math.max(high, s.value)
      }
    if (!(to > from)) return null
    const pad = (high - low) * 0.08 || 1
    return { from, to, low: low - pad, high: high + pad }
  }, [props.lines])
  if (!scale) return <p className="hint">{t('There is no number to draw.')}</p>
  const x = (time: number) => LEFT + ((time - scale.from) / (scale.to - scale.from)) * (W - LEFT)
  const y = (value: number) => TOP + (1 - (value - scale.low) / (scale.high - scale.low)) * (H - TOP - BOTTOM)

  const drawn = props.lines.map((line) => {
    let path = ''
    const gaps: [number, number][] = []
    let end = scale.from
    for (const s of line.spans) {
      // A hair between two readings is not a gap.
      const joined = path !== '' && s.start - end < 1000
      if (!joined && s.start - end >= 1000) gaps.push([end, s.start])
      path += joined ? `V${y(s.value).toFixed(1)}` : `M${x(s.start).toFixed(1)} ${y(s.value).toFixed(1)}`
      path += `H${Math.max(x(s.end), x(s.start) + 0.5).toFixed(1)}`
      end = s.end
    }
    if (scale.to - end >= 1000) gaps.push([end, scale.to])
    return { path, gaps }
  })
  const value = (line: Line, time: number) => line.spans.find((s) => time >= s.start && time < s.end)?.value
  const readout =
    at === null
      ? t('Point at the chart to read a value. Shaded bands are times with no data.')
      : `${when(at, props.timezone)} · ${props.lines
          .map((line) => {
            const v = value(line, at)
            return `${props.lines.length > 1 ? `${line.name}: ` : ''}${v === undefined ? t('no data') : `${number(v, 2)} ${props.unit}`}`
          })
          .join(' · ')}`

  return (
    <figure className="homeos-chart">
      {props.lines.length > 1 && (
        <figcaption>
          {props.lines.map((line, i) => (
            <span key={line.name}>
              <i style={{ background: COLOURS[i] }} />
              {line.name}
            </span>
          ))}
        </figcaption>
      )}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={props.label}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect()
          const px = ((e.clientX - box.left) / box.width) * W
          setAt(px < LEFT ? null : scale.from + ((px - LEFT) / (W - LEFT)) * (scale.to - scale.from))
        }}
        onPointerLeave={() => setAt(null)}
      >
        {drawn[0].gaps.map(([a, b], i) => (
          <rect key={i} className="gap" x={x(a)} y={TOP} width={Math.max(1, x(b) - x(a))} height={H - TOP - BOTTOM} />
        ))}
        {[0, 0.5, 1].map((f) => {
          const v = scale.low + f * (scale.high - scale.low)
          return (
            <g key={f}>
              <line className="grid" x1={LEFT} x2={W} y1={y(v)} y2={y(v)} />
              <text x={LEFT - 6} y={y(v) + 4} textAnchor="end">
                {number(v)}
              </text>
            </g>
          )
        })}
        <text x={LEFT} y={H - 6}>
          {when(scale.from, props.timezone)}
        </text>
        <text x={W} y={H - 6} textAnchor="end">
          {when(scale.to, props.timezone)}
        </text>
        {drawn.map((d, i) => (
          <path key={i} d={d.path} fill="none" stroke={COLOURS[i]} strokeWidth={2} strokeLinejoin="round" />
        ))}
        {at !== null && <line className="cursor" x1={x(at)} x2={x(at)} y1={TOP} y2={H - BOTTOM} />}
      </svg>
      <p className="hint">{readout}</p>
    </figure>
  )
}

/** A bar a day. A day with no data is left empty; one only partly covered is drawn paler. */
export function DayBars(props: { days: { day: string; value: number | null; partial: boolean }[]; unit: string; label: string }) {
  const [at, setAt] = useState<number | null>(null)
  const high = Math.max(0, ...props.days.map((d) => d.value ?? 0)) || 1
  const step = (W - LEFT) / props.days.length
  const width = Math.max(1, Math.min(28, step - 2))
  const y = (v: number) => TOP + (1 - v / high) * (H - TOP - BOTTOM)
  const day = at === null ? null : props.days[at]
  return (
    <figure className="homeos-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={props.label} onPointerLeave={() => setAt(null)}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line className="grid" x1={LEFT} x2={W} y1={y(high * f)} y2={y(high * f)} />
            <text x={LEFT - 6} y={y(high * f) + 4} textAnchor="end">
              {number(high * f)}
            </text>
          </g>
        ))}
        {props.days.map((d, i) => (
          <g key={d.day} onPointerEnter={() => setAt(i)}>
            <rect className={d.value === null ? 'gap' : 'hit'} x={LEFT + i * step} y={TOP} width={step} height={H - TOP - BOTTOM} />
            {d.value !== null && <rect x={LEFT + i * step + (step - width) / 2} y={y(d.value)} width={width} height={H - BOTTOM - y(d.value)} rx={Math.min(3, width / 2)} fill={COLOURS[0]} opacity={d.partial ? 0.45 : 1} />}
          </g>
        ))}
        <text x={LEFT} y={H - 6}>
          {props.days[0]?.day}
        </text>
        <text x={W} y={H - 6} textAnchor="end">
          {props.days[props.days.length - 1]?.day}
        </text>
      </svg>
      <p className="hint">
        {day ? `${day.day} · ${day.value === null ? t('no data') : `${number(day.value, 2)} ${props.unit}`}${day.partial && day.value !== null ? ` · ${t('part of the day only')}` : ''}` : t('Paler bars are days only partly covered. Empty shaded days have no data.')}
      </p>
    </figure>
  )
}
