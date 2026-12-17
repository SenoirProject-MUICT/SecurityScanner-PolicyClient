export type SetupState = 'required' | 'done'
/** Returned by POST /setup/verify-code, only for a valid code. */
export type VerifyCodeResult = { hasAccounts: boolean }
export type PlatformMe = { isPlatformOwner: boolean; setupCompleted: boolean }
export type ClaimResult = PlatformMe
export type GithubSource = 'in_app' | 'server_settings' | null
export type GithubSetupStatus = { configured: boolean; source: GithubSource }
export type PlatformGithubInput = { target: 'personal' | 'organization'; organization?: string }
/** A 409 from the manifest endpoint: an App already exists (made in the app, or set by the server). */
export type PlatformGithubStart =
  | { kind: 'form'; postUrl: string; manifest: string }
  | { kind: 'connected'; source: GithubSource }
  | { kind: 'exists'; source: GithubSource }

export type SetupService = {
  getState(): Promise<SetupState>
  verifyCode(code: string): Promise<VerifyCodeResult>
  claim(code: string): Promise<ClaimResult>
  getMe(): Promise<PlatformMe>
  getGithubStatus(): Promise<GithubSetupStatus>
  startGithub(input: PlatformGithubInput): Promise<PlatformGithubStart>
}
