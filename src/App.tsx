import { BrowserRouter, Routes, Route, Link, useParams, useNavigate } from 'react-router-dom'
import { lazy, Suspense, useEffect } from 'react'
import { Analytics } from '@vercel/analytics/react'
import { Home } from './pages/Home'
import { Shell } from './pages/Shell'
import { ToolPage } from './pages/ToolPage'
import { NotFound } from './pages/NotFound'

export default function App() {
  return (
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
  )
}

function PageLoading() {
  return (
    <div className="mx-auto flex h-64 max-w-3xl items-center justify-center text-ink-400">
      <span className="h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent" />
    </div>
  )
}
