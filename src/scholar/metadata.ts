import { compile } from 'html-to-text'
import { DomUtils, parseDocument } from 'htmlparser2'
import { cleanScholarTitle, decodeScholarTarget, scholarDoi } from './clean.js'
import { normalizeDoi, normalizePaperTitle } from './types.js'
import type {
  ScholarMetadata, ScholarMetadataProvider, ScholarPaperCandidate, ScholarPublicationType, ScholarSource,
} from './types.js'

const asText = compile({ wordwrap: false, limits: { maxInputLength: 2_000_000, maxDepth: 200, maxChildNodes: 200_000 } })
const clean = (value: unknown): string | undefined => {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const text = asText(String(value)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  return text || undefined
}
const first = <T>(value: T[] | undefined): T | undefined => Array.isArray(value) ? value[0] : undefined
const object = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {}
const rowsOf = (root: any): Record<string, any>[] => {
  const doc = object(root)
  if (doc.message && !Array.isArray(doc.message)) {
    if (Array.isArray(doc.message.items)) return doc.message.items.map(object)
    if (doc.message.title || doc.message.DOI) return [object(doc.message)]
  }
  if (Array.isArray(doc.results)) return doc.results.map(object)
  if (Array.isArray(doc.data)) return doc.data.map(object)
  if (Array.isArray(doc.resultList?.result)) return doc.resultList.result.map(object)
  return []
}

interface CandidateRow extends Record<string, any> { provider: string; endpoint: string }
function titleOf(row: CandidateRow): string {
  const raw = row.provider === 'openalex' ? (row.title ?? row.display_name) : row.title
  return clean(raw) ?? ''
}
function doiOfRow(row: CandidateRow): string | undefined {
  return normalizeDoi(row.DOI ?? row.doi)
}

function choose(rows: CandidateRow[], title: string, doi?: string): CandidateRow {
  const wanted = normalizePaperTitle(cleanScholarTitle(title))
  const matchingDoi = doi ? rows.filter(row => doiOfRow(row) === doi) : []
  let pool = matchingDoi.length ? matchingDoi : rows.filter(row => normalizePaperTitle(titleOf(row)) === wanted)
  if (!pool.length && /(?:…|\.\.\.)\s*$/.test(title.trim())) {
    const stem = wanted.replace(/\s*(?:…|\.\.\.)$/, '')
    if (stem.length >= 20) {
      const prefixes = rows.filter(row => normalizePaperTitle(titleOf(row)).startsWith(stem))
      if (prefixes.length && new Set(prefixes.map(row => doiOfRow(row) ?? titleOf(row))).size === 1) pool = prefixes
    }
  }
  if (!pool.length) throw new Error('No candidate passed exact DOI/title verification')
  if (pool.length > 1) {
    const distinct = new Set(pool.map(row => doiOfRow(row) ?? titleOf(row)))
    if (distinct.size > 1) throw new Error('Multiple candidates passed title verification; refusing to guess')
  }
  return pool[0]
}

function dateParts(value: any): string | undefined {
  const parts = value?.['date-parts']?.[0]
  if (!Array.isArray(parts) || typeof parts[0] !== 'number') return undefined
  return [parts[0], ...parts.slice(1, 3).map((item: number) => String(item).padStart(2, '0'))].join('-')
}

function publicationTypeFromLabels(labels: string[]): ScholarPublicationType {
  const normalized = labels.map(value => value.toLocaleLowerCase())
  if (normalized.some(value => /review|meta[- ]?analysis/.test(value))) return 'review'
  if (normalized.some(value => /journal article|research|clinical trial|randomized controlled trial|preprint/.test(value))) return 'research'
  return 'unknown'
}
function publicationTypeFromOpenAlex(value: unknown): ScholarPublicationType {
  const type = String(value ?? '').toLocaleLowerCase()
  if (type === 'review') return 'review'
  if (['article', 'preprint', 'letter'].includes(type)) return 'research'
  return 'unknown'
}
function titleLooksLikeReview(title: string): boolean {
  return /\b(?:systematic\s+)?review\b|\bmeta[- ]?analysis\b|\boverview\b/i.test(title)
}
function datePrecision(value: string | undefined): number {
  return String(value ?? '').split('-').filter(Boolean).length
}
function mostPreciseDate(found: Array<{ provider: string; value: Partial<ScholarMetadata> }>, fallback?: string): string | undefined {
  const dates = found.map(row => row.value.publishedAt).filter((value): value is string => typeof value === 'string' && value.length > 0)
  if (!fallback) return dates.find(value => datePrecision(value) >= 2) ?? dates[0]
  // OpenAlex, Europe PMC and some publishers normalize a missing day to day 01.
  // Do not turn a month-only date into a false exact day in that case.
  if (datePrecision(fallback) >= 3 && !fallback.endsWith('-01')) return fallback
  const morePrecise = dates.find(value => datePrecision(value) >= 3 && !value.endsWith('-01'))
  return morePrecise ?? fallback
}
function abstractOfOpenAlex(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const words: Array<[number, string]> = []
  for (const [word, positions] of Object.entries(value)) {
    if (!Array.isArray(positions)) continue
    for (const position of positions) if (Number.isSafeInteger(position) && Number(position) >= 0 && Number(position) < 200_000) words.push([Number(position), word])
  }
  if (!words.length) return undefined
  words.sort((a, b) => a[0] - b[0])
  return clean(words.map(([, word]) => word).join(' '))
}

function authorsCrossref(row: CandidateRow): string[] {
  return (Array.isArray(row.author) ? row.author : []).map((author: any) =>
    clean(author.name ?? [author.given, author.family].filter(Boolean).join(' '))).filter(Boolean) as string[]
}
function mapCrossref(row: CandidateRow): Partial<ScholarMetadata> {
  const dates = [dateParts(row.published), dateParts(row['published-online']), dateParts(row['published-print']), dateParts(row.issued)]
    .filter((value): value is string => Boolean(value))
    .sort((left, right) => datePrecision(right) - datePrecision(left))
  return {
    title: titleOf(row), doi: doiOfRow(row), authors: authorsCrossref(row),
    journal: clean(first(row['container-title']) ?? first(row['short-container-title'])),
    publishedAt: dates[0],
    publicationType: /review/i.test(String(row.subtype ?? '')) ? 'review' : undefined,
    abstract: clean(row.abstract),
    url: clean(row.resource?.primary?.URL) ?? clean(row.URL),
  }
}
function mapOpenAlex(row: CandidateRow): Partial<ScholarMetadata> {
  const authorships = Array.isArray(row.authorships) ? row.authorships : []
  const authors = authorships.map((entry: any) => clean(entry.author?.display_name ?? entry.raw_author_name)).filter(Boolean) as string[]
  const correspondingAuthors = authorships.filter((entry: any) => entry?.is_corresponding === true)
    .map((entry: any) => clean(entry.author?.display_name ?? entry.raw_author_name)).filter(Boolean) as string[]
  return {
    title: titleOf(row), doi: doiOfRow(row), authors, correspondingAuthors,
    publicationType: publicationTypeFromOpenAlex(row.type),
    journal: clean(row.primary_location?.source?.display_name),
    publishedAt: clean(row.publication_date), abstract: abstractOfOpenAlex(row.abstract_inverted_index),
    url: clean(row.best_oa_location?.landing_page_url) ?? clean(row.primary_location?.landing_page_url) ?? clean(row.id),
  }
}
function mapEuropePmc(row: CandidateRow): Partial<ScholarMetadata> {
  const authors = (Array.isArray(row.authorList?.author) ? row.authorList.author : []).map((author: any) =>
    clean([author.firstName, author.lastName].filter(Boolean).join(' ') || author.fullName)).filter(Boolean) as string[]
  const pubTypes = row.pubTypeList?.pubType
  const labels = (Array.isArray(pubTypes) ? pubTypes : pubTypes ? [pubTypes] : []).map((item: unknown) => String(item))
  const pmcid = clean(row.pmcid ?? first(row.fullTextIdList?.fullTextId))
  return {
    title: titleOf(row), doi: doiOfRow(row), authors, correspondingAuthors: [],
    publicationType: publicationTypeFromLabels(labels),
    journal: clean(row.journalInfo?.journal?.title),
    publishedAt: clean(row.firstPublicationDate) ?? clean(row.electronicPublicationDate) ?? clean(row.pubYear),
    abstract: clean(row.abstractText),
    pmid: clean(row.pmid ?? row.id) ?? undefined,
    pmcid: pmcid && /^PMC\d+$/.test(pmcid) ? pmcid : undefined,
    url: clean(`https://europepmc.org/article/${encodeURIComponent(String(row.source))}/${encodeURIComponent(String(row.id))}`),
  }
}
function mapSemanticScholar(row: CandidateRow): Partial<ScholarMetadata> {
  const authors = (Array.isArray(row.authors) ? row.authors : []).map((author: any) => clean(author?.name)).filter(Boolean) as string[]
  const labels = (Array.isArray(row.publicationTypes) ? row.publicationTypes : []).map((item: unknown) => String(item))
  const external = object(row.externalIds)
  const doi = normalizeDoi(external.DOI) ?? normalizeDoi(row.externalIds?.DOI)
  const arxivId = clean(external.ArXiv) ?? undefined
  return {
    title: titleOf(row), doi, authors, correspondingAuthors: [],
    publicationType: publicationTypeFromLabels(labels),
    journal: clean(row.venue) ?? clean(row.journal?.name),
    publishedAt: clean(row.publicationDate) ?? clean(row.year),
    abstract: clean(row.abstract) ?? undefined,
    pmid: clean(external.PubMed) ?? undefined,
    pmcid: clean(external.PubMedCentral) ?? undefined,
    url: doi ? `https://doi.org/${doi}` : clean(row.url) ?? (arxivId ? `https://arxiv.org/abs/${arxivId}` : undefined),
  }
}

function elements(root: any, tag: string, output: any[] = []): any[] {
  const stack = [root]
  let visited = 0
  while (stack.length && visited++ < 50_000) {
    const node = stack.shift()
    if (!node || typeof node !== 'object') continue
    if (node.type === 'tag' && String(node.name).toLocaleLowerCase() === tag) output.push(node)
    if (Array.isArray(node.children)) stack.push(...node.children)
  }
  return output
}
function textNode(node: any): string { return clean(DomUtils.textContent(node)) ?? '' }
function childrenText(root: any, tag: string): string | undefined { return clean(first(elements(root, tag).map(textNode))) }
function childText(node: any, tag: string): string | undefined {
  return clean((node.children ?? []).filter((child: any) => child.type === 'tag' && String(child.name).toLocaleLowerCase() === tag).map(textNode).join(' '))
}

/* ------------------------------------------------------------------ */
/* Preprint routes: arXiv Atom, bioRxiv/medRxiv details, ChemRxiv API. */
/* ------------------------------------------------------------------ */

export function arxivIdOf(value: unknown): string | undefined {
  const text = String(value ?? '')
  const direct = /10\.48550\/arxiv\.(\d{4}\.\d{4,5}(?:v\d+)?)/i.exec(text)?.[1]
  if (direct) return direct.replace(/v\d+$/, '')
  const url = /arxiv\.org\/(?:abs|pdf)\/([a-z-]+(?:\.[A-Z]{2})?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?/i.exec(text)?.[1]
  return url ?? undefined
}

export function biorxivServerOf(value: unknown): 'biorxiv' | 'medrxiv' | undefined {
  const text = String(value ?? '').toLocaleLowerCase()
  if (/medrxiv\.org/.test(text)) return 'medrxiv'
  if (/biorxiv\.org/.test(text)) return 'biorxiv'
  if (/^10\.1101\//.test(text.replace(/^https?:\/\/doi\.org\//, ''))) return 'biorxiv'
  return undefined
}

function isChemRxiv(value: unknown): boolean {
  const text = String(value ?? '').toLocaleLowerCase()
  return /chemrxiv\.org/.test(text) || /10\.26434\/chemrxiv/.test(text)
}

function mapArxiv(entry: any, arxivId: string): Partial<ScholarMetadata> {
  const title = clean(childText(entry, 'title'))
  const abstract = clean(childText(entry, 'summary'))
  const published = clean(childText(entry, 'published'))
  const authors = elements(entry, 'author').map(node => clean(childText(node, 'name'))).filter(Boolean) as string[]
  if (!title || normalizePaperTitle(title) === '') throw new Error('arXiv returned an empty title')
  return {
    title, doi: `10.48550/arxiv.${arxivId}`, authors, correspondingAuthors: [],
    publicationType: 'research', journal: 'arXiv', publishedAt: published?.slice(0, 10),
    abstract, url: `https://arxiv.org/abs/${arxivId}`,
  }
}

function mapBiorxiv(row: any, server: 'biorxiv' | 'medrxiv'): Partial<ScholarMetadata> {
  const version = Number(row.version)
  const doi = normalizeDoi(row.doi)
  const authors = String(row.authors ?? '').split(/[;；]\s*/).map(name => clean(name)).filter(Boolean) as string[]
  return {
    title: clean(row.title), doi, authors, correspondingAuthors: clean(row.author_corresponding) ? [clean(row.author_corresponding)!] : [],
    publicationType: 'research', journal: server === 'medrxiv' ? 'medRxiv' : 'bioRxiv',
    publishedAt: clean(row.date)?.slice(0, 10), abstract: clean(row.abstract),
    url: doi ? `https://www.${server}.org/content/${doi}${Number.isSafeInteger(version) && version > 0 ? 'v' + version : ''}` : undefined,
  }
}

interface RequestOptions {
  xml?: boolean
  timeoutMs?: number
  retries?: number
  retryDelayMs?: number
}

function transient(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  if (/HTTP (?:408|425|429|5\d\d)\b/.test(message)) return true
  if (/timeout|timed out|aborted|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|network/i.test(message)) return true
  return false
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('Aborted'))
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    timer.unref?.()
    const onAbort = () => { clearTimeout(timer); reject(signal?.reason ?? new Error('Aborted')) }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export interface ScholarMetadataOptions {
  fetch?: typeof fetch
  contact?: string
  userAgent?: string
  timeoutMs?: number
  now?: () => string
}

export class ScholarMetadataClient implements ScholarMetadataProvider {
  private readonly requestFetch: typeof fetch
  private readonly contact: string
  private readonly userAgent: string
  private readonly timeoutMs: number
  private readonly now: () => string
  constructor(options: ScholarMetadataOptions = {}) {
    this.requestFetch = options.fetch ?? globalThis.fetch
    if (typeof this.requestFetch !== 'function') throw new Error('A fetch implementation is required for metadata lookup')
    this.contact = options.contact?.trim() ?? ''
    this.userAgent = options.userAgent?.trim() || `dsh-email-scholar/1.0.1-scholar.4${this.contact ? ` (${this.contact})` : ''}`
    // 15 s is deliberately longer than the old 12 s: PubMed/Europe PMC regularly
    // answer close to 10 s and then succeed on an immediate retry.
    this.timeoutMs = options.timeoutMs ?? 15000
    this.now = options.now ?? (() => new Date().toISOString())
  }

  private async once(url: string, signal: AbortSignal | undefined, options: RequestOptions): Promise<any> {
    const active = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs)])
    const response = await this.requestFetch(url, {
      signal: active, headers: { accept: options.xml ? 'application/xml, text/xml;q=0.9' : 'application/json', 'user-agent': this.userAgent },
      redirect: 'follow',
    })
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).hostname}`)
    const body = await response.text()
    if (body.length > 2_000_000) throw new Error(`Response from ${new URL(url).hostname} exceeds 2 MiB`)
    if (options.xml) return body
    try { return JSON.parse(body) } catch { throw new Error(`Invalid JSON from ${new URL(url).hostname}`) }
  }

  /** Retry transient failures (timeouts, network resets, 429/5xx) but never the caller's abort. */
  private async request(url: string, signal: AbortSignal | undefined, options: RequestOptions = {}): Promise<any> {
    const retries = options.retries ?? 0
    let lastError: unknown
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        return await this.once(url, signal, options)
      } catch (error) {
        lastError = error
        if (signal?.aborted || attempt >= retries || !transient(error)) throw error
        await delay(options.retryDelayMs ?? 500 * 2 ** attempt, signal)
      }
    }
    throw lastError
  }

  private async crossref(candidate: ScholarPaperCandidate, doi: string | undefined, signal?: AbortSignal): Promise<Partial<ScholarMetadata>> {
    const endpoint = doi
      ? `https://api.crossref.org/works/${encodeURIComponent(doi)}`
      : 'https://api.crossref.org/works?' + new URLSearchParams({
        'query.bibliographic': candidate.title, rows: '3',
        select: 'DOI,title,author,container-title,short-container-title,published,published-online,issued,abstract,URL,resource',
        ...(this.contact ? { mailto: this.contact } : {}),
      })
    const row = choose(rowsOf(await this.request(endpoint, signal, { retries: 1 })).map(row => ({ ...row, provider: 'crossref', endpoint })), candidate.title, doi)
    if (!row) throw new Error('Crossref returned no matching record')
    return mapCrossref(row)
  }

  private async openAlex(candidate: ScholarPaperCandidate, doi: string | undefined, signal?: AbortSignal): Promise<Partial<ScholarMetadata>> {
    const endpoint = 'https://api.openalex.org/works?' + new URLSearchParams({
      ...(doi ? { filter: `doi:${doi}`, per_page: '1' } : { 'search.title': candidate.title, per_page: '3' }),
      select: 'id,doi,title,publication_date,type,authorships,primary_location,best_oa_location,abstract_inverted_index,open_access',
    })
    const row = choose(rowsOf(await this.request(endpoint, signal, { retries: 1 })).map(row => ({ ...row, provider: 'openalex', endpoint })), candidate.title, doi)
    if (!row) throw new Error('OpenAlex returned no matching record')
    return mapOpenAlex(row)
  }

  private async europePmc(candidate: ScholarPaperCandidate, doi: string | undefined, signal?: AbortSignal): Promise<Partial<ScholarMetadata>> {
    const query = doi ? `DOI:"${doi}"` : `TITLE:"${candidate.title.replace(/["\\]/g, ' ')}"`
    const endpoint = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search?' + new URLSearchParams({
      query, resultType: 'core', format: 'json', pageSize: '3',
    })
    const row = choose(rowsOf(await this.request(endpoint, signal, { retries: 2 })).map(row => ({ ...row, provider: 'europe-pmc', endpoint })), candidate.title, doi)
    if (!row) throw new Error('Europe PMC returned no matching record')
    return mapEuropePmc(row)
  }

  private async semanticScholar(candidate: ScholarPaperCandidate, doi: string | undefined, signal?: AbortSignal): Promise<Partial<ScholarMetadata>> {
    const fields = 'title,abstract,venue,year,publicationDate,authors,externalIds,openAccessPdf,publicationTypes'
    const endpoint = doi
      ? `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=${fields}`
      : `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(candidate.title)}&limit=5&fields=${fields}`
    const row = choose(rowsOf(await this.request(endpoint, signal, { retries: 2, retryDelayMs: 1200 })).map(row => ({ ...row, provider: 'semantic-scholar', endpoint })), candidate.title, doi)
    if (!row) throw new Error('Semantic Scholar returned no matching record')
    const mapped = mapSemanticScholar(row)
    if (!mapped.title) throw new Error('Semantic Scholar record has no title')
    return mapped
  }

  private async pubmed(candidate: ScholarPaperCandidate, doi: string | undefined, signal?: AbortSignal): Promise<Partial<ScholarMetadata>> {
    const params = (extra: Record<string, string>) => new URLSearchParams({
      db: 'pubmed', tool: 'dsh-email-scholar', ...(this.contact ? { email: this.contact } : {}), ...extra,
    })
    const search = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?' + params({
      term: doi ? `${doi}[AID]` : `"${candidate.title.replace(/["[\]]/g, ' ')}"[Title]`, retmode: 'json', retmax: '3',
    })
    const result = object(await this.request(search, signal, { retries: 2 }))
    const ids: string[] = Array.isArray(result.esearchresult?.idlist) ? result.esearchresult.idlist.filter((id: unknown) => typeof id === 'string' && /^\d+$/.test(id)) : []
    if (!ids.length) throw new Error('PubMed returned no candidate identifiers')
    const endpoint = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?' + params({ id: ids.join(','), retmode: 'xml' })
    const xml = await this.request(endpoint, signal, { xml: true, retries: 2 }) as string
    const root = parseDocument(xml, { xmlMode: true, recognizeSelfClosing: true })
    const candidates = elements(root, 'medlinecitation').map(citation => {
      const titles = elements(citation, 'articletitle').map(textNode)
      const ids = elements(citation, 'articleid')
      const doiNode = ids.find(node => String(node.attribs?.idtype).toLocaleLowerCase() === 'doi')
      return { citation, title: titles[0], doi: clean(doiNode ? DomUtils.textContent(doiNode) : undefined) }
    }).filter(row => normalizePaperTitle(cleanScholarTitle(row.title ?? '')) === normalizePaperTitle(candidate.title) && (!doi || normalizeDoi(row.doi) === doi))
    if (candidates.length !== 1) throw new Error('PubMed title verification was missing or ambiguous')
    const citation = candidates[0].citation
    const authors = elements(citation, 'author').map(author =>
      clean(childText(author, 'collectivename') ?? [childText(author, 'forename'), childText(author, 'lastname')].filter(Boolean).join(' '))).filter(Boolean) as string[]
    const pubTypes = elements(citation, 'publicationtype').map(textNode).filter(Boolean)
    const abstract = elements(citation, 'abstracttext').map(node => {
      const label = clean(node.attribs?.label)
      return label ? `${label}: ${textNode(node)}` : textNode(node)
    }).filter(Boolean).join('\n\n')
    const year = childrenText(citation, 'year'), month = childrenText(citation, 'month'), day = childrenText(citation, 'day')
    return {
      title: cleanScholarTitle(candidates[0].title ?? ''), doi: normalizeDoi(candidates[0].doi), authors, correspondingAuthors: [],
      publicationType: publicationTypeFromLabels(pubTypes),
      journal: elements(citation, 'journal').map(node => childText(node, 'title')).find(Boolean),
      publishedAt: year ? [year, month, day].filter(Boolean).join('-') : undefined,
      abstract: clean(abstract), pmid: ids[0], url: `https://pubmed.ncbi.nlm.nih.gov/${ids[0]}/`,
    }
  }

  private async arxiv(arxivId: string, signal?: AbortSignal): Promise<Partial<ScholarMetadata>> {
    const endpoint = 'https://export.arxiv.org/api/query?' + new URLSearchParams({ id_list: arxivId, max_results: '1' })
    const xml = await this.request(endpoint, signal, { xml: true, retries: 1 }) as string
    const root = parseDocument(xml, { xmlMode: true, recognizeSelfClosing: true })
    const entry = elements(root, 'entry')[0]
    if (!entry) throw new Error('arXiv returned no entry for ' + arxivId)
    const mapped = mapArxiv(entry, arxivId)
    if (!mapped.abstract) throw new Error('arXiv entry has no abstract')
    return mapped
  }

  private async biorxiv(server: 'biorxiv' | 'medrxiv', doi: string, signal?: AbortSignal): Promise<Partial<ScholarMetadata>> {
    const endpoint = `https://api.biorxiv.org/details/${server}/${encodeURIComponent(doi)}`
    const rows = rowsOf(await this.request(endpoint, signal, { retries: 1 }))
    if (!rows.length) throw new Error(`${server} returned no post for ${doi}`)
    const latest = rows.slice().sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0))[0]
    const mapped = mapBiorxiv(latest, server)
    if (!mapped.title || !mapped.abstract) throw new Error(`${server} record is missing a title or abstract`)
    return mapped
  }

  private async chemrxiv(doi: string, signal?: AbortSignal): Promise<Partial<ScholarMetadata>> {
    // ChemRxiv's public API is behind Cloudflare and currently answers 403 to
    // automated requests. Fail honestly; Crossref still supplies the record.
    const endpoint = 'https://chemrxiv.org/engage/chemrxiv/public-api/v1/items?' + new URLSearchParams({ term: doi })
    const body = await this.request(endpoint, signal, { retries: 0, timeoutMs: 10000 })
    const row: Record<string, any> | undefined = rowsOf(body).map(item => ({ ...item, provider: 'chemrxiv', endpoint }))
      .find((item: Record<string, any>) => normalizeDoi(item.doi) === doi)
    if (!row) throw new Error('ChemRxiv returned no verified item')
    const mapped: Partial<ScholarMetadata> = {
      title: clean(row.title), doi, authors: [], correspondingAuthors: [], publicationType: 'research', journal: 'ChemRxiv',
      publishedAt: clean(row.published_date ?? row.created_date)?.slice(0, 10), abstract: clean(row.abstract),
      url: clean(row.item_url) ?? clean(row.url),
    }
    if (!mapped.abstract) throw new Error('ChemRxiv item has no abstract')
    return mapped
  }

  private async preprint(candidate: ScholarPaperCandidate, doi: string | undefined, signal?: AbortSignal): Promise<{ provider: string; value: Partial<ScholarMetadata> } | undefined> {
    const text = `${candidate.url} ${doi ?? ''}`
    const arxiv = arxivIdOf(text)
    if (arxiv) return { provider: 'arxiv', value: await this.arxiv(arxiv, signal) }
    if (isChemRxiv(text)) {
      if (!doi) throw new Error('ChemRxiv link has no resolvable DOI')
      return { provider: 'chemrxiv', value: await this.chemrxiv(doi, signal) }
    }
    if (doi && /^10\.1101\//.test(doi)) {
      const preferred = biorxivServerOf(candidate.url) ?? 'biorxiv'
      const servers: Array<'biorxiv' | 'medrxiv'> = preferred === 'medrxiv' ? ['medrxiv', 'biorxiv'] : ['biorxiv', 'medrxiv']
      let lastError: unknown
      for (const server of servers) {
        try { return { provider: server, value: await this.biorxiv(server, doi, signal) } }
        catch (error) { lastError = error }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError))
    }
    return undefined
  }

  async enrich(candidate: ScholarPaperCandidate, signal?: AbortSignal): Promise<ScholarMetadata> {
    const decoded = decodeScholarTarget(candidate.url)
    const title = cleanScholarTitle(candidate.title)
    const doi = normalizeDoi(candidate.doi) ?? scholarDoi(decoded.url, decoded.doi) ?? scholarDoi(candidate.url)
    const normalized: ScholarPaperCandidate = {
      ...candidate, title, url: decoded.url ?? candidate.url, ...(doi ? { doi } : {}),
    }
    const calls = [
      ['crossref', () => this.crossref(normalized, doi, signal)],
      ['openalex', () => this.openAlex(normalized, doi, signal)],
      ['pubmed', () => this.pubmed(normalized, doi, signal)],
      ['europe-pmc', () => this.europePmc(normalized, doi, signal)],
      ['semantic-scholar', () => this.semanticScholar(normalized, doi, signal)],
    ] as const
    const settled = await Promise.allSettled(calls.map(([, call]) => call()))
    const metadataErrors: string[] = []
    const found: Array<{ provider: string; value: Partial<ScholarMetadata> }> = []
    settled.forEach((result, index) => {
      const provider = calls[index][0]
      if (result.status === 'fulfilled') found.push({ provider, value: result.value })
      else metadataErrors.push(`${provider}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`)
    })
    // Preprint routes are only queried for links/DOIs that actually belong to a
    // preprint server, so ordinary journal papers never pay for six extra calls.
    try {
      const preprint = await this.preprint(normalized, doi, signal)
      if (preprint) found.push(preprint)
    } catch (error) {
      metadataErrors.push(`preprint: ${error instanceof Error ? error.message : String(error)}`)
    }
    const priority = ['crossref', 'europe-pmc', 'pubmed', 'openalex', 'semantic-scholar']
    const pick = <K extends keyof ScholarMetadata>(field: K): ScholarMetadata[K] | undefined => {
      for (const provider of priority) {
        const value = found.find(row => row.provider === provider)?.value[field]
        if (Array.isArray(value) ? value.length : value !== undefined && value !== '') return value as ScholarMetadata[K]
      }
      for (const row of found) {
        const value = row.value[field]
        if (Array.isArray(value) ? value.length : value !== undefined && value !== '') return value as ScholarMetadata[K]
      }
      return undefined
    }
    const timestamp = this.now()
    const sources: ScholarSource[] = [{ provider: candidate.discoveredFrom === 'manual' ? 'manual-import' : 'google-scholar-email', url: candidate.url, retrievedAt: timestamp, fields: ['title', 'url'] }]
    for (const { provider, value } of found) {
      if (value.url) sources.push({ provider, url: value.url, retrievedAt: timestamp, fields: Object.keys(value).filter(key => !['sources', 'metadataErrors'].includes(key)) })
    }
    // Prefer abstract-bearing biomedical records over a publisher's JATS stub,
    // then Semantic Scholar, then a preprint API, then Crossref/OpenAlex.
    const abstract = found.find(row => row.provider === 'europe-pmc' && row.value.abstract)?.value.abstract
      ?? found.find(row => row.provider === 'pubmed' && row.value.abstract)?.value.abstract
      ?? found.find(row => row.provider === 'semantic-scholar' && row.value.abstract)?.value.abstract
      ?? found.find(row => ['arxiv', 'biorxiv', 'medrxiv', 'chemrxiv'].includes(row.provider) && row.value.abstract)?.value.abstract
      ?? found.find(row => row.provider === 'crossref' && row.value.abstract)?.value.abstract
      ?? found.find(row => row.provider === 'openalex' && row.value.abstract)?.value.abstract
    const bestUrl = pick('url') ?? decoded.url ?? candidate.url
    const correspondingAuthors = [...new Set(found.flatMap(row => row.value.correspondingAuthors ?? []).filter(Boolean))]
    const explicitTypes = found.map(row => row.value.publicationType).filter(Boolean)
    const publicationType = titleLooksLikeReview(title) || explicitTypes.includes('review')
      ? 'review' as const
      : explicitTypes.includes('research') ? 'research' as const : 'unknown' as const
    const evidenceScope = abstract ? 'abstract' as const : candidate.emailSnippet ? 'snippet' as const : 'metadata' as const
    return {
      title: pick('title') ?? (title || candidate.title),
      url: bestUrl,
      doi: pick('doi') ?? doi,
      authors: pick('authors') ?? [],
      correspondingAuthors,
      publicationType,
      journal: pick('journal'),
      publishedAt: mostPreciseDate(found, pick('publishedAt')),
      pmid: pick('pmid'),
      pmcid: pick('pmcid'),
      abstract,
      emailSnippet: candidate.emailSnippet,
      evidenceScope,
      sources,
      metadataErrors: [...new Set(metadataErrors)],
    }
  }
}
