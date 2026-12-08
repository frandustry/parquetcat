import { config } from '../config.js'
import { Link } from '../router.js'
import { ThemeToggle } from './ThemeToggle.js'
import { CatMark, ExternalIcon } from './Icons.js'

export function SiteHeader() {
  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link href="/" className="brand" aria-label="ParquetCat home">
          <CatMark className="brand-mark" />
          <span className="brand-name">ParquetCat</span>
        </Link>
        <nav className="site-nav" aria-label="Main">
          <Link href="/about">About</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/licenses">Licenses</Link>
          <a href={config.repositoryUrl} rel="noopener noreferrer" target="_blank">
            Source <ExternalIcon width={14} height={14} />
          </a>
          <ThemeToggle />
        </nav>
      </div>
    </header>
  )
}

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div className="footer-brand">
          <CatMark className="brand-mark" />
          <div>
            <strong>ParquetCat</strong>
            <p>Query your data where it lives.</p>
          </div>
        </div>
        <nav className="footer-links" aria-label="Footer">
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
          <Link href="/support">Support</Link>
          <Link href="/about">About</Link>
          <Link href="/licenses">Licenses</Link>
          <Link href="/security">Security</Link>
        </nav>
        <div className="footer-legal">
          <p>
            {config.companyName}, registered in {config.companyJurisdiction}, company number{' '}
            {config.companyNumber}.
          </p>
          <p>
            ParquetCat is free software under the AGPL-3.0-or-later. It is not affiliated with or
            endorsed by Google.
          </p>
        </div>
      </div>
    </footer>
  )
}
