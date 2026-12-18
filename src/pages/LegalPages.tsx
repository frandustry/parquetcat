import type { ReactNode } from 'react'
import { Link } from '../router.js'
import { SiteFooter, SiteHeader } from '../components/SiteChrome.js'
import { config } from '../config.js'
import { ExternalIcon } from '../components/Icons.js'

const EFFECTIVE_DATE = '17 December 2026'

function LegalPage({
  title,
  eyebrow,
  summary,
  children,
}: {
  title: string
  eyebrow: string
  summary?: string
  children: ReactNode
}) {
  return (
    <div className="legal-page">
      <SiteHeader />
      <main id="main" className="legal-main">
        <article className="legal-article">
          <p className="eyebrow">{eyebrow}</p>
          <h1>{title}</h1>
          <p className="legal-meta">Effective {EFFECTIVE_DATE} · {config.companyName}</p>
          {summary && <p className="legal-summary">{summary}</p>}
          {children}
        </article>
      </main>
      <SiteFooter />
    </div>
  )
}

export function PrivacyPage() {
  return (
    <LegalPage
      eyebrow="Privacy"
      title="Privacy Policy"
      summary="ParquetCat is designed so that your dataset stays under your control. This policy describes exactly what the application and its static host can observe."
    >
      <h2>Who we are</h2>
      <p>
        ParquetCat is published by {config.companyName}, a company registered in{' '}
        {config.companyJurisdiction} with company number {config.companyNumber}. References to
        “ParquetCat”, “we”, “us” or “our” mean {config.companyName}.
      </p>

      <h2>The short version</h2>
      <ul>
        <li>
          Supported Parquet, CSV, TSV, JSON, NDJSON, Excel .xlsx, SQLite and DuckDB files are
          processed locally in your browser.
        </li>
        <li>We do not operate an application backend and do not receive dataset contents.</li>
        <li>
          Google Drive requests are made by your browser directly to Google. Parquet and CSV, TSV,
          JSON and NDJSON previews use byte-range requests; Excel, SQLite and DuckDB files and SQL
          snapshots are downloaded in full only after your explicit consent under a size cap.
        </li>
        <li>OAuth access tokens are held in memory only and are never persisted.</li>
        <li>
          With your consent, we use Google Analytics 4 through Cloudflare Zaraz to understand
          aggregate site usage. If you decline, Google Analytics is not loaded.
        </li>
        <li>We use no advertising or cross-site tracking pixels and we do not sell user data.</li>
      </ul>

      <h2>Information processed in your browser</h2>
      <p>
        When you open a file, ParquetCat processes it in your browser. For Parquet files it reads
        metadata and selected byte ranges with hyparquet. CSV, TSV, JSON and NDJSON previews use a
        streaming text parser; full SQL snapshots and Excel .xlsx files are parsed with DuckDB-Wasm;
        DuckDB database files are attached read-only with DuckDB-Wasm; SQLite databases are opened
        read-only with sql.js. The resulting metadata, previews, query results and diagnostics
        remain in your browser tab’s memory. They are not transmitted to us.
      </p>

      <h2>Google Drive and Google user data</h2>
      <p>
        If you choose to open a file from Google Drive, ParquetCat uses Google Identity Services and
        requests the <code>https://www.googleapis.com/auth/drive.file</code> and{' '}
        <code>https://www.googleapis.com/auth/drive.install</code> scopes. <code>drive.file</code>{' '}
        lets ParquetCat read files you open with it; <code>drive.install</code> only adds ParquetCat
        to your Google Drive “Open with” menu and does not grant access to Drive files. ParquetCat
        does not request full Drive access or permission to create or modify files.
      </p>
      <p>
        ParquetCat calls the Google Drive API directly from your browser to retrieve file metadata
        and read the file. Parquet files use HTTP Range requests. CSV, TSV, JSON and NDJSON previews
        stream sequential Range requests as needed. Excel .xlsx, SQLite and DuckDB files, and SQL
        snapshots for Drive formats, are downloaded in full into this tab’s memory only after you
        explicitly confirm the download, up to a configured size cap. The access token is sent only
        to Google in an Authorization header. The token is kept in JavaScript memory for the current
        tab, is never written to localStorage, sessionStorage, IndexedDB or cookies, and is never
        placed in a URL. Closing the tab or page discards it.
      </p>
      <p>
        ParquetCat’s use of information received from Google APIs adheres to the{' '}
        <a
          href="https://developers.google.com/terms/api-services-user-data-policy"
          target="_blank"
          rel="noopener noreferrer"
        >
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements. ParquetCat uses Drive data only to provide its
        file viewer and SQL features at your request; it does not transfer Drive data to third
        parties, does not use it for advertising, and does not allow humans to read it. You can
        revoke access at any time through your Google Account permissions.
      </p>
      <p>
        ParquetCat does not modify Google Drive files. Drive requests are read-only GET requests.
      </p>

      <h2>Local storage on your device</h2>
      <p>
        ParquetCat currently stores two optional preferences in your browser’s localStorage:
      </p>
      <ul>
        <li>your light or dark theme preference; and</li>
        <li>
          SQL query text history (up to 30 queries). Query results, dataset bytes and credentials
          are not stored. Queries can contain literal values you typed, so avoid entering sensitive
          literals if you do not want them retained locally.
        </li>
      </ul>
      <p>
        ParquetCat does not write access tokens or dataset contents to localStorage,
        sessionStorage, IndexedDB or cookies. CSV, JSON, Excel, SQLite and DuckDB files, and any
        explicitly downloaded Drive snapshot, are held only in this tab’s memory. Cloudflare Zaraz
        stores your analytics consent choice in a first-party cookie (by default named{' '}
        <code>cf_consent</code>). If you accept analytics, Cloudflare Zaraz and Google Analytics
        may also store or access information on your device as described in their privacy
        policies.
      </p>
      <p>
        You can clear query history in the SQL panel and clear site data through your browser. To
        withdraw analytics consent, clear the consent cookie (by default <code>cf_consent</code>)
        for this site and reload the page; the consent dialog will appear again.
      </p>

      <h2>Hosting and connection metadata</h2>
      <p>
        ParquetCat is a static website. The hosting infrastructure used to serve its HTML,
        JavaScript and WebAssembly files may process ordinary connection metadata such as IP
        address, user agent, requested URL and timestamp for security, operations and abuse
        prevention. We receive no dataset contents or OAuth tokens through the host. Analytics is
        limited to consent-gated page views processed through Cloudflare Zaraz and Google
        Analytics as described below. Self-hosted deployments are governed by their operator’s
        policies.
      </p>
      <p>
        When Google Drive launches ParquetCat, the browser requests <code>/open</code> with a
        URL-encoded <code>state</code> parameter containing the selected Drive file ID(s), an
        optional resource key and a Drive user ID. That request URL may therefore appear in the
        static host’s logs and in your browser history. It contains no OAuth token and no dataset
        contents. Referrer headers are suppressed with <code>no-referrer</code> so the URL is not
        sent to unrelated sites. Cloudflare Zaraz is configured to remove URL query parameters
        from analytics page locations, and the application does not send Drive file IDs, resource
        keys, file names, SQL, query results or dataset contents to Google Analytics. If this
        metadata must not reach a third-party host, self-host ParquetCat.
      </p>

      <h2>Analytics and cookies</h2>
      <p>
        With your consent, ParquetCat uses Google Analytics 4 through Cloudflare Zaraz, a tag
        management service running on Cloudflare’s edge network. Cloudflare Zaraz loads a
        first-party consent interface and, only after you accept analytics, forwards page-view
        events to Google Analytics. Cloudflare Zaraz is configured to remove URL query parameters
        before events are sent to Google Analytics.
      </p>
      <p>
        Analytics events are limited to page views on this website. They can include the page
        path, device and browser information, and network information such as IP address
        (processed by Cloudflare at the edge and forwarded to Google Analytics). They do not
        include dataset contents, file names, Google Drive file IDs, resource keys, SQL queries,
        query results, diagnostics or OAuth access tokens.
      </p>
      <p>
        Where required by applicable law, analytics is based on your consent. You can withdraw
        consent at any time by clearing the consent cookie (by default <code>cf_consent</code>)
        and reloading the site. Withdrawal does not affect processing that occurred before
        withdrawal. For more information, see the{' '}
        <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer">
          Cloudflare Privacy Policy
        </a>
        , the{' '}
        <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">
          Google Privacy Policy
        </a>{' '}
        and{' '}
        <a
          href="https://policies.google.com/technologies/partner-sites"
          target="_blank"
          rel="noopener noreferrer"
        >
          How Google uses information from sites or apps that use our services
        </a>
        .
      </p>

      <h2>Third-party services</h2>
      <p>
        Google Identity Services is loaded from <code>accounts.google.com</code> when you choose to
        connect Drive. Google may process authentication data under its own privacy policy. Google
        may use cookies or similar storage for sign-in. Cloudflare Zaraz and Google Analytics 4
        are used for consent-gated page analytics as described above. No advertising or tracking
        pixels are included.
      </p>
      <p>
        All other application dependencies, styles, fonts and WebAssembly assets (including
        DuckDB-Wasm extensions, hyparquet and sql.js) are served from the same static origin. No
        third-party CDN is used at runtime.
      </p>

      <h2>Retention and deletion</h2>
      <p>
        Dataset contents and metadata are retained only in your tab’s memory until the tab is
        closed, the file is closed or the page is reloaded. We do not hold a server-side copy to
        delete. You may clear local preferences and consent cookies through your browser. Google
        Analytics event data is retained in our Google Analytics property according to its
        retention settings. Access tokens expire automatically and can be revoked through your
        Google Account.
      </p>

      <h2>Your rights</h2>
      <p>
        Because we do not receive your dataset or tokens, we generally cannot access, export or
        delete data that never reached us. If you have a privacy question about the website or
        hosting, use the <Link href="/support">Support page</Link>. Do not include dataset contents
        or credentials in a support request. You can withdraw analytics consent as described
        above.
      </p>

      <h2>Children</h2>
      <p>
        ParquetCat is a data engineering tool, not a service directed at children. It is not
        intended for use by children under 13.
      </p>

      <h2>Changes</h2>
      <p>
        We will update this policy when the implementation changes. Material changes will be
        reflected on this page with a new effective date. This policy describes the current
        open-source implementation, not a future commercial service that has not been built.
      </p>

      <h2>No certification claims</h2>
      <p>
        ParquetCat has not obtained an independent security certification or completed an external
        audit. Nothing on this page should be read as such a claim.
      </p>
    </LegalPage>
  )
}

export function TermsPage() {
  return (
    <LegalPage
      eyebrow="Legal"
      title="Terms of Service"
      summary="These terms govern use of the ParquetCat web application and its hosted deployment."
    >
      <h2>Acceptance</h2>
      <p>
        By using ParquetCat, you agree to these terms. If you do not agree, do not use the
        application. If you use ParquetCat on behalf of an organisation, you confirm that you have
        authority to accept these terms for that organisation.
      </p>

      <h2>The software</h2>
      <p>
        ParquetCat is free and open-source software licensed under the GNU Affero General Public
        License, version 3 (AGPL-3.0). Your rights to copy, modify and distribute
        the source code are governed by that licence. The source repository and licence text are
        available on the <Link href="/licenses">Licences page</Link>.
      </p>

      <h2>Local processing</h2>
      <p>
        ParquetCat performs all dataset parsing, previewing and SQL execution inside your browser.
        You are responsible for the files you open, the SQL you run, and ensuring you have the
        right to access and process that data. Do not use the application to access data you are
        not authorised to use.
      </p>

      <h2>Google Drive</h2>
      <p>
        Google Drive access is subject to Google’s terms and policies. ParquetCat requests the{' '}
        <code>drive.file</code> scope to read files you open with it and the{' '}
        <code>drive.install</code> scope to add ParquetCat to Drive’s “Open with” menu, and only
        issues read requests. Parquet and CSV, TSV, JSON and NDJSON previews use byte ranges;
        Excel, SQLite and DuckDB files and SQL snapshots are downloaded in full only after your
        explicit consent under a size cap. ParquetCat does not guarantee that any file will be
        accessible, intact, or supported. You can revoke access through your Google Account.
      </p>

      <h2>No warranty</h2>
      <p>
        ParquetCat is provided “as is” and “as available”, without warranties of any kind, express
        or implied, including merchantability, fitness for a particular purpose, title and
        non-infringement. ParquetCat does not warrant that parsing, previews, SQL results or
        exports are error-free. Always verify results against an independent source before relying
        on them for decisions.
      </p>

      <h2>Limitation of liability</h2>
      <p>
        To the maximum extent permitted by applicable law, {config.companyName} will not be liable
        for indirect, incidental, special, consequential or punitive damages, or for loss of data,
        profits, revenue or business opportunity, arising from use of ParquetCat. Nothing in these
        terms excludes liability that cannot lawfully be excluded.
      </p>

      <h2>Acceptable use</h2>
      <p>
        You must not use ParquetCat to violate law, infringe rights, bypass access controls, or
        attack Google or any other service. The application has deliberate safety limits; you must
        not attempt to circumvent them to harm the service or third parties.
      </p>

      <h2>Third-party components</h2>
      <p>
        ParquetCat uses third-party open-source libraries and Google Identity Services. Their
        licences and terms continue to apply. See the <Link href="/licenses">Licences page</Link>.
      </p>

      <h2>Changes and availability</h2>
      <p>
        We may change or discontinue the hosted deployment. The AGPL source code remains available
        subject to its licence. We may update these terms; continued use after an update means you
        accept the revised terms.
      </p>

      <h2>Governing law</h2>
      <p>
        These terms are governed by the laws of {config.companyJurisdiction}. The courts of
        England and Wales have exclusive jurisdiction, subject to any mandatory consumer
        protections that apply to you.
      </p>

      <h2>Contact</h2>
      <p>
        For legal or support questions, use the <Link href="/support">Support page</Link>. Company
        details: {config.companyName}, registered in {config.companyJurisdiction}, company number{' '}
        {config.companyNumber}.
      </p>
    </LegalPage>
  )
}

export function AboutPage() {
  return (
    <LegalPage
      eyebrow="About"
      title="Query your data where it lives."
      summary="ParquetCat is an open-source Parquet-first viewer and SQL workspace for local and Google Drive tabular files, built around one rule: your dataset belongs to you."
    >
      <h2>Why another Parquet viewer?</h2>
      <p>
        Most browser-based data tools either ask you to upload a file or hide what happens to it.
        ParquetCat takes the opposite approach. The browser reads Parquet footers and only the byte
        ranges it needs, and also opens CSV, TSV, JSON, NDJSON, Excel .xlsx, SQLite and DuckDB files
        locally with SQL. There is no application backend that could receive your dataset.
        Consent-gated page analytics runs through Cloudflare Zaraz and Google Analytics and never
        receives dataset contents, file names, SQL or tokens.
      </p>

      <h2>How it works</h2>
      <ul>
        <li>
          A storage layer implements random-access reads over local files, generic HTTP ranges and
          Google Drive media ranges. A bounded block cache coalesces adjacent requests and reports
          observed bytes in Diagnostics.
        </li>
        <li>
          Hyparquet parses Parquet footers and selected row groups in a Web Worker, so the interface
          stays responsive.
        </li>
        <li>
          Parquet and CSV, TSV, JSON and NDJSON previews stream byte ranges on demand. DuckDB-Wasm
          parses local tabular files and full SQL snapshots, handles Excel .xlsx and attaches DuckDB
          files read-only; SQLite databases run read-only in sql.js. Excel/SQLite/DuckDB Drive files
          and Drive SQL use an explicit, capped memory snapshot.
        </li>
        <li>
          A restrictive Content Security Policy allows the Google Identity Services script needed
          for Drive and the WebAssembly runtime. Consent-gated analytics is injected by Cloudflare
          Zaraz through its same-origin loader; no third-party CDN is loaded by the app.
        </li>
      </ul>

      <h2>What we deliberately do not do</h2>
      <ul>
        <li>No uploads, no server-side database, no server-side computation.</li>
        <li>
          No advertising, cross-site tracking pixels or data sale. Analytics is limited to
          consent-gated page views through Cloudflare Zaraz and Google Analytics.
        </li>
        <li>No modification of Drive files or source database files. Access is read-only.</li>
        <li>
          No silent whole-file download: non-Parquet Drive files and Drive SQL require explicit
          consent under a size cap.
        </li>
        <li>No claim of certifications or audits we have not obtained.</li>
      </ul>

      <h2>Publisher</h2>
      <p>
        {config.companyName}
        <br />
        Registered in {config.companyJurisdiction}
        <br />
        Company number {config.companyNumber}
      </p>
      <p>
        The software is licensed AGPL-3.0. Source and issue tracker:{' '}
        <a href={config.repositoryUrl} target="_blank" rel="noopener noreferrer">
          {config.repositoryUrl} <ExternalIcon width={14} height={14} />
        </a>
      </p>
    </LegalPage>
  )
}

export function SupportPage() {
  return (
    <LegalPage
      eyebrow="Support"
      title="Support and known limitations"
      summary="ParquetCat is a small open-source project. Clear reports with synthetic data are far more useful than screenshots of real datasets."
    >
      <h2>Getting help</h2>
      <p>
        Email{' '}
        <a className="text-link" href={`mailto:${config.supportEmail}`}>
          {config.supportEmail}
        </a>{' '}
        for support, privacy or legal questions. You can also use the project’s public issue
        tracker at{' '}
        <a href={`${config.repositoryUrl}/issues`} target="_blank" rel="noopener noreferrer">
          {config.repositoryUrl}/issues
        </a>
        .
      </p>
      <p>
        For security vulnerabilities, use GitHub Security Advisories rather than a public issue. Do
        not attach real datasets, access tokens, Drive file IDs, screenshots containing personal
        data, or other credentials. A minimal synthetic Parquet or tabular file or error message is
        enough.
      </p>

      <h2>Known limitations</h2>
      <ul>
        <li>
          <strong>Drive previews and SQL snapshots.</strong> Parquet metadata/previews and CSV, TSV,
          JSON and NDJSON previews use byte-range requests. Excel, SQLite and DuckDB files from Drive
          are downloaded in full only after explicit consent and are refused above the configured
          cap. Drive SQL requires an explicit capped full snapshot for every format; metadata,
          schema and range/streaming previews remain available for larger files.
        </li>
        <li>
          <strong>Local non-Parquet limits.</strong> SQLite files and the workbook metadata scan
          for Excel .xlsx are limited by the configured browser memory cap. Legacy .xls/.xlsb is
          unsupported. SQLite integers are represented as JavaScript numbers and CSV/JSON column
          types are inferred by DuckDB. DuckDB database files must be readable by DuckDB 1.4.3.
          CSV/TSV supports UTF-8 (with or without BOM), UTF-16LE with BOM and Latin-1;
          JSON/NDJSON must be UTF-8, and unsupported encodings are rejected.
        </li>
        <li>
          <strong>Encrypted Parquet files are unsupported.</strong> ParquetCat rejects encrypted
          footers rather than attempting decryption.
        </li>
        <li>
          <strong>Google Drive shortcuts are not supported.</strong> Open the target file directly.
        </li>
        <li>
          <strong>Workspace documents and Google Picker browsing are not supported.</strong> Only
          Parquet, CSV, TSV, JSON, NDJSON, Excel .xlsx, SQLite and DuckDB files opened with the app
          are handled. Parquet shortcuts and Legacy .xls workbooks are unsupported.
        </li>
        <li>
          <strong>DECIMAL precision.</strong> Hyparquet converts decimals to JavaScript numbers.
          Columns with more than about 15 significant digits may display rounded preview values.
          INT64 values are preserved exactly as decimal strings.
        </li>
        <li>
          <strong>Live Drive validation.</strong> The repository’s automated tests use mocks and
          synthetic files. A real Google account is required to verify the OAuth consent screen,
          Drive UI launch, resource-key access and browser CORS behaviour. See the setup guide.
        </li>
        <li>
          <strong>Safety caps.</strong> Large footers, row groups, preview pages and SQL results are
          bounded to protect the browser. The limits are documented in the diagnostics panel and
          source configuration.
        </li>
      </ul>

      <h2>Reporting a bug</h2>
      <p>
        Include the browser and version, the ParquetCat commit/version, the exact steps, the error
        text, and a synthetic fixture when possible. If the issue involves Google Drive, state
        whether the file was opened via Open with and whether a resource key was present, but do
        not share the token. Reports are handled on a best-effort basis without a service-level
        guarantee.
      </p>

      <h2>Security</h2>
      <p>
        See the <Link href="/security">Security page</Link> for the threat model, reporting
        channel, and limitations. No external audit or certification has been performed.
      </p>
    </LegalPage>
  )
}

export function LicensesPage() {
  const dependencies = [
    { name: 'React / React DOM', license: 'MIT', url: 'https://react.dev/' },
    { name: 'hyparquet', license: 'MIT', url: 'https://github.com/hyparam/hyparquet' },
    {
      name: 'hyparquet-compressors',
      license: 'MIT',
      url: 'https://github.com/hyparam/hyparquet-compressors',
    },
    {
      name: 'DuckDB-Wasm / DuckDB and signed Wasm extensions',
      license: 'MIT',
      url: 'https://github.com/duckdb/duckdb-wasm',
    },
    { name: 'sql.js / SQLite', license: 'MIT / Public Domain', url: 'https://sql.js.org/' },
    { name: 'hyparquet-writer', license: 'MIT', url: 'https://github.com/hyparam/hyparquet-writer' },
    { name: 'fflate', license: 'MIT', url: 'https://github.com/101arrowz/fflate' },
    { name: 'Apache Arrow JS', license: 'Apache-2.0', url: 'https://arrow.apache.org/' },
    {
      name: 'TanStack Table / Virtual',
      license: 'MIT',
      url: 'https://tanstack.com/table',
    },
    { name: 'Vite (build tool)', license: 'MIT', url: 'https://vite.dev/' },
    {
      name: 'Hysnappy / fzstd and transitive codecs',
      license: 'MIT / BSD-style',
      url: 'https://github.com/hyparam/hyparquet-compressors',
    },
  ]
  return (
    <LegalPage
      eyebrow="Open source"
      title="Licences"
      summary="ParquetCat is open-source software. It exists because of the libraries below and the people who maintain them."
    >
      <h2>ParquetCat</h2>
      <p>
        Copyright © 2026 {config.companyName}. Licensed under the GNU Affero General Public License,
        version 3 (AGPL-3.0). The complete licence is in the repository’s <code>LICENSE</code> file.
        Source code is available at{' '}
        <a href={config.repositoryUrl} target="_blank" rel="noopener noreferrer">
          {config.repositoryUrl}
        </a>
        .
      </p>

      <h2>Runtime and direct dependencies</h2>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Component</th>
              <th scope="col">Licence</th>
              <th scope="col">Project</th>
            </tr>
          </thead>
          <tbody>
            {dependencies.map(dependency => (
              <tr key={dependency.name}>
                <td>{dependency.name}</td>
                <td>{dependency.license}</td>
                <td>
                  <a href={dependency.url} target="_blank" rel="noopener noreferrer">
                    Link
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">
        Build-time and development dependencies are listed in <code>package-lock.json</code>. Their
        full licence texts are distributed with the packages in <code>node_modules</code>. See
        <code> THIRD_PARTY_NOTICES.md</code> in the repository for the generated notice inventory.
      </p>

      <h2>Google Identity Services</h2>
      <p>
        Google Identity Services is loaded from Google’s required origin and is subject to Google’s
        terms. It is not redistributed by ParquetCat. No Google scripts are loaded until you choose
        to connect Drive.
      </p>

      <h2>Hosting and analytics services</h2>
      <p>
        The hosted deployment uses Cloudflare Workers Static Assets, Cloudflare Zaraz and Google
        Analytics 4 subject to Cloudflare’s and Google’s respective terms. These services are not
        redistributed by ParquetCat, and analytics is enabled only after visitor consent.
      </p>

      <h2>Trademarks</h2>
      <p>
        Apache, Apache Parquet, Google Drive and DuckDB are trademarks of their respective owners.
        ParquetCat is not affiliated with or endorsed by Google, the Apache Software Foundation or
        the DuckDB Foundation.
      </p>
    </LegalPage>
  )
}

export function SecurityPage() {
  return (
    <LegalPage
      eyebrow="Security"
      title="Security model"
      summary="ParquetCat treats opened files, SQL input and launch parameters as untrusted. This page summarises the controls and the residual risks."
    >
      <h2>Principles</h2>
      <ul>
        <li>No application backend, no server-side dataset processing.</li>
        <li>OAuth access tokens live in memory only and are never logged or persisted.</li>
        <li>
          Google Drive integration is read-only and requests <code>drive.file</code> (access to files
          opened with ParquetCat) and <code>drive.install</code> (adds ParquetCat to Drive’s Open
          with menu).
        </li>
        <li>
          Dataset bytes are processed directly by the browser; none are sent to the app host.
          Parquet and CSV/TSV/JSON/NDJSON previews use byte ranges; Excel/SQLite/DuckDB Drive files
          and SQL snapshots are downloaded in full only after explicit consent under a size cap.
        </li>
        <li>
          No advertising or third-party analytics scripts are loaded by the app itself.
          Consent-gated page analytics is processed at Cloudflare’s edge by Cloudflare Zaraz and
          Google Analytics, with URL query parameters removed.
        </li>
      </ul>

      <h2>Controls</h2>
      <ul>
        <li>
          Strict Content Security Policy with self-hosted dependencies, WebAssembly permission
          limited to the app origin, Google Identity Services explicitly allowlisted, and no
          third-party CDN.
        </li>
        <li>
          Strict parsing of the Drive <code>state</code> parameter: length caps, allowed actions,
          validated file IDs and resource keys, and no echo of raw state.
        </li>
        <li>
          Range responses require HTTP 206 for partial reads; unexpected whole-file 200 responses
          are rejected. Byte lengths and readable Content-Range values are validated.
        </li>
        <li>
          Bounded LRU memory, request concurrency, retries with jitter, timeouts and cancellation.
        </li>
        <li>
          Parquet footer size, schema, row group and decompression safety caps; worker isolation for
          parsing; SQL results bounded and read-only.
        </li>
        <li>
          Streaming Drive previews enforce chunk, byte and row budgets; full snapshots are refused
          above configured caps. CSV, TSV, JSON, NDJSON, Excel and DuckDB files are parsed by
          DuckDB-Wasm from same-origin signed extensions with auto-install and HTTP filesystem
          disabled. DuckDB database files are attached <code>READ_ONLY</code>.
        </li>
        <li>
          SQLite databases run in a dedicated Web Worker via sql.js with <code>PRAGMA query_only</code>{' '}
          enabled; SQL is restricted to read-only statements and one statement at a time.
        </li>
        <li>Cell contents are rendered as text, never as HTML.</li>
        <li>
          Analytics is loaded only after consent through Cloudflare Zaraz Consent Management;
          Drive file IDs, resource keys, file names, SQL, results and OAuth tokens are never sent
          to Google Analytics.
        </li>
      </ul>

      <h2>Residual risks and limitations</h2>
      <ul>
        <li>
          Browser CORS may hide <code>Content-Range</code> on Drive media responses. ParquetCat
          then validates status and exact body length but cannot verify the header. This is
          documented in the diagnostics and does not silently accept full responses.
        </li>
        <li>
          Malicious Parquet, CSV, JSON, Excel, SQLite and DuckDB files remain an attack surface in
          hyparquet, DuckDB-Wasm, sql.js and fflate and their bundled codecs. ParquetCat applies
          budgets, caps and read-only controls but cannot prove the absence of all parser bugs.
        </li>
        <li>
          Excel, SQLite and DuckDB Drive files and SQL snapshots are downloaded in full after
          consent, so their entire contents and the resulting engine structures are processed in
          this tab’s memory. Streaming previews retain only fetched ranges, up to configured row
          and byte budgets. The configured caps limit exposure to browser memory pressure.
        </li>
        <li>
          An XSS vulnerability in this application or a dependency could expose in-memory tokens or
          data. The CSP and dependency pinning reduce but do not eliminate this risk.
        </li>
        <li>
          The hosting provider processes ordinary connection metadata. Self-hosters are responsible
          for their own logs and policies.
        </li>
        <li>
          Google Identity Services is third-party code loaded from Google’s origin. Google’s own
          security and privacy terms apply.
        </li>
        <li>
          No independent security audit or certification has been completed. Do not treat this page
          as one.
        </li>
      </ul>

      <h2>Reporting a vulnerability</h2>
      <p>
        Use GitHub Security Advisories in the{' '}
        <a href={config.repositoryUrl} target="_blank" rel="noopener noreferrer">
          project repository
        </a>
        . Do not open a public issue for a vulnerability, include access tokens, or attach real
        datasets. Provide a minimal reproduction with synthetic data. We will acknowledge reports on
        a best-effort basis and coordinate disclosure.
      </p>
    </LegalPage>
  )
}

export function NotFoundPage() {
  return (
    <LegalPage
      eyebrow="404"
      title="That page does not exist"
      summary="The link may be outdated. Your data was not sent anywhere."
    >
      <div className="state-actions">
        <Link href="/" className="button button-primary">
          Open a local file
        </Link>
        <Link href="/support" className="button button-secondary">
          Support
        </Link>
      </div>
    </LegalPage>
  )
}
