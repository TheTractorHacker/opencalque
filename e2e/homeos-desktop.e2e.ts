import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { building } from './build'
import { pickIn } from './support'

/**
 * What HomeOS does in the desktop app only: reading Home Assistant (a fake one here) and running
 * EnergyPlus (the real one, where `ENERGYPLUS_DIR` or /opt has it). Needs `pnpm build`.
 */
const APP = resolve(__dirname, '../apps/desktop')
process.env.OPENCALQUE_BACKGROUND = '1'
test.skip(!existsSync(join(APP, 'out/main/index.js')), 'Build the desktop app first (pnpm build).')

const ENERGYPLUS = process.env.ENERGYPLUS_DIR ?? '/opt/energyplus/EnergyPlus-25.1.0-68a4a7c774-Linux-Ubuntu24.04-x86_64'
const TOKEN = 'invented-token-e2e-9731'
const shots = process.env.HOMEOS_SHOTS

async function start(scratch: string, file?: string): Promise<{ app: ElectronApplication; page: Page }> {
  const env = { ...process.env } as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE
  const app = await electron.launch({ args: [APP, `--user-data-dir=${join(scratch, 'profile')}`, ...(file ? [file] : [])], env, cwd: APP })
  const page = await app.firstWindow()
  await page.addInitScript(() => localStorage.setItem('opencalque.prefs', JSON.stringify({ language: 'en', showWelcome: false, unit: 'mm' })))
  await page.reload()
  await expect(page.locator('#splash:not(.leaving)')).toHaveCount(0)
  return { app, page }
}

const planner = (page: Page) => page.locator('.dialog.homeos')
async function openPlanner(page: Page, tab: string) {
  await page.locator('.menubar-item', { hasText: /^HomeOS$/ }).click()
  await page.getByRole('menuitem', { name: 'HomeOS planner' }).click()
  await planner(page).getByRole('tab', { name: tab, exact: true }).click()
}
const button = (page: Page, name: string) => planner(page).getByRole('button', { name, exact: true })
const shot = async (page: Page, name: string, at: string) => {
  await planner(page).getByText(at, { exact: true }).first().scrollIntoViewIfNeeded()
  await page.screenshot({ path: shots ? `${shots}/${name}.png` : test.info().outputPath(`${name}.png`) })
}

/** Every file under a folder that holds the text. */
function holding(folder: string, text: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name)
    try {
      if (statSync(path).isDirectory()) return holding(path, text)
      return readFileSync(path).includes(text) ? [path] : []
    } catch {
      return []
    }
  })
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

test('desktop: reads a Home Assistant, keeps what it read for use without it, and keeps the token to itself', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'opencalque-e2e-'))
  const elsewhere: string[] = []
  const other = createServer((request, response) => {
    elsewhere.push(request.url!)
    response.end('{}')
  })
  const otherUrl = await listen(other)
  const methods: string[] = []
  let redirect = false
  const server = createServer((request, response) => {
    methods.push(request.method!)
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    if (request.headers.authorization !== `Bearer ${TOKEN}`) return send(401, {})
    if (redirect) return void response.writeHead(302, { location: `${otherUrl}/taken` }).end()
    const at = new URL(request.url!, 'http://x')
    if (at.pathname === '/api/') return send(200, { message: 'API running.' })
    if (at.pathname === '/api/config') return send(200, { version: '0.0-fake' })
    if (at.pathname === '/api/states') return send(200, [{ entity_id: 'sensor.office_temperature', state: '21.5', attributes: { unit_of_measurement: '°C', friendly_name: 'Office temperature' } }])
    // A reading every four hours of the window asked for.
    const from = Date.parse(at.pathname.split('/').pop()!)
    const to = Date.parse(at.searchParams.get('end_time')!)
    const states = []
    for (let time = Math.ceil((from + 2000) / 14_400_000) * 14_400_000; time <= to; time += 14_400_000)
      states.push({ entity_id: 'sensor.office_temperature', state: String(19 + ((time / 14_400_000) % 5)), attributes: { unit_of_measurement: '°C' }, last_updated: new Date(time).toISOString() })
    send(200, [states])
  })
  const url = await listen(server)

  let { app, page } = await start(scratch)
  try {
    await openPlanner(page, 'History')
    await planner(page).getByLabel('Address').fill(url)
    await planner(page).getByLabel('Access token').fill(TOKEN)
    await button(page, 'Save').click()
    await expect(planner(page)).toContainText('Saved.')
    await button(page, 'Test the connection').click()
    await expect(planner(page)).toContainText('Home Assistant 0.0-fake')

    // A redirect is not followed: the token goes nowhere else.
    redirect = true
    await button(page, 'Test the connection').click()
    await expect(planner(page)).toContainText('could not be reached')
    expect(elsewhere).toEqual([])
    redirect = false

    await button(page, 'List the entities').click()
    await planner(page).getByRole('checkbox', { name: 'sensor.office_temperature' }).check()
    await button(page, 'Sync now').click()
    await expect(planner(page)).toContainText(/\d+ new readings/)
    await expect(planner(page)).toContainText('Last sync:')
    await expect(planner(page).locator('.homeos-chart svg').first()).toBeVisible()
    await shot(page, 'desktop-ha-sync', 'Home Assistant')
    await shot(page, 'desktop-ha-chart', 'Readings')

    // The page has no way to read the token back, and nothing it keeps holds it.
    expect(await page.evaluate(async () => JSON.stringify(await (window as any).opencalqueDesktop.homeAssistant.settings()))).not.toContain(TOKEN)
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(TOKEN)
    await app.close()
    expect(holding(join(scratch, 'profile'), TOKEN)).toEqual([])
    expect(new Set(methods)).toEqual(new Set(['GET']))

    // Without the server, what was read is still there.
    server.closeAllConnections()
    server.close()
    ;({ app, page } = await start(scratch))
    await openPlanner(page, 'History')
    await expect(planner(page)).toContainText('Last sync:')
    await expect(planner(page).locator('.homeos-chart svg').first()).toBeVisible()
  } finally {
    await app.close().catch(() => {})
    server.close()
    other.close()
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('desktop: runs EnergyPlus picked in a dialog, over a design day and a weather file, and shows a failure', async () => {
  test.skip(!existsSync(join(ENERGYPLUS, 'energyplus')), 'No EnergyPlus here (ENERGYPLUS_DIR).')
  test.setTimeout(120_000)
  const scratch = mkdtempSync(join(tmpdir(), 'opencalque-e2e-'))
  const file = join(scratch, 'office.opencalque')
  const d = building()
  d.box(0, 0, 5000, 4000)
  d.room('Office', 2500, 2000)
  d.door(2500, 4000, { id: 'door' })
  d.node('parametric', { id: 'window', kind: 'arch.window', x: 2500, y: 0, rotation: 0, props: { width: 1600 } })
  writeFileSync(file, d.json())
  const epw = join(ENERGYPLUS, 'WeatherData', readdirSync(join(ENERGYPLUS, 'WeatherData')).find((name) => name.endsWith('.epw'))!)

  const { app, page } = await start(scratch, file)
  /** The system's dialog answered for the person, so that none comes up. */
  const picks = (path: string) => app.evaluate(({ dialog }, chosen) => void (dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [chosen] })) as typeof dialog.showOpenDialog), path)
  const fill = async (label: string, value: string) => {
    const field = planner(page).getByLabel(label, { exact: true })
    await field.fill(value)
    await field.press('Enter')
  }
  const choose = async (name: string, option: string) => {
    const select = planner(page).getByRole('combobox', { name, exact: true })
    await select.scrollIntoViewIfNeeded()
    await page.waitForTimeout(100)
    await pickIn(page, select, option)
  }
  try {
    await openPlanner(page, 'Simulation')
    await fill('Latitude', '45.7')
    await fill('Longitude', '4.8')
    await choose('Weather', 'A design day you type')
    await fill('Highest air temperature °C', '-4')
    await fill('Daily temperature swing, K', '0')
    await fill('Wet-bulb temperature °C', '-6')
    await button(page, 'Make the model').click()
    await expect(planner(page).getByRole('table', { name: 'Zones' })).toContainText('Office')

    await picks(join(ENERGYPLUS, 'energyplus'))
    await button(page, 'Choose EnergyPlus…').click()
    await expect(planner(page)).toContainText('EnergyPlus, Version 25.1')
    await button(page, 'Run EnergyPlus').click()
    await expect(planner(page)).toContainText('EnergyPlus completed.', { timeout: 60_000 })
    await expect(planner(page).getByRole('table', { name: 'Zone results' })).toContainText('Office')
    await shot(page, 'desktop-energyplus', 'Run EnergyPlus')
    await shot(page, 'desktop-energyplus-results', 'EnergyPlus results')

    await choose('Weather', 'A weather file')
    await button(page, 'Make the model').click()
    await picks(epw)
    await button(page, 'Choose a weather file…').click()
    await expect(planner(page)).toContainText('Weather file: ')
    await button(page, 'Run EnergyPlus').click()
    await expect(planner(page)).toContainText('EnergyPlus completed.', { timeout: 60_000 })
    await expect(planner(page).getByRole('table', { name: 'Zone results' })).toContainText('kWh')

    // A weather file that is none: the run fails, its error file shown and no results.
    const broken = join(scratch, 'broken.epw')
    writeFileSync(broken, 'not a weather file\n')
    await picks(broken)
    await button(page, 'Choose a weather file…').click()
    await expect(planner(page)).toContainText('broken.epw')
    await button(page, 'Run EnergyPlus').click()
    await expect(planner(page)).toContainText('EnergyPlus did not complete.', { timeout: 60_000 })
    await expect(planner(page)).toContainText('Error file (eplusout.err)')
    await expect(planner(page).getByRole('table', { name: 'Zone results' })).toHaveCount(0)
    await shot(page, 'desktop-energyplus-failure', 'Error file (eplusout.err)')
  } finally {
    await app.close().catch(() => {})
    rmSync(scratch, { recursive: true, force: true })
  }
})
