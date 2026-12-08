import { useSyncExternalStore } from 'react'
import { googleAuth } from './instance.js'

export function useAuthSnapshot() {
  return useSyncExternalStore(
    googleAuth.subscribe,
    googleAuth.getSnapshot,
    googleAuth.getSnapshot,
  )
}
