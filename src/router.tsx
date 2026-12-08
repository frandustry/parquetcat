import { createContext, useContext, useEffect, useMemo, useState, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from 'react'

export interface Location {
  pathname: string
  search: string
}

interface RouterContextValue {
  location: Location
  navigate: (path: string, options?: { replace?: boolean }) => void
}

const RouterContext = createContext<RouterContextValue | null>(null)

export function normalizePath(pathname: string): string {
  if (!pathname) return '/'
  const withoutTrailing = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return withoutTrailing || '/'
}

export function readLocation(): Location {
  return {
    pathname: normalizePath(window.location.pathname),
    search: window.location.search,
  }
}

export function RouterProvider({ children }: { children: ReactNode }) {
  const [location, setLocation] = useState<Location>(() => readLocation())

  useEffect(() => {
    const onPopState = () => setLocation(readLocation())
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  const value = useMemo<RouterContextValue>(() => {
    const navigate = (path: string, options: { replace?: boolean } = {}) => {
      if (options.replace) window.history.replaceState(null, '', path)
      else window.history.pushState(null, '', path)
      setLocation(readLocation())
      window.scrollTo({ top: 0, behavior: 'auto' })
    }
    return { location, navigate }
  }, [location])

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>
}

export function useRouter(): RouterContextValue {
  const context = useContext(RouterContext)
  if (!context) throw new Error('useRouter must be used inside RouterProvider')
  return context
}

function isModifiedClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0
}

export function Link({
  href,
  children,
  onClick,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; children: ReactNode }) {
  const { navigate } = useRouter()
  const external = /^(https?:)?\/\//.test(href) || href.startsWith('mailto:')
  if (external) {
    return (
      <a
        href={href}
        onClick={onClick}
        rel="noopener noreferrer"
        target={href.startsWith('mailto:') ? undefined : '_blank'}
        {...rest}
      >
        {children}
      </a>
    )
  }
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    if (event.defaultPrevented || isModifiedClick(event)) return
    event.preventDefault()
    navigate(href)
  }
  return (
    <a href={href} onClick={handleClick} {...rest}>
      {children}
    </a>
  )
}
