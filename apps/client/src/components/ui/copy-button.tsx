import { useCopyText } from '@/libs/hooks/use-copy-text'
import type { ComponentProps, RefObject } from 'react'
import { CheckIcon, CopyIcon, TextSelect } from 'lucide-react'
import { AnimatePresence, motion } from 'framer-motion'
import { Button } from '@/components/ui/button'
import { CopySelectionDialog, CopySelectionHint } from './copy-selection'

type ButtonProps = ComponentProps<typeof Button>

export interface CopyButtonProps extends Omit<ButtonProps, 'onCopy' | 'onClick'> {
  content: string
  delay?: number
  onCopy?: (content: string) => undefined | boolean
  isCopied?: boolean
  onCopyChange?: (isCopied: boolean) => void
  onClick?: ButtonProps['onClick']
  selectTarget?: RefObject<HTMLElement | null>
  selectionLabel?: string
  selectLabel?: string
  selectionTitle?: string
  hintClassName?: string
  copiedLabel?: string
  onSelect?: () => void
}

export function CopyButton({
  content, delay, onClick, onCopy, isCopied, onCopyChange, size = 'icon', children,
  selectTarget, selectionLabel = 'text', selectLabel = 'Select text', selectionTitle = selectLabel,
  hintClassName, copiedLabel, onSelect, ...props
}: CopyButtonProps) {
  const control = useCopyText({ target: selectTarget, delay, onCopyChange, onSelect })
  const copied = !control.selectMode && (isCopied ?? control.copied)
  const Icon = control.selectMode ? TextSelect : copied ? CheckIcon : CopyIcon

  function handleClick(event: Parameters<NonNullable<ButtonProps['onClick']>>[0]) {
    onClick?.(event)
    if (event.defaultPrevented || (copied && !copiedLabel) || !content || onCopy?.(content) === false) return
    void control.copy(content)
  }

  return <>
    <Button type="button" {...props} size={size} data-slot="copy-button" data-copied={copied || undefined} onClick={handleClick}
      aria-label={control.selectMode ? selectLabel : copied && copiedLabel ? copiedLabel : props['aria-label']}
      title={control.selectMode ? selectLabel : props.title}>
      <AnimatePresence mode="wait" initial={false}>
        <motion.span key={Icon === TextSelect ? 'select' : copied ? 'check' : 'copy'} data-slot="copy-button-icon" initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }} transition={{ duration: 0.15 }}>
          <Icon aria-hidden="true" />
        </motion.span>
      </AnimatePresence>
      {children && (control.selectMode ? selectLabel : copied ? copiedLabel ?? children : children)}
    </Button>
    <CopySelectionHint label={selectionLabel} selected={control.selected} className={hintClassName} />
    {control.dialogValue !== null && <CopySelectionDialog value={control.dialogValue} title={selectionTitle} label={selectionLabel} onClose={control.closeDialog} />}
  </>
}

export default CopyButton
