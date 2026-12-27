import { useSyncExternalStore } from 'react'

// Tailwind's `md` breakpoint: from here up the list and the conversation sit side by side.
const QUERY = '(min-width: 768px)'

function subscribe(onChange: () => void) {
  const media = window.matchMedia?.(QUERY)
  media?.addEventListener('change', onChange)
  return () => media?.removeEventListener('change', onChange)
}

export function useIsWide() {
  return useSyncExternalStore(subscribe, () => window.matchMedia?.(QUERY).matches ?? true)
}
