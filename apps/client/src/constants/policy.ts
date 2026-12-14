/**
 * Policy field limits. Keep these in one place: the editor's zod rule, the textarea
 * `maxLength`, the live counter and the paste notice all read the same number, so the
 * client can never let someone write a summary the form then refuses to publish.
 */
export const POLICY_SUMMARY_MAX_LENGTH = 500
export const POLICY_SUMMARY_WARNING_LENGTH = 450
export const POLICY_SUMMARY_ANNOUNCE_TEN_LEFT = 490
export const POLICY_NAME_MAX_LENGTH = 80
export const POLICY_NAME_COUNTER_FROM = 64
