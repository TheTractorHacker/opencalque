import { useEffect, useState } from 'react'
import type { EnergyModel } from '@opencalque/homeos/energyplus'
import { msg, t } from '../i18n'
import { platform, type EnergyPlusLink, type EnergyPlusOutcome, type EnergyPlusSetup } from '../platform'
import { toast } from '../windows'
import { fileStem, saveFile } from './files'
import { Section } from './parts'
import { useHomeos } from './state'

/* Running EnergyPlus on the model made, in the desktop app only. */

const STATUS: Record<EnergyPlusOutcome['status'], string> = {
  ok: msg('EnergyPlus completed.'),
  failed: msg('EnergyPlus did not complete. No results are read from this run.'),
  timeout: msg('The run took too long and was stopped.'),
  cancelled: msg('Cancelled.'),
}
const CODES: Record<NonNullable<EnergyPlusOutcome['code']>, string> = {
  noExecutable: msg('Choose the EnergyPlus program first.'),
  noWeather: msg('Choose a weather file first.'),
  refused: msg('The app runs only the models HomeOS writes.'),
  busy: msg('A run is already going.'),
}

async function run(link: EnergyPlusLink, model: EnergyModel, name: string): Promise<void> {
  useHomeos.setState({ run: { startedAt: Date.now(), line: '' }, outcome: null, results: null })
  try {
    const outcome = await link.run(model.epjson, (line) => useHomeos.setState((s) => (s.run ? { run: { ...s.run, line } } : {})))
    useHomeos.setState({ outcome: { name, outcome } })
    // Results are matched to rooms by the model that ran: not kept if another was made in the meantime.
    if (outcome.status === 'ok' && outcome.results && useHomeos.getState().model?.model === model) useHomeos.setState({ results: { name: `EnergyPlus: ${name}`, results: outcome.results } })
  } catch (error) {
    toast((error as Error).message)
  } finally {
    useHomeos.setState({ run: null })
  }
}

function Runner({ link, model, stale, name }: { link: EnergyPlusLink; model: EnergyModel | undefined; stale: boolean; name: string }) {
  const going = useHomeos((s) => s.run)
  const done = useHomeos((s) => s.outcome)
  const [setup, setSetup] = useState<EnergyPlusSetup | null>(null)
  const [now, setNow] = useState(Date.now())
  const designDay = !!model && 'SizingPeriod:DesignDay' in model.epjson

  useEffect(() => void link.setup().then(setSetup), [])
  useEffect(() => {
    if (!going) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [!!going])

  const chooseProgram = async () => {
    const reply = await link.chooseExecutable(t('Choose the EnergyPlus program'))
    setSetup(reply.setup)
    if (reply.rejected) toast(t('{name} did not answer as EnergyPlus.', { name: reply.rejected }))
  }
  const outcome = done?.outcome

  return (
    <>
      <p>{setup?.executable ? `${setup.executable.version} · ${setup.executable.path}` : t('No EnergyPlus program chosen.')}</p>
      {!designDay && <p>{setup?.weather ? t('Weather file: {name}', { name: setup.weather.name }) : t('No weather file chosen.')}</p>}
      <div className="homeos-actions">
        <button className="pill" disabled={!!going} onClick={() => void chooseProgram()}>
          {t('Choose EnergyPlus…')}
        </button>
        {!designDay && (
          <button className="pill" disabled={!!going} onClick={() => void link.chooseWeather(t('Choose a weather file (EPW)')).then((r) => setSetup(r.setup))}>
            {t('Choose a weather file…')}
          </button>
        )}
        <button className="pill active" disabled={!!going || !model || stale || !setup?.executable || (!designDay && !setup.weather)} onClick={() => void run(link, model!, name)}>
          {t('Run EnergyPlus')}
        </button>
        {going && (
          <button className="pill" onClick={() => link.cancel()}>
            {t('Cancel')}
          </button>
        )}
      </div>
      {!model && <p className="hint">{t('Make the model first.')}</p>}
      {going && (
        <div role="status">
          <p>
            <progress /> {t('Running for {n} s', { n: Math.max(0, Math.round((now - going.startedAt) / 1000)) })}
          </p>
          <p className="hint" lang="en">
            {going.line}
          </p>
        </div>
      )}
      {outcome && !going && (
        <div role="status">
          <p className={outcome.status === 'failed' || outcome.status === 'timeout' ? 'homeos-error' : undefined}>{t(outcome.code ? CODES[outcome.code] : STATUS[outcome.status])}</p>
          {outcome.warnings !== null && <p>{t('{warnings} warnings, {severe} severe errors', { warnings: outcome.warnings, severe: outcome.severeErrors ?? 0 })}</p>}
          {outcome.status === 'ok' && !outcome.results && <p className="homeos-error">{t('The run wrote no results table.')}</p>}
          {!outcome.code && outcome.reason && outcome.status !== 'cancelled' && (
            <pre className="homeos-log" lang="en">
              {outcome.reason}
            </pre>
          )}
          {outcome.errorText && (
            <>
              <details open={outcome.status === 'failed'}>
                <summary>{t('Error file (eplusout.err)')}</summary>
                <pre className="homeos-log" lang="en">
                  {outcome.errorText}
                </pre>
              </details>
              <div className="homeos-actions">
                <button className="pill" onClick={() => saveFile(outcome.errorText!, `${fileStem(done.name)}-eplusout.txt`)}>
                  {t('Save the error file…')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </>
  )
}

export function RunEnergyPlus(props: { model: EnergyModel | undefined; stale: boolean; name: string }) {
  const link = platform.energyPlus
  return (
    <Section
      title={t('Run EnergyPlus')}
      hint={link ? t('Runs the EnergyPlus installed on this computer on the model above. The results are estimates from an uncalibrated model.') : t('Running EnergyPlus from here needs the desktop app. In a browser, save the epJSON, run it yourself and import the results below.')}
    >
      {link ? <Runner link={link} {...props} /> : null}
    </Section>
  )
}
