/* eslint react-refresh/only-export-components: off -- gallery stories are never hot reloaded */
import { FileTextIcon, HomeIcon, TagIcon, UsersIcon } from 'lucide-react'
import { Breadcrumb, BreadcrumbEllipsis, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarMenuSkeleton, SidebarProvider } from '@/components/ui/sidebar'

function Breadcrumbs() {
  return <Breadcrumb>
    <BreadcrumbList>
      <BreadcrumbItem><BreadcrumbLink href="#">Workspace</BreadcrumbLink></BreadcrumbItem>
      <BreadcrumbSeparator />
      <BreadcrumbItem><BreadcrumbEllipsis /></BreadcrumbItem>
      <BreadcrumbSeparator />
      <BreadcrumbItem><BreadcrumbLink href="#">Policies</BreadcrumbLink></BreadcrumbItem>
      <BreadcrumbSeparator />
      <BreadcrumbItem><BreadcrumbPage>Secure code review</BreadcrumbPage></BreadcrumbItem>
    </BreadcrumbList>
  </Breadcrumb>
}

const items = [{ label: 'Overview', icon: HomeIcon }, { label: 'Policies', icon: FileTextIcon }, { label: 'Labels', icon: TagIcon }, { label: 'Team', icon: UsersIcon }]

/** The plain primitive; the app's own sidebar is covered by the page screenshots. */
function Sidebars() {
  return <SidebarProvider style={{ minHeight: 360 }}>
    <Sidebar collapsible="none" style={{ height: 360 }}>
      <SidebarHeader>Zentra</SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Workspace</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {items.map(({ label, icon: Icon }) => <SidebarMenuItem key={label}>
                <SidebarMenuButton isActive={label === 'Policies'}><Icon /><span>{label}</span></SidebarMenuButton>
                {label === 'Policies' && <SidebarMenuBadge>3</SidebarMenuBadge>}
              </SidebarMenuItem>)}
              <SidebarMenuItem><SidebarMenuSkeleton showIcon /></SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>Alex Morgan</SidebarFooter>
    </Sidebar>
  </SidebarProvider>
}

export const navigationStories = { breadcrumb: Breadcrumbs, sidebar: Sidebars }
