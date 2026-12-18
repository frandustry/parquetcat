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

  test('keeps the column picker popover inside the viewport', async ({ page }) => {
    await openLocalFile(page)
    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    await page.locator('.column-picker summary').click()
    const popover = page.locator('.column-picker-popover')
    await expect(popover).toBeVisible()
    const box = await popover.boundingBox()
    const viewport = page.viewportSize()
    expect(box).not.toBeNull()
    expect(viewport).not.toBeNull()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width)
    await expect(popover.locator('.column-option-name').first()).toBeVisible()
    await expect(popover.getByRole('button', { name: 'Apply' })).toBeVisible()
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

test.describe('legal and support pages', () => {
  test('links resolve to the right pages and Support shows a mailto email', async ({ page }) => {
    await page.goto('/support')
    await expect(page.getByRole('heading', { name: 'Support and known limitations' })).toBeVisible()
    const email = page.locator('a[href^="mailto:"]').first()
    await expect(email).toBeVisible()
    await expect(email).toHaveAttribute('href', 'mailto:admin@frandustry.com')
    await expect(email).toHaveText('admin@frandustry.com')

    await page.getByRole('link', { name: 'Privacy', exact: true }).last().click()
    await expect(page).toHaveURL(/\/privacy$/)
    await expect(page.getByRole('heading', { name: 'Privacy Policy' })).toBeVisible()

    await page.getByRole('link', { name: 'Terms', exact: true }).click()
    await expect(page).toHaveURL(/\/terms$/)
    await expect(page.getByRole('heading', { name: 'Terms of Service' })).toBeVisible()

    await page.getByRole('link', { name: 'Support', exact: true }).click()
    await expect(page).toHaveURL(/\/support$/)
    await expect(page.getByRole('heading', { name: 'Support and known limitations' })).toBeVisible()
  })
})

test.describe('local tabular formats', () => {
  const fixture = (name: string) => new URL(`../fixtures/${name}`, import.meta.url).pathname

  async function openFixture(page: Page, name: string): Promise<void> {
    await page.goto('/')
    await page.locator('#file-input').setInputFiles(fixture(name))
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
      timeout: 45_000,
    })
  }

  test('opens CSV, previews data, runs SQL and exports CSV/JSON/Parquet', async ({ page }) => {
    await openFixture(page, 'sample.csv')
    await expect(page.locator('.viewer-file-title')).toContainText('sample.csv')
    await expect(page.locator('.file-facts')).toContainText('CSV')
    await expect(page.locator('.notice-warning')).toContainText(/inferred by DuckDB/i)

    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.data-grid-row').first()).toContainText('Alice')
    await expect(page.locator('.data-grid-header')).toContainText('score')

    await page.getByRole('tab', { name: 'Schema' }).click()
    const schemaPanel = page.locator('#panel-schema')
    await expect(schemaPanel).toContainText('score')
    await expect(schemaPanel).toContainText('DOUBLE')

    await page.getByRole('tab', { name: 'SQL' }).click()
    await expect(page.locator('#sql-editor')).toBeVisible({ timeout: 30_000 })
    await page.locator('#sql-editor').fill('SELECT name, score FROM dataset ORDER BY id;')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-status')).toContainText('4 rows', { timeout: 20_000 })
    await expect(page.locator('.query-result')).toContainText('Alice')

    const csvDownload = page.waitForEvent('download')
    await page.locator('.query-result').getByRole('button', { name: /^CSV$/ }).click()
    const csvPath = await (await csvDownload).path()
    const csv = await readFile(csvPath!, 'utf8')
    expect(csv).toContain('name,score')
    expect(csv).toContain('Alice,10.5')

    const jsonDownload = page.waitForEvent('download')
    await page.locator('.query-result').getByRole('button', { name: /^JSON$/ }).click()
    const jsonPath = await (await jsonDownload).path()
    const parsed = JSON.parse(await readFile(jsonPath!, 'utf8')) as Array<Record<string, unknown>>
    expect(parsed).toHaveLength(4)
    expect(parsed[0]?.name).toBe('Alice')

    const parquetDownload = page.waitForEvent('download')
    await page.locator('.query-result').getByRole('button', { name: /^Parquet$/ }).click()
    const parquetPath = await (await parquetDownload).path()
    const parquet = await readFile(parquetPath!)
    expect(parquet.subarray(0, 4).toString('ascii')).toBe('PAR1')
    expect(parquet.subarray(-4).toString('ascii')).toBe('PAR1')
  })

  test('opens TSV, JSON and NDJSON files', async ({ page }) => {
    for (const [name, expected, cell] of [
      ['sample.tsv', '3', 'Alice'],
      ['sample.json', '3', 'Alice'],
      ['sample.ndjson', '3', 'Bob'],
    ] as const) {
      await openFixture(page, name)
      await expect(page.locator('.viewer-file-title')).toContainText(name)
      await expect(page.locator('.file-facts')).toContainText('3')
      await page.getByRole('tab', { name: 'Data' }).click()
      await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
      await expect(page.locator('.data-grid-viewport')).toContainText(cell)
      await expect(page.locator('.data-grid-row')).toHaveCount(Number(expected))
    }
  })

  test('opens an Excel workbook and switches worksheets', async ({ page }) => {
    await openFixture(page, 'sample.xlsx')
    const picker = page.locator('.table-picker select')
    await expect(picker).toBeVisible()
    await expect(picker.locator('option')).toHaveCount(2)
    await expect(picker).toHaveValue('Orders')
    await expect(page.locator('.notice-warning')).toContainText(/worksheet/i)

    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.data-grid-viewport')).toContainText('Alice')

    await picker.selectOption('Summary & Totals')
    await expect(picker).toHaveValue('Summary & Totals')
    await expect(page.locator('.data-grid-row')).toHaveCount(1, { timeout: 30_000 })
    await expect(page.locator('.data-grid-viewport')).toContainText('alpha')
    await expect(page.locator('.data-grid-viewport')).toContainText('42')

    await page.getByRole('tab', { name: 'SQL' }).click()
    await page.locator('#sql-editor').fill('SELECT COUNT(*) AS n FROM dataset;')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-result')).toContainText('1', { timeout: 20_000 })
  })

  test('opens SQLite read-only, switches tables/views and exports results', async ({ page }) => {
    await openFixture(page, 'sample.sqlite')
    const picker = page.locator('.table-picker select')
    await expect(picker).toBeVisible()
    await expect(picker.locator('option')).toHaveCount(3)
    await expect(picker).toHaveValue('orders')
    await expect(page.locator('.notice-warning')).toContainText(/SQLite/i)

    await picker.selectOption('users')
    await expect(picker).toHaveValue('users')
    await expect(page.locator('.file-facts')).toContainText('3')

    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.data-grid-viewport')).toContainText('Alice')

    await page.getByRole('tab', { name: 'Schema' }).click()
    const schemaPanel = page.locator('#panel-schema')
    await expect(schemaPanel).toContainText('TEXT')
    await expect(schemaPanel).toContainText('REAL')

    await picker.selectOption('active_users')
    await expect(picker).toHaveValue('active_users')

    await page.getByRole('tab', { name: 'SQL' }).click()
    await expect(page.locator('#sql-editor')).toBeVisible({ timeout: 30_000 })
    await page.locator('#sql-editor').fill('SELECT name, score FROM dataset ORDER BY id;')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-status')).toContainText('2 rows', { timeout: 20_000 })
    await expect(page.locator('.query-result')).toContainText('Alice')
    await expect(page.locator('.query-result')).toContainText('Carol')

    const csvDownload = page.waitForEvent('download')
    await page.locator('.query-result').getByRole('button', { name: /^CSV$/ }).click()
    const csv = await readFile((await (await csvDownload).path())!, 'utf8')
    expect(csv).toContain('name,score')
    expect(csv).toContain('Alice,10.5')

    const parquetDownload = page.waitForEvent('download')
    await page.locator('.query-result').getByRole('button', { name: /^Parquet$/ }).click()
    const parquet = await readFile((await (await parquetDownload).path())!)
    expect(parquet.subarray(0, 4).toString('ascii')).toBe('PAR1')
    expect(parquet.length).toBeGreaterThan(100)

    await page.locator('#sql-editor').fill('PRAGMA table_info(dataset);')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-status')).toContainText('3 rows', { timeout: 20_000 })
    await expect(page.locator('.query-result')).toContainText('TEXT')

    await page.locator('#sql-editor').fill('DELETE FROM dataset;')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-status .inline-error')).toContainText(/read-only/i, {
      timeout: 20_000,
    })

    await page.locator('#sql-editor').fill('SELECT * FROM missing_table;')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-status .inline-error')).toContainText(/missing_table/i, {
      timeout: 20_000,
    })

    await page.locator('#sql-editor').fill(
      'WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM cnt WHERE x < 100000000) SELECT COUNT(*) FROM cnt;',
    )
    await page.getByRole('button', { name: /^Run$/ }).click()
    await page.getByRole('button', { name: /^Cancel$/ }).click()
    await expect(page.locator('.query-status')).toContainText('Query cancelled', {
      timeout: 20_000,
    })
    await page.locator('#sql-editor').fill('SELECT COUNT(*) AS n FROM dataset;')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-status')).toContainText('1 row', { timeout: 20_000 })
    await expect(page.locator('.query-result')).toContainText('2')
  })

  test('opens DuckDB databases read-only and switches tables/views', async ({ page }) => {
    await openFixture(page, 'sample.duckdb')
    const picker = page.locator('.table-picker select')
    await expect(picker).toBeVisible()
    await expect(picker.locator('option')).toHaveCount(3)
    await expect(page.locator('.notice-warning')).toContainText(/DuckDB/i)

    await picker.selectOption({ label: 'products' })
    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.data-grid-viewport')).toContainText('widget')

    await picker.selectOption({ label: 'cheap (view)' })
    await expect(page.locator('.data-grid-row')).toHaveCount(2, { timeout: 30_000 })
    await expect(page.locator('.data-grid-viewport')).toContainText('sprocket')
    await expect(page.locator('.data-grid-viewport')).not.toContainText('gadget')

    await page.getByRole('tab', { name: 'SQL' }).click()
    await page.locator('#sql-editor').fill('SELECT COUNT(*) AS n FROM dataset;')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-result')).toContainText('2', { timeout: 20_000 })
  })

  test('passes automated WCAG A/AA checks on tabular views', async ({ page }) => {
    await openFixture(page, 'sample.sqlite')
    const scan = async (label: string) => {
      const result = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .analyze()
      expect(result.violations, label).toEqual([])
    }
    await scan('sqlite-overview')
    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    await scan('sqlite-data')
    await page.getByRole('tab', { name: 'Schema' }).click()
    await scan('sqlite-schema')
    await page.getByRole('tab', { name: 'SQL' }).click()
    await scan('sqlite-sql')
    await page.getByRole('tab', { name: 'Diagnostics' }).click()
    await scan('sqlite-diagnostics')
  })
})

test.describe('tabular edge cases', () => {
  async function uploadBuffer(
    page: Page,
    name: string,
    mimeType: string,
    buffer: Buffer,
  ): Promise<void> {
    await page.goto('/')
    await page.locator('#file-input').setInputFiles({ name, mimeType, buffer })
  }

  async function expectOpenError(page: Page, pattern: RegExp): Promise<void> {
    await expect(page.getByRole('heading', { name: 'This file could not be opened' })).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.locator('.notice-error')).toContainText(pattern)
  }

  test('rejects empty files and invalid CSV/JSON with controlled errors', async ({ page }) => {
    await uploadBuffer(page, 'empty.csv', 'text/csv', Buffer.alloc(0))
    await expect(page.getByText('That file is empty.')).toBeVisible()

    await uploadBuffer(page, 'broken.json', 'application/json', Buffer.from('{"id":'))
    await expectOpenError(page, /JSON|syntax|parse|malformed/i)

    await uploadBuffer(
      page,
      'binary.csv',
      'text/csv',
      Buffer.from([0x69, 0x64, 0x00, 0x80, 0xff]),
    )
    await expectOpenError(page, /not valid UTF-8|convert it to UTF-8/i)

    await uploadBuffer(
      page,
      'utf16be.csv',
      'text/csv',
      Buffer.from([0xfe, 0xff, 0x00, 0x69, 0x00, 0x64]),
    )
    await expectOpenError(page, /UTF-16BE/i)

    await uploadBuffer(page, 'cp1252.csv', 'text/csv', Buffer.from([0x69, 0x64, 0x0a, 0x80, 0x0a]))
    await expectOpenError(page, /could not be decoded as UTF-8/i)
  })

  test('handles special characters and UTF-8 BOM CSV data', async ({ page }) => {
    const csv = [
      'id,text',
      '1,"hello, ""world""',
      'line2 — café 東京"',
      '2,"quote ""x"""',
      '',
    ].join('\n')
    await uploadBuffer(page, 'special.csv', 'text/csv', Buffer.from(csv, 'utf8'))
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
      timeout: 45_000,
    })
    await page.getByRole('tab', { name: 'SQL' }).click()
    await page.locator('#sql-editor').fill('SELECT text FROM dataset WHERE id = 1;')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-result')).toContainText('café 東京', { timeout: 20_000 })
    await expect(page.locator('.query-result')).toContainText('world')

    const bomCsv = '\uFEFFid,name\n1,BOM User\n'
    await uploadBuffer(page, 'bom.csv', 'text/csv', Buffer.from(bomCsv, 'utf8'))
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
      timeout: 45_000,
    })
    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-viewport')).toContainText('BOM User', { timeout: 30_000 })
  })

  test('decodes UTF-16LE and Latin-1 CSV files', async ({ page }) => {
    const utf16 = Buffer.from('\uFEFFid,name\n1,José\n', 'utf16le')
    await uploadBuffer(page, 'utf16le.csv', 'text/csv', utf16)
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
      timeout: 45_000,
    })
    await expect(page.locator('.notice-warning')).toContainText(/UTF-16LE/i)
    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-viewport')).toContainText('José', { timeout: 30_000 })

    const latin1 = Buffer.from('id,name\n1,André\n', 'latin1')
    await uploadBuffer(page, 'latin1.csv', 'text/csv', latin1)
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
      timeout: 45_000,
    })
    await expect(page.locator('.notice-warning')).toContainText(/Latin-1/i)
    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-viewport')).toContainText('André', { timeout: 30_000 })
  })

  test('handles JSON unicode/escaped content and a larger CSV file', async ({ page }) => {
    const json = JSON.stringify([
      { id: 1, text: 'café 東京 "quoted"\nnext line', tags: ['a', 'b'] },
      { id: 2, text: 'emoji 😺', tags: [] },
    ])
    await uploadBuffer(page, 'special.json', 'application/json', Buffer.from(json, 'utf8'))
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
      timeout: 45_000,
    })
    await page.getByRole('tab', { name: 'SQL' }).click()
    await page.locator('#sql-editor').fill('SELECT text FROM dataset WHERE id = 2;')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-result')).toContainText('emoji 😺', { timeout: 20_000 })

    const bomJson = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(json, 'utf8'),
    ])
    await uploadBuffer(page, 'bom.json', 'application/json', bomJson)
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
      timeout: 45_000,
    })
    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-viewport')).toContainText('emoji 😺', { timeout: 30_000 })

    const rows = ['id,name,value']
    for (let index = 0; index < 25_000; index += 1) {
      rows.push(`${index},user-${index},${index * 1.5}`)
    }
    await uploadBuffer(page, 'large.csv', 'text/csv', Buffer.from(rows.join('\n'), 'utf8'))
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
      timeout: 45_000,
    })
    await expect(page.locator('.file-facts')).toContainText('25,000')
    await page.getByRole('tab', { name: 'SQL' }).click()
    await page.locator('#sql-editor').fill('SELECT COUNT(*) AS total FROM dataset;')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-result')).toContainText('25000', { timeout: 20_000 })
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

test.describe('Google Drive streaming previews and snapshot consent (mocked API)', () => {
  async function setupDriveRoutes(
    page: Page,
    options: { fixture: Buffer; driveName: string; mimeType: string },
  ): Promise<{ mediaRequests: Array<{ range: string | undefined; authorization: string | undefined; resourceKey: string | undefined }>; metadataRequests: () => number }> {
    const origin = 'http://127.0.0.1:4173'
    const mediaRequests: Array<{ range: string | undefined; authorization: string | undefined; resourceKey: string | undefined }> = []
    let metadataRequests = 0
    await page.addInitScript(({ firstToken }) => {
      ;(window as unknown as { google: unknown }).google = {
        accounts: {
          oauth2: {
            initTokenClient: (config: {
              callback: (response: Record<string, unknown>) => void
            }) => ({
              requestAccessToken: () =>
                config.callback({
                  access_token: firstToken,
                  expires_in: 3600,
                  scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.install',
                }),
            }),
            hasGrantedAllScopes: () => true,
            revoke: (_token: string, callback: (value: { successful: boolean }) => void) =>
              callback({ successful: true }),
          },
        },
      }
    }, { firstToken: TOKEN })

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
        const end = Math.min(Number(match[2]), options.fixture.length - 1)
        mediaRequests.push({
          range: rangeHeader,
          authorization: request.headers()['authorization'],
          resourceKey: request.headers()['x-goog-drive-resource-keys'],
        })
        await route.fulfill({
          status: 206,
          headers: {
            ...cors,
            'Content-Type': options.mimeType,
            'Content-Range': `bytes ${start}-${end}/${options.fixture.length}`,
            'Content-Length': String(end - start + 1),
            ETag: `"e2e-${options.driveName}"`,
          },
          body: options.fixture.subarray(start, end + 1),
        })
        return
      }
      metadataRequests += 1
      expect(request.headers()['authorization']).toBe(`Bearer ${TOKEN}`)
      await route.fulfill({
        status: 200,
        headers: { ...cors, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: DRIVE_FILE_ID,
          name: options.driveName,
          mimeType: options.mimeType,
          size: String(options.fixture.length),
          version: '1',
          md5Checksum: '0'.repeat(32),
          modifiedTime: '2026-12-18T00:00:00.000Z',
          trashed: false,
          capabilities: { canDownload: true },
        }),
      })
    })
    return { mediaRequests, metadataRequests: () => metadataRequests }
  }

  async function gotoDriveOpen(page: Page, resourceKey: string): Promise<void> {
    const state = encodeURIComponent(
      JSON.stringify({
        ids: [DRIVE_FILE_ID],
        action: 'open',
        userId: 'e2e-user',
        resourceKeys: { [DRIVE_FILE_ID]: resourceKey },
      }),
    )
    await page.goto(`/open?state=${state}`)
    await page.getByRole('button', { name: 'Connect Google Drive' }).click()
  }

  async function verifyDriveStreamingPreview(
    page: Page,
    options: { fixtureName: string; driveName: string; mimeType: string; cell: string },
  ): Promise<void> {
    const fixture = await readFile(new URL(`../fixtures/${options.fixtureName}`, import.meta.url).pathname)
    const routes = await setupDriveRoutes(page, {
      fixture,
      driveName: options.driveName,
      mimeType: options.mimeType,
    })
    await gotoDriveOpen(page, 'resource_key_tabular')
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
      timeout: 45_000,
    })
    await expect(page.locator('.viewer-file-title')).toContainText(options.driveName)
    await expect(page.getByText(/sequential byte-range requests/i).first()).toBeVisible()
    expect(routes.metadataRequests()).toBeGreaterThan(0)
    expect(routes.mediaRequests.length).toBeGreaterThan(0)
    for (const request of routes.mediaRequests) {
      expect(request.authorization).toBe(`Bearer ${TOKEN}`)
      expect(request.resourceKey).toBe(`${DRIVE_FILE_ID}/resource_key_tabular`)
    }
    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.data-grid-viewport')).toContainText(options.cell)
    const storage = await page.evaluate(() => ({
      local: { ...localStorage },
      session: { ...sessionStorage },
      cookies: document.cookie,
    }))
    expect(JSON.stringify(storage)).not.toContain(TOKEN)
  }

  test('streams a Drive CSV preview without a full-download consent screen', async ({ page }) => {
    await verifyDriveStreamingPreview(page, {
      fixtureName: 'sample.csv',
      driveName: 'drive-sample.csv',
      mimeType: 'text/csv',
      cell: 'Alice',
    })
  })

  test('streams a Drive JSON preview without a full-download consent screen', async ({ page }) => {
    await verifyDriveStreamingPreview(page, {
      fixtureName: 'sample.json',
      driveName: 'drive-sample.json',
      mimeType: 'application/json',
      cell: 'Alice',
    })
  })

  test('loads more Drive CSV rows in range chunks, then loads a full SQL snapshot only on demand', async ({
    page,
  }) => {
    const rows = ['id,payload']
    for (let index = 0; index < 200; index += 1) {
      rows.push(`${index},${'x'.repeat(4800)}`)
    }
    const fixture = Buffer.from(rows.join('\n') + '\n', 'utf8')
    const routes = await setupDriveRoutes(page, {
      fixture,
      driveName: 'large-drive.csv',
      mimeType: 'text/csv',
    })
    await gotoDriveOpen(page, 'resource_key_large')
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
      timeout: 45_000,
    })
    expect(routes.mediaRequests.length).toBeGreaterThan(0)
    expect(routes.mediaRequests.length).toBeLessThan(5)
    const firstRange = /^bytes=(\d+)-(\d+)$/.exec(routes.mediaRequests[0]?.range ?? '')
    expect(firstRange).not.toBeNull()
    expect(Number(firstRange![2]) - Number(firstRange![1]) + 1).toBeLessThan(fixture.length)

    await page.getByRole('tab', { name: 'Data' }).click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.data-grid-viewport')).toContainText('0')
    const nextButton = page.getByRole('button', { name: 'Next', exact: true })
    await expect(nextButton).toBeEnabled()
    const requestsBeforeNext = routes.mediaRequests.length
    await nextButton.click()
    await expect(page.locator('.data-grid-row').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.data-grid-viewport')).toContainText('100')
    expect(routes.mediaRequests.length).toBeGreaterThan(requestsBeforeNext)
    await expect(nextButton).toBeDisabled()

    await page.getByRole('tab', { name: 'SQL' }).click()
    await expect(page.getByText('Explicit full download for SQL')).toBeVisible()
    await page.getByRole('button', { name: 'Load snapshot for SQL' }).click()
    await page.getByRole('button', { name: 'Yes, load snapshot' }).click()
    await expect(page.locator('#sql-editor')).toBeVisible({ timeout: 60_000 })
    await page.locator('#sql-editor').fill('SELECT COUNT(*) AS total FROM dataset;')
    await page.getByRole('button', { name: /^Run$/ }).click()
    await expect(page.locator('.query-result')).toContainText('200', { timeout: 20_000 })
  })

  test('requires explicit full-download consent before opening a Drive Excel workbook', async ({
    page,
  }) => {
    const fixture = await readFile(new URL('../fixtures/sample.xlsx', import.meta.url).pathname)
    const routes = await setupDriveRoutes(page, {
      fixture,
      driveName: 'drive-sample.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    })
    await gotoDriveOpen(page, 'resource_key_xlsx')
    await expect(
      page.getByRole('heading', { name: 'Download this Excel workbook file to open it' }),
    ).toBeVisible({ timeout: 30_000 })
    expect(routes.mediaRequests).toHaveLength(0)
    await page.getByRole('button', { name: 'Download and open in this tab' }).click()
    await expect(page.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible({
      timeout: 45_000,
    })
    expect(routes.mediaRequests.length).toBeGreaterThan(0)
    await expect(page.locator('.table-picker select option')).toHaveCount(2)
  })
})
