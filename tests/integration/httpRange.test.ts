import { describe, expect, it } from 'vitest'
import { HttpRangeFile } from '../../src/storage/http.js'
import type { HttpAttemptEvent } from '../../src/storage/types.js'
import {
  parseRangeHeader,
  sendFull,
  sendRange,
  startTestServer,
  type TestServer,
} from '../helpers/testServer.js'

const BODY = Uint8Array.from({ length: 100_000 }, (_, index) => (index * 7) % 251)

async function withServer(
  handler: Parameters<typeof startTestServer>[0],
  run: (server: TestServer) => Promise<void>,
): Promise<void> {
  const server = await startTestServer(handler)
  try {
    await run(server)
  } finally {
    await server.close()
  }
}

function file(
  server: TestServer,
  options: Partial<ConstructorParameters<typeof HttpRangeFile>[0]> = {},
): HttpRangeFile {
  return new HttpRangeFile({
    url: `${server.url}/file.parquet`,
    name: 'file.parquet',
    size: BODY.length,
    maxAttempts: 3,
    requestTimeoutMs: 2_000,
    retryBaseDelayMs: 1,
    retryMaxDelayMs: 2,
    random: () => 0,
    ...options,
  })
}

describe('HttpRangeFile', () => {
  it('reads an exact 206 byte range and validates Content-Range', async () => {
    const attempts: HttpAttemptEvent[] = []
    await withServer(
      (request, response) => {
        const range = parseRangeHeader(request.headers.range, BODY.length)
        if (!range) {
          response.writeHead(400).end()
          return
        }
        sendRange(response, BODY, range)
      },
      async server => {
        const remote = file(server, { telemetry: { onHttpAttempt: event => attempts.push(event) } })
        const bytes = await remote.read(100, 100)
        expect(Buffer.from(bytes)).toEqual(Buffer.from(BODY.subarray(100, 200)))
        expect(server.requests[0]?.headers.range).toBe('bytes=100-199')
        expect(attempts[0]).toMatchObject({
          status: 206,
          receivedBytes: 100,
          outcome: 'success',
          contentRangePresent: true,
          contentRangeValidated: true,
        })
      },
    )
  })

  it('accepts a 206 with exact bytes when Content-Range is hidden', async () => {
    const attempts: HttpAttemptEvent[] = []
    await withServer(
      (request, response) => {
        const range = parseRangeHeader(request.headers.range, BODY.length)!
        sendRange(response, BODY, range, { omitContentRange: true })
      },
      async server => {
        const remote = file(server, { telemetry: { onHttpAttempt: event => attempts.push(event) } })
        const bytes = await remote.read(1000, 50)
        expect(bytes.length).toBe(50)
        expect(attempts[0]?.contentRangePresent).toBe(false)
        expect(attempts[0]?.outcome).toBe('success')
      },
    )
  })

  it('rejects an unexpected HTTP 200 instead of accepting a full download', async () => {
    await withServer(
      (_request, response) => sendFull(response, BODY),
      async server => {
        const remote = file(server)
        await expect(remote.read(100, 100)).rejects.toMatchObject({
          code: 'unexpected-full-response',
        })
        expect(server.requests).toHaveLength(1)
      },
    )
  })

  it('accepts an explicitly allowed whole-file 200 only for a full request', async () => {
    await withServer(
      (_request, response) => sendFull(response, BODY),
      async server => {
        const remote = file(server, { allowFullFileResponse: true })
        await expect(remote.read(0, 100)).rejects.toMatchObject({
          code: 'unexpected-full-response',
        })
        const bytes = await remote.read(0, BODY.length)
        expect(bytes.length).toBe(BODY.length)
      },
    )
  })

  it('rejects an invalid Content-Range', async () => {
    await withServer(
      (request, response) => {
        const range = parseRangeHeader(request.headers.range, BODY.length)!
        sendRange(response, BODY, range, { contentRange: `bytes 0-99/${BODY.length}` })
      },
      async server => {
        await expect(file(server).read(100, 100)).rejects.toMatchObject({
          code: 'invalid-range-response',
        })
      },
    )
  })

  it('detects a changed total size', async () => {
    await withServer(
      (request, response) => {
        const range = parseRangeHeader(request.headers.range, BODY.length)!
        sendRange(response, BODY, range, {
          contentRange: `bytes ${range.start}-${range.end}/${BODY.length + 1}`,
        })
      },
      async server => {
        await expect(file(server).read(100, 100)).rejects.toMatchObject({
          code: 'file-changed',
        })
      },
    )
  })

  it('rejects a body shorter than requested', async () => {
    await withServer(
      (request, response) => {
        const range = parseRangeHeader(request.headers.range, BODY.length)!
        sendRange(response, BODY, range, { omitContentLength: true, truncateTo: 20 })
      },
      async server => {
        await expect(file(server, { maxAttempts: 1 }).read(100, 100)).rejects.toMatchObject({
          code: 'invalid-range-response',
        })
      },
    )
  })

  it('does not retry authentication failures', async () => {
    const attempts: HttpAttemptEvent[] = []
    await withServer(
      (_request, response) => response.writeHead(401).end(),
      async server => {
        const remote = file(server, { telemetry: { onHttpAttempt: event => attempts.push(event) } })
        await expect(remote.read(0, 10)).rejects.toMatchObject({ code: 'auth-required' })
        expect(server.requests).toHaveLength(1)
        expect(attempts[0]?.errorCode).toBe('auth-required')
      },
    )
  })

  it('handles 403 permission denial', async () => {
    await withServer(
      (_request, response) =>
        response
          .writeHead(403, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ error: { message: 'no', errors: [{ reason: 'forbidden' }] } })),
      async server => {
        await expect(file(server).read(0, 10)).rejects.toMatchObject({
          code: 'permission-denied',
        })
      },
    )
  })

  it('handles 404 and 416', async () => {
    await withServer(
      (request, response) => {
        response.writeHead(request.url?.includes('416') ? 416 : 404).end()
      },
      async server => {
        const missing = new HttpRangeFile({
          url: `${server.url}/404.parquet`,
          name: 'x',
          size: 100,
          maxAttempts: 1,
        })
        await expect(missing.read(0, 10)).rejects.toMatchObject({ code: 'not-found' })
        const invalid = new HttpRangeFile({
          url: `${server.url}/416.parquet`,
          name: 'x',
          size: 100,
          maxAttempts: 1,
        })
        await expect(invalid.read(0, 10)).rejects.toMatchObject({
          code: 'range-not-satisfiable',
        })
      },
    )
  })

  it('retries 429 with Retry-After and then succeeds', async () => {
    let count = 0
    await withServer(
      (request, response) => {
        count += 1
        if (count === 1) {
          response.writeHead(429, { 'Retry-After': '0' }).end()
          return
        }
        const range = parseRangeHeader(request.headers.range, BODY.length)!
        sendRange(response, BODY, range)
      },
      async server => {
        const remote = file(server)
        const bytes = await remote.read(10, 20)
        expect(bytes.length).toBe(20)
        expect(server.requests).toHaveLength(2)
      },
    )
  })

  it('retries transient server errors', async () => {
    let count = 0
    await withServer(
      (request, response) => {
        count += 1
        if (count === 1) {
          response.writeHead(503).end()
          return
        }
        const range = parseRangeHeader(request.headers.range, BODY.length)!
        sendRange(response, BODY, range)
      },
      async server => {
        const remote = file(server)
        const bytes = await remote.read(10, 20)
        expect(bytes.length).toBe(20)
        expect(server.requests).toHaveLength(2)
      },
    )
  })

  it('rejects a changed ETag between requests', async () => {
    let count = 0
    await withServer(
      (request, response) => {
        count += 1
        const range = parseRangeHeader(request.headers.range, BODY.length)!
        sendRange(response, BODY, range, {
          extraHeaders: { ETag: count === 1 ? '"first"' : '"second"' },
        })
      },
      async server => {
        const remote = file(server)
        await remote.read(0, 10)
        await expect(remote.read(10, 10)).rejects.toMatchObject({ code: 'file-changed' })
      },
    )
  })

  it('honours cancellation', async () => {
    await withServer(
      (_request, response) => {
        setTimeout(() => sendFull(response, BODY), 200)
      },
      async server => {
        const controller = new AbortController()
        const remote = file(server)
        const read = remote.read(0, 10, controller.signal)
        setTimeout(() => controller.abort(), 20)
        await expect(read).rejects.toMatchObject({ code: 'aborted' })
      },
    )
  })

  it('validates arguments and retries until exhausted', async () => {
    await withServer(
      (_request, response) => response.writeHead(500).end(),
      async server => {
        const remote = file(server, { maxAttempts: 2 })
        await expect(remote.read(0, 10)).rejects.toMatchObject({ code: 'server' })
        expect(server.requests).toHaveLength(2)
        await expect(remote.read(BODY.length, 1)).rejects.toMatchObject({
          code: 'invalid-argument',
        })
      },
    )
  })
})
