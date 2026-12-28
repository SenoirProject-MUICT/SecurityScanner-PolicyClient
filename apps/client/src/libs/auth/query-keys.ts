export const authQueryKeys = {
  current: () => ['auth', 'current'] as const,
  capabilities: () => ['auth', 'capabilities'] as const,
  devices: (userId: string) => ['auth', 'devices', userId] as const,
}

export const authMutationKeys = {
  signIn: () => ['auth', 'sign-in'] as const,
  signUp: () => ['auth', 'sign-up'] as const,
  updateProfile: () => ['auth', 'profile'] as const,
  uploadAvatar: () => ['auth', 'avatar-upload'] as const,
  deleteAvatar: () => ['auth', 'avatar-delete'] as const,
  changePassword: () => ['auth', 'change-password'] as const,
  signOut: () => ['auth', 'sign-out'] as const,
}
