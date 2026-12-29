export type AuthUser = { id: string; email: string; name: string; avatarUrl: string | null; emailVerified?: boolean }
export type AuthEmailLinkState = 'available' | 'off' | 'https_required'
export type AuthCapabilities = {
  registration: 'open' | 'inviteOrCode'
  registrationPolicyAvailable: boolean
  emailLinkState: AuthEmailLinkState
  passwordRecovery: 'email' | 'contactPlatformOwner'
}
/** `signal` stops the upload; `onProgress` hears how much has been sent, from 0 to 1. */
export type AvatarUploadOptions = { signal?: AbortSignal; onProgress?: (sent: number) => void }

/** One place this account is signed in. The label is what the browser said about itself. */
export type Device = { id: string; deviceLabel: string; createdAt: string; lastActiveAt: string; isCurrent: boolean }
/** Last active first; the current device leads the first page. */
export type DevicePage = { items: Device[]; nextCursor: string | null }

export type RegistrationAdmission = { kind: 'open' } | { kind: 'invite'; token: string } | { kind: 'joinCode'; code: string }
export type RegistrationOptions = { admission: RegistrationAdmission; emailProofToken?: string }

export type AuthService = {
  /** Whether this device holds a sign-in. Reads storage only; the server may still reject it. */
  hasStoredSession(): boolean
  getCurrentUser(): Promise<AuthUser | null>
  getCapabilities(): Promise<AuthCapabilities>
  signIn(email: string, password: string): Promise<AuthUser>
  signUp(email: string, password: string, name: string, registration?: RegistrationOptions): Promise<AuthUser | null>
  updateProfile(name: string): Promise<AuthUser>
  uploadAvatar(file: File, options?: AvatarUploadOptions): Promise<AuthUser>
  deleteAvatar(): Promise<AuthUser>
  changePassword(currentPassword: string, newPassword: string): Promise<void>
  requestEmailConfirmation(): Promise<void>
  completeEmailConfirmation(token: string): Promise<{ emailVerified: boolean }>
  requestPasswordReset(email: string): Promise<void>
  completePasswordReset(token: string, newPassword: string): Promise<void>
  signOut(): Promise<void>
  listDevices(after: string | null): Promise<DevicePage>
  signOutDevice(sessionId: string): Promise<void>
  signOutOtherDevices(): Promise<void>
  subscribe(listener: (user: AuthUser | null, unavailable?: boolean) => void): { unsubscribe: () => void }
}
