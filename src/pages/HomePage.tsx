import { useRef, useState, type DragEvent } from 'react'
import { Link, useRouter } from '../router.js'
import { useLocalDataset } from '../hooks/useLocalDataset.js'
import { Viewer } from '../components/Viewer.js'
import { SiteFooter, SiteHeader } from '../components/SiteChrome.js'
import { AlertIcon, CloudIcon, ExternalIcon, FolderIcon, SchemaIcon, TableIcon } from '../components/Icons.js'
import { config } from '../config.js'

export function HomePage() {
  const { navigate } = useRouter()
  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const load = useLocalDataset(file)

  const chooseFile = (candidate: File | undefined) => {
    if (!candidate) return
    if (!candidate.name.toLowerCase().endsWith('.parquet')) {
      setFileError('Choose a file ending in .parquet.')
      return
    }
    if (candidate.size < 12) {
      setFileError('That file is too small to be a Parquet file.')
      return
    }
    setFileError(null)
    setFile(candidate)
  }

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault()
    setDragging(false)
    const candidate = event.dataTransfer.files[0]
    chooseFile(candidate)
  }



  if (file) {
    if (load.status === 'ready' && load.session) {
      return (
        <Viewer
          session={load.session}
          onClose={() => {
            setFile(null)
            navigate('/')
          }}
        />
      )
    }
    return (
      <div className="state-page">
        <SiteHeader />
        <main className="state-main" id="main">
          {load.status === 'error' ? (
            <>
              <p className="eyebrow">Local file</p>
              <h1>This file could not be opened</h1>
              <div className="notice notice-error">
                <AlertIcon />
                <p>{load.error}</p>
              </div>
              <div className="state-actions">
                <button type="button" className="button button-primary" onClick={load.retry}>
                  Try again
                </button>
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => {
                    setFile(null)
                    navigate('/')
                  }}
                >
                  Choose another file
                </button>
              </div>
              <p className="small muted">
                ParquetCat reads metadata from the footer only. No file bytes are uploaded.
              </p>
            </>
          ) : (
            <>
              <p className="eyebrow">Local file</p>
              <h1>Reading the Parquet footer…</h1>
              <p className="muted">
                {file.name} · {new Intl.NumberFormat().format(file.size)} bytes
              </p>
              <div className="state-loading">
                <span className="spinner" /> Reading metadata and starting the parser worker
              </div>
              <button
                type="button"
                className="button button-secondary"
                onClick={() => {
                  setFile(null)
                  navigate('/')
                }}
              >
                Cancel
              </button>
            </>
          )}
        </main>
        <SiteFooter />
      </div>
    )
  }

  return (
    <div className="landing">
      <SiteHeader />
      <main id="main">
        <section className="hero">
          <div className="hero-copy">
            <p className="eyebrow">Local-first Apache Parquet analytics</p>
            <h1>
              Query your data
              <br />
              where it lives.
            </h1>
            <p className="hero-lede">
              Inspect, preview and query Parquet files without uploading them. ParquetCat reads the
              footer first, then fetches only the byte ranges it needs — directly from your disk or
              Google Drive.
            </p>
            <div className="hero-actions">
              <button
                type="button"
                className="button button-primary button-large"
                onClick={() => inputRef.current?.click()}
              >
                <FolderIcon width={17} height={17} /> Choose a .parquet file
              </button>
              <a href="#drive" className="button button-secondary button-large">
                <CloudIcon width={17} height={17} /> Open from Google Drive
              </a>
            </div>
            <p className="trust-line">
              No dataset uploads · Consent-based analytics · No account required for local files
            </p>
          </div>

          <input
            ref={inputRef}
            id="file-input"
            type="file"
            accept=".parquet,application/vnd.apache.parquet,application/x-parquet,application/octet-stream"
            className="visually-hidden"
            aria-label="Choose a Parquet file"
            onChange={event => chooseFile(event.target.files?.[0])}
          />
          <button
            type="button"
            className={`drop-zone${dragging ? ' is-dragging' : ''}`}
            onDragOver={event => {
              event.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            onClick={() => inputRef.current?.click()}
          >
            <span className="drop-zone-mark" aria-hidden="true">
              <TableIcon width={28} height={28} />
            </span>
            <strong>Drop a Parquet file</strong>
            <span className="muted">or choose one from your computer</span>
            <span className="drop-zone-note">Files are read in place. Nothing is uploaded.</span>
          </button>
          {fileError && <p className="inline-error hero-error">{fileError}</p>}
        </section>

        <section className="trust-row" aria-label="Privacy commitments">
          <div>
            <strong>Footer first</strong>
            <span>Metadata without downloading the whole file.</span>
          </div>
          <div>
            <strong>Ranges on demand</strong>
            <span>Previews read selected columns and row groups.</span>
          </div>
          <div>
            <strong>In-tab SQL</strong>
            <span>DuckDB-Wasm runs locally with a bounded result set.</span>
          </div>
        </section>

        <section className="landing-section" id="drive">
          <div className="section-heading">
            <p className="eyebrow">Google Drive</p>
            <h2>Right-click a .parquet file.</h2>
            <p className="muted">
              ParquetCat is registered as a Drive “Open with” app. Drive sends a signed-in user and
              file ID; ParquetCat calls Google Drive directly with read-only range requests.
            </p>
          </div>
          <div className="drive-steps">
            <ol>
              <li>In Google Drive, right-click a <code>.parquet</code> file.</li>
              <li>Choose <strong>Open with → ParquetCat</strong>.</li>
              <li>
                Connect Google Drive when asked. Approve <code>drive.file</code> (read files you open
                with ParquetCat) and <code>drive.install</code> (add ParquetCat to Drive’s Open with
                menu).
              </li>
              <li>Inspect the metadata, page through previews, or explicitly load SQL.</li>
            </ol>
            <div className="drive-constraints">
              <strong>What ParquetCat does not do</strong>
              <ul>
                <li>It does not list or browse your Drive files.</li>
                <li>It does not modify, move, share or delete files.</li>
                <li>It does not store OAuth tokens in browser storage or cookies.</li>
                <li>For Drive, SQL requires an explicit full download under a size cap.</li>
              </ul>
              <a
                className="text-link"
                href={`${config.repositoryUrl}/blob/main/docs/google-drive-setup.md`}
                target="_blank"
                rel="noopener noreferrer"
              >
                Drive setup documentation <ExternalIcon width={14} height={14} />
              </a>
            </div>
          </div>
        </section>

        <section className="landing-section features">
          <div className="section-heading">
            <p className="eyebrow">Built for large files</p>
            <h2>No backend. No copy of your dataset.</h2>
          </div>
          <div className="feature-list">
            <article>
              <SchemaIcon width={22} height={22} />
              <h3>Metadata without the download</h3>
              <p>
                The footer, schema, codecs, row groups and writer statistics come from the end of
                the file. The whole dataset is never required to open it.
              </p>
            </article>
            <article>
              <TableIcon width={22} height={22} />
              <h3>Virtualized, bounded previews</h3>
              <p>
                Pages select rows and columns. A bounded LRU cache coalesces adjacent ranges,
                deduplicates requests and reports actual bytes in Diagnostics.
              </p>
            </article>
            <article>
              <CloudIcon width={22} height={22} />
              <h3>SQL with disclosed limits</h3>
              <p>
                Local files are read by DuckDB-Wasm directly. Drive SQL requires an explicit,
                capped snapshot because authenticated random access is not reliable in
                DuckDB-Wasm.
              </p>
            </article>
          </div>
        </section>

        <section className="landing-section privacy-callout">
          <div>
            <p className="eyebrow">Privacy by architecture</p>
            <h2>Your data belongs to you, not us.</h2>
            <p>
              There is no application backend, and dataset bytes never leave your browser. OAuth
              tokens live only in memory. With your consent, we use Google Analytics 4 through
              Cloudflare Zaraz for aggregate page views; if you decline, it is not loaded. Theme
              preference, SQL text history and your analytics consent choice are the only locally
              persisted values — and you can clear them.
            </p>
          </div>
          <div className="privacy-links">
            <Link href="/privacy" className="button button-secondary">
              Read the privacy policy
            </Link>
            <Link href="/about" className="button button-quiet">
              How it works
            </Link>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  )
}
