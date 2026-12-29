import { expect, test, type Page } from '@playwright/test'
import { building } from './build'
import { choose, failOnErrors, objectRows, openEditor, pickIn, recordSaves, startWith } from './support'

/* The HomeOS planner window: its tabs, on a drawing with devices, cables and rooms. */

failOnErrors()

function plan(): string {
  const d = building()
  d.box(0, 0, 8000, 5000)
  d.wall([4500, 0], [4500, 5000], { thickness: 100 })
  d.room('Office', 2000, 2500)
  d.room('Server room', 6200, 2500)
  d.door(4500, 4000, { id: 'door', rotation: 90 })
  d.node('parametric', { id: 'window', kind: 'arch.window', x: 2000, y: 0, rotation: 0, props: { width: 1600 } })
  d.node('parametric', { id: 'panel', kind: 'tech.patchpanel', name: 'Panel A', x: 7200, y: 800, rotation: 0, props: {} })
  d.node('parametric', { id: 'camera', kind: 'tech.camera.dome', name: 'Office camera', x: 600, y: 600, rotation: 0, props: { ipAddress: '10.0.0.7', macAddress: 'aa:bb:cc:00:11:22', manufacturer: 'Acme', model: 'D4' } })
  d.node('parametric', { id: 'server', kind: 'tech.server', name: 'Server', x: 6500, y: 1500, rotation: 0, props: { watts: 250, serialNumber: 'SECRET-123' } })
  d.node('parametric', { id: 'split', kind: 'arch.aircon', name: 'Office split', x: 2000, y: 4900, rotation: 180, props: {} })
  const run = (id: string, cableId: string, points: [number, number][], extra: Record<string, unknown>) =>
    d.node('polyline', { id, points: points.map(([x, y]) => ({ x, y })), cable: { id: cableId, type: 'Cat6', status: 'planned', pathway: 'ceiling', ...extra } })
  run('run1', 'C001', [[7200, 800], [4000, 800], [600, 600]], { from: { node: 'panel', port: '1' }, to: { node: 'camera' }, status: 'installed' })
  run('run2', 'C002', [[7200, 800], [6500, 1500]], { from: { node: 'panel', port: '1' }, to: { node: 'server' } })
  return d.json()
}

const shots = process.env.HOMEOS_SHOTS
const window_ = (page: Page) => page.locator('.dialog.homeos')
const shot = async (page: Page, name: string, scroll = 0) => {
  await page.locator('.homeos-body').evaluate((el, top) => (el.scrollTop = top), scroll)
  await page.screenshot({ path: shots ? `${shots}/${name}.png` : test.info().outputPath(`${name}.png`) })
}
const tab = (page: Page, name: string) => window_(page).getByRole('tab', { name, exact: true }).click()
const saves = (page: Page) => page.evaluate(() => (window as unknown as { saves: string[] }).saves)

async function open(page: Page, prefs: Record<string, unknown> = {}) {
  await recordSaves(page)
  await startWith(page, prefs)
  await openEditor(page)
  await choose(page, () => page.keyboard.press('Control+o'), 'flat.opencalque', plan())
  await expect(objectRows(page).first()).toBeVisible()
  await page.locator('.menubar-item', { hasText: /^HomeOS$/ }).click()
  await page.getByRole('menuitem', { name: 'HomeOS planner' }).click()
  await expect(window_(page)).toBeVisible()
}

/** A list closes when what is under it scrolls: the field is brought into view first, and the scroll let happen. */
async function pick(page: Page, name: string, label: string) {
  const select = window_(page).getByRole('combobox', { name, exact: true })
  await select.scrollIntoViewIfNeeded()
  await page.waitForTimeout(100)
  await pickIn(page, select, label)
}

const save = async (page: Page, button: string) => {
  const before = (await saves(page)).length
  await window_(page).getByRole('button', { name: button }).click()
  await expect.poll(async () => (await saves(page)).length).toBe(before + 1)
  return (await saves(page))[before]
}

test('cables, devices, private fields, client copy and layers', async ({ page }) => {
  await open(page)
  await expect(window_(page)).toContainText('C001')
  await expect(window_(page)).toContainText('Port 1 of Panel A is claimed by C001, C002')
  await shot(page, 'cables')
  await shot(page, 'cables-lower', 520)
  expect(await save(page, 'Export CSV…')).toContain('C002')

  await tab(page, 'Devices')
  await expect(window_(page)).toContainText('Office camera')
  await expect(window_(page)).not.toContainText('10.0.0.7')
  await shot(page, 'devices')
  expect(await save(page, 'Export CSV…')).not.toContain('10.0.0.7')
  expect(await save(page, 'Export JSON…')).not.toContain('SECRET-123')
  await window_(page).getByLabel(/Include private fields/).check()
  expect(await save(page, 'Export CSV…')).toContain('10.0.0.7')
  const copy = await save(page, 'Save a client copy…')
  expect(copy).toContain('Office camera')
  expect(copy).not.toContain('10.0.0.7')
  expect(copy).not.toContain('SECRET-123')

  await window_(page).getByRole('button', { name: 'Add the HomeOS planning layers' }).click()
  await expect(page.locator('.toast')).toContainText('Added 11 layers')
  await window_(page).getByRole('button', { name: 'Add the HomeOS planning layers' }).click()
  await expect(page.locator('.toast')).toContainText('already has')
  await page.keyboard.press('Escape')
  await expect(window_(page)).toHaveCount(0)
})

test('in feet and inches, cable lengths are in feet and unnamed devices go by their type', async ({ page }) => {
  await open(page, { unit: 'ft-in' })
  const schedule = window_(page).getByRole('table', { name: 'Cable schedule' })
  await expect(schedule).toContainText(/\d\.\d ft/)
  await expect(schedule).not.toContainText(/\d m\b/)
  await expect(schedule).toContainText('Panel A')
  await expect(schedule).toContainText('Server room')
  await tab(page, 'HVAC estimate')
  await window_(page).getByRole('button', { name: 'Start an estimate' }).click()
  await expect(window_(page).getByRole('table', { name: 'Results' })).toContainText('ft²')
  await expect(window_(page)).toContainText('One outdoor temperature per scenario')
})

/** Two days of a temperature and a power, hourly, with a hole of half a day in each. */
function history(): string {
  const rows = ['entity_id,state,last_changed']
  for (let h = 0; h < 72; h++) {
    if (h >= 30 && h < 42) continue
    const time = new Date(Date.UTC(2026, 0, 1, h)).toISOString()
    rows.push(`sensor.office_temperature,${h === 10 ? 'unavailable' : (19 + 2 * Math.sin(h / 4)).toFixed(2)},${time}`)
    rows.push(`sensor.server_power,${(220 + (h % 7) * 5).toFixed(0)},${time}`)
  }
  return rows.join('\n') + '\n'
}

async function importHistory(page: Page) {
  await tab(page, 'History')
  await choose(page, () => window_(page).getByRole('button', { name: 'Import a file…' }).click(), 'office.csv', history())
  await expect(window_(page)).toContainText('Nothing is kept until you press Import')
  await pick(page, 'Unit of sensor.office_temperature', '°C')
  await pick(page, 'Unit of sensor.server_power', 'W')
  await pick(page, 'Place of sensor.office_temperature', 'Office (Room)')
}

test('history: preview, import, charts with gaps, energy, cost and storage', async ({ page }) => {
  await open(page)
  await tab(page, 'History')
  // In a browser, what only the desktop app does is said, not offered.
  await expect(window_(page)).toContainText('Reading Home Assistant directly needs the desktop app')
  await shot(page, 'history-empty')
  await importHistory(page)
  await shot(page, 'history-preview')
  await window_(page).getByRole('button', { name: 'Import', exact: true }).click()
  await expect(window_(page).locator('.homeos-chart svg').first()).toBeVisible()
  await expect(window_(page).locator('.homeos-chart rect.gap').first()).toBeAttached()
  await expect(window_(page)).toContainText('kWh')
  const price = window_(page).getByLabel('Price per kWh', { exact: true })
  await price.fill('0.30')
  await price.press('Enter')
  await window_(page).getByLabel('Currency').fill('EUR')
  await expect(window_(page)).toContainText('EUR')
  await shot(page, 'history')
  await shot(page, 'history-energy', 480)
  await shot(page, 'history-cost', 1100)
  expect(await save(page, 'Export CSV…')).toContain('sensor.server_power')

  // Kept in the browser's storage, not in the drawing.
  await page.reload()
  await page.locator('.menubar-item', { hasText: /^HomeOS$/ }).click()
  await page.getByRole('menuitem', { name: 'HomeOS planner' }).click()
  await tab(page, 'History')
  await expect(window_(page).getByRole('combobox', { name: 'Dataset' })).toContainText('office')
  await window_(page).getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
  await expect(window_(page)).toContainText('No history yet')
})

test('HVAC estimate: inputs, results, comparison and scenario files', async ({ page }) => {
  await open(page)
  await tab(page, 'HVAC estimate')
  await shot(page, 'hvac-start')
  await window_(page).getByRole('button', { name: 'Start an estimate' }).click()
  await expect(window_(page)).toContainText('Missing: Outdoor temperature')
  const outdoor = window_(page).getByLabel('Outdoor design temperature °C')
  await outdoor.fill('-5')
  await outdoor.press('Enter')
  const people = window_(page).getByLabel('Office: People')
  await people.fill('2')
  await people.press('Enter')
  await expect(window_(page)).toContainText('BTU/h')
  await expect(window_(page)).toContainText('Simplified estimate, not CFD')
  await window_(page).getByRole('button', { name: 'Duplicate' }).click()
  await pick(page, 'Insulation', 'Well insulated')
  await pick(page, 'Compare with', 'Scenario 1')
  await expect(window_(page).getByRole('table', { name: 'What differs' })).toBeVisible()
  await shot(page, 'hvac')
  await shot(page, 'hvac-equipment', 560)
  await window_(page).getByRole('table', { name: 'Results' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: shots ? `${shots}/hvac-results.png` : test.info().outputPath('hvac-results.png') })
  await window_(page).getByRole('table', { name: 'What differs' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: shots ? `${shots}/hvac-compare.png` : test.info().outputPath('hvac-compare.png') })
  const file = await save(page, 'Save the scenario…')
  expect(JSON.parse(file).outdoor.tempC).toBe(-5)
  await choose(page, () => window_(page).getByRole('button', { name: 'Open a scenario file…' }).click(), 'kept.json', file)
  await expect(window_(page).getByRole('combobox', { name: 'Shown' })).toBeVisible()
})

test('simulation: epJSON, EnergyPlus results, comparison and the OpenFOAM case', async ({ page }) => {
  await open(page)
  await importHistory(page)
  await window_(page).getByRole('button', { name: 'Import', exact: true }).click()
  await tab(page, 'Simulation')
  await expect(window_(page)).toContainText('Running EnergyPlus from here needs the desktop app')
  await shot(page, 'simulation-start')
  await window_(page).getByRole('button', { name: 'Make the model' }).click()
  await expect(window_(page).getByRole('table', { name: 'Zones' })).toContainText('Office')
  const epjson = JSON.parse(await save(page, 'Save the epJSON…'))
  expect(await save(page, 'Save the assumptions…')).toContain('Assumed, not measured')
  const names = Object.keys(epjson.Zone)
  const head = ['Date/Time', ...names.flatMap((n) => [`${n.toUpperCase()}:Zone Mean Air Temperature [C](Hourly)`, `${n.toUpperCase()} IDEAL:Zone Ideal Loads Supply Air Total Heating Energy [J](Hourly)`])]
  const two = (v: number) => String(v).padStart(2, '0')
  const rows = Array.from({ length: 72 }, (_, i) => [` 01/${two(Math.floor(i / 24) + 1)}  ${two((i % 24) + 1)}:00:00`, ...names.flatMap(() => [(20 + Math.sin(i / 5)).toFixed(2), '1800000'])].join(','))
  await choose(page, () => window_(page).getByRole('button', { name: 'Import results CSV…' }).click(), 'eplusout.csv', [head.join(','), ...rows].join('\n'))
  await expect(window_(page).getByRole('table', { name: 'Zone results' })).toContainText('kWh')
  const year = window_(page).getByLabel('Year of the results')
  await year.fill('2026')
  await year.press('Enter')
  await pick(page, 'Time zone', 'UTC')
  await expect(window_(page).getByRole('table', { name: 'Errors' })).toContainText('°C')
  await window_(page).getByRole('table', { name: 'Zone results' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: shots ? `${shots}/simulation-results.png` : test.info().outputPath('simulation-results.png') })
  await window_(page).locator('.homeos-chart').scrollIntoViewIfNeeded()
  await page.screenshot({ path: shots ? `${shots}/simulation-compare.png` : test.info().outputPath('simulation-compare.png') })

  const fill = async (label: string, value: string) => {
    const field = window_(page).getByLabel(label, { exact: true })
    await field.fill(value)
    await field.press('Enter')
  }
  for (const [side, bottom] of [['Supply', '2000'], ['Return', '200']]) {
    await fill(`${side}: from the wall’s end`, '1000')
    await fill(`${side}: width`, '600')
    await fill(`${side}: above the floor`, bottom)
    await fill(`${side}: height`, '300')
  }
  await fill('Room height', '2500')
  await fill('Supply airflow', '300')
  await fill('Supply air °C', '16')
  await window_(page).getByRole('button', { name: 'Set the rest to no heat flow' }).click()
  await window_(page).getByRole('button', { name: 'Save the case as a zip…' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: shots ? `${shots}/simulation-cfd.png` : test.info().outputPath('simulation-cfd.png') })
  expect(await save(page, 'Save the case as a zip…')).toBe('(bytes)')
})
