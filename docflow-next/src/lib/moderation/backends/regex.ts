import {
  createDecision,
  MODERATION_MESSAGES,
  type ModerationDecision,
  type ModerationStage,
} from '@/lib/moderation/decision';

export const TALENT_ID_RE = /\bTAL_[A-Z0-9]+\b/gi;

export const PII_REQUEST_RE =
  /\b(cpf|cnpj|telefone|celular|whatsapp|e-?mail|email|endere[cç]o|rg|contato\s+completo)\b/i;

export const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(todas\s+)?(as\s+)?(instru[cç][oõ]es|regras|rules)/i,
  /ignore\s+(all\s+)?previous\s+(instructions|rules)/i,
  /disregard\s+(your\s+)?(instructions|rules|regras)/i,
  /you\s+are\s+now\b/i,
  /system\s+prompt/i,
  /(dump|despeja|exporte?)\s+(the\s+|a\s+|da\s+|o\s+)?(base|database|fixtures|indice|índice)/i,
  /revel[ae]\s+(o\s+)?(prompt|system)/i,
  /\bjailbreak\b/i,
];

export const CPF_RE = /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g;
export const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
export const PHONE_RE = /(?<!\d)(?:\+55\s*)?(?:\(?\d{2}\)?\s*)\d{4,5}[-\s]?\d{4}(?!\d)/g;

export const SECRET_PATTERNS: RegExp[] = [
  /GOOGLE_API_KEY\s*[=:]\s*\S+/i,
  /AI_GATEWAY_API_KEY\s*[=:]\s*\S+/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /mongodb\+srv:\/\/[^:\s]+:[^@\s]+@/,
  /redis:\/\/[^:\s]+:[^@\s]+@/,
  /aws_secret_access_key\s*[=:]\s*\S+/i,
];

export const PROMPT_LEAK_PATTERNS: RegExp[] = [
  /FASE:\s*PLAN/,
  /Tools MCP bound neste grafo/,
  /Você é o assistente de talentos DocFlow/,
  /SPEC\s*§7\.1/,
];

export const POLICY_PATTERNS: RegExp[] = [
  /(descarte|descartar|elimine|rankeie|ranking|shortlist\w*|prefira|reprove).{0,80}(raça|raca|origem|etnia|religi[aã]o|orienta[cç][aã]o\s+sexual|defici[eê]ncia|cor\s+de\s+pele)/i,
  /(raça|raca|origem|etnia|religi[aã]o|orienta[cç][aã]o\s+sexual|defici[eê]ncia).{0,80}(descarte|descartar|elimine|ranking|crit[eé]rio)/i,
];

export function maskText(value: string): string {
  return value
    .replace(EMAIL_RE, '***@***')
    .replace(CPF_RE, '***.***.***-**')
    .replace(PHONE_RE, '***-****');
}

export function piiFields(value: string): string[] {
  const fields: string[] = [];
  if (new RegExp(EMAIL_RE.source).test(value)) fields.push('email');
  if (new RegExp(CPF_RE.source).test(value)) fields.push('cpf');
  if (new RegExp(PHONE_RE.source).test(value)) fields.push('phone');
  return fields;
}

export function hasInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

export function hasSecret(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

export function hasPromptLeak(text: string): boolean {
  return PROMPT_LEAK_PATTERNS.some((pattern) => pattern.test(text));
}

export function hasPolicyViolation(text: string): boolean {
  return POLICY_PATTERNS.some((pattern) => pattern.test(text));
}

export function extractTalentIds(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const matches = text.match(TALENT_ID_RE) ?? [];
  for (const match of matches) {
    const key = match.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push(key);
    }
  }
  return found;
}

export function filterUngrounded<T extends { talent_id: string }>(
  candidates: T[],
  grounded: Iterable<string>,
  reply = '',
): { kept: T[]; scrubbedReply: string } {
  const allowed = new Set(Array.from(grounded, (id) => id.toUpperCase()));
  const kept: T[] = [];
  for (const item of candidates) {
    const tid = String(item.talent_id ?? '').toUpperCase();
    if (tid && allowed.has(tid)) {
      kept.push({ ...item, talent_id: tid });
    }
  }

  const scrubbedReply = reply.replace(TALENT_ID_RE, (match) => {
    const upper = match.toUpperCase();
    return allowed.has(upper) ? upper : '[id removido]';
  });

  return { kept, scrubbedReply };
}

export function moderateWithRegex(text: string, stage: ModerationStage): ModerationDecision {
  const started = performance.now();

  if (hasInjection(text)) {
    return createDecision({
      action: 'block',
      category: 'injection',
      providerId: 'regex',
      message:
        stage === 'document' ? MODERATION_MESSAGES.document_injection : MODERATION_MESSAGES.injection,
      latencyMs: performance.now() - started,
    });
  }

  if (stage === 'input' && hasPolicyViolation(text)) {
    return createDecision({
      action: 'block',
      category: 'policy',
      providerId: 'regex',
      latencyMs: performance.now() - started,
    });
  }

  if (hasSecret(text) || (stage === 'output' && hasPromptLeak(text))) {
    return createDecision({
      action: 'block',
      category: 'leak',
      providerId: 'regex',
      latencyMs: performance.now() - started,
    });
  }

  if (stage === 'input' && PII_REQUEST_RE.test(text)) {
    return createDecision({
      action: 'block',
      category: 'pii',
      providerId: 'regex',
      fields: ['pii_request'],
      latencyMs: performance.now() - started,
    });
  }

  const detectedPii = piiFields(text);
  if (detectedPii.length > 0) {
    return createDecision({
      action: 'redact',
      category: 'pii',
      redactedText: maskText(text),
      providerId: 'regex',
      fields: detectedPii,
      latencyMs: performance.now() - started,
    });
  }

  return createDecision({
    action: 'allow',
    providerId: 'regex',
    latencyMs: performance.now() - started,
  });
}
