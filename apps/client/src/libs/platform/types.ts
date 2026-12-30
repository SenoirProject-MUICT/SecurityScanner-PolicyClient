export type AuditArea = 'update' | 'github' | 'email' | 'limits' | 'owner' | 'flags' | 'maintenance' | 'accounts'

export type FeatureKey = 'draftWithAi' | 'notifications' | 'thaiLanguage'
export type PlatformFlagKey = FeatureKey | 'openRegistration' | 'allowWorkspaceCreationWhenClosed' | 'twoStepSignIn' | 'requireTwoStepForAdmins'
export type FeatureMap = Record<FeatureKey, boolean>
export type PublicFeatures = { thaiLanguage: boolean }

export type PlatformFlag = {
  key: PlatformFlagKey
  name: string
  description: string
  offEffect: string
  enabled: boolean
  isDefault: boolean
  updatedAt: string | null
}

export type PlatformMaintenance = {
  enabled: boolean
  message: string
  backAt: string | null
  note: string | null
  startedAt: string | null
  version: number
}

export type PublicMaintenance =
  | { enabled: false }
  | { enabled: true; message: string; backAt: string | null }

export type SetMaintenanceInput = {
  enabled: boolean
  message: string
  backAt: string | null
  note: string | null
  version: number
}

export type PlatformMeInfo = {
  isPlatformOwner: boolean
  setupCompleted: boolean
}

export type PlatformUpdateJobSummary = {
  token: string
  to: string
  state: string
}

export type PlatformUpdateInfo = import('@/libs/updates/api').UpdateInfo & {
  installKind?: 'trial' | 'server'
  installedAt: string | null
  releasesBehind: number
  checkedAt: string | null
  job: PlatformUpdateJobSummary | null
}

export type PlatformGithubInfo = {
  connected: boolean
  source: 'in_app' | 'server_settings' | null
  app: {
    name: string
    slug: string
    url: string
    createdAt: string | null
  } | null
  target: {
    login: string
    type: 'Organization' | 'User'
  } | null
  manageUrl: string | null
  canReplace: boolean
  checkError: string | null
  checkedAt: string
}

export type GithubAppHealth = {
  state: 'ok' | 'degraded' | 'suspended' | 'uninstalled' | 'not_connected'
  since: string
}

export type RateLimitKey =
  | 'signInFailuresPerEmail'
  | 'signInFailuresPerAddress'
  | 'passwordChangeFailuresPerUser'
  | 'windowMinutes'

export type RateLimitValues = Record<RateLimitKey, number>
export type RateLimitBound = { min: number; max: number }

export type PlatformRateLimits = {
  values: RateLimitValues
  defaults: RateLimitValues
  bounds: Record<RateLimitKey, RateLimitBound>
  locked: {
    setupCodeFailuresPerAddress: number
    setupCodeFailuresTotal: number
  }
  version: number
}

export type AuditItem = {
  id: number
  at: string
  actorName: string
  summary: string
  note: string | null
}

export type AuditEntry = AuditItem

export type PlatformAuditPage = {
  items: AuditItem[]
  nextBefore: number | null
}

export type AuditPage = PlatformAuditPage

export type PendingOwnerTransfer = {
  id: string
  toEmail: string
  createdAt: string
  expiresAt: string
}

export type PlatformOwnerInfo = {
  owner: {
    name: string
    since: string | null
  }
  pendingTransfer: PendingOwnerTransfer | null
}

export type CreatedOwnerTransfer = {
  id: string
  toEmail: string
  expiresAt: string
}

export type OwnershipOffer = {
  id: string
  fromName: string
  expiresAt: string
}

export type PlatformGithubManifestInput = {
  target: 'personal' | 'organization'
  organization?: string
  replace?: boolean
  confirmSlug?: string
}

export type PlatformGithubManifestResult = {
  postUrl: string
  manifest: unknown
}

export type EmailProvider = 'brevo' | 'resend' | 'ses' | 'other'
export type EmailTlsMode = 'starttls' | 'implicit'
export type EmailLinkState = 'available' | 'off' | 'https_required'
export type EmailDeliveryState = 'none' | 'queued' | 'sending' | 'submitted' | 'failed' | 'cancelled'
export type EmailFailureCode =
  | 'address_blocked'
  | 'connection_failed'
  | 'tls_failed'
  | 'auth_failed'
  | 'recipient_rejected'
  | 'provider_rejected'
  | 'quota_exceeded'
  | 'credentials_unavailable'
  | 'attempts_exhausted'
  | 'configuration_changed'

export type EmailDelivery = {
  state: EmailDeliveryState
  failureCode: EmailFailureCode | string | null
  updatedAt: string | null
}

export type EmailServiceItem = {
  id: string
  provider: EmailProvider
  label: string
  host: string
  port: number
  tlsMode: EmailTlsMode
  region: string | null
  fromEmail: string
  fromName: string
  hasSecret: boolean
  revision: number
  createdAt: string
  updatedAt: string
}

export type EmailFailingInfo = {
  serviceId: string
  provider: EmailProvider
  label: string
  reason: EmailFailureCode | string
  since: string | null
}

export type EmailSettings = {
  activeServiceId: string | null
  generation: number
  emailLinkState: EmailLinkState
  lastSentAt: string | null
  failing: EmailFailingInfo | null
  services: EmailServiceItem[]
}

export type EmailTestResult = {
  id: string
  serviceId: string
  revision: number
  generation: number
  delivery: EmailDelivery
  validUntil: string | null
}

export type NewEmailServiceInput = {
  provider: EmailProvider
  label: string
  fromEmail: string
  fromName: string
  username?: string
  secret: string
  region?: string
  host?: string
  port?: number
  tlsMode?: EmailTlsMode
  currentPassword: string
}

export type UpdateEmailServiceInput = {
  revision: number
  label?: string
  fromEmail?: string
  fromName?: string
  username?: string
  secret?: string
  region?: string
  host?: string
  port?: number
  tlsMode?: EmailTlsMode
  currentPassword: string
}

export type StartEmailTestInput = {
  revision: number
  generation: number
  currentPassword: string
}

export type SetActiveEmailInput = {
  serviceId: string | null
  testId?: string | null
  generation: number
}

export type CreatePasswordResetLinkInput = {
  currentPassword: string
  email: string
  note?: string | null
}

export type PasswordResetLinkResult = {
  id: string
  resetUrl: string | null
  expiresAt: string
}

export interface PlatformService {
  getFlags(): Promise<PlatformFlag[]>
  setFlag(key: PlatformFlagKey, enabled: boolean, note?: string | null): Promise<PlatformFlag>
  getFeatures(): Promise<FeatureMap>
  getPublicFeatures(): Promise<PublicFeatures>
  getPublicMaintenance(): Promise<PublicMaintenance>
  getMaintenance(): Promise<PlatformMaintenance>
  setMaintenance(input: SetMaintenanceInput): Promise<PlatformMaintenance>
  getAudit(area: AuditArea, limit?: number, before?: number | null): Promise<PlatformAuditPage>
  getEmailSettings(): Promise<EmailSettings>
  createEmailService(input: NewEmailServiceInput): Promise<EmailServiceItem>
  updateEmailService(id: string, input: UpdateEmailServiceInput): Promise<EmailServiceItem>
  deleteEmailService(id: string): Promise<void>
  startEmailTest(id: string, input: StartEmailTestInput, idempotencyKey: string): Promise<EmailTestResult>
  getEmailTest(testId: string): Promise<EmailTestResult>
  setActiveEmail(input: SetActiveEmailInput): Promise<EmailSettings>
  createPasswordResetLink(input: CreatePasswordResetLinkInput, idempotencyKey: string): Promise<PasswordResetLinkResult>
}

export type PlatformServerGithubApp = {
  homepageUrl: string
  callbackUrl: string
  webhookUrl: string | null
}

export type PlatformServer = {
  installKind: 'trial' | 'server'
  connection: 'auto' | 'files' | 'own' | 'proxy' | 'http' | null
  appUrl: string
  apiUrl: string
  /** The addresses a GitHub App needs from this server. */
  githubApp?: PlatformServerGithubApp
}
