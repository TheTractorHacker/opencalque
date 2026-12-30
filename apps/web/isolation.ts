/**
 * The headers that make the page cross-origin isolated, so that it may share memory between threads
 * (the flow simulation's). The hosted build sends them from `public/_headers`, the self-hosted
 * server from its own code; these are for the development and preview servers.
 */
export const isolation = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }
