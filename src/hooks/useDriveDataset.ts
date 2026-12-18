import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchDriveFileMetadata, type DriveFileMetadata } from '../storage/drive.js'
import { isAuthError } from '../storage/types.js'
import { openDriveDataset, type DatasetSession } from '../dataset/session.js'
import { detectFormatFromDriveMetadata, isStreamingTextFormat, isTabularFormat } from '../formats.js'
import { errorMessage } from '../utils/errors.js'

export interface DriveDatasetState {
  status: 'idle' | 'loading' | 'consent' | 'ready' | 'error' | 'needs-auth'
  session: DatasetSession | null
  metadata: DriveFileMetadata | null
  error: string | null
  retry: () => void
}

export interface UseDriveDatasetOptions {
  fileId: string
  resourceKey: string | undefined
  enabled: boolean
  /** Excel/SQLite/DuckDB Drive files require an explicit full-file snapshot download. */
  allowTabularSnapshot?: boolean
  getAccessToken: () => string
  onAuthExpired: () => void
}

/**
 * Loads Drive metadata then opens a range-backed Parquet dataset, a streaming
 * CSV/TSV/JSON/NDJSON preview, or (after explicit consent) a full snapshot for
 * Excel/SQLite/DuckDB. Reconnecting after an expiry does not recreate an
 * already-open session; only failed loads are retried automatically.
 */
export function useDriveDataset(options: UseDriveDatasetOptions): DriveDatasetState {
  const {
    fileId,
    resourceKey,
    enabled,
    allowTabularSnapshot = false,
    getAccessToken,
    onAuthExpired,
  } = options
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<Omit<DriveDatasetState, 'retry'>>({
    status: enabled ? 'loading' : 'needs-auth',
    session: null,
    metadata: null,
    error: null,
  })
  const sessionRef = useRef<DatasetSession | null>(null)
  const sessionFileRef = useRef<string | null>(null)
  const retry = useCallback(() => setAttempt(value => value + 1), [])

  useEffect(() => {
    return () => {
      const session = sessionRef.current
      sessionRef.current = null
      if (session) void session.close()
    }
  }, [])

  useEffect(() => {
    if (sessionRef.current && sessionFileRef.current !== fileId) {
      const old = sessionRef.current
      sessionRef.current = null
      sessionFileRef.current = null
      void old.close()
    }
    if (sessionRef.current) {
      setState({
        status: 'ready',
        session: sessionRef.current,
        metadata: sessionRef.current.driveMetadata,
        error: null,
      })
      return
    }
    if (!enabled) {
      setState(current => ({
        status: 'needs-auth',
        session: current.session,
        metadata: current.metadata,
        error: null,
      }))
      return
    }

    const controller = new AbortController()
    setState({
      status: 'loading',
      session: sessionRef.current,
      metadata: null,
      error: null,
    })
    ;(async () => {
      try {
        const metadata = await fetchDriveFileMetadata(fileId, {
          tokenProvider: getAccessToken,
          resourceKey,
          signal: controller.signal,
        })
        const format = detectFormatFromDriveMetadata(metadata.name, metadata.mimeType)
        if (!format) {
          throw new Error('This Google Drive file type is not supported.')
        }
        if (isTabularFormat(format) && !isStreamingTextFormat(format) && !allowTabularSnapshot) {
          if (controller.signal.aborted) return
          setState({ status: 'consent', session: null, metadata, error: null })
          return
        }
        const session = await openDriveDataset({
          metadata,
          tokenProvider: getAccessToken,
          resourceKey,
          signal: controller.signal,
        })
        if (controller.signal.aborted) {
          await session.close()
          return
        }
        sessionRef.current = session
        sessionFileRef.current = fileId
        setState({ status: 'ready', session, metadata, error: null })
      } catch (error) {
        if (controller.signal.aborted) return
        if (isAuthError(error)) onAuthExpired()
        setState({
          status: isAuthError(error) ? 'needs-auth' : 'error',
          session: null,
          metadata: null,
          error: errorMessage(error),
        })
      }
    })()

    return () => controller.abort()
  }, [
    allowTabularSnapshot,
    attempt,
    enabled,
    fileId,
    getAccessToken,
    onAuthExpired,
    resourceKey,
  ])

  return { ...state, retry }
}
