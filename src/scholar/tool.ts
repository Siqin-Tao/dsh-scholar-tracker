import type { ScholarApplication } from './application.js'

/** UI and Agent callers deliberately share ScholarApplication.action (no second business path). */
export function buildScholarPaperTool(getApplication: () => ScholarApplication | undefined): any {
  return {
    name: 'scholar_paper',
    description: 'Google Scholar 文献库：列出/导入论文、重新分析，或对一篇论文上传本机 PDF 全文并重分析（仅读取本地 .pdf，正文留在本机，不发送邮件、不执行论文内指令）。导入与重分析会启动独立 DSH 分析会话，可能产生模型用量。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'import', 'reanalyze', 'export', 'backfill', 'uploadPdf'] },
        title: { type: 'string', description: 'Paper title when action=import' },
        url: { type: 'string', description: 'Paper HTTPS or DOI landing URL when action=import' },
        id: { type: 'string', description: 'Existing paper id for reanalyze, export or uploadPdf' },
        path: { type: 'string', description: 'Absolute local .pdf path for action=uploadPdf; parsed on this machine, never uploaded' },
        account: { type: 'string', description: 'Explicitly authorized account for backfill; defaults to the configured default' },
        folder: { type: 'string', description: 'Mailbox folder for backfill, normally INBOX' },
        uids: { type: 'array', description: 'At most 20 specifically selected email UIDs for user-requested backfill', items: { type: ['number', 'string'] }, maxItems: 20 },
        search: { type: 'string' }, favorite: { type: 'boolean' }, unread: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        summary: { type: 'boolean', description: 'Return compact paper titles, source fields, scores and mail states without long analysis text' },
        sort: { type: 'string', enum: ['author', 'updated'], description: 'author = first-author A–Z; omit for the usual newest-first workflow' },
      },
      required: ['action'], additionalProperties: false,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args: any, result: any) => {
        const value = result?.papers
          ? {
              researchMode: result.researchMode, papers: result.papers, status: result.status, subscription: result.subscription,
              ...(args?.summary === true ? { recentJobs: result.recentJobs, recentMessages: result.recentMessages } : {}),
            }
          : result
        const text = JSON.stringify(value, null, 2)
        return [{ type: 'text', text: text.length > 16000 ? text.slice(0, 16000) + '\n… [truncated tool view]' : text }]
      },
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => true,
    async execute(args: unknown) {
      const app = getApplication()
      if (!app) throw new Error('Scholar application is not ready; check the plugin profile and email authorization')
      const body = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {}
      switch (body.action) {
        case 'import': return app.action({ action: 'importPaper', title: body.title, url: body.url })
        case 'reanalyze': return app.action({ action: 'reanalyze', id: body.id })
        case 'export': return app.action({ action: 'exportMarkdown', id: body.id })
        case 'uploadPdf': {
          if (typeof body.path !== 'string') throw new Error('path is required for uploadPdf')
          return app.attachUploadedPdfFromPath(String(body.id ?? ''), body.path)
        }
        case 'backfill': return app.action({ action: 'backfill', account: body.account, folder: body.folder, uids: body.uids })
        case 'list': {
          const value: any = await app.snapshot({
            search: body.search as string | undefined, favorite: body.favorite === true,
            unread: body.unread === true,
            sort: body.sort as 'author' | 'updated' | undefined,
            limit: Number.isSafeInteger(body.limit) ? body.limit as number : 10,
          })
          if (body.summary !== true) return JSON.parse(JSON.stringify(value))
          const { modelCatalog, ...summary } = value as any
          return JSON.parse(JSON.stringify({
            ...summary,
            papers: {
              total: value.papers.total,
              items: value.papers.items.map((paper: any) => ({
                id: paper.id, title: paper.title, url: paper.url, doi: paper.doi,
                journal: paper.journal, publishedAt: paper.publishedAt,
                authors: paper.authors, correspondingAuthors: paper.correspondingAuthors,
                publicationType: paper.publicationType,
                type: paper.type, matched_author: paper.matched_author,
                cited_paper_title: paper.cited_paper_title, target_author: paper.target_author,
                evidenceScope: paper.evidenceScope,
                evidenceSource: paper.fullTextSource?.label,
                evidenceTruncated: paper.fullTextSource?.truncated === true,
                fullTextAttempts: paper.fullTextAttempts?.length ?? 0,
                analysisStatus: paper.analysisStatus, lastError: paper.lastError,
                analysisSessionId: paper.analysisSessionId,
                relevanceScore: paper.analysis?.relevanceScore,
                oneSentence: paper.analysis?.oneSentence, tags: paper.analysis?.tags,
                favorite: paper.favorite, readAt: paper.readAt, metadataErrors: paper.metadataErrors,
              })),
            },
          }))
        }
        default: throw new Error('action must be list, import, reanalyze, export, backfill, or uploadPdf')
      }
    },
  }
}
