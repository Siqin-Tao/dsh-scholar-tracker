import type { ScholarApplication } from './application.js'
import { SCHOLAR_ROUTE } from './types.js'

const JSON_LIMIT = 128 * 1024
const PDF_LIMIT = 25 * 1024 * 1024
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json;charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
})

function allowedOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (!origin) return true
  if (origin === new URL(request.url).origin || origin === 'dsh-app://app') return true
  try {
    const parsed = new URL(origin)
    return ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname) && ['http:', 'https:'].includes(parsed.protocol)
  } catch { return false }
}

export class ScholarWebBackend {
  constructor(private readonly application: ScholarApplication) {}

  private trusted(request: Request): boolean {
    return request.headers.get('x-dsh-email-scholar') === '1' && allowedOrigin(request) && request.headers.get('sec-fetch-site') !== 'cross-site'
  }

  /**
   * Streaming PDF upload. The bytes travel only from the browser to this local
   * DSH Host route; parsing and storage stay on this machine and the file is
   * never forwarded to Supabase or any other service.
   */
  async upload(request: Request): Promise<Response> {
    try {
      if (request.method !== 'POST') return json(405, { ok: false, error: { message: 'Method not allowed' } })
      if (!this.trusted(request)) return json(403, { ok: false, error: { message: 'Request origin or Scholar request marker is not allowed' } })
      const paperId = String(request.headers.get('x-dsh-scholar-paper') ?? '').trim()
      if (!/^[A-Za-z0-9-]{6,80}$/.test(paperId)) return json(400, { ok: false, error: { message: '缺少有效的论文 ID' } })
      let filename = ''
      try { filename = decodeURIComponent(String(request.headers.get('x-dsh-scholar-filename') ?? 'pdf')) } catch { filename = 'uploaded.pdf' }
      if (!/\.pdf$/i.test(filename) && request.headers.get('content-type') !== 'application/pdf') {
        return json(415, { ok: false, error: { message: '只接受 .pdf 文件' } })
      }
      if (Number(request.headers.get('content-length')) > PDF_LIMIT) return json(413, { ok: false, error: { message: 'PDF 超过 25 MiB 上限' } })
      if (!request.body) return json(400, { ok: false, error: { message: '请求没有文件内容' } })
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(180_000)])
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const chunk of request.body as any) {
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk)
        size += bytes.length
        if (size > PDF_LIMIT) return json(413, { ok: false, error: { message: 'PDF 超过 25 MiB 上限' } })
        chunks.push(bytes)
      }
      if (!size) return json(400, { ok: false, error: { message: 'PDF 文件为空' } })
      const value = await this.application.attachUploadedPdf(paperId, Buffer.concat(chunks), filename)
      return json(200, { ok: true, value })
    } catch (error) {
      return json(400, { ok: false, error: { message: (error instanceof Error ? error.message : String(error)).slice(0, 2000) } })
    }
  }

  async fetch(request: Request): Promise<Response> {
    try {
      if (!this.trusted(request)) {
        return json(403, { ok: false, error: { message: 'Request origin or Scholar request marker is not allowed' } })
      }
      const url = new URL(request.url)
      if (request.method === 'GET') {
        const number = (key: string): number | undefined => url.searchParams.has(key) ? Number(url.searchParams.get(key)) : undefined
        const value = await this.application.snapshot({
          search: url.searchParams.get('search') ?? undefined,
          favorite: url.searchParams.get('favorite') === '1' || undefined,
          unread: url.searchParams.get('unread') === '1' || undefined,
          status: url.searchParams.get('status') ?? undefined,
          sort: url.searchParams.get('sort') === 'author' ? 'author' : undefined,
          eligibleOnly: url.searchParams.has('eligibleOnly') ? url.searchParams.get('eligibleOnly') !== '0' : undefined,
          limit: number('limit'), offset: number('offset'),
        })
        return json(200, { ok: true, value })
      }
      if (request.method !== 'POST') return json(405, { ok: false, error: { message: 'Method not allowed' } })
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') ?? '')) return json(415, { ok: false, error: { message: 'JSON body required' } })
      if (Number(request.headers.get('content-length')) > JSON_LIMIT) return json(413, { ok: false, error: { message: 'Request too large' } })
      const bodyText = await request.text()
      if (bodyText.length > JSON_LIMIT) return json(413, { ok: false, error: { message: 'Request too large' } })
      let body: unknown
      try { body = JSON.parse(bodyText) } catch { return json(400, { ok: false, error: { message: 'Invalid JSON body' } }) }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { ok: false, error: { message: 'An action object is required' } })
      return json(200, { ok: true, value: await this.application.action(body as Record<string, unknown>) })
    } catch (error) {
      return json(400, { ok: false, error: { message: (error instanceof Error ? error.message : String(error)).slice(0, 1000) } })
    }
  }
}

export function installScholarWeb(ctx: any, application: ScholarApplication): void {
  const backend = new ScholarWebBackend(application)
  ctx.inject?.(['connection'], (host: any) => {
    host.connection?.fetch?.register?.({
      path: SCHOLAR_ROUTE, methods: ['GET', 'POST'], requestBody: 'buffered',
      fetch: (request: Request) => backend.fetch(request),
    })
    host.connection?.fetch?.register?.({
      path: SCHOLAR_ROUTE + '/upload', methods: ['POST'], requestBody: 'streaming',
      fetch: (request: Request) => backend.upload(request),
    })
  })
}
