export type LabelColor = 'green' | 'teal' | 'blue' | 'purple' | 'rose' | 'amber' | 'grey'
/** The server always sends a colour and a description; the mock client's starting labels have neither. */
export type PolicyLabel = { id: string; workspaceId: string; name: string; ownerId: string; createdBy: string; createdByAvatarUrl?: string | null; createdAt: string; color?: LabelColor; description?: string }
/** What a person types about a label. A field left out keeps what the label has. */
export type LabelInput = { name: string; color?: LabelColor; description?: string }
export type LabelRepository = {
  list(workspaceId: string): Promise<PolicyLabel[]>
  create(input: LabelInput, ownerId: string, createdBy: string, workspaceId: string): Promise<PolicyLabel>
  update(id: string, input: LabelInput, workspaceId: string): Promise<PolicyLabel>
  delete(id: string, workspaceId: string): Promise<void>
}
