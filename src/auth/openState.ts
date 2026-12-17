import { config } from '../config.js'
import { isValidDriveId, isValidResourceKey } from '../storage/drive.js'

export interface DriveOpenState {
  ids: string[]
  action: 'open'
  userId: string | null
  resourceKeys: Record<string, string>
}

export type OpenStateErrorCode =
  | 'missing'
  | 'too-large'
  | 'invalid-json'
  | 'invalid-shape'
  | 'unsupported-action'
  | 'workspace-unsupported'
  | 'no-files'
  | 'too-many-files'
  | 'invalid-id'
  | 'invalid-resource-key'

export class OpenStateError extends Error {
  readonly code: OpenStateErrorCode

  constructor(code: OpenStateErrorCode, message: string) {
    super(message)
    this.name = 'OpenStateError'
    this.code = code
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Parse the untrusted URL-encoded `state` parameter delivered by Google Drive.
 * The function is deliberately strict and never echoes raw state into errors.
 */
export function parseDriveOpenState(search: string): DriveOpenState {
  const params = new URLSearchParams(search)
  const states = params.getAll('state')
  if (states.length === 0) {
    throw new OpenStateError(
      'missing',
      'This page must be opened from Google Drive, or you can open a local file instead.',
    )
  }
  if (states.length > 1) {
    throw new OpenStateError('invalid-shape', 'The Drive launch request contains multiple states.')
  }
  const raw = states[0] ?? ''
  if (raw.length === 0) {
    throw new OpenStateError('missing', 'The Google Drive launch request is missing its state.')
  }
  if (new TextEncoder().encode(raw).byteLength > config.limits.maxOpenStateBytes) {
    throw new OpenStateError('too-large', 'The Google Drive launch request is too large.')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new OpenStateError('invalid-json', 'The Google Drive launch request could not be read.')
  }
  if (!isPlainObject(parsed)) {
    throw new OpenStateError('invalid-shape', 'The Google Drive launch request has an invalid shape.')
  }

  if ('exportIds' in parsed) {
    throw new OpenStateError(
      'workspace-unsupported',
      'Google Workspace documents are not supported. ParquetCat opens Parquet, CSV, TSV, JSON, NDJSON, Excel .xlsx, SQLite and DuckDB files.',
    )
  }

  const action = parsed.action
  if (action !== 'open') {
    throw new OpenStateError(
      'unsupported-action',
      'This Google Drive action is not supported. Use Open with → ParquetCat on a supported file.',
    )
  }

  const idsValue = parsed.ids
  if (!Array.isArray(idsValue) || idsValue.length === 0) {
    throw new OpenStateError('no-files', 'Google Drive did not send a file to open.')
  }
  if (idsValue.length > config.limits.maxOpenStateIds) {
    throw new OpenStateError('too-many-files', 'Too many files were selected to open.')
  }
  const ids: string[] = []
  for (const id of idsValue) {
    if (typeof id !== 'string' || !isValidDriveId(id)) {
      throw new OpenStateError('invalid-id', 'The Google Drive launch request contains an invalid file ID.')
    }
    if (!ids.includes(id)) ids.push(id)
  }
  if (ids.length === 0) {
    throw new OpenStateError('no-files', 'Google Drive did not send a usable file to open.')
  }

  let userId: string | null = null
  if (parsed.userId !== undefined) {
    if (typeof parsed.userId !== 'string' || parsed.userId.length > 200 || /[\r\n]/.test(parsed.userId)) {
      throw new OpenStateError('invalid-shape', 'The Google Drive launch request has an invalid user ID.')
    }
    userId = parsed.userId
  }

  const resourceKeys: Record<string, string> = Object.create(null) as Record<string, string>
  if (parsed.resourceKeys !== undefined) {
    if (!isPlainObject(parsed.resourceKeys)) {
      throw new OpenStateError(
        'invalid-resource-key',
        'The Google Drive launch request has invalid resource keys.',
      )
    }
    for (const [fileId, value] of Object.entries(parsed.resourceKeys)) {
      if (!isValidDriveId(fileId) || typeof value !== 'string' || !isValidResourceKey(value)) {
        throw new OpenStateError(
          'invalid-resource-key',
          'The Google Drive launch request has invalid resource keys.',
        )
      }
      if (ids.includes(fileId)) resourceKeys[fileId] = value
    }
  }

  return { ids, action: 'open', userId, resourceKeys }
}
