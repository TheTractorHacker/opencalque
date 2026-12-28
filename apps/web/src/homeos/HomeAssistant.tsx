import { useEffect, useState } from 'react'
import type { HaErrorKind } from '@opencalque/homeos/ha'
import { msg, t, tn } from '../i18n'
import { platform, type HomeAssistantEntity, type HomeAssistantLink, type HomeAssistantSettings } from '../platform'
import { useStore } from '../store'
import { when } from './Chart'
import { mergeHaRecords, syncInfo } from './haDataset'
import { Section, Table, TextInput } from './parts'
import { keepDataset, useHomeos, type StoredDataset } from './state'

/* Reading Home Assistant from the History tab: in the desktop app only, which makes the requests outside the page. */

const ERRORS: Record<HaErrorKind | 'refused' | 'busy', string> = {
  config: msg('Check the address, the token and what is chosen.'),
  auth: msg('Home Assistant refused the token.'),
  http: msg('Home Assistant answered with an error.'),
  network: msg('Home Assistant could not be reached.'),
  timeout: msg('Home Assistant did not answer in time.'),
  protocol: msg('This address does not answer like Home Assistant.'),
  command: msg('Home Assistant answered with an error.'),
  forbidden: msg('That request is not allowed: the app only reads.'),
  abort: msg('Cancelled. Nothing was added.'),
  refused: msg('Not saved: the connection was not allowed.'),
  busy: msg('A sync is already running.'),
}

type Note = { error: boolean; text: string; detail?: string }
const problem = (reply: { kind: keyof typeof ERRORS; message: string }): Note => ({ error: reply.kind !== 'abort', text: t(ERRORS[reply.kind]), ...(reply.kind !== 'abort' ? { detail: reply.message } : {}) })

/** A day, `YYYY-MM-DD`, in this computer's time. */
const day = (at: Date) => `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`
const SHOWN = 100

function Linked({ link }: { link: HomeAssistantLink }) {
  const sync = useHomeos((s) => s.haSync)
  const datasets = useHomeos((s) => s.datasets)
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const [settings, setSettings] = useState<HomeAssistantSettings | null>(null)
  const [url, setUrl] = useState('')
  const [token, setToken] = useState('')
  const [entities, setEntities] = useState<HomeAssistantEntity[] | null>(null)
  const [search, setSearch] = useState('')
  const [chosen, setChosen] = useState<string[] | null>(null)
  const [from, setFrom] = useState(() => day(new Date(Date.now() - 9 * 864e5)))
  const [to, setTo] = useState(() => day(new Date()))
  const [note, setNote] = useState<Note | null>(null)
  const [working, setWorking] = useState(false)

  useEffect(() => {
    void link.settings().then((s) => {
      setSettings(s)
      setUrl(s.url)
    })
  }, [])

  const stored: StoredDataset | undefined = datasets.find((d) => !!settings?.url && syncInfo(d.dataset)?.server === settings.url)
  const last = stored && syncInfo(stored.dataset)
  const picked = chosen ?? last?.entities ?? []
  const ready = !!settings?.url && settings.hasToken
  const edited = !!settings && (url.trim().replace(/\/+$/, '') !== settings.url || token !== '')

  const act = async (work: () => Promise<Note | null>) => {
    setWorking(true)
    setNote(null)
    try {
      setNote(await work())
    } catch (error) {
      setNote({ error: true, text: (error as Error).message })
    } finally {
      setWorking(false)
    }
  }
  const save = (input: { url: string; token?: string }) =>
    act(async () => {
      const reply = await link.save(input)
      if (!reply.ok) return problem(reply)
      setSettings(reply.settings)
      setUrl(reply.settings.url)
      setToken('')
      setEntities(null)
      setChosen(null)
      return { error: false, text: reply.settings.url ? t('Saved.') : t('The address and the token are forgotten.') }
    })
  const test = () =>
    act(async () => {
      const reply = await link.test()
      if (!reply.ok) return problem(reply)
      return { error: false, text: reply.version ? t('Connected: Home Assistant {version}.', { version: reply.version }) : t('Connected. Home Assistant did not say its version.') }
    })
  const list = () =>
    act(async () => {
      const reply = await link.entities()
      if (!reply.ok) return problem(reply)
      setEntities(reply.entities)
      return reply.skipped ? { error: true, text: t('{n} entries could not be read and are left out.', { n: reply.skipped }) } : null
    })

  const read = async () => {
    const start = new Date(`${from}T00:00:00`)
    const end = new Date(`${to}T00:00:00`)
    end.setDate(end.getDate() + 1)
    const now = new Date()
    if (end > now) end.setTime(now.getTime())
    if (!(start < end)) return setNote({ error: true, text: t('The first day must be on or before the last, and not in the future.') })
    const server = settings!.url
    setNote(null)
    useHomeos.setState({ haSync: { done: 0, total: 0, records: 0 } })
    try {
      const reply = await link.history({ entityIds: picked, start: start.toISOString(), end: end.toISOString() }, (p) => useHomeos.setState({ haSync: p }))
      if (!reply.ok) return setNote(problem(reply))
      // The dataset as it is now: it may have changed while the sync ran.
      const target = useHomeos.getState().datasets.find((d) => syncInfo(d.dataset)?.server === server)
      const merged = mergeHaRecords(target?.dataset ?? null, reply.records, { server, syncedAt: new Date().toISOString(), from: start.toISOString(), to: end.toISOString(), entities: picked }, useStore.getState().doc)
      const kept = { timezone: zone, ...merged.dataset }
      await keepDataset({ id: target?.id ?? crypto.randomUUID(), name: target?.name ?? `Home Assistant (${new URL(server).host})`, dataset: kept })
      const lines = [
        tn(merged.added, '{n} new reading', '{n} new readings'),
        merged.empty.length ? t('No reading in this range for: {names}.', { names: merged.empty.join(', ') }) : '',
        merged.left + reply.skipped ? t('{n} entries could not be read and are left out.', { n: merged.left + reply.skipped }) : '',
        merged.conflicts ? t('{n} readings differ from those already kept, which stay.', { n: merged.conflicts }) : '',
      ]
      setNote({ error: false, text: lines.filter(Boolean).join(' · ') })
    } catch (error) {
      setNote({ error: true, text: (error as Error).message })
    } finally {
      useHomeos.setState({ haSync: null })
    }
  }

  const matching = (entities ?? []).filter((e) => `${e.id} ${e.name ?? ''}`.toLowerCase().includes(search.trim().toLowerCase()))
  const toggle = (id: string) => setChosen(picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id])

  return (
    <>
      <TextInput label={t('Address')} value={url} onChange={setUrl} placeholder="http://homeassistant.local:8123" />
      <label className="pref-field">
        <span>{t('Access token')}</span>
        <input type="password" autoComplete="off" aria-label={t('Access token')} value={token} placeholder={settings?.hasToken ? t('Saved. Type a new one to replace it.') : t('A long-lived access token')} onChange={(e) => setToken(e.target.value)} />
      </label>
      {settings && !settings.canKeepToken && <p className="hint">{t('This system cannot encrypt the token, so it is not written to disk: type it again after closing the app.')}</p>}
      <div className="homeos-actions">
        <button className="pill" disabled={working || !!sync || !edited || !url.trim()} onClick={() => void save({ url, ...(token ? { token } : {}) })}>
          {t('Save')}
        </button>
        <button className="pill" disabled={working || !!sync || !ready || edited} onClick={() => void test()}>
          {t('Test the connection')}
        </button>
        <button className="pill" disabled={working || !!sync || !ready || edited} onClick={() => void list()}>
          {t('List the entities')}
        </button>
        <button className="pill danger" disabled={working || !!sync || !settings?.url} onClick={() => void save({ url: '' })}>
          {t('Forget')}
        </button>
      </div>
      {last && <p>{t('Last sync: {time}', { time: when(Date.parse(last.syncedAt), zone) })}</p>}
      {entities && (
        <>
          <TextInput label={t('Find an entity')} value={search} onChange={setSearch} />
          <Table
            label={t('Home Assistant entities')}
            head={[t('Entity'), t('Name'), t('State now'), t('Unit')]}
            rows={matching.slice(0, SHOWN).map((e) => [
              <label className="homeos-check">
                <input type="checkbox" checked={picked.includes(e.id)} onChange={() => toggle(e.id)} />
                {e.id}
              </label>,
              e.name ?? '—',
              e.state,
              e.unit ?? '—',
            ])}
          />
          {matching.length > SHOWN && <p className="hint">{t('{n} more entities: type to narrow the list.', { n: matching.length - SHOWN })}</p>}
        </>
      )}
      {ready && (picked.length > 0 || entities) && (
        <>
          <p>{tn(picked.length, '{n} entity chosen', '{n} entities chosen')}</p>
          <label className="pref-field">
            <span>{t('First day')}</span>
            <input type="date" aria-label={t('First day')} value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="pref-field">
            <span>{t('Last day')}</span>
            <input type="date" aria-label={t('Last day')} value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <p className="hint">{t('Home Assistant keeps raw history for 10 days unless its recorder is set otherwise: older days may come back empty.')}</p>
          <div className="homeos-actions">
            <button className="pill active" disabled={working || !!sync || edited || picked.length === 0} onClick={() => void read()}>
              {t('Sync now')}
            </button>
            {sync && (
              <button className="pill" onClick={() => link.cancel()}>
                {t('Cancel')}
              </button>
            )}
          </div>
        </>
      )}
      {sync && (
        <p role="status">
          <progress max={sync.total || undefined} value={sync.total ? sync.done : undefined} /> {tn(sync.records, '{n} reading', '{n} readings')}
        </p>
      )}
      {note && (
        <div className={note.error ? 'homeos-error' : undefined} role="status">
          <p>{note.text}</p>
          {note.detail && (
            <p className="hint" lang="en">
              {note.detail}
            </p>
          )}
        </div>
      )}
    </>
  )
}

export function HomeAssistant() {
  const link = platform.homeAssistant
  return (
    <Section
      title={t('Home Assistant')}
      hint={link ? t('Read only: the app never changes anything in Home Assistant. What is read is kept with the datasets, for use without a connection.') : t('Reading Home Assistant directly needs the desktop app: a web page is not allowed to call it. Here, export the history as CSV in Home Assistant and import the file.')}
    >
      {link ? <Linked link={link} /> : null}
    </Section>
  )
}
