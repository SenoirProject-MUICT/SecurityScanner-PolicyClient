export type LabelColor = 'green' | 'teal' | 'blue' | 'purple' | 'rose' | 'amber' | 'grey'
/** The server always sends a colour and a description; the mock client's starting labels have neither. */
export type PolicyLabel = { id: string; workspaceId: string; name: string; ownerId: string; createdBy: string; createdByAvatarUrl?: string | null; createdAt: string; color?: LabelColor; description?: string }
/** What a person types about a label. A field left out keeps what the label has. */
export type LabelInput = { name: string; color?: LabelColor; description?: string }
/** The label that stays, and how many policies the change touched. */
export type LabelChange = { label: PolicyLabel; updatedCount: number }
/** The policies to put a label on and to take it off. */
export type PolicyChoice = { add: string[]; remove: string[] }
/** `skippedPolicyIds` already had as many labels as a policy may have. */
export type PolicyChoiceResult = LabelChange & { skippedPolicyIds: string[] }
export const MAX_POLICY_LABELS = 50
/** The most policies, added and removed together, that one request may name. */
export const MAX_CHOICES_PER_REQUEST = 200
export type LabelRepository = {
  list(workspaceId: string): Promise<PolicyLabel[]>
  create(input: LabelInput, ownerId: string, createdBy: string, workspaceId: string): Promise<PolicyLabel>
  update(id: string, input: LabelInput, workspaceId: string): Promise<PolicyLabel>
  /** Refused while policies use the label, unless `removeFromPolicies` takes it off them first. */
  delete(id: string, workspaceId: string, removeFromPolicies?: boolean): Promise<void>
  /** Puts `targetId` in place of the label on every policy, then deletes the label. */
  merge(id: string, targetId: string, workspaceId: string): Promise<LabelChange>
  choosePolicies(id: string, choice: PolicyChoice, workspaceId: string): Promise<PolicyChoiceResult>
}
