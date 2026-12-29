/*
 * The requests the main process makes for the window.
 */

/**
 * What a request of the window's may say: nothing but these, and no redirect is followed. The
 * address was agreed to, not wherever it may send the request on to, with its body and its key.
 */
export function windowRequest(init: { method: string; headers: Record<string, string>; body?: string }, signal: AbortSignal) {
  // A request without a body (GET) must not be given one, even an empty one.
  return { method: init.method, headers: init.headers, ...(init.body ? { body: init.body } : {}), redirect: 'error' as const, signal }
}

/**
 * Home Assistant is reached through a session of its own, which follows the proxy of the system:
 * the proxy typed for the assistant (Preferences › AI) is the app's own session's, and the token,
 * often sent over plain http on the network at home, must not go to it.
 */
export function homeFetch<Init extends object, Reply>(fromPartition: (name: string) => { fetch(url: string, init: Init & { credentials: 'omit' }): Promise<Reply> }) {
  return (url: string, init: Init): Promise<Reply> => fromPartition('home-assistant').fetch(url, { ...init, credentials: 'omit' })
}
