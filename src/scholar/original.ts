import { compile } from 'html-to-text'

export interface ScholarOriginalWebSource {
  title: string
  url: string
  snippet: string
  publishedAt: string
  content: string
}

const textFromHtml = compile({
  wordwrap: false,
  limits: { maxInputLength: 350_000, maxDepth: 180, maxChildNodes: 150_000 },
})
const clean = (value: unknown, max: number): string => String(value ?? '')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
  .replace(/\s+/g, ' ').trim().slice(0, max)
const accessBlocked = (value: string): boolean =>
  /\bcaptcha\b|unusual traffic|recaptcha|verify you are human|人机验证|异常流量|登录后才能继续/i.test(value)

function safePublicUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096) return undefined
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return undefined
    url.hash = ''
    return url.href
  } catch { return undefined }
}

/**
 * Search public web sources through DSH, not a Scholar account or browser scraper.
 * Result snippets and fetched text are untrusted inputs for a text-only model.
 */
export async function searchOriginalWeb(ctx: any, rawTitle: string, signal?: AbortSignal): Promise<{
  sources: ScholarOriginalWebSource[]
  warnings: string[]
}> {
  const warnings: string[] = []
  let web: any
  try { web = ctx?.get?.('web') ?? ctx?.web } catch { web = undefined }
  if (typeof web?.search !== 'function') return { sources: [], warnings: ['DSH 网页检索服务当前不可用'] }
  const title = clean(rawTitle.replace(/\s*(?:…|\.\.\.)$/u, ''), 400)
  if (title.length < 8) return { sources: [], warnings: ['原文献标题过短，无法安全检索'] }
  let result: any
  try {
    result = await web.search({ query: '"' + title.replace(/[\r\n"]/g, ' ') + '"', maxResults: 5 }, signal)
  } catch (error) {
    return { sources: [], warnings: ['网页搜索未完成：' + clean(error instanceof Error ? error.message : String(error), 500)] }
  }
  const candidates = (Array.isArray(result?.sources) ? result.sources : []).map((source: any) => ({
    title: clean(source?.title ?? '', 700),
    url: safePublicUrl(source?.url),
    snippet: clean(source?.summary ?? source?.snippet ?? '', 1600),
    publishedAt: clean(source?.publishedAt ?? '', 80),
    content: '',
  })).filter((source: any) => source.url).slice(0, 5) as ScholarOriginalWebSource[]
  if (!candidates.length) warnings.push('这次网页搜索没有返回可用的公开来源')
  if (typeof web.fetch === 'function') {
    // Retrieve a bounded number of publisher/index pages directly. CAPTCHA,
    // login walls or blocked content are left alone, never bypassed.
    await Promise.all(candidates.slice(0, 3).map(async source => {
      try {
        const response = await web.fetch({ url: source.url }, signal)
        const body = response?.body
        const raw = clean(body?.content, 350_000)
        if (response?.statusCode < 200 || response?.statusCode >= 400) {
          warnings.push('来源无法读取（HTTP ' + response?.statusCode + '）：' + source.url)
          return
        }
        if (accessBlocked(raw) || accessBlocked(source.url)) {
          warnings.push('来源遇到验证码或登录限制，未绕过：' + source.url)
          return
        }
        source.content = body?.kind === 'html'
          ? clean(textFromHtml(raw), 20_000)
          : clean(raw, 20_000)
        if (accessBlocked(source.content)) source.content = ''
      } catch (error) {
        warnings.push('来源读取失败：' + clean(error instanceof Error ? error.message : String(error), 240))
      }
    }))
  }
  if (typeof result?.content === 'string' && result.content.trim() && candidates.length && !candidates.some(source => source.content)) {
    candidates[0].content = clean(result.content, 20_000)
  }
  return { sources: candidates, warnings }
}
