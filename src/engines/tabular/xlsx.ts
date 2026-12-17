import { unzipSync } from 'fflate'
import { StorageError } from '../../storage/types.js'

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_match, decimal: string) =>
      String.fromCodePoint(Number.parseInt(decimal, 10)),
    )
}

/**
 * Read worksheet names from an .xlsx ZIP archive without trusting worksheet
 * contents. Only workbook.xml is decompressed into memory.
 */
export function readXlsxSheetNames(bytes: Uint8Array): string[] {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes, {
      filter: file => /(^|\/)workbook\.xml$/i.test(file.name),
    })
  } catch (error) {
    throw new StorageError(
      'invalid-range-response',
      `This file is not a readable .xlsx workbook: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  const key = Object.keys(files).find(name => /(^|\/)workbook\.xml$/i.test(name))
  if (!key) {
    throw new StorageError('unsupported', 'This .xlsx workbook does not contain a workbook.xml entry.')
  }
  const xml = new TextDecoder().decode(files[key])
  const names: string[] = []
  const sheetPattern = /<sheet\b[^>]*>/g
  let match: RegExpExecArray | null
  while ((match = sheetPattern.exec(xml))) {
    const tag = match[0]
    const nameMatch = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(tag)
    if (!nameMatch) continue
    const raw = nameMatch[1] ?? nameMatch[2] ?? ''
    const name = decodeXmlEntities(raw).trim()
    if (name && !names.includes(name)) names.push(name)
  }
  if (names.length === 0) {
    throw new StorageError('unsupported', 'No worksheets were found in this .xlsx workbook.')
  }
  return names
}
