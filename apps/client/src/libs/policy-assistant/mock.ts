import i18n from '@/libs/i18n'
import type { PolicyDraftInput } from '@/libs/policies'

// The approved starters exist in English and Thai: match both so a translated starter still maps to its topic.
const policyTopics = [
  [/security incident|incident response|incident handling|เหตุการณ์ด้านความปลอดภัย|การตอบสนองต่อเหตุการณ์/i, 'assistant.draft.topics.securityIncidents'],
  [/accessible|accessibility|wcag|เข้าถึงได้/i, 'assistant.draft.topics.accessibility'],
  [/customer data|personal data|privacy|gdpr|ข้อมูลลูกค้า|ข้อมูลส่วนบุคคล|ความเป็นส่วนตัว/i, 'assistant.draft.topics.customerData'],
  [/secure code|code review|ตรวจสอบโค้ด|โค้ดอย่างปลอดภัย/i, 'assistant.draft.topics.secureCode'],
  [/production deployment|release management|software release|การจัดการการเผยแพร่/i, 'assistant.draft.topics.releaseManagement'],
] as const satisfies ReadonlyArray<readonly [RegExp, string]>

export function generateMockPolicy(prompt: string, language?: string): PolicyDraftInput {
  const t = i18n.getFixedT<'policies'>(language ?? i18n.language, 'policies')
  const cleanPrompt = prompt.trim().replace(/\s+/g, ' ')
  const topic = cleanPrompt.split(/[.!?]/)[0].replace(/^(?:please\s+)?(?:(?:create|draft|write)\s+)?(?:(?:a|an|the)\s+)?(?:(?:policy|process|guidelines?|standard|rules?)\s+(?:for|on|about|to)\s+)?/i, '').trim()
  const knownTopic = policyTopics.find(([pattern]) => pattern.test(cleanPrompt))?.[1]
  const knownTitle = knownTopic ? t(knownTopic) : undefined
  const titleTopic = knownTitle || (topic.length > 42 ? `${topic.slice(0, 39).trimEnd()}…` : topic)
  const cleanedTitle = `${titleTopic.charAt(0).toLocaleUpperCase()}${titleTopic.slice(1).replace(/[,:;]+$/, '')}`
  const name = t('assistant.draft.nameTemplate', { topic: cleanedTitle }).replace(/\s+/g, ' ').slice(0, 80)
  return {
    name,
    description: t('assistant.draft.summaryTemplate', { topic: topic.toLocaleLowerCase().replace(/[.!?]+$/, '') }),
    labels: [], status: 'draft', effectiveFrom: null, effectiveUntil: null,
  }
}

