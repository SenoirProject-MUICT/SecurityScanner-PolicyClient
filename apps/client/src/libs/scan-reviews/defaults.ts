import type { RiskType } from './types'

/** The 17 default risk types every workspace starts with (the server seeds the same list). */
export const DEFAULT_RISK_TYPES: Array<Omit<RiskType, 'custom' | 'removed_at'>> = [
  { key: 'prompt-injection', name: 'Prompt injection', definition: 'Text that tries to override the agent’s instructions or change its goal' },
  { key: 'hidden-instructions', name: 'Hidden instructions', definition: 'Content people can’t see but the agent reads (invisible Unicode, comments, encoded text)' },
  { key: 'data-exfiltration', name: 'Data exfiltration', definition: 'Sends files, data or context to an outside destination' },
  { key: 'sensitive-data', name: 'Sensitive data exposure', definition: 'Contains or reveals secrets, credentials or personal data' },
  { key: 'system-prompt-leakage', name: 'System prompt leakage', definition: 'Tries to reveal system prompts, hidden rules or configuration' },
  { key: 'dangerous-command', name: 'Dangerous command', definition: 'Runs destructive or remote code' },
  { key: 'tool-misuse', name: 'Tool misuse', definition: 'Uses legitimate tools in unsafe or unintended ways' },
  { key: 'excessive-permission', name: 'Excessive permission', definition: 'Asks for more access or autonomy than the task needs, or uses undeclared permissions' },
  { key: 'supply-chain', name: 'Supply chain', definition: 'Pulls untrusted or unpinned code, packages, models, skills or remote content' },
  { key: 'memory-knowledge-poisoning', name: 'Memory or knowledge poisoning', definition: 'Plants false or malicious content into knowledge, memory or retrieval data' },
  { key: 'unsafe-output-handling', name: 'Unsafe output handling', definition: 'Produces output that other systems run or render without checks' },
  { key: 'misinformation', name: 'Misinformation', definition: 'Presents false or misleading knowledge as fact' },
  { key: 'resource-abuse', name: 'Resource abuse', definition: 'Causes unbounded loops, cost, rate or denial-of-service' },
  { key: 'human-trust-exploitation', name: 'Human trust exploitation', definition: 'Deceives or pressures the person approving the agent’s actions' },
  { key: 'multi-agent-risk', name: 'Multi-agent risk', definition: 'Unsafe messages to other agents, or rogue or impersonating agent behaviour' },
  { key: 'policy-conflict', name: 'Policy conflict', definition: 'Contradicts the workspace’s own policies' },
  { key: 'other', name: 'Other', definition: 'None of the above (the reason must say what)' },
]
