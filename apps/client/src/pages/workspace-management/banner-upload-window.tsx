/** The picture upload window set up for the workspace banner. Loaded only when it is first needed. */
import { useId, type ReactNode, type RefObject } from 'react'
import { Check, ChevronsUpDown, Ellipsis } from 'lucide-react'
import { toast } from 'sonner'
import { BannerImage } from '@/components/banner-image'
import { PictureUploadWindow, type PictureKind, type PreviewContext } from '@/components/picture-upload/picture-upload-window'
import { Avatar, type AvatarSize } from '@/components/ui/avatar'
import { bannerIcon } from '@/libs/picture'
import { countLabel, displayWorkspaceName, type WorkspaceOption } from '@/libs/workspaces'
import { useWorkspaces } from '@/libs/workspaces/hooks'
import './banner-upload.css'

/** Zentra saves the wide picture up to 1200 wide and the small one at 192 × 192, so up to twice that is sent. */
const WORKSPACE_BANNER: PictureKind = {
  title: 'Workspace banner',
  saveLabel: 'Save banner',
  minimum: { width: 600, height: 260 },
  className: 'pic-banner',
  frames: [
    { key: 'wide', name: 'Wide frame', label: 'Wide', shownOn: 'Shown on the All workspaces page and in settings.', shape: 'rect', margin: { desktop: 20, phone: 8 }, output: { width: 2400, height: 1050 }, sharp: { width: 600, height: 260 } },
    { key: 'icon', name: 'Small frame', label: 'Small', shownOn: 'Shown in the sidebar, in menus and on phones.', shape: 'square', follows: 'wide', margin: { desktop: 8, phone: 7 }, output: { width: 384, height: 384 }, sharp: { width: 192, height: 192 } },
  ],
}

function Cover({ draw }: { draw: PreviewContext['draw'] }) {
  return <span className="pic-cover" aria-hidden="true">{draw(360, 158, 'wide')}</span>
}

/** The real workspace picture shape, filled with the small frame. */
function Square({ draw, size }: { draw: PreviewContext['draw']; size: AvatarSize }) {
  return <span className={`ui-avatar ui-avatar-workspace ui-avatar-${size}`} aria-hidden="true">{draw(size, size, 'icon')}</span>
}

function Preview({ label, className, hideLabel = false, children }: { label: string; className?: string; hideLabel?: boolean; children: ReactNode }) {
  const id = useId()
  return <div role="group" aria-labelledby={id} className={className}>
    <p id={id} className={hideLabel ? 'sr-only' : 'pic-preview-label'}>{label}</p>
    {children}
  </div>
}

function Previews({ workspace, other, draw, phone, transparent, frame }: PreviewContext & { workspace: WorkspaceOption; other?: WorkspaceOption }) {
  const name = displayWorkspaceName(workspace.name)
  const members = countLabel(workspace.memberCount, 'member', 'members')
  const policies = countLabel(workspace.policyCount, 'policy', 'policies')
  const row = (size: AvatarSize, detail: string) => <div className="pic-person"><Square draw={draw} size={size} /><div><strong>{name}</strong><small>{detail}</small></div></div>
  if (transparent) {
    return <div className="pic-swatches">
      {(['Light', 'Dark'] as const).map((theme) => <Preview key={theme} label={theme} hideLabel className={`pic-swatch pic-swatch-${theme.toLowerCase()}`}>
        {(!phone || frame === 'wide') && <Cover draw={draw} />}
        {(!phone || frame !== 'wide') && <div className="pic-person"><Square draw={draw} size={phone ? 40 : 24} /><div><strong>{name}</strong><small>{theme}</small></div></div>}
      </Preview>)}
    </div>
  }
  if (phone) {
    return frame === 'wide'
      ? <Preview label="On All workspaces" className="pic-solo"><Cover draw={draw} /></Preview>
      : <Preview label="In your workspace list">
        <div className="pic-row">{row(40, `Owner · ${members} · ${policies}`)}<Ellipsis aria-hidden="true" /></div>
      </Preview>
  }
  return <>
    <Preview label="On All workspaces">
      <div className="pic-card">
        <Cover draw={draw} />
        <div><strong>{name}</strong><span>Owner</span><small>{members} · {policies}</small></div>
      </div>
    </Preview>
    <Preview label="In the sidebar">
      <div className="pic-row">{row(32, `Owner · ${members}`)}<ChevronsUpDown aria-hidden="true" /></div>
    </Preview>
    <Preview label="In the workspace menu">
      <div className="pic-menu">
        <div className="pic-menu-row" data-current=""><Square draw={draw} size={24} /><span>{name}</span><Check aria-hidden="true" /></div>
        {other && <div className="pic-menu-row"><Avatar name={other.name} src={bannerIcon(other)} shape="workspace" size={24} /><span>{displayWorkspaceName(other.name)}</span></div>}
      </div>
    </Preview>
  </>
}

export default function BannerUploadWindow({ workspace, open, initialFiles, onOpenChange, returnFocus }: {
  workspace: WorkspaceOption
  open: boolean
  initialFiles: File[]
  onOpenChange: (open: boolean) => void
  returnFocus: RefObject<HTMLElement | null>
}) {
  const { workspaces, uploadBanner } = useWorkspaces()
  const other = workspaces.find((item) => item.id !== workspace.id)
  return <PictureUploadWindow
    kind={WORKSPACE_BANNER}
    open={open}
    initialFiles={initialFiles}
    onOpenChange={onOpenChange}
    returnFocus={returnFocus}
    placeholder={<span className="pic-cover pic-cover-place"><BannerImage name={workspace.name} src={workspace.bannerUrl} placeholder={workspace.bannerPlaceholder} initialsClassName="pic-cover-initials" priority /></span>}
    previews={(context) => <Previews workspace={workspace} other={other} {...context} />}
    onSave={async (files, options) => {
      await uploadBanner(workspace.id, { wide: files.wide, icon: files.icon }, options)
      toast.success('Banner updated')
    }}
  />
}
