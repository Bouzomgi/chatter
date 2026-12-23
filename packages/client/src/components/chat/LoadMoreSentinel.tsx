import { useEffect, useRef } from 'react'

interface Props {
  // How many items are loaded. When it changes the sentinel looks again, so a
  // page that doesn't fill the screen still triggers the next one.
  loaded: number
  onVisible: () => void
}

// An empty marker at the end of a list: when it scrolls near the viewport, it asks for the next page.
export default function LoadMoreSentinel({ loaded, onVisible }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const onVisibleRef = useRef(onVisible)
  onVisibleRef.current = onVisible

  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    // A new observer reports the current state straight away, which is what
    // lets this keep loading while the sentinel stays on screen.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onVisibleRef.current()
      },
      { rootMargin: '200px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [loaded])

  return <div ref={ref} data-testid="load-more" aria-hidden="true" className="h-px" />
}
