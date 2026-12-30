import { createHash } from 'node:crypto';
import { scanCellForPii } from '@/lib/imports/piiGuard';
import type { NormalizedImportTalent } from '@/lib/imports/schemas';

const SCRIPT_BLOCK_RE = /<script\b[^>]*>[\s\S]*?<\/script\s*>/gi;
const STYLE_BLOCK_RE = /<style\b[^>]*>[\s\S]*?<\/style\s*>/gi;
const HTML_TAG_RE = /<[^>]*>/g;
const ZERO_WIDTH_AND_BIDI_RE = /[\u200B-\u200F\u202A-\u202E\uFEFF]/g;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const NEUTRAL_UPLOAD_FILENAME = 'upload.csv';

export function stripHtmlAndControlChars(value: string): string {
  return value
    .normalize('NFC')
    .replace(SCRIPT_BLOCK_RE, ' ')
    .replace(STYLE_BLOCK_RE, ' ')
    .replace(HTML_TAG_RE, ' ')
    .replace(ZERO_WIDTH_AND_BIDI_RE, '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function neutralizeFormula(value: string): string {
  const trimmedStart = value.replace(/^ +/, '');
  if (FORMULA_PREFIX_RE.test(trimmedStart)) {
    return `'${value}`;
  }
  return value;
}

const SENIORITY_ALIASES: Record<string, 'junior' | 'pleno' | 'senior' | 'staff'> = {
  jr: 'junior',
  junior: 'junior',
  entry: 'junior',
  'entry level': 'junior',
  estagiario: 'junior',
  estagio: 'junior',
  intern: 'junior',
  trainee: 'junior',
  pl: 'pleno',
  pleno: 'pleno',
  mid: 'pleno',
  'mid level': 'pleno',
  midlevel: 'pleno',
  intermediario: 'pleno',
  sr: 'senior',
  senior: 'senior',
  experiente: 'senior',
  staff: 'staff',
  principal: 'staff',
  lead: 'staff',
  'tech lead': 'staff',
  especialista: 'staff',
  specialist: 'staff',
};

export function normalizeSeniority(value: string): 'junior' | 'pleno' | 'senior' | 'staff' | null {
  const cleaned = stripHtmlAndControlChars(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[-._]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) {
    return null;
  }

  return Object.prototype.hasOwnProperty.call(SENIORITY_ALIASES, cleaned)
    ? SENIORITY_ALIASES[cleaned]
    : null;
}

export function normalizeList(value: string, maxItems = 32): string[] {
  const cap = Math.min(Math.max(0, maxItems), 32);
  if (cap === 0) {
    return [];
  }

  const seen = new Set<string>();
  const result: string[] = [];

  for (const rawPart of value.split(/[,;|]/)) {
    const cleaned = stripHtmlAndControlChars(rawPart).slice(0, 80).trim();
    if (!cleaned) {
      continue;
    }
    const key = cleaned.toLocaleLowerCase('pt-BR');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(cleaned);
    if (result.length >= cap) {
      break;
    }
  }

  return result;
}

export function sanitizeFilename(_filename: string): string {
  return NEUTRAL_UPLOAD_FILENAME;
}

export function computeCanonicalContentHash(talent: NormalizedImportTalent): string {
  const canonical = {
    display_name: talent.display_name,
    role: talent.role,
    seniority: talent.seniority,
    skills: [...talent.skills].sort((a, b) => a.localeCompare(b, 'en')),
    domains: [...talent.domains].sort((a, b) => a.localeCompare(b, 'en')),
    summary: talent.summary,
    availability: talent.availability,
    location: talent.location,
  };
  return createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex');
}

export function normalizeExternalId(value: string): string | null {
  const cleaned = stripHtmlAndControlChars(value).trim();
  if (!cleaned || cleaned.length > 128) {
    return null;
  }
  if (scanCellForPii(cleaned).length > 0) {
    return null;
  }
  return cleaned;
}
