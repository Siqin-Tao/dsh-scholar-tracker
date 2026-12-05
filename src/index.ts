import { installSendApproval } from './approval.js'
import type { EmailConfig } from './config.js'
import { createEmailRuntime } from './runtime.js'
import { buildEmailTools } from './tools.js'
import { EmailSettingsBackend, installEmailSettingsWeb } from './web.js'
import { liveConfig, Config as ConfigSchema } from './host-config.js'
import { installLegacySettingsImport } from './legacy-settings.js'
import { EmailSettingsSchema, SETTINGS_NAMESPACE } from './settings.js'
import { EmailDraftBackend, installEmailDrafts } from './draft-web.js'
import { EmailMailboxBackend, installEmailMailbox } from './mailbox-web.js'
import { ContactsStore } from './contacts.js'
import { EmailService, type MailDependencies } from './mail-service.js'
import { installScheduleApproval } from './schedule-tool.js'
import { disposeOAuthFlows } from './oauth2.js'
import { MailTaskBackend, installMailTasks } from './mail-tasks.js'
import { MailConsumerBackend, installMailConsumers, normalizeMailConsumers } from './mail-consumers.js'
import { installScholarApplication, scholarConsumerBridge } from './scholar/index.js'
import type { ScholarHostConfig } from './scholar/types.js'
import type { ScholarApplication } from './scholar/application.js'
import { buildScholarPaperTool } from './scholar/tool.js'
export const Config = ConfigSchema

export const name = 'tool-scholar-tracker'
export const inject = ['settings', 'tools', 'sessionController']
export type Config = EmailConfig

/** Compose settings/pool lifecycle, tools, browser routes and the outgoing-mail gate. */
export function apply(ctx: any, config: Config = {}): void {
  // The Scholar research fork is distributed offline and must not be replaced by upstream releases.

  installEmailApplication(ctx,config)
}

/** Shared application assembly; transports can be supplied by embedders and protocol fixtures. */
export function installEmailApplication(ctx:any,config:Config={},dependencies:MailDependencies={}):void {
  config = liveConfig(config)
  const scholar: ScholarHostConfig | undefined = config.scholar && (config.scholar.enabled === true || config.scholar.workbench === true || config.scholar.defaults)
    ? config.scholar : undefined
  const bridge = scholar ? scholarConsumerBridge(config, scholar) : undefined
  const consumerConfig = bridge?.config ?? config
  normalizeMailConsumers(consumerConfig.consumers)
  installLegacySettingsImport(ctx, config, SETTINGS_NAMESPACE, 'tool-email', Object.keys(EmailSettingsSchema.dict!))
  if (typeof ctx.settings.configure === 'function' && typeof ctx.inject === 'function') {
    ctx.inject(['settings'], (settingsCtx: any) => {
      settingsCtx.effect(() => settingsCtx.settings.configure({ auto: false }, ctx.fiber))
    })
  }
  let scholarApp: ScholarApplication | undefined
  const runtime = createEmailRuntime(ctx, config, settings=>new EmailService(settings,{...dependencies,replyLocale:dependencies.replyLocale??(()=>{
    try { const locale=ctx.settings.describe?.().find((row:any)=>row.ns==='locale');return locale?.user?.preference||locale?.base?.preference } catch { return undefined }
  })}))
  const backend = new EmailSettingsBackend(ctx, runtime.settingsScope, config,dependencies.fetch)
  backend.watchImpl = runtime.watch
  installEmailSettingsWeb(ctx, backend)
  const drafts = new EmailDraftBackend(runtime, backend)
  ctx.inject?.(['appReady'],(host:any)=>{
    if(typeof host.appReady?.onReady!=='function')return
    if(typeof host.effect==='function')host.effect(()=>{
      const off=host.appReady.onReady(()=>drafts.startScheduler())
      return typeof off==='function'?off:()=>{}
    })
    else host.appReady.onReady(()=>drafts.startScheduler())
  })
  const toolDisposers: Array<() => void> = []
  let cleaned = false
  const cleanupSession = () => {
    if (cleaned) return
    cleaned = true
    scholarApp = undefined
    drafts.stopScheduler()
    disposeOAuthFlows()
    for (const dispose of toolDisposers) dispose()
  }
  ctx.effect?.(() => cleanupSession)
  ctx.on?.('dispose', cleanupSession)
  installEmailDrafts(ctx, drafts)
  // One owned address book shared by the reader and the composer. Its actions sit
  // on the mailbox route because that is the browser channel already authenticated
  // for mail operations; the store itself is plain local data.
  installEmailMailbox(ctx, new EmailMailboxBackend(runtime, drafts, undefined, new ContactsStore()))
  installMailTasks(ctx,new MailTaskBackend(runtime))
  const consumers = new MailConsumerBackend(runtime, consumerConfig)
  installMailConsumers(ctx, consumers)
  if (scholar && bridge) installScholarApplication(ctx, runtime, consumers, scholar, bridge, application => { scholarApp = application })
  const researchTools = new Set(['email_list', 'email_read', 'email_search', 'email_folders', 'email_health', 'email_attachment', 'email_watch'])
  for (const definition of buildEmailTools(runtime, drafts)) {
    if (scholar?.workbench === true && !researchTools.has(definition.name)) continue
    const off = ctx.tools.register(definition)
    if (typeof off === 'function') toolDisposers.push(off)
  }
  if (scholar?.workbench === true) {
    const off = ctx.tools.register(buildScholarPaperTool(() => scholarApp))
    if (typeof off === 'function') toolDisposers.push(off)
  }
  installSendApproval(ctx, runtime)
  installScheduleApproval(ctx,drafts)
}

export { clampInt, defaultDownloadDir, EMAIL_PASSWORD_ENV, isOAuth2Account, OUTLOOK_OAUTH2_CLIENT_ID, OUTLOOK_PROVIDER, parseAccountsYaml, parseServerPresets, presetNamesIn, providerNames, PROVIDER_NAMES, resolveEmailConfig, resolveEmailSettings, serializeAccountsYaml } from './config.js'
export type { AuthKind, ResolvedEmailConfig } from './config.js'
export {
  ACCESS_TOKEN_MARGIN_MS, classifyOAuthFailure, clearTokenFor, clientIdOf, DEVICE_CODE_URL, getFreshAccessToken,
  mapAadstsMessage, NO_CLIENT_ID_MESSAGE, NOT_LOGGED_IN_MESSAGE, oauth2StateOf, oauth2TokenFile, OAUTH2_SCOPES,
  OAuth2Error, pollDeviceFlow, readTokenStore, startDeviceFlow,
  TOKEN_URL, writeTokenStore,
} from './oauth2.js'
export type { DeviceFlowStart, OAuth2PollResult, OAuth2State, OAuth2TokenEntry, OAuth2TokenStore } from './oauth2.js'
export { buildReplyMessage, EmailPool, extractMessageIds, imapAuthOf, looksLikeAuthFailure, MailError, messageMatchesQuery, messageOf, OAUTH2_RELOGIN_MESSAGE, redactCredentials, selectAttachmentPart, smtpAuthOf, validateAttachmentPaths } from './mail-client.js'
export { flattenAddresses, parseRawMessage, sanitizeFilename, stripHtml, truncateText } from './parse.js'
export { EmailSettingsSchema, SETTINGS_NAMESPACE, toEmailConfig, toSettingsBase, validateSettingsValue } from './settings.js'
export { parseEmailDay } from './tool-contract.js'
export { EmailSettingsBackend, installEmailSettingsWeb, SETTINGS_ROUTE } from './web.js'
export type { AccountCardData, AccountCardInput } from './web.js'
export { EmailDraftBackend, installEmailDrafts, EMAIL_DRAFT_ROUTE } from './draft-web.js'
export { DraftStore, DraftError } from './draft-store.js'
export { ContactsStore, ContactsError, MAX_AUTO_CONTACTS, MAX_CONTACTS, contactMatchKeys, normalizeAddress, normalizeContactName } from './contacts.js'
export type { ContactAddress, ContactObserveResult, ContactSaveInput, EmailContact } from './contacts.js'
export { AgentMailClient } from './agentmail.js'
export { Pop3Client } from './pop3.js'
export { EmailService } from './mail-service.js'
export { EmailMailboxBackend, installEmailMailbox, MAILBOX_ROUTE } from './mailbox-web.js'
export { prepareMailBody, sanitizeOutgoingHtml } from './outgoing-body.js'
export { replyLanguage, replyDate } from './reply-locale.js'
export { MailConsumerBackend, normalizeMailConsumers, type EmailArrivalEvent, type EmailArrivalHandler, type EmailTasksStatus, type MailConsumerConfig } from './mail-consumers.js'
export { autodiscoverEmailServer, extractDiscoveryDomain, matchBuiltInDomain, matchMxRecords, matchOfflineProvider, parseAutoconfigXml, parsePublicDnsMxAnswer, parsePublicDnsSrvAnswer } from './autodiscover.js'
export type { AutodiscoverDependencies, AutodiscoverOptions, AutodiscoverResult, AutodiscoverSource, DiscoveredEndpoint } from './autodiscover.js'
export { ScholarApplication, ScholarMetadataClient, ScholarStore, DshScholarAgent, extractScholarPapers } from './scholar/index.js'
