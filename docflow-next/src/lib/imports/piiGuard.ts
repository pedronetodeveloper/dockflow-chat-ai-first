import { DANGEROUS_PROTO_KEYS } from '@/lib/imports/schemas';
import { moderate } from '@/lib/moderation';
import { piiFields } from '@/lib/moderation/backends/regex';

export const PII_HEADER_TOKENS = new Set<string>([
  'cpf',
  'rg',
  'cnpj',
  'email',
  'e_mail',
  'mail',
  'telefone',
  'tel',
  'celular',
  'cel',
  'phone',
  'mobile',
  'whatsapp',
  'zap',
  'endereco',
  'logradouro',
  'rua',
  'avenida',
  'cep',
  'zip',
  'zip_code',
  'postal_code',
  'data_nascimento',
  'nascimento',
  'birth',
  'birthdate',
  'birth_date',
  'dob',
  'ssn',
  'passaporte',
  'passport',
  'mae',
  'pai',
  'ctps',
  'pis',
  'titulo_eleitor',
  'cnh',
]);

export const PROTECTED_ATTRIBUTE_HEADER_TOKENS = new Set<string>([
  'genero',
  'gender',
  'sexo',
  'sex',
  'raca',
  'race',
  'cor',
  'etnia',
  'ethnicity',
  'idade',
  'age',
  'religiao',
  'religion',
  'deficiencia',
  'pcd',
  'disability',
  'estado_civil',
  'marital_status',
  'orientacao_sexual',
  'sexual_orientation',
  'nacionalidade',
  'national_origin',
  'partido',
  'political_belief',
  'gestante',
  'pregnant',
  'bairro',
  'neighborhood',
]);

const PII_PHRASES = [
  'e_mail',
  'zip_code',
  'postal_code',
  'data_nascimento',
  'data_de_nascimento',
  'birth_date',
  'titulo_eleitor',
  'titulo_de_eleitor',
];

export const PROTECTED_PHRASES = [
  'estado_civil',
  'marital_status',
  'orientacao_sexual',
  'sexual_orientation',
  'national_origin',
  'political_belief',
] as const;

export function normalizeHeaderKey(header: string): string {
  return header
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function hasPhraseToken(normalized: string, phrases: readonly string[]): boolean {
  for (const phrase of phrases) {
    if (
      normalized === phrase ||
      normalized.startsWith(`${phrase}_`) ||
      normalized.endsWith(`_${phrase}`) ||
      normalized.includes(`_${phrase}_`)
    ) {
      return true;
    }
  }
  return false;
}

export type HeaderBlockReason = 'pii_header' | 'protected_attribute_header' | 'forbidden_header';

export function classifyHeaderBlock(header: string): {
  blocked: boolean;
  reason: HeaderBlockReason | null;
} {
  const rawKey = header.trim().toLowerCase();
  const normalized = normalizeHeaderKey(header);

  if (DANGEROUS_PROTO_KEYS.has(rawKey) || DANGEROUS_PROTO_KEYS.has(normalized)) {
    return { blocked: true, reason: 'forbidden_header' };
  }

  if (
    normalized === 'end' ||
    PII_HEADER_TOKENS.has(normalized) ||
    hasPhraseToken(normalized, PII_PHRASES)
  ) {
    return { blocked: true, reason: 'pii_header' };
  }

  if (
    PROTECTED_ATTRIBUTE_HEADER_TOKENS.has(normalized) ||
    hasPhraseToken(normalized, PROTECTED_PHRASES)
  ) {
    return { blocked: true, reason: 'protected_attribute_header' };
  }

  const tokens = normalized.split('_').filter(Boolean);
  for (const token of tokens) {
    if (PII_HEADER_TOKENS.has(token)) {
      return { blocked: true, reason: 'pii_header' };
    }
    if (PROTECTED_ATTRIBUTE_HEADER_TOKENS.has(token)) {
      return { blocked: true, reason: 'protected_attribute_header' };
    }
  }

  return { blocked: false, reason: null };
}

export function isValidCpf(digits: string): boolean {
  if (!/^\d{11}$/.test(digits)) {
    return false;
  }
  if (/^(\d)\1{10}$/.test(digits)) {
    return false;
  }

  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    sum += Number.parseInt(digits[i], 10) * (10 - i);
  }
  let remainder = (sum * 10) % 11;
  if (remainder === 10) remainder = 0;
  if (remainder !== Number.parseInt(digits[9], 10)) {
    return false;
  }

  sum = 0;
  for (let i = 0; i < 10; i += 1) {
    sum += Number.parseInt(digits[i], 10) * (11 - i);
  }
  remainder = (sum * 10) % 11;
  if (remainder === 10) remainder = 0;
  return remainder === Number.parseInt(digits[10], 10);
}

const CNPJ_RE = /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/;
const RG_RE = /\b(?:rg[:\s]*)?\d{1,2}\.\d{3}\.\d{3}-[\dxX]\b/i;
const CEP_RE = /\b\d{5}-\d{3}\b/;
const STREET_ADDRESS_RE = /\b(?:rua|av\.?|avenida|alameda|travessa)\s+[^,\n]{3,}/i;
const BIRTHDATE_RE =
  /\b(?:nasc(?:imento|\.)?|dob|birth(?:date)?|data\s+de\s+nasc(?:imento|\.)?)[:\s]*\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/i;

export function scanCellForPii(value: string): string[] {
  if (!value) {
    return [];
  }

  const tags = new Set<string>();

  // Reuse moderation piiFields safely (it creates fresh non-global RegExps internally).
  const baseFields = piiFields(value);
  for (const field of baseFields) {
    if (field === 'email' || field === 'phone') {
      tags.add(field);
    }
  }

  // Flag formatted CPFs conservatively (even synthetic test CPFs) and validate raw 11-digit candidates via mod-11.
  const formattedCpfRe = /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/;
  if (formattedCpfRe.test(value)) {
    tags.add('cpf');
  } else {
    const rawCpfMatches = value.match(/\b\d{11}\b/g);
    if (rawCpfMatches?.some((candidate) => isValidCpf(candidate))) {
      tags.add('cpf');
    } else if (baseFields.includes('cpf')) {
      const mixedCandidates = value.match(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g) ?? [];
      for (const candidate of mixedCandidates) {
        const digits = candidate.replace(/\D/g, '');
        if (candidate.includes('.') || candidate.includes('-') || isValidCpf(digits)) {
          tags.add('cpf');
          break;
        }
      }
    }
  }

  if (CNPJ_RE.test(value)) {
    tags.add('cnpj');
  }
  if (RG_RE.test(value)) {
    tags.add('rg');
  }
  if (CEP_RE.test(value)) {
    tags.add('cep');
  }
  if (STREET_ADDRESS_RE.test(value)) {
    tags.add('address');
  }
  if (BIRTHDATE_RE.test(value)) {
    tags.add('birthdate');
  }

  return Array.from(tags);
}

export async function screenTextForInjection(
  fields: Record<string, string>,
): Promise<{ blocked: boolean; code: string | null }> {
  const parts: string[] = [];
  for (const value of Object.values(fields)) {
    const trimmed = value.trim();
    if (trimmed) {
      parts.push(trimmed);
    }
  }

  if (parts.length === 0) {
    return { blocked: false, code: null };
  }

  const decision = await moderate(parts.join('\n'), {
    stage: 'document',
    locale: 'pt-BR',
  });

  if (decision.action === 'block') {
    return {
      blocked: true,
      code: decision.code ?? 'content_policy_blocked',
    };
  }

  return { blocked: false, code: null };
}
