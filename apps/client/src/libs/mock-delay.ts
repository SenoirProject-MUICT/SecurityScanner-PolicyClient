// The end-to-end tests shorten this; loading states still appear, without half a second per call.
const MOCK_LOADING_DELAY_MS = Number(import.meta.env.VITE_MOCK_DELAY_MS || 500)

export function simulateMockLoading() {
  return new Promise<void>((resolve) => window.setTimeout(resolve, MOCK_LOADING_DELAY_MS))
}
// Demo line for a client-only commit.
