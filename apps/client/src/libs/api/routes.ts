export const ApiRoute = {
  auth: {
    signIn: '/auth/sign-in',
    signUp: '/auth/sign-up',
    me: '/auth/me',
    changePassword: '/auth/me/password',
    signOut: '/auth/sign-out',
    refresh: '/auth/refresh',
  },
  setup: {
    state: '/setup',
    verifyCode: '/setup/verify-code',
    claim: '/setup/claim',
  },
  platform: {
    me: '/platform/me',
    githubAppManifest: '/platform/github/app/manifest',
    github: '/platform/github',
    update: '/platform/update',
    updateCheck: '/platform/update/check',
    rateLimits: '/platform/rate-limits',
    flags: '/platform/flags',
    flag: (key: string) => `/platform/flags/${encodeURIComponent(key)}`,
    maintenance: '/platform/maintenance',
    audit: '/platform/audit',
    owner: '/platform/owner',
    ownerTransfers: '/platform/owner/transfers',
    ownerTransfer: (id: string) => `/platform/owner/transfers/${encodeURIComponent(id)}`,
  },
  features: '/features',
  maintenance: '/maintenance',
  github: {
    appHealth: '/github/app-health',
  },
  policies: {
    collection: '/policies',
    activity: '/policies/activity',
    item: (id: string) => `/policies/${encodeURIComponent(id)}`,
    status: (id: string) => `/policies/${encodeURIComponent(id)}/status`,
    publish: (id: string) => `/policies/${encodeURIComponent(id)}/publish`,
    submit: (id: string) => `/policies/${encodeURIComponent(id)}/submit`,
    approve: (id: string) => `/policies/${encodeURIComponent(id)}/approve`,
    reject: (id: string) => `/policies/${encodeURIComponent(id)}/reject`,
    history: (id: string) => `/policies/${encodeURIComponent(id)}/history`,
  },
  labels: {
    collection: '/labels',
    item: (id: string) => `/labels/${encodeURIComponent(id)}`,
  },
  apiKeys: {
    collection: '/api-keys',
    revoke: (id: string) => `/api-keys/${encodeURIComponent(id)}/revoke`,
  },
  integrations: {
    githubStatus: '/integrations/github/status',
    githubAppStatus: '/integrations/github/app/status',
    githubAppManifest: '/integrations/github/app/manifest',
    githubInstallUrl: '/integrations/github/install-url',
    githubPendingInstallations: '/integrations/github/pending-installations',
    githubUser: '/integrations/github/user',
    githubUserAuthorizeUrl: '/integrations/github/user/authorize-url',
  },
  repositoryConnections: {
    collection: '/repository-connections',
    item: (id: string) => `/repository-connections/${encodeURIComponent(id)}`,
    sync: (id: string) => `/repository-connections/${encodeURIComponent(id)}/sync`,
    linkedRepositories: (id: string) => `/repository-connections/${encodeURIComponent(id)}/linked-repositories`,
  },
  reviewRequests: {
    collection: '/review-requests',
    item: (id: string) => `/review-requests/${encodeURIComponent(id)}`,
    status: (id: string) => `/review-requests/${encodeURIComponent(id)}/status`,
    action: (id: string, action: 'merge' | 'close' | 'reopen') => `/review-requests/${encodeURIComponent(id)}/${action}`,
  },
  workspaceMembers: '/workspace-members',
  workspaceSettings: '/workspace-settings',
  me: {
    avatar: '/me/avatar',
    whatsNew: '/me/whats-new',
    preferences: '/me/preferences',
    notifications: '/me/notifications',
    notificationPreferences: '/me/notifications/preferences',
    notificationsCount: '/me/notifications/unread-count',
    notificationsMarkRead: '/me/notifications/mark-read',
    notificationsMarkAllRead: '/me/notifications/mark-all-read',
    notification: (id: string) => `/me/notifications/${encodeURIComponent(id)}`,
    ownershipOffer: '/me/ownership-offer',
    ownershipOfferAccept: (id: string) => `/me/ownership-offer/${encodeURIComponent(id)}/accept`,
    ownershipOfferDecline: (id: string) => `/me/ownership-offer/${encodeURIComponent(id)}/decline`,
  },
  workspaces: {
    banner: (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}/banner`,
    notificationRules: (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}/notification-rules`,
  },
  updates: {
    collection: '/updates',
    history: '/updates/history',
    progress: '/updates/progress',
  },
} as const

export const HttpMethod = {
  Get: 'GET',
  Post: 'POST',
  Put: 'PUT',
  Patch: 'PATCH',
  Delete: 'DELETE',
} as const

export type HttpMethod = typeof HttpMethod[keyof typeof HttpMethod]

export const HttpStatus = {
  Ok: 200,
  Created: 201,
  NoContent: 204,
  BadRequest: 400,
  Unauthorized: 401,
  Forbidden: 403,
  NotFound: 404,
  Conflict: 409,
  Gone: 410,
  UnprocessableEntity: 422,
  TooManyRequests: 429,
  InternalServerError: 500,
  BadGateway: 502,
  ServiceUnavailable: 503,
} as const

export type HttpStatus = typeof HttpStatus[keyof typeof HttpStatus]
