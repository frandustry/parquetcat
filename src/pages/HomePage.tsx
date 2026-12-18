import { useRef, useState, type DragEvent } from 'react'
import { Link, useRouter } from '../router.js'
import { useLocalDataset } from '../hooks/useLocalDataset.js'
import { Viewer } from '../components/Viewer.js'
import { SiteFooter, SiteHeader } from '../components/SiteChrome.js'
import { AlertIcon, CloudIcon, ExternalIcon, FolderIcon, SchemaIcon, TableIcon } from '../components/Icons.js'
import { config } from '../config.js'
import {
  SUPPORTED_ACCEPT,
  SUPPORTED_FORMATS_LABEL,
  detectFormatFromName,
  lowerExtension,
} from '../formats.js'

export function HomePage() {
  const { navigate } = useRouter()
  const [file, setFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const load = useLocalDataset(file)

  const chooseFile = (candidate: File | undefined) => {
    if (!candidate) return
    if (candidate.size === 0) {
      setFileError('That file is empty.')
      return
    }
    const extension = lowerExtension(candidate.name)
    if (extension === 'xls' || extension === 'xlsb') {
      setFileError('Legacy .xls and .xlsb workbooks are not supported. Save the workbook as .xlsx.')
      return
    }
    if (!detectFormatFromName(candidate.name)) {
      setFileError(`Unsupported file type. Choose ${SUPPORTED_FORMATS_LABEL}.`)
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
                Files are processed locally in this browser tab. No file bytes are uploaded.
              </p>
            </>
          ) : (
            <>
              <p className="eyebrow">Local file</p>
              <h1>
                {detectFormatFromName(file.name) === 'parquet'
                  ? 'Reading the Parquet footer…'
                  : `Opening ${file.name}…`}
              </h1>
              <p className="muted">
                {file.name} · {new Intl.NumberFormat().format(file.size)} bytes
              </p>
              <div className="state-loading">
                <span className="spinner" />{' '}
                {detectFormatFromName(file.name) === 'parquet'
                  ? 'Reading metadata and starting the parser worker'
                  : 'Preparing the local file in this browser'}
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
            <p className="eyebrow">Local-first Parquet and tabular analytics</p>
            <h1>
              Query your data
              <br />
              where it lives.
            </h1>
            <p className="hero-lede">
              Inspect, preview and query Parquet files without uploading them. ParquetCat reads the
              footer first and fetches only the byte ranges it needs. It also opens CSV, TSV, JSON,
              NDJSON, Excel .xlsx, SQLite and DuckDB files locally in your browser.
            </p>
            <div className="hero-actions">
              <button
                type="button"
                className="button button-primary button-large"
                onClick={() => inputRef.current?.click()}
              >
                <FolderIcon width={17} height={17} /> Choose a data file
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
            accept={SUPPORTED_ACCEPT}
            className="visually-hidden"
            aria-label="Choose a data file"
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
            <strong>Drop a data file</strong>
            <span className="muted">
              Parquet, CSV, TSV, JSON, NDJSON, Excel .xlsx, SQLite or DuckDB
            </span>
            <span className="drop-zone-note">Files are read locally. Nothing is uploaded.</span>
          </button>
          {fileError && <p className="inline-error hero-error">{fileError}</p>}
        </section>

        <section className="trust-row" aria-label="Privacy commitments">
          <div>
            <strong>Parquet footer first</strong>
            <span>Metadata without downloading the whole Parquet file.</span>
          </div>
          <div>
            <strong>More local formats</strong>
            <span>CSV, JSON, Excel, SQLite and DuckDB stay in this tab.</span>
          </div>
          <div>
            <strong>In-tab SQL</strong>
            <span>DuckDB-Wasm and sql.js run locally with bounded results.</span>
          </div>
        </section>

        <section className="landing-section" id="drive">
          <div className="section-heading">
            <p className="eyebrow">Google Drive</p>
            <h2>Right-click a supported file.</h2>
            <p className="muted">
              ParquetCat is registered as a Drive “Open with” app. Parquet files and CSV, TSV, JSON
              and NDJSON previews use read-only byte-range requests. Excel, SQLite and DuckDB files
              are downloaded in full after an explicit consent prompt under a size cap.
            </p>
          </div>
          <div className="drive-steps">
            <ol>
              <li>
                In Google Drive, right-click a Parquet, CSV, TSV, JSON, NDJSON, Excel, SQLite or
                DuckDB file.
              </li>
              <li>Choose <strong>Open with → ParquetCat</strong>.</li>
              <li>
                Connect Google Drive when asked. Approve <code>drive.file</code> (read files you open
                with ParquetCat) and <code>drive.install</code> (add ParquetCat to Drive’s Open with
                menu).
              </li>
              <li>
                Inspect the metadata, page through previews, or run SQL. Parquet and text previews
                stream byte ranges on demand; SQL and Excel/SQLite/DuckDB files require explicit
                full-download consent under a size cap.
              </li>
            </ol>
            <div className="drive-constraints">
              <strong>What ParquetCat does not do</strong>
              <ul>
                <li>It does not list or browse your Drive files.</li>
                <li>It does not modify, move, share or delete files.</li>
                <li>It does not store OAuth tokens in browser storage or cookies.</li>
                <li>
                  For Drive, Excel/SQLite/DuckDB files and SQL snapshots require an explicit full
                  download under a size cap.
                </li>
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
              <h3>Parquet metadata without the download</h3>
              <p>
                The footer, schema, codecs, row groups and writer statistics come from the end of
                the file. CSV, JSON, Excel, SQLite and DuckDB files are also read locally.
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
                Parquet, CSV, TSV, JSON and Excel use DuckDB-Wasm; SQLite uses sql.js in a Web
                Worker. Drive SQL and non-Parquet Drive files require an explicit, capped snapshot.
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
