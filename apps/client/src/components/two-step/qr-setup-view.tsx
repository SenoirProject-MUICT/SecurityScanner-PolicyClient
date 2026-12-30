import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { encodeQrMatrix, qrMatrixToSvgPath } from '@/libs/two-step/qr'
import { formatSetupKey, normalizeTotpCode } from '@/libs/two-step/format'
import './two-step.css'

type QrSetupViewProps = {
  otpauthUri: string
  secret: string
  code: string
  onCodeChange: (value: string) => void
  codeError?: string | null
  description?: string
  inputId?: string
  autoFocus?: boolean
  disabled?: boolean
}

export function QrSetupView({
  otpauthUri,
  secret,
  code,
  onCodeChange,
  codeError,
  description,
  inputId = 'mfa-setup-code',
  autoFocus = false,
  disabled = false,
}: QrSetupViewProps) {
  const { t } = useTranslation('settings')
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)

  const qrSvg = useMemo(() => {
    try {
      const matrix = encodeQrMatrix(otpauthUri)
      return qrMatrixToSvgPath(matrix)
    } catch {
      return null
    }
  }, [otpauthUri])

  const formattedKey = formatSetupKey(secret)

  async function handleCopyKey() {
    setCopyFailed(false)
    try {
      await navigator.clipboard.writeText(secret.replace(/\s+/g, ''))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopyFailed(true)
    }
  }

  return (
    <div className="mfa-qr-block">
      <p className="mfa-dialog-note">{description ?? t('twoStep.setup.scanDescription')}</p>
      {qrSvg && (
        <div className="mfa-qr-frame">
          <svg
            role="img"
            aria-label={t('twoStep.setup.qrAria')}
            viewBox={qrSvg.viewBox}
            shapeRendering="crispEdges"
          >
            <rect width="100%" height="100%" fill="#ffffff" />
            <path d={qrSvg.path} fill="#111111" />
          </svg>
        </div>
      )}
      <div className="mfa-key-row">
        <div>
          <span className="mfa-key-label">{t('twoStep.setup.manualKeyLabel')}</span>
          <code className="mfa-mono">{formattedKey}</code>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void handleCopyKey()}>
          {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
          {copied ? t('twoStep.copied') : t('twoStep.setup.copyKey')}
        </Button>
      </div>
      {copyFailed && <p className="mfa-dialog-note" role="status">{t('twoStep.copyFallback')}</p>}
      <Field data-invalid={Boolean(codeError) || undefined}>
        <FieldLabel htmlFor={inputId}>{t('twoStep.codeLabel')}</FieldLabel>
        <Input
          id={inputId}
          className="mfa-code-input"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          placeholder="000000"
          value={code}
          autoFocus={autoFocus}
          disabled={disabled}
          aria-invalid={Boolean(codeError)}
          aria-describedby={codeError ? `${inputId}-error` : undefined}
          onChange={(event) => onCodeChange(normalizeTotpCode(event.target.value))}
        />
        {codeError && <FieldError id={`${inputId}-error`}>{codeError}</FieldError>}
      </Field>
    </div>
  )
}
