import { useSyncExternalStore } from 'react'

function subscribe(onChange: () => void) {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

// False while the tab is in the background, minimised, or behind a locked screen.
export function useDocumentVisible() {
  return useSyncExternalStore(subscribe, () => document.visibilityState !== 'hidden')
}
