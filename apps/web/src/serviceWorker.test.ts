import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from 'vitest'

/** The worker as a build writes it, with a browser's cache and network made up around it. */
function worker() {
  const dist = mkdtempSync(join(tmpdir(), 'sw-'))
  try {
    mkdirSync(join(dist, 'assets'))
    for (const name of ['index.html', 'icon.svg', 'icon-512.png', 'manifest.webmanifest']) writeFileSync(join(dist, name), name)
    execFileSync(process.execPath, [resolve(__dirname, '../scripts/service-worker.mjs'), dist])
    return readFileSync(join(dist, 'sw.js'), 'utf8')
  } finally {
    rmSync(dist, { recursive: true, force: true })
  }
}

test('only the editor itself is kept as the page to start offline with', async () => {
  const listeners: Record<string, (event: unknown) => void> = {}
  const put: string[] = []
  const self = { location: new URL('https://example.test/sw.js'), addEventListener: (type: string, listener: (event: unknown) => void) => (listeners[type] = listener) }
  const caches = { open: async () => ({ put: async (key: string) => void put.push(key) }), match: async () => undefined }
  const fetch = async (request: { url: string }) => new Response('x', { headers: { 'content-type': request.url.endsWith('.txt') ? 'text/plain' : 'text/html; charset=utf-8' } })
  new Function('self', 'caches', 'fetch', worker())(self, caches, fetch)

  const visit = async (path: string) => {
    let answer: Promise<unknown> | undefined
    listeners.fetch({ request: { method: 'GET', mode: 'navigate', url: `https://example.test${path}` }, respondWith: (reply: Promise<unknown>) => (answer = reply) })
    await answer
    await new Promise((done) => setTimeout(done, 0))
    return put.splice(0)
  }
  expect(await visit('/llms.txt')).toEqual([])
  expect(await visit('/about/')).toEqual([])
  expect(await visit('/')).toEqual(['./'])
  expect(await visit('/index.html')).toEqual(['./'])
})
