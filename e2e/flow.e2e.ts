import { expect, test, type Page } from '@playwright/test'
import { building } from './build'
import { choose, failOnErrors, objectRows, openEditor, pickIn, startWith } from './support'

/* The flow simulation window: a room of the drawing set up, solved in its worker, and watched. */

failOnErrors()

/** An L-shaped room with a supply vent, a return vent and a ceiling fan. */
function plan(): string {
  const d = building()
  d.walls([[0, 0], [5000, 0], [5000, 2500], [3000, 2500], [3000, 4000], [0, 4000]])
  d.room('Studio', 1500, 1500)
  d.node('parametric', { id: 'supply', kind: 'tech.supplyvent', name: 'North supply', x: 4200, y: 1200, rotation: 0, props: {} })
  d.node('parametric', { id: 'return', kind: 'tech.returnvent', name: 'Hall return', x: 1200, y: 3400, rotation: 0, props: {} })
  d.node('parametric', { id: 'fan', kind: 'tech.ceilingfan', name: 'Studio fan', x: 1600, y: 1400, rotation: 0, props: {} })
  return d.json()
}

const flow = (page: Page) => page.locator('.dialog.flow')

async function openFlow(page: Page) {
  await page.locator('.menubar-item', { hasText: /^HomeOS$/ }).click()
  await page.getByRole('menuitem', { name: 'Flow simulation' }).click()
  await expect(flow(page)).toBeVisible()
}

test('a room is set up from the drawing, run, and watched', async ({ page }) => {
  test.setTimeout(180_000)
  // The save dialog stood in for, keeping what was written.
  await page.addInitScript(() => {
    const w = window as unknown as { saved: number[][]; showSaveFilePicker: unknown }
    w.saved = []
    w.showSaveFilePicker = async ({ suggestedName }: { suggestedName: string }) => ({
      name: suggestedName,
      createWritable: async () => ({ write: async (data: Uint8Array) => void w.saved.push([data.length, ...data.slice(0, 4)]), close: async () => {} }),
    })
  })
  await startWith(page)
  await openEditor(page)
  await choose(page, () => page.keyboard.press('Control+o'), 'studio.opencalque', plan())
  await expect(objectRows(page).first()).toBeVisible()
  await openFlow(page)

  // What is drawn in the room is read, and said.
  await flow(page).getByText('Read from the drawing', { exact: true }).click()
  for (const text of ['North supply', 'Hall return', 'Studio fan', 'not an engineering calculation']) await expect(flow(page)).toContainText(text)
  await flow(page).getByText('Room setup', { exact: true }).click()
  await pickIn(page, flow(page).getByRole('combobox', { name: 'Cell size' }), '300 mm')

  await flow(page).getByRole('button', { name: 'Run', exact: true }).click()
  const status = flow(page).locator('.flow-status')
  await expect(status).toContainText(/Working|Settled/, { timeout: 30_000 })
  await expect.poll(async () => Number((await status.textContent())?.match(/(\d+) s of air/)?.[1] ?? 0), { timeout: 60_000 }).toBeGreaterThan(5)
  // A run may settle, and the button go, between the look and the click.
  const stop = flow(page).getByRole('button', { name: 'Stop', exact: true })
  const stopRun = async () => void (await stop.click({ timeout: 5000 }).catch(() => expect(stop).toHaveCount(0)))
  await stopRun()

  // The air moves, and is still once paused.
  const view = flow(page).locator('.flow-view')
  const picture = () => view.screenshot()
  const moving = await picture()
  await expect.poll(async () => (await picture()).equals(moving)).toBe(false)
  await flow(page).getByRole('button', { name: 'Pause the animation' }).click()
  await page.waitForTimeout(500)
  const still = await picture()
  await page.waitForTimeout(500)
  expect((await picture()).equals(still)).toBe(true)

  // Colour by temperature, a view from above, and a cross-section moved each change the picture.
  const changes = async (act: () => Promise<unknown>) => {
    await page.waitForTimeout(700)
    const before = await picture()
    await act()
    await expect.poll(async () => (await picture()).equals(before)).toBe(false)
  }
  const select = (name: string, option: string) => pickIn(page, flow(page).getByRole('combobox', { name, exact: true }), option)
  await changes(() => select('Colour by', 'Temperature'))
  await changes(() => flow(page).getByRole('button', { name: 'Top', exact: true }).click())
  await changes(() => flow(page).getByRole('button', { name: 'Isometric' }).click())
  await changes(() => select('Visualization', 'Cross-section'))
  await changes(() => flow(page).getByRole('slider', { name: 'Height' }).fill('2200'))
  await changes(() => select('Visualization', 'Streamlines'))
  await changes(() => select('Visualization', 'Velocity vectors'))
  await changes(() => select('Visualization', 'Stagnation map'))

  // The picture saved is a PNG with something in it.
  await flow(page).getByRole('button', { name: 'Save a picture…' }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as { saved: number[][] }).saved.length)).toBe(1)
  const [size, ...head] = await page.evaluate(() => (window as unknown as { saved: number[][] }).saved[0])
  expect(head).toEqual([0x89, 0x50, 0x4e, 0x47])
  expect(size).toBeGreaterThan(20_000)

  // A result kept, another run with the fan off, and the two compared.
  await flow(page).getByRole('button', { name: 'Keep as A' }).click()
  await flow(page).getByRole('checkbox', { name: 'Studio fan is on' }).uncheck()
  await expect(status).toContainText('Run again')
  await flow(page).getByRole('button', { name: 'Run', exact: true }).click()
  await expect(status).toContainText(/Working|Settled/, { timeout: 30_000 })
  await flow(page).getByRole('button', { name: 'Analytics' }).click()
  await expect(flow(page).getByRole('table', { name: 'Comparison' })).toBeVisible({ timeout: 30_000 })
  await stopRun()

  // Closed and opened again, the air and the choices are still there.
  await page.keyboard.press('Escape')
  await expect(flow(page)).toHaveCount(0)
  await openFlow(page)
  await expect(flow(page).locator('.flow-status')).toContainText(/s of air/)
  await expect(flow(page).getByRole('combobox', { name: 'Colour by' })).toContainText('Temperature')
})

test('the flow is solved on several cores where there are some, and a stop ends every worker', async ({ page, browser }) => {
  test.setTimeout(120_000)
  await startWith(page)
  await openEditor(page)
  await choose(page, () => page.keyboard.press('Control+o'), 'studio.opencalque', plan())
  await expect(objectRows(page).first()).toBeVisible()
  // The server's headers let the page share memory between threads.
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true)
  // Two cores less than the computer has, at most four, never three (`flowThreads`).
  const free = await page.evaluate(() => Math.min(4, Math.max(1, navigator.hardwareConcurrency - 2)))
  const cores = free === 3 ? 2 : free
  // Every worker the browser runs, the workers of workers included, which `page.workers()` does not list.
  const cdp = await browser.newBrowserCDPSession()
  const workers = async () => (await cdp.send('Target.getTargets', { filter: [{}] })).targetInfos.filter((t) => t.type === 'worker').length
  await openFlow(page)
  const before = await workers()

  await flow(page).getByRole('button', { name: 'Run', exact: true }).click()
  await expect(flow(page).locator('.flow-cores')).toHaveText(`Cores used: ${cores}`, { timeout: 30_000 })
  const seconds = async () => Number((await flow(page).locator('.flow-status').textContent())?.match(/(\d+) s of air/)?.[1] ?? 0)
  await expect.poll(seconds, { timeout: 60_000 }).toBeGreaterThan(5)
  expect((await workers()) - before).toBe(cores)
  // Paused, nothing runs on; resumed, it goes on with the same threads.
  await flow(page).getByRole('button', { name: 'Pause solving' }).click()
  await page.waitForTimeout(500)
  const paused = await seconds()
  await page.waitForTimeout(1000)
  expect(await seconds()).toBe(paused)
  await flow(page).getByRole('button', { name: 'Resume', exact: true }).click()
  await expect.poll(seconds, { timeout: 30_000 }).toBeGreaterThan(paused)
  await expect(flow(page).locator('.flow-cores')).toHaveText(`Cores used: ${cores}`)
  await flow(page).getByRole('button', { name: 'Stop', exact: true }).click()
  await expect.poll(async () => (await workers()) - before).toBe(0)
  // And with the window closed on a run.
  await flow(page).getByRole('button', { name: 'Run', exact: true }).click()
  await expect.poll(async () => (await workers()) - before).toBe(cores)
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await workers()) - before).toBe(0)
})

test('a whole house is chosen, and its doors opened', async ({ page }) => {
  test.setTimeout(120_000)
  const d = building()
  d.walls([[0, 0], [8000, 0], [8000, 4000], [0, 4000]])
  d.wall([5000, 0], [5000, 4000], { thickness: 100 })
  d.node('parametric', { id: 'door', kind: 'arch.door', name: 'Hall door', x: 5000, y: 1500, rotation: 90, props: {} })
  d.room('Studio', 1500, 1500)
  d.room('Office', 6500, 1500)
  d.node('parametric', { id: 'supply', kind: 'tech.supplyvent', name: 'North supply', x: 2000, y: 1200, rotation: 0, props: {} })
  await startWith(page)
  // The debug handle, to find where the door is in the picture.
  await page.addInitScript(() => localStorage.setItem('opencalque.debug', '1'))
  await openEditor(page)
  await choose(page, () => page.keyboard.press('Control+o'), 'house.opencalque', d.json())
  await expect(objectRows(page).first()).toBeVisible()
  await openFlow(page)
  await pickIn(page, flow(page).getByRole('combobox', { name: 'Space' }), 'Whole house')
  const door = flow(page).getByRole('checkbox', { name: /\bdoor\b/i })
  await expect(door).not.toBeChecked()

  // A press on the door in the picture opens it, and another shuts it: its box follows.
  await flow(page).getByRole('button', { name: 'Top', exact: true }).click()
  await page.waitForTimeout(1500)
  const inPicture = () =>
    page.evaluate(() => {
      type View = { camera: unknown; renderer: { domElement: HTMLCanvasElement }; room: { doors: { hit: { position: { clone(): { project(camera: unknown): { x: number; y: number } } } } }[] } }
      const view = (window as unknown as { opencalque: { flow(): View } }).opencalque.flow()
      const box = view.renderer.domElement.getBoundingClientRect()
      const at = view.room.doors[0].hit.position.clone().project(view.camera)
      return { x: box.left + ((at.x + 1) / 2) * box.width, y: box.top + ((1 - at.y) / 2) * box.height }
    })
  for (const open of [true, false]) {
    const at = await inPicture()
    await page.mouse.click(at.x, at.y)
    await expect(door).toBeChecked({ checked: open })
  }

  // The connection to Home Assistant opens over the window, and Escape closes it alone.
  await flow(page).getByRole('button', { name: 'Home Assistant' }).click()
  await expect(page.locator('.dialog.flow-ha')).toContainText('needs the desktop app')
  await page.keyboard.press('Escape')
  await expect(page.locator('.dialog.flow-ha')).toHaveCount(0)
  await expect(flow(page)).toBeVisible()
  await door.check()
  await flow(page).getByRole('button', { name: 'Run', exact: true }).click()
  await expect(flow(page).locator('.flow-status')).toContainText(/Working|Settled/, { timeout: 60_000 })
  await flow(page).getByRole('button', { name: 'Analytics' }).click()
  await expect(flow(page).getByRole('table', { name: 'Figures of the simulated air' })).toContainText('Office', { timeout: 30_000 })
})

/** An invented house of three rooms: a living room, and a bedroom and a study off it, each behind a door. */
function house(): string {
  const d = building()
  d.walls([[0, 0], [9000, 0], [9000, 6000], [0, 6000]])
  d.wall([5000, 0], [5000, 6000], { thickness: 100 })
  d.wall([5000, 3000], [9000, 3000], { thickness: 100 })
  d.node('parametric', { id: 'door1', kind: 'arch.door', name: 'Bedroom door', x: 5000, y: 1800, rotation: 90, props: {} })
  d.node('parametric', { id: 'door2', kind: 'arch.door', name: 'Study door', x: 5000, y: 4200, rotation: 90, props: {} })
  d.room('Living room', 2500, 3000)
  d.room('Bedroom', 7000, 1500)
  d.room('Study', 7000, 4500)
  d.node('parametric', { id: 'supply', kind: 'tech.supplyvent', name: 'Living supply', x: 1200, y: 1200, rotation: 0, props: {} })
  d.node('parametric', { id: 'return', kind: 'tech.returnvent', name: 'Living return', x: 3800, y: 5000, rotation: 0, props: {} })
  d.node('parametric', { id: 'fan', kind: 'tech.ceilingfan', name: 'Living fan', x: 2500, y: 3000, rotation: 0, props: {} })
  d.node('parametric', { id: 'bed', kind: 'tech.supplyvent', name: 'Bedroom supply', x: 8200, y: 800, rotation: 0, props: {} })
  d.node('parametric', { id: 'heater', kind: 'tech.heater', name: 'Study heater', x: 8400, y: 5400, rotation: 0, props: { watts: 900 } })
  d.node('parametric', { id: 'server', kind: 'tech.server', name: 'Study server', x: 5600, y: 5400, rotation: 0, props: { watts: 350 } })
  return d.json()
}

/**
 * Counts what the page holds on the graphics card, by wrapping what makes and frees it. A context
 * given up (`forceContextLoss`) takes all it holds with it, three.js's own few objects included.
 */
function countGraphics() {
  const contexts = new Map<WebGL2RenderingContext, Map<object, string>>()
  const proto = WebGL2RenderingContext.prototype as unknown as Record<string, (...args: unknown[]) => unknown>
  for (const kind of ['Buffer', 'Texture', 'Program', 'Framebuffer', 'VertexArray']) {
    const create = proto[`create${kind}`]
    const remove = proto[`delete${kind}`]
    proto[`create${kind}`] = function (this: WebGL2RenderingContext, ...args) {
      const thing = create.apply(this, args) as object | null
      if (!contexts.has(this)) contexts.set(this, new Map())
      if (thing) contexts.get(this)!.set(thing, kind)
      return thing
    }
    proto[`delete${kind}`] = function (this: WebGL2RenderingContext, thing: unknown) {
      contexts.get(this)?.delete(thing as object)
      return remove.call(this, thing)
    }
  }
  ;(window as unknown as { graphics: () => Record<string, number> }).graphics = () => {
    const held: Record<string, number> = {}
    for (const [gl, things] of contexts) if (!gl.isContextLost()) for (const kind of things.values()) held[kind] = (held[kind] ?? 0) + 1
    return held
  }
}

const MODES = ['Live particles', 'Streamlines', 'Thermal heatmap', 'Velocity vectors', 'Stagnation map', 'Cross-section']

test('every mode on a house of three rooms, whole and one room, without growing what the card holds', async ({ page }) => {
  test.setTimeout(300_000)
  await page.addInitScript(countGraphics)
  await startWith(page)
  await openEditor(page)
  await choose(page, () => page.keyboard.press('Control+o'), 'three-rooms.opencalque', house())
  await expect(objectRows(page).first()).toBeVisible()
  await openFlow(page)
  const select = (name: string, option: string) => pickIn(page, flow(page).getByRole('combobox', { name, exact: true }), option)
  await select('Space', 'Whole house')
  for (const name of ['Bedroom door', 'Study door']) await flow(page).getByRole('checkbox', { name }).check()
  await flow(page).getByRole('button', { name: 'Run', exact: true }).click()
  const status = flow(page).locator('.flow-status')
  await expect.poll(async () => Number((await status.textContent())?.match(/(\d+) s of air/)?.[1] ?? 0), { timeout: 120_000 }).toBeGreaterThan(15)
  await flow(page).getByRole('button', { name: 'Stop', exact: true }).click()

  const view = flow(page).locator('.flow-view')
  const held = () => page.evaluate(() => (window as unknown as { graphics: () => Record<string, number> }).graphics())
  const round = async () => {
    const pictures: Buffer[] = []
    for (const mode of MODES) {
      await select('Visualization', mode)
      await page.waitForTimeout(700)
      pictures.push(await view.screenshot())
    }
    // Every layer at once.
    for (const name of ['Particles', 'Streamlines', 'Thermal heatmap', 'Velocity vectors', 'Stagnation map']) await flow(page).getByRole('group', { name: 'Layers' }).getByRole('checkbox', { name }).check()
    await expect(flow(page).getByRole('combobox', { name: 'Visualization' })).toContainText('Combined layers')
    await page.waitForTimeout(700)
    return pictures
  }
  const first = await round()
  for (let i = 0; i < first.length; i++) for (let j = i + 1; j < first.length; j++) expect(first[i].equals(first[j]), `${MODES[i]} and ${MODES[j]} look the same`).toBe(false)
  await round()
  const after = await held()
  await round()
  await round()
  expect(await held()).toEqual(after)

  // One room of the house shown alone, and then solved alone.
  await select('Visualization', 'Live particles')
  await flow(page).getByText('Camera and room', { exact: true }).click()
  const whole = await view.screenshot()
  await select('Show', 'Study')
  await expect.poll(async () => (await view.screenshot()).equals(whole)).toBe(false)
  await select('Space', 'Bedroom')
  await flow(page).getByRole('button', { name: 'Run', exact: true }).click()
  await expect.poll(async () => Number((await status.textContent())?.match(/(\d+) s of air/)?.[1] ?? 0), { timeout: 60_000 }).toBeGreaterThan(5)
  await flow(page).getByRole('button', { name: 'Analytics' }).click()
  await expect(flow(page).getByRole('table', { name: 'Figures of the simulated air' })).toContainText('Room', { timeout: 30_000 })

  // The window closed gives back all its picture held.
  await page.keyboard.press('Escape')
  await expect(flow(page)).toHaveCount(0)
  expect(await held()).toEqual({})
})

test('what is chosen about the picture is there after the page is loaded again', async ({ page }) => {
  test.setTimeout(120_000)
  await startWith(page)
  await openEditor(page)
  await openFlow(page)
  const select = (name: string, option: string) => pickIn(page, flow(page).getByRole('combobox', { name, exact: true }), option)
  await select('Visualization', 'Velocity vectors')
  await select('Colour by', 'Temperature')
  await flow(page).getByText('Graphics and units', { exact: true }).click()
  await select('Quality', 'Low')
  await select('Temperatures in', '°F')
  await page.reload()
  await openFlow(page)
  await expect(flow(page).getByRole('combobox', { name: 'Visualization' })).toContainText('Velocity vectors')
  await expect(flow(page).getByRole('combobox', { name: 'Colour by' })).toContainText('Temperature')
  await flow(page).getByText('Graphics and units', { exact: true }).click()
  await expect(flow(page).getByRole('combobox', { name: 'Quality' })).toContainText('Low')
  await expect(flow(page).getByRole('combobox', { name: 'Temperatures in' })).toContainText('°F')
})
