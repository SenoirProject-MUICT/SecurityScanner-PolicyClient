export type AuthUser = { id: string; email: string; name: string; avatarUrl: string | null }
/** `signal` stops the upload; `onProgress` hears how much has been sent, from 0 to 1. */
export type AvatarUploadOptions = { signal?: AbortSignal; onProgress?: (sent: number) => void }

export type AuthService = {
  /** Whether this device holds a sign-in. Reads storage only; the server may still reject it. */
  hasStoredSession(): boolean
  getCurrentUser(): Promise<AuthUser | null>
  signIn(email: string, password: string): Promise<AuthUser>
  signUp(email: string, password: string, name: string): Promise<AuthUser | null>
  updateProfile(name: string): Promise<AuthUser>
  uploadAvatar(file: File, options?: AvatarUploadOptions): Promise<AuthUser>
  deleteAvatar(): Promise<AuthUser>
  changePassword(currentPassword: string, newPassword: string): Promise<void>
  signOut(): Promise<void>
  subscribe(listener: (user: AuthUser | null) => void): { unsubscribe: () => void }
}
