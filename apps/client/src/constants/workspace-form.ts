/** Field copy shared by first-run setup and the workspace picker. */
export const WORKSPACE_NAME_PLACEHOLDER = 'e.g. Acme Security'
export const WORKSPACE_NAME_HINT = 'Usually your company or team name. You can change it later in Settings.'
// Shows the shape of a code without looking like one that could be real.
export const JOIN_CODE_PLACEHOLDER = 'PD-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX'
export const JOIN_CODE_HINT = 'The workspace owner can create one in Workspace settings, under Members.'

/** The Join with code form (dialog on desktop, sheet on phones). */
export const JOIN_FORM_HINT = 'Codes start with PD- and expire after 1, 7 or 30 days.'
export const JOIN_FORM_DESCRIPTION = 'Enter the code a workspace owner shared with you.'
export const JOIN_FORM_MESSAGES = {
  short: 'This code is too short. Check you copied all of it.',
  long: 'This code is too long. Check for extra characters.',
  characters: 'Codes use only the numbers 0–9 and the letters A–F. Check for a typo.',
  'not-working': 'This code isn’t working. It may have expired or been turned off. Ask for a new one.',
  'already-member': 'You’re already in this workspace. It’s in your list.',
  'access-off': 'Your access to this workspace was turned off. Ask its owner to restore it.',
  invalid: 'Enter a valid workspace join code.',
  network: 'Couldn’t reach Zentra. Check your connection and try again.',
} as const
