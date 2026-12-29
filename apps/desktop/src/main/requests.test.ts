import { expect, test } from 'vitest'
import { homeFetch, windowRequest } from './requests'

test('a request of the window follows no redirect and says nothing else', () => {
  const signal = new AbortController().signal
  const hostile = { method: 'POST', headers: { a: 'b' }, body: '{}', redirect: 'follow', credentials: 'include', bypassCustomProtocolHandlers: true }
  expect(windowRequest(hostile, signal)).toEqual({ method: 'POST', headers: { a: 'b' }, body: '{}', redirect: 'error', signal })
  expect(windowRequest({ method: 'GET', headers: {}, body: '' }, signal)).not.toHaveProperty('body')
})

test('Home Assistant is asked through a session of its own, not the one the assistant’s proxy is set on', async () => {
  const asked: unknown[] = []
  const fetch = homeFetch((name) => ({ fetch: async (url: string, init: object) => void asked.push([name, url, init]) }))
  await fetch('http://192.168.1.5:8123/api/', { method: 'GET' })
  expect(asked).toEqual([['home-assistant', 'http://192.168.1.5:8123/api/', { method: 'GET', credentials: 'omit' }]])
})
