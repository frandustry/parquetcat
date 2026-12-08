import { useSyncExternalStore } from 'react'
import type { DiagnosticsStore } from '../diagnostics/store.js'

export function useDiagnostics(diagnostics: DiagnosticsStore) {
  return useSyncExternalStore(
    diagnostics.subscribe,
    diagnostics.getSnapshot,
    diagnostics.getSnapshot,
  )
}
