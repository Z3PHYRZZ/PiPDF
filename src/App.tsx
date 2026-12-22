import { BrowserRouter, Routes, Route, Link, useParams, useNavigate } from 'react-router-dom'
import { lazy, Suspense, useEffect } from 'react'
import { Analytics } from '@vercel/analytics/react'
import { Home } from './pages/Home'
import { Shell } from './pages/Shell'
import { ToolPage } from './pages/ToolPage'
import { NotFound } from './pages/NotFound'
import { ThemeProvider } from './components/Theme'

export default function App() {
  return (
    <ThemeProvider>
    <BrowserRouter>
      <Shell>
        <Suspense fallback={<PageLoading />}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/tool/:id" element={<ToolPage />} />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
      </Shell>
      <Analytics />
    </BrowserRouter>
    </ThemeProvider>
  )
}

function PageLoading() {
  return (
    <div className="mx-auto flex h-64 max-w-3xl items-center justify-center text-slate">
      <span className="h-6 w-6 animate-spin rounded-full border-2 border-signal border-t-transparent" />
    </div>
  )
}
