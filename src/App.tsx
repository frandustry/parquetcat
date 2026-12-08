import { useEffect } from 'react'
import { RouterProvider, useRouter } from './router.js'
import { HomePage } from './pages/HomePage.js'
import { OpenPage } from './pages/OpenPage.js'
import {
  AboutPage,
  LicensesPage,
  NotFoundPage,
  PrivacyPage,
  SecurityPage,
  SupportPage,
  TermsPage,
} from './pages/LegalPages.js'

const TITLES: Record<string, string> = {
  '/': 'ParquetCat — query your data where it lives',
  '/open': 'Open from Google Drive — ParquetCat',
  '/privacy': 'Privacy Policy — ParquetCat',
  '/terms': 'Terms of Service — ParquetCat',
  '/support': 'Support — ParquetCat',
  '/about': 'About — ParquetCat',
  '/licenses': 'Licences — ParquetCat',
  '/security': 'Security — ParquetCat',
}

function AppRoutes() {
  const { location } = useRouter()

  useEffect(() => {
    document.title = TITLES[location.pathname] ?? 'Page not found — ParquetCat'
  }, [location.pathname])

  switch (location.pathname) {
    case '/':
      return <HomePage />
    case '/open':
      return <OpenPage />
    case '/privacy':
      return <PrivacyPage />
    case '/terms':
      return <TermsPage />
    case '/support':
      return <SupportPage />
    case '/about':
      return <AboutPage />
    case '/licenses':
      return <LicensesPage />
    case '/security':
      return <SecurityPage />
    default:
      return <NotFoundPage />
  }
}

export default function App() {
  return (
    <RouterProvider>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <AppRoutes />
    </RouterProvider>
  )
}
