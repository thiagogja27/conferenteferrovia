import { useCallback, useEffect, useState } from 'react'

interface VirtualizerState {
  scrollTop: number
  viewportHeight: number
}

export function useFixedRowVirtualizer(
  rowCount: number,
  rowHeight: number,
  overscan = 8,
  resetKey?: unknown
) {
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const scrollContainerRef = useCallback((element: HTMLDivElement | null) => {
    setScrollElement(element)
  }, [])
  const [viewport, setViewport] = useState<VirtualizerState>({
    scrollTop: 0,
    viewportHeight: 600,
  })

  useEffect(() => {
    const element = scrollElement
    if (!element) return
    element.scrollTop = 0

    let animationFrame = 0
    const measure = () => {
      const next = {
        scrollTop: element.scrollTop,
        viewportHeight: element.clientHeight || 600,
      }
      setViewport((current) =>
        current.scrollTop === next.scrollTop && current.viewportHeight === next.viewportHeight
          ? current
          : next
      )
    }
    const handleScroll = () => {
      cancelAnimationFrame(animationFrame)
      animationFrame = requestAnimationFrame(measure)
    }

    measure()
    element.addEventListener('scroll', handleScroll, { passive: true })

    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    resizeObserver?.observe(element)

    return () => {
      cancelAnimationFrame(animationFrame)
      element.removeEventListener('scroll', handleScroll)
      resizeObserver?.disconnect()
    }
  }, [scrollElement, rowCount, resetKey])

  const startIndex = Math.min(
    rowCount,
    Math.max(0, Math.floor(viewport.scrollTop / rowHeight) - overscan)
  )
  const endIndex = Math.min(
    rowCount,
    Math.max(
      startIndex,
      Math.ceil((viewport.scrollTop + viewport.viewportHeight) / rowHeight) + overscan
    )
  )

  return {
    scrollContainerRef,
    startIndex,
    endIndex,
    topSpacerHeight: startIndex * rowHeight,
    bottomSpacerHeight: Math.max(0, (rowCount - endIndex) * rowHeight),
  }
}
