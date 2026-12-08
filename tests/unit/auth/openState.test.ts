import { describe, expect, it } from 'vitest'
import { parseDriveOpenState, OpenStateError } from '../../../src/auth/openState.js'

const ID_A = '1AbCdEfGhIjKlMnOpQrStUvWxYz'
const ID_B = '1AnotherFileId_1234567890'
const ID_C = '1ThirdFileId_1234567890'

function search(state: unknown): string {
  return `?state=${encodeURIComponent(JSON.stringify(state))}`
}

describe('parseDriveOpenState', () => {
  it('parses the official Drive state and resource keys', () => {
    const parsed = parseDriveOpenState(
      search({
        ids: [ID_A, ID_B],
        action: 'open',
        userId: 'user-123',
        resourceKeys: { [ID_A]: 'key_abc-123', [ID_C]: 'ignored_extra' },
      }),
    )
    expect(parsed.ids).toEqual([ID_A, ID_B])
    expect(parsed.action).toBe('open')
    expect(parsed.userId).toBe('user-123')
    expect(parsed.resourceKeys).toEqual({ [ID_A]: 'key_abc-123' })
  })

  it('deduplicates ids but keeps order', () => {
    const parsed = parseDriveOpenState(search({ ids: [ID_A, ID_A, ID_B], action: 'open' }))
    expect(parsed.ids).toEqual([ID_A, ID_B])
  })

  it('rejects missing, duplicated or oversized state without echoing it', () => {
    expect(() => parseDriveOpenState('')).toThrow(OpenStateError)
    expect(() => parseDriveOpenState('?state=&state=x')).toThrow(/multiple states/i)
    const huge = search({ ids: [ID_A], action: 'open', padding: 'x'.repeat(20_000) })
    try {
      parseDriveOpenState(huge)
      throw new Error('expected failure')
    } catch (error) {
      expect(error).toBeInstanceOf(OpenStateError)
      expect((error as Error).message).not.toContain('padding')
    }
  })

  it('rejects malformed JSON and shapes', () => {
    expect(() => parseDriveOpenState('?state=%7B')).toThrow(/could not be read/i)
    expect(() => parseDriveOpenState('?state=%5B%5D')).toThrow(/invalid shape/i)
    expect(() => parseDriveOpenState(search({ ids: 'not-an-array', action: 'open' }))).toThrow(
      /did not send a file/i,
    )
  })

  it('rejects unsupported actions and Workspace exports', () => {
    expect(() => parseDriveOpenState(search({ ids: [ID_A], action: 'create' }))).toThrow(
      /not supported/i,
    )
    expect(() =>
      parseDriveOpenState(search({ ids: [ID_A], action: 'open', exportIds: ['doc'] })),
    ).toThrow(/Workspace documents/i)
  })

  it('rejects empty, excessive and malformed file ids', () => {
    expect(() => parseDriveOpenState(search({ ids: [], action: 'open' }))).toThrow(
      /did not send a file/i,
    )
    expect(() =>
      parseDriveOpenState(
        search({ ids: Array.from({ length: 21 }, (_, index) => `${ID_A}${index}`), action: 'open' }),
      ),
    ).toThrow(/too many files/i)
    expect(() => parseDriveOpenState(search({ ids: ['bad/id'], action: 'open' }))).toThrow(
      /invalid file id/i,
    )
  })

  it('rejects invalid resource keys and userIds', () => {
    expect(() =>
      parseDriveOpenState(
        search({ ids: [ID_A], action: 'open', resourceKeys: { [ID_A]: 'bad,key' } }),
      ),
    ).toThrow(/invalid resource keys/i)
    expect(() =>
      parseDriveOpenState(
        search({ ids: [ID_A], action: 'open', resourceKeys: { 'bad/id': 'key' } }),
      ),
    ).toThrow(/invalid resource keys/i)
    expect(() =>
      parseDriveOpenState(search({ ids: [ID_A], action: 'open', userId: 'bad\nuser' })),
    ).toThrow(/invalid user ID/i)
  })
})
