import { useCallback, useEffect, useState } from 'react'
import { openLocalDataset, type DatasetSession } from '../dataset/session.js'
import { errorMessage } from '../utils/errors.js'

export interface DatasetLoadState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  session: DatasetSession | null
  error: string | null
  retry: () => void
}

export function useLocalDataset(file: File | null): DatasetLoadState {
  const [state, setState] = useState<Omit<DatasetLoadState, 'retry'>>({
    status: file ? 'loading' : 'idle',
    session: null,
    error: null,
  })
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt(value => value + 1), [])

  useEffect(() => {
    if (!file) {
      setState({ status: 'idle', session: null, error: null })
      return
    }
    const controller = new AbortController()
    let created: DatasetSession | null = null
    setState({ status: 'loading', session: null, error: null })
    openLocalDataset(file, controller.signal).then(
      session => {
        if (controller.signal.aborted) {
          void session.close()
          return
        }
        created = session
        setState({ status: 'ready', session, error: null })
      },
      error => {
        if (controller.signal.aborted) return
        setState({ status: 'error', session: null, error: errorMessage(error) })
      },
    )
    return () => {
      controller.abort()
      if (created) void created.close()
    }
  }, [file, attempt])

  return { ...state, retry }
}

// Sessions are intentionally closed when the file changes or the viewer unmounts.
export type { DatasetSession }
