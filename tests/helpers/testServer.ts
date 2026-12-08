import { once } from 'node:events'
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

export interface CapturedRequest {
  method: string
  url: string
  headers: IncomingMessage['headers']
}

export interface TestServer {
  url: string
  requests: CapturedRequest[]
  close: () => Promise<void>
}

export async function startTestServer(
  handler: (request: IncomingMessage, response: ServerResponse, index: number) => void,
): Promise<TestServer> {
  const requests: CapturedRequest[] = []
  const server: Server = createHttpServer((request, response) => {
    const index = requests.length
    requests.push({
      method: request.method ?? '',
      url: request.url ?? '',
      headers: request.headers,
    })
    handler(request, response, index)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Test server did not bind to a port.')
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: async () => {
      server.closeAllConnections()
      server.close()
      await once(server, 'close').catch(() => undefined)
    },
  }
}

export function parseRangeHeader(
  value: string | undefined,
  size: number,
): { start: number; end: number } | null {
  if (!value) return null
  const match = /^bytes=(\d+)-(\d+)$/.exec(value)
  if (!match) return null
  const start = Number(match[1])
  const end = Math.min(Number(match[2]), size - 1)
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
    return null
  }
  return { start, end }
}

export function sendRange(
  response: ServerResponse,
  body: Uint8Array,
  range: { start: number; end: number },
  options: {
    omitContentRange?: boolean
    contentRange?: string
    omitContentLength?: boolean
    extraHeaders?: Record<string, string>
    truncateTo?: number
  } = {},
): void {
  const chunk = body.subarray(range.start, range.end + 1)
  const output = options.truncateTo === undefined ? chunk : chunk.subarray(0, options.truncateTo)
  response.writeHead(206, {
    'Content-Type': 'application/vnd.apache.parquet',
    ...(options.omitContentRange
      ? {}
      : { 'Content-Range': options.contentRange ?? `bytes ${range.start}-${range.end}/${body.length}` }),
    ...(options.omitContentLength ? {} : { 'Content-Length': String(output.length) }),
    ...options.extraHeaders,
  })
  response.end(output)
}

export function sendFull(
  response: ServerResponse,
  body: Uint8Array,
  status = 200,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, {
    'Content-Type': 'application/vnd.apache.parquet',
    'Content-Length': String(body.length),
    ...headers,
  })
  response.end(body)
}
