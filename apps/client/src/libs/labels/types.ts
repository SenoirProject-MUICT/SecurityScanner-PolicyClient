export type LabelColor = 'green' | 'teal' | 'blue' | 'purple' | 'rose' | 'amber' | 'grey'
/** The server always sends a colour and a description; the mock client does not store them. */
export type PolicyLabel = { id: string; workspaceId: string; name: string; ownerId: string; createdBy: string; createdByAvatarUrl?: string | null; createdAt: string; color?: LabelColor; description?: string }
export type LabelRepository = {
  list(workspaceId: string): Promise<PolicyLabel[]>
  create(name: string, ownerId: string, createdBy: string, workspaceId: string): Promise<PolicyLabel>
  update(id: string, name: string, workspaceId: string): Promise<PolicyLabel>
  delete(id: string, workspaceId: string): Promise<void>
}
