import { createHash } from 'node:crypto'
import { constants, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { EmailConfig } from '../config.js'
import { installScholarAgentIsolation } from './agent.js'
import { defaultIgnoredAuthorsPath } from './discovery.js'
import { defaultFollowedAuthorsPath } from './filter.js'
import { ScholarApplication } from './application.js'
import { ScholarStore } from './store.js'
import { installScholarWeb } from './web.js'
import {
  defaultScholarPreferences, SCHOLAR_CONSUMER_ID,
  type ScholarHostConfig, type ScholarPreferences,
} from './types.js'

export interface ScholarConsumerBridge {
  config: EmailConfig
  setPreferences(getter: () => ScholarPreferences): void
}

/** Keep mutable author books in the active profile, seeding once from legacy package files. */
export function configureScholarStorage(root: string, host: ScholarHostConfig): ScholarHostConfig {
  const next = { ...host }
  const books = [
    { key: 'followedAuthorsPath' as const, filename: 'followed_authors.json', seed: defaultFollowedAuthorsPath },
    { key: 'ignoredAuthorsPath' as const, filename: 'ignored_authors.json', seed: defaultIgnoredAuthorsPath },
  ]
  for (const book of books) {
    const override = host[book.key]
    const target = override === undefined ? join(root, book.filename) : resolve(override)
    next[book.key] = target
    if (override !== undefined) continue
    const seed = book.seed()
    if (resolve(seed) === resolve(target) || existsSync(target) || !existsSync(seed)) continue
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    copyFileSync(seed, target, constants.COPYFILE_EXCL)
  }
  return next
}

/** Add one namespaced Scholar consumer without changing user-owned consumers. */
export function scholarConsumerBridge(config: EmailConfig, host: ScholarHostConfig): ScholarConsumerBridge {
  let preferences = () => defaultScholarPreferences(host)
  const proxy = new Proxy(config, {
    get(target, property, receiver) {
      if (property === 'consumers') {
        const base = Array.isArray(target.consumers) ? target.consumers.filter(row => row.id !== SCHOLAR_CONSUMER_ID) : []
        if (!preferences().enabled) return base
        return [...base, {
          id: SCHOLAR_CONSUMER_ID,
          account: preferences().account,
          folder: preferences().folder,
          senders: preferences().senders,
          enabled: true,
        }]
      }
      if (property === 'consumerPollSeconds') return preferences().pollSeconds ?? target.consumerPollSeconds
      return Reflect.get(target, property, receiver)
    },
  })
  return { config: proxy, setPreferences: getter => { preferences = getter } }
}

/** Same-package integration: it shares both EmailRuntime and the real MailConsumerBackend. */
export function installScholarApplication(
  ctx: any,
  runtime: Parameters<typeof ScholarApplication.create>[0]['runtime'],
  emailTasks: Parameters<typeof ScholarApplication.create>[0]['emailTasks'],
  host: ScholarHostConfig,
  bridge: ScholarConsumerBridge,
  onReady: (application: ScholarApplication) => void = () => {},
): void {
  installScholarAgentIsolation(ctx)
  ctx.inject?.(['profileContext', 'web'], (injected: any) => {
    const profileDir = injected.profileContext?.dir
    if (typeof profileDir !== 'string' || !profileDir) throw new Error('DSH profile directory is unavailable for Scholar storage')
    const instance = createHash('sha256').update(ctx.fiber?.entry?.options.id ?? 'tool-scholar-tracker').digest('hex').slice(0, 16)
    const root = resolve(profileDir, 'data', 'dsh-email', 'scholar', instance)
    const store = new ScholarStore(root, defaultScholarPreferences(host))
    bridge.setPreferences(() => store.getPreferences())
    let application: ScholarApplication
    try {
      application = ScholarApplication.create({ store, runtime, emailTasks, host: configureScholarStorage(root, host), ctx })
      onReady(application)
      application.start()
      installScholarWeb(ctx, application)
    } catch (error) {
      store.close()
      throw error
    }
    let disposed = false
    injected.effect?.(() => async () => {
      if (disposed) return
      disposed = true
      await application.stop()
      store.close()
    })
  })
}

export * from './types.js'
export { ScholarStore } from './store.js'
export { ScholarApplication } from './application.js'
export { ScholarMetadataClient } from './metadata.js'
export { DshScholarAgent, parseScholarAnalysis, buildScholarAnalysisPrompt, assertScholarEvidenceClaims } from './agent.js'
export { ScholarFullTextClient, jatsToSections } from './fulltext.js'
export { extractPdfText, pdfToFullText, cleanPdfPages, stripReferenceList, structuredExcerpt } from './pdf-text.js'
export { cleanScholarTitle, decodeScholarTarget, doiOf as scholarDoiFromText, emailSnippetOf } from './clean.js'
export { extractScholarPapers, parseScholarAlert } from './email.js'
export {
  classifyScholarAlertSubject, loadFollowedAuthors, parseFollowedAuthors, parseIgnoredAuthors,
  matchFollowedAuthorByline, matchFollowedAuthorName, scholarAuthorsFromByline, defaultFollowedAuthorsPath,
  serializeFollowedAuthors,
} from './filter.js'
export type { FollowedAuthor, FollowedAuthorBook } from './filter.js'
export {
  appendFollowedAuthor, appendIgnoredAuthor, defaultIgnoredAuthorsPath, discoverScholarAuthor,
  generateAuthorAliases, isIgnoredAuthor, isPlausiblePersonName, loadIgnoredAuthors,
} from './discovery.js'
export type { AppendAuthorEntry, ScholarAuthorDiscovery } from './discovery.js'
export { ScholarTracker } from './tracker.js'
export type {
  ScholarTrackerOptions, TrackerAutoRefresh, TrackerFilteredMail, TrackerMailInput,
  TrackerPaperRecord, TrackerSyncResult, TrackerSyncState,
} from './tracker.js'

export { searchOriginalWeb } from './original.js'
