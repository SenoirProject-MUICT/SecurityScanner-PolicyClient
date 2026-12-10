/* eslint react-refresh/only-export-components: off -- gallery stories are never hot reloaded */
import { useEffect } from 'react'
import { toast } from 'sonner'
import { SettingsIcon, Trash2Icon } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogMedia, AlertDialogTitle, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuLinkItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Toaster } from '@/components/ui/sonner'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'

// Overlays start closed; the tests open them the way a user does.

function Dialogs() {
  return <Dialog>
    <DialogTrigger render={<Button variant="outline" />}>Open dialog</DialogTrigger>
    <DialogContent>
      <DialogHeader><DialogTitle>Create a policy</DialogTitle><DialogDescription>Give it a name your team will recognise.</DialogDescription></DialogHeader>
      <Input aria-label="Policy name" defaultValue="Access control" />
      <DialogFooter showCloseButton><Button>Create policy</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}

function AlertDialogs() {
  return <AlertDialog>
    <AlertDialogTrigger render={<Button variant="outline" />}>Open alert dialog</AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogMedia><Trash2Icon /></AlertDialogMedia>
        <AlertDialogTitle>Delete this policy?</AlertDialogTitle>
        <AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel><AlertDialogAction variant="destructive">Delete policy</AlertDialogAction></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

function Sheets() {
  return <Sheet>
    <SheetTrigger render={<Button variant="outline" />}>Open sheet</SheetTrigger>
    <SheetContent>
      <SheetHeader><SheetTitle>Filters</SheetTitle><SheetDescription>Narrow the list of policies.</SheetDescription></SheetHeader>
      <SheetFooter><Button>Apply</Button></SheetFooter>
    </SheetContent>
  </Sheet>
}

function Tooltips() {
  return <TooltipProvider>
    <div style={{ padding: '8px 120px 56px' }}>
      <Tooltip>
        <TooltipTrigger render={<Button variant="outline" />}>Hover me</TooltipTrigger>
        <TooltipContent>Copies the join code</TooltipContent>
      </Tooltip>
    </div>
  </TooltipProvider>
}

function Toasts() {
  useEffect(() => {
    // The toaster subscribes in its own effect, so wait a tick before publishing.
    const timer = window.setTimeout(() => {
      toast.success('Policy published', { duration: Infinity })
      toast.error('Could not connect GitHub', { description: 'The app lost permission to this repository.', duration: Infinity })
      toast.info('Sync started', { duration: Infinity })
    })
    return () => { window.clearTimeout(timer); toast.dismiss() }
  }, [])
  return <Toaster position="top-right" expand />
}

function DropdownMenus() {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="outline" />}>Open menu</DropdownMenuTrigger>
    <DropdownMenuContent>
      <DropdownMenuGroup><DropdownMenuLabel>Switch workspace</DropdownMenuLabel>
        <DropdownMenuRadioGroup value="acme">
          <DropdownMenuRadioItem value="acme">Acme Security</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="long">A workspace with a very long name that cannot fit on one line</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem><SettingsIcon aria-hidden="true" />Settings</DropdownMenuItem>
      <DropdownMenuLinkItem href="#">Manage workspaces</DropdownMenuLinkItem>
      <DropdownMenuItem disabled>Unavailable</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
}

function Popovers() {
  return <Popover>
    <PopoverTrigger render={<Button variant="outline" />}>Open popover</PopoverTrigger>
    <PopoverContent align="start">
      <PopoverHeader><PopoverTitle>Join codes</PopoverTitle><PopoverDescription>Anyone with an active code can join as a Member until it expires.</PopoverDescription></PopoverHeader>
      <Button size="sm">Create join code</Button>
    </PopoverContent>
  </Popover>
}

export const overlayStories = { 'dropdown-menu': DropdownMenus, popover: Popovers, dialog: Dialogs, 'alert-dialog': AlertDialogs, sheet: Sheets, tooltip: Tooltips, sonner: Toasts }
