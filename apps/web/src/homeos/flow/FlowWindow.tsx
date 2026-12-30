import { Pause, Play } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { flowFieldFromOpenFoam, validateFlowSetup } from '@opencalque/homeos/airflow'
import { flowPower } from '@opencalque/homeos/flow-scenario'
import type { Document } from '@opencalque/core'
import { registry } from '../../extensions'
import { t } from '../../i18n'
import { Modal } from '../../Modal'
import { platform } from '../../platform'
import { usePrefs } from '../../prefs'
import { Select } from '../../Select'
import { useStore } from '../../store'
import { toast, useWindows } from '../../windows'
import { fileStem, saveFile } from '../files'
import { Choice } from '../parts'
import { useHomeos } from '../state'
import { AnalyticsPanel, sensorPoints } from './AnalyticsPanel'
import type { Preset } from './camera'
import { Fold } from './controls'
import { useUnits } from './format'
import { HaDialog } from './HaDialog'
import type { ColourBy, FlowWorkerReply, FlowWorkerRequest } from './layers/types'
import { sortFoamFiles } from './openfoam'
import { applyInputs, readSpace, signatureOf, spacesOf, type Applied, type Space } from './pipeline'
import { ScenarioPanel } from './ScenarioPanel'
import { fineCell, sampleRoom, setupFromCfd } from './setup'
import { SetupPanel } from './SetupPanel'
import { changeOwn, setView, shownFlow, useFlow, withAdded, type FlowResult } from './state'
import { Timeline } from './Timeline'
import { canRecord, FlowView, type Overlay } from './view'
import { ViewPanel } from './ViewPanel'

const close = () => useWindows.setState({ flowOpen: false })

/** A moment of a playback is left as it is after this much of the air's time, in seconds. */
const MOMENT_S = 120

function readingOf(doc: Document, space: Space): string {
  const read = readSpace(doc, space, registry)
  return JSON.stringify(read.ok ? [read.model.setup, read.model.devices] : read.error)
}

/** Reads a room or a storey of the drawing, or the sample, and lets go of the air of the one before. */
function chooseSpace(doc: Document, space: Space | undefined): void {
  const fresh = { doc, read: '', room: space?.id ?? 'sample', planId: space?.planId ?? null, setup: null, devices: [], notes: [], error: null, result: null, kept: null, shown: 'current' as const, frames: [], frame: 0, openFoam: null, running: false, paused: false, view: { ...useFlow.getState().view, isolatedRoom: null } }
  if (!space) return useFlow.setState({ ...fresh, setup: sampleRoom({ supply: t('Supply {n}', { n: 1 }), return: t('Return {n}', { n: 1 }), heat: t('Heat source {n}', { n: 1 }) }) })
  const read = readSpace(doc, space, registry)
  if (!read.ok) return useFlow.setState({ ...fresh, read: readingOf(doc, space), error: read.error })
  const { setup, devices, notes } = read.model
  useFlow.setState({ ...fresh, read: readingOf(doc, space), setup, devices, notes })
}

/** The scenario as it stands now, from the stores. */
function inputsNow(change: { at?: number } = {}): Applied | null {
  const state = useFlow.getState()
  const homeos = useHomeos.getState()
  return applyInputs({ ...state, ...change, doc: useStore.getState().doc, dataset: homeos.datasets.find((d) => d.id === homeos.datasetId)?.dataset, hvac: homeos.scenarios[homeos.current] })
}

/** A door pressed in the picture: opened or shut as its box in the scenario does, or told why it cannot be. */
function pressDoor(id: string, open: boolean): void {
  const { setup, openFoam } = useFlow.getState()
  if (openFoam) return
  if (!setup?.rooms) return toast(t('In one room every door is shut. Choose the whole house to open doors.'))
  if (!setup.doorways?.some((d) => d.id === id)) return toast(t('Only doors between two rooms open here: no outdoor air is worked out.'))
  changeOwn((own) => ({ ...own, doors: { ...own.doors, [id]: open ? 'open' : 'closed' } }))
}

export default function FlowWindow() {
  const doc = useStore((s) => s.doc)
  const list = useMemo(() => spacesOf(doc), [doc])
  const state = useFlow()
  const { setup, planId, devices, notes, room, choice, own, entities, at, outdoorEntity, sensorZ, result, kept, shown, frames, frame, openFoam, running, paused, playback, error, view } = state
  const dataset = useHomeos((s) => s.datasets.find((d) => d.id === s.datasetId)?.dataset)
  const hvac = useHomeos((s) => s.scenarios[s.current])
  const units = useUnits()
  usePrefs((p) => p.unit)
  const box = useRef<HTMLDivElement>(null)
  const legend = useRef<HTMLCanvasElement>(null)
  const names = useRef<HTMLCanvasElement>(null)
  const scene = useRef<FlowView | null>(null)
  const worker = useRef<Worker | null>(null)
  /** Gives up the run under way; a playback waiting on it is told. */
  const abandon = useRef<(() => void) | null>(null)
  const files = useRef<HTMLInputElement>(null)
  const [noWebGl, setNoWebGl] = useState(false)
  const [recording, setRecording] = useState(false)
  const [readError, setReadError] = useState<string | null>(null)
  const [figures, setFigures] = useState(false)
  const [connecting, setConnecting] = useState(false)

  const applied = useMemo(() => applyInputs({ doc, setup, planId, devices, notes, choice, own, entities, at, outdoorEntity, dataset, hvac }), [doc, setup, planId, devices, notes, choice, own, entities, at, outdoorEntity, dataset, hvac])
  const signature = applied ? signatureOf(applied.model.setup, view.quality === 'high') : ''
  const moment = frames.length ? frames[Math.min(frame, frames.length - 1)] : null
  /** The run whose air is drawn: a solved moment of history, the kept one, or the last. */
  const drawn = openFoam ? null : (moment ?? (shown === 'kept' && kept ? kept : result))
  const stale = !!drawn && drawn === result && !running && drawn.signature !== signature
  const field = openFoam?.field ?? drawn?.field ?? null
  // Until a run is out of date it is shown in the room as it was solved.
  const pictured = openFoam?.setup ?? (drawn && !stale ? drawn.setup : (applied?.model.setup ?? null))

  const notice = openFoam ? t('OpenFOAM results, not validated against measurements. Not an engineering calculation.') : t('Unvalidated preview, not an engineering calculation. Do not size or place equipment by it.')
  const legendOf = (by: ColourBy) => ({
    speed: { title: t('Air speed ({unit})', { unit: units.speedUnit }), format: (v: number) => (units.imperial ? String(Math.round(v * 196.85)) : v.toFixed(2)) },
    temperature: { title: t('Air temperature ({unit})', { unit: units.temperatureUnit }), format: (v: number) => units.shown(v).toFixed(1) },
    pressure: { title: t('Relative pressure ({unit})', { unit: 'Pa' }), format: (v: number) => v.toFixed(2) },
    age: { title: t('Air age ({unit})', { unit: 's' }), format: (v: number) => String(Math.round(v)) },
  })[by]
  const points = sensorPoints(doc, applied?.live ?? null, sensorZ)
  const overlay: Overlay = {
    ...legendOf(view.colourBy),
    legend: legendOf,
    notice,
    stagnation: [t('Stagnant'), t('Calm'), t('Draughty')],
    speed: units.speed,
    door: (name, open) => (open ? t('{name}: open', { name }) : t('{name}: shut', { name })),
    sensors: points.map((p) => ({ text: units.temperature(p.measuredC), at: p.positionMm })),
  }
  const overlayKey = JSON.stringify([view.colourBy, units.speedUnit, units.temperatureUnit, notice, overlay.stagnation, overlay.sensors])

  const stop = () => {
    abandon.current?.()
    abandon.current = null
    worker.current?.terminate()
    worker.current = null
    useFlow.setState({ running: false, paused: false, playback: null })
  }

  // Another drawing, or a changed one, than the setup was read from: the room is read again only when
  // what it says of the room is another, so that the changes made here are kept through other edits.
  useEffect(() => {
    const was = useFlow.getState()
    if (was.doc === doc) return
    // The sample room is no part of any drawing.
    if (was.doc && was.room === 'sample') return useFlow.setState({ doc })
    const space = list.find((r) => r.id === was.room)
    if (space && readingOf(doc, space) === was.read) return useFlow.setState({ doc })
    stop()
    if (was.doc && !space) useFlow.setState({ own: {} })
    chooseSpace(doc, space ?? list.find((s) => s.point) ?? list[0])
    if (was.doc) toast(t('The drawing changed this room: it was read again, and the changes made here were dropped.'))
  }, [doc])

  useEffect(() => {
    try {
      scene.current = shownFlow.view = new FlowView(box.current!, legend.current!, names.current!, useFlow.getState().view, overlay)
      scene.current.onFewer = (fewer) => useFlow.setState({ fewer })
      scene.current.onPlane = (positionMm) => setView({ section: { ...useFlow.getState().view.section, positionMm } })
      scene.current.onDoor = pressDoor
    } catch {
      setNoWebGl(true)
    }
    return () => {
      stop()
      scene.current?.dispose()
      scene.current = shownFlow.view = null
    }
  }, [])

  // The room is put in before the air, which it places.
  const picturedKey = useMemo(() => JSON.stringify(pictured), [pictured])
  useEffect(() => {
    if (pictured) scene.current?.setSetup(pictured)
  }, [picturedKey])
  useEffect(() => scene.current?.setField(pictured ? field : null), [field, pictured === null])
  useEffect(() => scene.current?.setOptions(view), [view])
  useEffect(() => scene.current?.setOverlay(overlay), [overlayKey])
  // Changed under it: what it is working out is no longer asked for.
  useEffect(() => {
    const now = useFlow.getState()
    if (now.running && !now.playback && now.result && now.result.signature !== signature) stop()
  }, [signature, result?.signature])
  const datasetId = useHomeos((s) => s.datasetId)
  useEffect(() => {
    if (useFlow.getState().playback) stop()
  }, [choice, own, datasetId])

  /** Solves a scenario; `each` is given the air as it develops, and it resolves with the last, or null when given up or refused. */
  const solve = (model: Applied['model'], each: (result: FlowResult) => void, moment: { at?: number; longestS?: number }) =>
    new Promise<FlowResult | null>((done) => {
      worker.current?.terminate()
      const failed = (message: string) => {
        useFlow.setState({ error: message })
        abandon.current = null
        done(null)
        stop()
      }
      const problems = validateFlowSetup(model.setup)
      if (problems.length) return failed(problems.join('\n'))
      const fine = view.quality === 'high'
      const signature = signatureOf(model.setup, fine)
      const solved = fine ? { ...model.setup, cellMm: fineCell(model.setup) } : model.setup
      const power = flowPower(model)
      const choice = useFlow.getState().choice
      const made = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
      worker.current = made
      let last: FlowResult | null = null
      abandon.current = () => done(null)
      made.onerror = (e) => failed(e.message || t('The solver could not be started.'))
      made.onmessage = ({ data }: MessageEvent<FlowWorkerReply>) => {
        if (worker.current !== made) return
        if (data.type === 'error') return failed(data.message)
        last = { signature, setup: withAdded(solved, data.added), devices: model.devices, field: data.field, diagnostics: data.diagnostics, assumptions: data.assumptions, settled: data.settled, cores: data.cores, choice, watts: power.watts, unknownDraw: power.unknown.length, ...(moment.at !== undefined ? { at: moment.at } : {}) }
        each(last)
        if (data.done) {
          made.terminate()
          worker.current = null
          abandon.current = null
          done(last)
        }
      }
      made.postMessage({ type: 'start', setup: solved, quality: view.quality, ...(moment.longestS ? { longestS: moment.longestS } : {}) } satisfies FlowWorkerRequest)
    })

  const run = async () => {
    const now = inputsNow()
    if (!now) return
    stop()
    // The air of the setup before is let go: a run that fails or is stopped must not pass it off as this one's.
    useFlow.setState({ error: null, result: null, openFoam: null, frames: [], frame: 0, shown: 'current', running: true })
    if (await solve(now.model, (result) => useFlow.setState({ result }), {})) useFlow.setState({ running: false })
  }

  const playMoments = async (instants: number[]) => {
    stop()
    useFlow.setState({ error: null, openFoam: null, frames: [], frame: 0, shown: 'current', running: true, playback: { done: 0, total: instants.length } })
    for (const [i, instant] of instants.entries()) {
      const now = inputsNow({ at: instant })
      if (!now) break
      useFlow.setState({ playback: { done: i, total: instants.length } })
      const last = await solve(now.model, () => {}, { at: instant, longestS: MOMENT_S })
      if (!last) return
      useFlow.setState((s) => ({ frames: [...s.frames, last], frame: s.frames.length }))
    }
    useFlow.setState((s) => ({ running: false, playback: null, frame: 0, at: s.frames[0]?.at ?? s.at }))
  }

  const pause = () => {
    worker.current?.postMessage({ type: paused ? 'resume' : 'pause' } satisfies FlowWorkerRequest)
    useFlow.setState({ paused: !paused })
  }

  const readHome = async () => {
    const link = platform.homeAssistant
    if (!link) return
    setReadError(null)
    try {
      const reply = await link.entities()
      if (!reply.ok) return setReadError(t('Home Assistant could not be read: {reason}', { reason: reply.message }))
      useFlow.setState({ entities: reply.entities, readAt: Date.now() })
    } catch (e) {
      setReadError(t('Home Assistant could not be read: {reason}', { reason: (e as Error).message }))
    }
  }

  // The connection may be another now: what was read of the home is read again.
  const connected = () => {
    setConnecting(false)
    if (useFlow.getState().choice === 'live') void readHome()
  }

  const openResults = async (chosen: File[]) => {
    const found = sortFoamFiles(await Promise.all(chosen.map((file) => file.text())))
    const input = found.input ?? useHomeos.getState().cfdInput
    if (!found.U || !found.T) return useFlow.setState({ error: t('Choose both the U and the T file of a solved case.') })
    if (!input) return useFlow.setState({ error: t('Choose the input.json saved with the case as well, together with U and T.') })
    try {
      const read = flowFieldFromOpenFoam(input, found.U, found.T)
      stop()
      useFlow.setState({ openFoam: { setup: setupFromCfd(input, { supply: t('Supply'), return: t('Return') }), field: read }, error: null, frames: [] })
    } catch (e) {
      useFlow.setState({ error: (e as Error).message })
    }
  }

  const stem = () => fileStem(`${doc.name}-airflow`)
  const savePicture = async () => {
    try {
      await saveFile(await scene.current!.picture(), `${stem()}.png`)
    } catch (e) {
      toast(t('Could not save the file: {reason}', { reason: (e as Error).message }))
    }
  }
  const record = () => {
    if (recording) scene.current?.stopRecording()
    else {
      const name = `${stem()}.webm`
      scene.current?.record((clip) => void saveFile(clip, name))
    }
    setRecording(!recording)
  }

  const seconds = field ? Math.round(field.timeS) : 0
  const status = openFoam
    ? t('Showing the solved OpenFOAM case.')
    : playback
      ? t('Solving moment {n} of {total}', { n: playback.done + 1, total: playback.total })
      : paused
        ? t('Paused at {s} s of air.', { s: seconds })
        : running
          ? field
            ? t('Working: {s} s of air simulated, still changing.', { s: seconds })
            : t('Starting the solver…')
          : !field
            ? t('Press Run to see the air move.')
            : stale
              ? t('The setup was changed. Run again to see its effect.')
              : drawn?.settled
                ? t('Settled after {s} s of air.', { s: seconds })
                : t('Stopped at {s} s of air, before it settled.', { s: seconds })

  const spaceName = (s: Space) => (s.point ? s.name : s.plan ? t('Whole house: {plan}', { plan: s.plan }) : t('Whole house'))
  const playLabel = view.playing ? t('Pause the animation') : t('Play the animation')

  return (
    <>
      <Modal label={t('Flow simulation')} className="flow" onClose={close}>
        <header>
          <h2>{t('Flow simulation')}</h2>
          <p className="flow-notice" role="note">
            {notice}
          </p>
          <button type="button" className="pill" onClick={() => setConnecting(true)}>
            {t('Home Assistant')}
          </button>
          <button className="text-button" onClick={close}>
            {t('Done')}
          </button>
        </header>
        <div className="flow-body">
          <div className="flow-setup">
            <Choice
              label={t('Space')}
              value={room}
              onChange={(id) => {
                stop()
                useFlow.setState({ own: {} })
                chooseSpace(doc, list.find((s) => s.id === id))
              }}
              options={[...list.map((s) => ({ value: s.id, label: spaceName(s) })), { value: 'sample', label: t('Sample room') }]}
            />
            {applied && !openFoam && <ScenarioPanel applied={applied} onRefresh={() => void readHome()} reading={readError} />}
            {pictured && <ViewPanel setup={pictured} field={field} />}
            {setup && !openFoam && (
              <Fold title={t('Room setup')}>
                <SetupPanel />
              </Fold>
            )}
            <Fold title={t('OpenFOAM')}>
              <p className="hint">{t('Shows a case you have solved yourself: choose its U and T files of the last time step, with the input.json saved with the case.')}</p>
              <div className="homeos-actions">
                <button className="pill" onClick={() => files.current?.click()}>
                  {t('Load OpenFOAM results…')}
                </button>
                {openFoam && (
                  <button className="pill" onClick={() => useFlow.setState({ openFoam: null, error: null })}>
                    {t('Back to the preview')}
                  </button>
                )}
              </div>
              <input
                ref={files}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  const chosen = [...(e.target.files ?? [])]
                  e.target.value = ''
                  if (chosen.length) void openResults(chosen)
                }}
              />
            </Fold>
            {drawn && drawn.assumptions.length > 0 && (
              <Fold title={t('What is assumed')}>
                <ul className="hint" lang="en">
                  {drawn.assumptions.map((a, i) => (
                    <li key={i}>{units.note(a)}</li>
                  ))}
                </ul>
              </Fold>
            )}
          </div>
          <div className="flow-main">
            <div className="flow-bar">
              {running ? (
                <>
                  {!playback && (
                    <button className="pill" onClick={pause}>
                      {paused ? t('Resume') : t('Pause solving')}
                    </button>
                  )}
                  <button className="pill" onClick={stop}>
                    {t('Stop')}
                  </button>
                </>
              ) : (
                <button className="pill active" disabled={!setup || noWebGl} onClick={() => void run()}>
                  {t('Run')}
                </button>
              )}
              <span className="flow-status" role="status">
                {status}
              </span>
              {!openFoam && result && <span className="flow-cores">{t('Cores used: {n}', { n: result.cores })}</span>}
              <span className="flow-space" />
              {!openFoam && !frames.length && (
                <>
                  <button className="pill" disabled={!result || running} title={t('Keep this result to compare another with it')} onClick={() => useFlow.setState({ kept: result, shown: 'current' })}>
                    {t('Keep as A')}
                  </button>
                  {kept && (
                    <div className="flow-ab" role="group" aria-label={t('Result shown')}>
                      <button className={`pill${shown === 'kept' ? ' active' : ''}`} aria-pressed={shown === 'kept'} onClick={() => useFlow.setState({ shown: 'kept' })}>
                        {t('Show A')}
                      </button>
                      <button className={`pill${shown === 'current' ? ' active' : ''}`} aria-pressed={shown === 'current'} disabled={!result} onClick={() => useFlow.setState({ shown: 'current' })}>
                        {t('Show B')}
                      </button>
                      <button className="pill" onClick={() => useFlow.setState({ kept: null, shown: 'current' })}>
                        {t('Forget A')}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
            {running && !paused && <progress className="flow-progress" aria-label={t('Solving')} />}
            {error && (
              <p className="homeos-error flow-error" role="alert">
                {error}
              </p>
            )}
            <div className="flow-view" ref={box}>
              <canvas className="flow-labels" ref={names} />
              <canvas className="flow-legend" ref={legend} />
              {!noWebGl && pictured && (
                <div className="flow-views" role="group" aria-label={t('View')}>
                  {(
                    [
                      ['iso', t('Isometric')],
                      ['top', t('Top')],
                      ['front', t('Front')],
                      ['side', t('Side')],
                    ] as [Preset, string][]
                  ).map(([preset, label]) => (
                    <button key={preset} type="button" onClick={() => scene.current?.view(preset)}>
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {noWebGl && <p className="flow-empty">{t('This computer cannot draw 3D graphics (WebGL), which the animation needs.')}</p>}
            </div>
            {choice === 'history' && !openFoam && <Timeline disabled={!setup || noWebGl || running} onPlayback={(instants) => void playMoments(instants)} onCancel={stop} />}
            <div className="flow-bar">
              <button className="icon-button" title={playLabel} aria-label={playLabel} onClick={() => setView({ playing: !view.playing })}>
                {view.playing ? <Pause size={16} aria-hidden /> : <Play size={16} aria-hidden />}
              </button>
              <Select aria-label={t('Speed of the animation')} title={t('Speed of the animation')} value={String(view.rate)} onChange={(v) => setView({ rate: Number(v) })} options={[0.25, 0.5, 1, 2, 4].map((v) => ({ value: String(v), label: `${v}×` }))} />
              <span className="flow-space" />
              <button className="pill" aria-expanded={figures} onClick={() => setFigures(!figures)}>
                {t('Analytics')}
              </button>
              <button className="pill" disabled={noWebGl} onClick={savePicture}>
                {t('Save a picture…')}
              </button>
              {canRecord() && (
                <button className={`pill${recording ? ' active' : ''}`} disabled={noWebGl} onClick={record}>
                  {recording ? t('Stop recording and save…') : t('Record a clip')}
                </button>
              )}
            </div>
            {figures && (
              <div className="flow-analytics" role="region" aria-label={t('Analytics')}>
                <AnalyticsPanel result={drawn} kept={frames.length || openFoam ? null : kept} current={result} live={applied?.live ?? null} outdoorC={applied?.flow.outdoorC} />
              </div>
            )}
          </div>
        </div>
      </Modal>
      {connecting && <HaDialog onClose={connected} />}
    </>
  )
}
