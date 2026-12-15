import { readFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

const FIXTURE = new URL('../fixtures/sample.parquet', import.meta.url).pathname
const DRIVE_FILE_ID = '1E2ETestFileId_0123456789abc'
const DRIVE_FILE_ID_B = '1E2ETestFileId_SecondFile_987'
const TOKEN = 'e2e-access-token-0123456789'

async function openLocalFile(page: Page): Promise<void> {
  await page.goto('/')
  await page.locator('#file-input').setInputFiles(FIXTURE)
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible({ timeout: 30_000 })
}

test.describe('local viewer', () => {
  test('opens metadata, previews, schema and diagnostics without network requests', async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await openLocalFile(page)
    await expect(page.getByText('12,000', { exact: true }).first()).toBeVisible()
    await expect(page.getByText('sample.parquet').first()).toBeVisible()
    await expect(page.getByText('ZSTD').first()).toBeVisible()

    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('18446744073709551615').first()).toBeVisible()
    await expect(page.getByText('9007199254740993').first()).toBeVisible()
    await expect(page.locator('.null-value').first()).toBeVisible()

    await page.getByRole('tab', { name: 'Schema' }).click()
    const schemaTree = page.locator('.schema-tree')
    await expect(schemaTree.getByText('TIMESTAMP(MICROS, local)').first()).toBeVisible()
    const created = schemaTree
      .locator('details.schema-node')
      .filter({ has: page.getByText('created_at', { exact: true }) })
      .first()
    await created.locator('summary').click()
    await expect(created.locator('dt', { hasText: 'Min' })).toBeVisible()

    await page.getByRole('tab', { name: 'Diagnostics' }).click()
    await expect(page.getByText('Range HTTP requests')).toBeVisible()
    await expect(page.getByText(/This is a local file\./)).toBeVisible()
    expect(errors).toEqual([])
  })

  test('rejects malformed files with a controlled error', async ({ page }) => {
    await page.goto('/')
    await page.locator('#file-input').setInputFiles(new URL('../fixtures/bad-magic.parquet', import.meta.url).pathname)
    await expect(page.getByRole('heading', { name: /could not be opened/i })).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.getByText(/valid Parquet file/i)).toBeVisible()
  })

  test('runs bounded SQL, exports results and cancels a long query', async ({ page }) => {
    const externalRequests: string[] = []
    page.on('request', request => {
      if (request.url().startsWith('https://example.com')) externalRequests.push(request.url())
    })
    await openLocalFile(page)
    await page.getByRole('tab', { name: 'SQL' }).click()
    await page.getByRole('button', { name: /Load local file for SQL/i }).click()
    await expect(page.locator('#sql-editor')).toBeVisible({ timeout: 60_000 })

    await page.locator('#sql-editor').fill(
      'SELECT category, COUNT(*) AS total, SUM(id_big) AS sum_ids FROM dataset GROUP BY category ORDER BY total DESC;',
    )
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-status')).toContainText('4 rows', { timeout: 20_000 })
    await expect(page.locator('.query-result')).toContainText('alpha')
    await expect(page.locator('.query-result')).toContainText('9007199272737988')

    const downloadPromise = page.waitForEvent('download')
    await page.locator('.query-result').getByRole('button', { name: /^CSV$/ }).click()
    const download = await downloadPromise
    const path = await download.path()
    expect(path).not.toBeNull()
    const csv = await readFile(path!, 'utf8')
    expect(csv).toContain('category,total,sum_ids')
    expect(csv).toContain('alpha,3000,17994000')

    await page.locator('#sql-editor').fill('SELECT COUNT(*) FROM range(100000000000) t(i);')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.getByRole('button', { name: /^Cancel$/ })).toBeVisible({ timeout: 5_000 })
    await page.getByRole('button', { name: /^Cancel$/ }).click()
    await expect(page.locator('.query-status')).toContainText('Query cancelled', {
      timeout: 20_000,
    })

    await page.locator('#sql-editor').fill(
      'SELECT id_big, created_at, active, tags, address, price, SUM(id_big) OVER () AS sum_ids FROM dataset WHERE id = 1;',
    )
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-status')).toContainText('1 row', { timeout: 20_000 })
    const typedResult = page.locator('.query-result')
    await expect(typedResult).toContainText('2024-01-01T00:00:01.000003')
    await expect(typedResult).toContainText('[ "tag-1", "tag-1" ]')
    await expect(typedResult).toContainText('1.23450000')
    await expect(typedResult).toContainText('false')

    await page.locator('#sql-editor').fill(
      "SELECT * FROM read_csv_auto('https://example.com/private.csv');",
    )
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-status .inline-error')).toBeVisible({ timeout: 20_000 })
    expect(externalRequests).toEqual([])
  })

  test('passes automated WCAG A/AA checks on key views', async ({ page }) => {
    await page.goto('/')
    const scan = async (label: string) => {
      const result = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      expect(result.violations, label).toEqual([])
    }
    await scan('home')
    await page.locator('#file-input').setInputFiles(FIXTURE)
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible({ timeout: 30_000 })
    await scan('overview')
    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    await scan('data')
    await page.getByRole('button', { name: /Switch to dark theme/ }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await page.waitForTimeout(250)
    await scan('data-dark')
  })

  test('mobile layout avoids page overflow and keeps core navigation usable', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/')
    await page.locator('#file-input').setInputFiles(FIXTURE)
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible({ timeout: 30_000 })
    const overviewWidth = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }))
    expect(overviewWidth.scroll).toBeLessThanOrEqual(overviewWidth.viewport + 1)
    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    const dataWidth = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      viewport: window.innerWidth,
    }))
    expect(dataWidth.scroll).toBeLessThanOrEqual(dataWidth.viewport + 1)
  })

  test('keeps theme preference and supports keyboard tab navigation', async ({ page }) => {
    await openLocalFile(page)
    const initialTheme = await page.evaluate(() => document.documentElement.dataset.theme)
    await page.getByRole('button', { name: /Switch to (dark|light) theme/ }).click()
    const nextTheme = await page.evaluate(() => document.documentElement.dataset.theme)
    expect(nextTheme).not.toBe(initialTheme)
    expect(await page.evaluate(() => localStorage.getItem('parquetcat.theme'))).toBe(nextTheme)

    await page.getByRole('tab', { name: 'Overview' }).focus()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('tab', { name: 'Data' })).toHaveAttribute('aria-selected', 'true')
  })
})

test.describe('Google Drive integration (mocked API)', () => {
  let mediaRequests: Array<{ range: string | undefined; authorization: string | undefined; resourceKey: string | undefined; url: string }>
  let metadataRequests: string[]
  let mediaMode: 'ok' | 'unauthorized' = 'ok'
  let accessToken = TOKEN

  test.beforeEach(async ({ page }) => {
    mediaRequests = []
    metadataRequests = []
    mediaMode = 'ok'
    accessToken = TOKEN
    const fixture = await readFile(FIXTURE)
    const origin = 'http://127.0.0.1:4173'
    await page.addInitScript(
      ({ firstToken }) => {
        let calls = 0
        ;(window as unknown as { google: unknown }).google = {
          accounts: {
            oauth2: {
              initTokenClient: (config: {
                callback: (response: Record<string, unknown>) => void
              }) => ({
                requestAccessToken: () => {
                  calls += 1
                  config.callback({
                    access_token: calls === 1 ? firstToken : `${firstToken}-renewed`,
                    expires_in: 3600,
                    scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.install',
                  })
                },
              }),
              hasGrantedAllScopes: () => true,
              revoke: (_token: string, callback: (value: { successful: boolean }) => void) =>
                callback({ successful: true }),
            },
          },
        }
      },
      { firstToken: TOKEN },
    )

    await page.route('https://www.googleapis.com/**', async route => {
      const request = route.request()
      const url = new URL(request.url())
      const cors = {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'authorization,range,x-goog-drive-resource-keys',
        'Access-Control-Expose-Headers': 'Content-Range, ETag, Content-Length',
        Vary: 'Origin',
      }
      if (request.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: cors })
        return
      }
      if (url.searchParams.get('alt') === 'media') {
        const rangeHeader = request.headers()['range']
        const match = rangeHeader ? /^bytes=(\d+)-(\d+)$/.exec(rangeHeader) : null
        if (!match) {
          await route.fulfill({ status: 400, headers: cors, body: 'missing range' })
          return
        }
        const start = Number(match[1])
        const end = Math.min(Number(match[2]), fixture.length - 1)
        mediaRequests.push({
          range: rangeHeader,
          authorization: request.headers()['authorization'],
          resourceKey: request.headers()['x-goog-drive-resource-keys'],
          url: request.url(),
        })
        if (mediaMode === 'unauthorized') {
          await route.fulfill({
            status: 401,
            headers: { ...cors, 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: { message: 'expired' } }),
          })
          return
        }
        await route.fulfill({
          status: 206,
          headers: {
            ...cors,
            'Content-Type': 'application/vnd.apache.parquet',
            'Content-Range': `bytes ${start}-${end}/${fixture.length}`,
            'Content-Length': String(end - start + 1),
            ETag: '"e2e-v1"',
          },
          body: fixture.subarray(start, end + 1),
        })
        return
      }
      metadataRequests.push(request.url())
      expect(request.headers()['authorization']).toBe(`Bearer ${accessToken}`)
      const requestedId = url.pathname.split('/').pop() ?? DRIVE_FILE_ID
      await route.fulfill({
        status: 200,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: requestedId,
          name: 'drive-sample.parquet',
          mimeType: 'application/octet-stream',
          size: String(fixture.length),
          version: '1',
          md5Checksum: '0'.repeat(32),
          modifiedTime: '2026-12-01T00:00:00.000Z',
          trashed: false,
          capabilities: { canDownload: true },
        }),
      })
    })
  })

  async function openDriveFile(page: Page): Promise<void> {
    const state = encodeURIComponent(
      JSON.stringify({
        ids: [DRIVE_FILE_ID],
        action: 'open',
        userId: 'e2e-user',
        resourceKeys: { [DRIVE_FILE_ID]: 'resource_key_e2e' },
      }),
    )
    await page.goto(`/open?state=${state}`)
    await page.getByRole('button', { name: 'Connect Google Drive' }).click()
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible({ timeout: 45_000 })
  }

  test('opens a range-backed Drive file with scoped headers and no token persistence', async ({
    page,
  }) => {
    await openDriveFile(page)
    await expect(page.getByText('drive-sample.parquet').first()).toBeVisible()
    expect(metadataRequests.length).toBeGreaterThan(0)
    expect(mediaRequests.length).toBeGreaterThan(0)
    for (const request of mediaRequests) {
      expect(request.authorization).toBe(`Bearer ${TOKEN}`)
      expect(request.resourceKey).toBe(`${DRIVE_FILE_ID}/resource_key_e2e`)
      expect(request.url).not.toContain(TOKEN)
    }
    expect(metadataRequests.every(url => !url.includes(TOKEN))).toBe(true)

    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('18446744073709551615').first()).toBeVisible()

    const storage = await page.evaluate(() => ({
      local: { ...localStorage },
      session: { ...sessionStorage },
      cookies: document.cookie,
    }))
    expect(JSON.stringify(storage)).not.toContain(TOKEN)

    await page.getByRole('tab', { name: 'Diagnostics' }).click()
    await expect(page.getByText('Range HTTP requests')).toBeVisible()
    const rangeCount = await page.locator('.metrics-grid .metric-value').first().innerText()
    expect(Number(rangeCount)).toBeGreaterThan(0)
  })

  test('handles multiple Drive file IDs with separate sessions', async ({ page }) => {
    const state = encodeURIComponent(
      JSON.stringify({ ids: [DRIVE_FILE_ID, DRIVE_FILE_ID_B], action: 'open', userId: 'e2e-user' }),
    )
    await page.goto(`/open?state=${state}`)
    await page.getByRole('button', { name: 'Connect Google Drive' }).click()
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible({ timeout: 45_000 })
    await expect(page.locator('.drive-file-tab')).toHaveCount(2)
    await page.locator('.drive-file-tab').nth(1).click()
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible({ timeout: 45_000 })
    expect(metadataRequests.some(url => url.includes(DRIVE_FILE_ID_B))).toBe(true)
    expect(mediaRequests.some(request => request.url.includes(DRIVE_FILE_ID_B))).toBe(true)
  })

  test('requires explicit consent for a Drive SQL snapshot, then queries it', async ({ page }) => {
    await openDriveFile(page)
    await page.getByRole('tab', { name: 'SQL' }).click()
    await expect(page.getByText('Explicit full download for SQL')).toBeVisible()
    await expect(page.getByText(/not a range-query preview/i)).toBeVisible()
    await page.getByRole('button', { name: 'Load snapshot for SQL' }).click()
    await page.getByRole('button', { name: 'Yes, load snapshot' }).click()
    await expect(page.locator('#sql-editor')).toBeVisible({ timeout: 60_000 })
    await page.locator('#sql-editor').fill('SELECT COUNT(*) AS total FROM dataset;')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-status')).toContainText('1 row', { timeout: 20_000 })
    await expect(page.locator('.query-result')).toContainText('12000')
    await page.getByRole('tab', { name: 'Diagnostics' }).click()
    await expect(page.getByText('SQL snapshot')).toBeVisible()
  })

  test('reauthorizes after a 401 without discarding the open file', async ({ page }) => {
    await openDriveFile(page)
    mediaMode = 'unauthorized'
    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.getByText(/authorization has expired/i)).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('Google Drive access expired')).toBeVisible()

    mediaMode = 'ok'
    accessToken = `${TOKEN}-renewed`
    await page.getByRole('button', { name: 'Reconnect Google Drive' }).click()
    await expect(page.getByText('Drive access renewed')).toBeVisible()
    await page.getByRole('button', { name: 'Try again' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    const last = mediaRequests.at(-1)
    expect(last?.authorization).toBe(`Bearer ${TOKEN}-renewed`)
  })

  test('renders a controlled error for malformed launch state', async ({ page }) => {
    await page.goto('/open?state=not-json')
    await expect(page.getByRole('heading', { name: /cannot be opened/i })).toBeVisible()
    await expect(page.getByText(/could not be read/i)).toBeVisible()
  })
})
