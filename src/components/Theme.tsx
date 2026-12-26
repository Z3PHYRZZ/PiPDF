import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'

/* Theme: light (default) or dark, persisted, applied as .dark on <html>.
   Both modes use the same token system, so every component flips with it. */
type Theme = 'light' | 'dark'
const ThemeContext = createContext<{ theme: Theme; toggle: () => void }>({
  theme: 'light',
  toggle: () => {},
})

function initial(): Theme {
  try {
    const saved = localStorage.getItem('dpdf-theme') ?? localStorage.getItem('pipdf-theme')
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    /* storage unavailable */
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(initial)
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    try {
      localStorage.setItem('dpdf-theme', theme)
    } catch {
      /* storage unavailable */
    }
  }, [theme])
  return (
    <ThemeContext.Provider value={{ theme, toggle: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) }}>
      {children}
    </ThemeContext.Provider>
  )
}

export function useTheme() {
  return useContext(ThemeContext)
}
