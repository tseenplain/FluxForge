import { useEffect } from 'react'

type Pending = { mode: number; url: string; body: string }
const key = 'fluxforge.dev.pendingImport'

// Unsubmitted text is transferred only across a Vite reload, never saved as a workflow.
function restore(): Pending | undefined {
  if (!import.meta.hot) return
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return
    sessionStorage.removeItem(key)
    const { time, mode, url, body } = JSON.parse(raw)
    if (
      Date.now() - time < 60000 &&
      [0, 1, 2].includes(mode) &&
      typeof url === 'string' &&
      typeof body === 'string'
    )
      return { mode, url, body }
  } catch {
    /* Temporary storage is optional. */
  }
}
let pending = restore()
export const hasPendingImport = () => !!pending
export function takePendingImport() {
  const draft = pending
  pending = undefined
  return draft
}

export function ImportRecovery({ mode, url, body }: Pending) {
  useEffect(() => {
    const hot = import.meta.hot
    if (!hot || (!url && !body)) return
    const save = ({ path }: { path?: string }) => {
      if (path?.endsWith('.html') && path !== '/index.html') return
      try {
        sessionStorage.setItem(key, JSON.stringify({ time: Date.now(), mode, url, body }))
      } catch {
        /* Do not block a development update. */
      }
    }
    hot.on('vite:beforeFullReload', save)
    return () => {
      hot.off('vite:beforeFullReload', save)
    }
  }, [mode, url, body])
  return null
}
