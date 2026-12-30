import { isIP } from 'node:net';
import {
  normalizeHeaderKey,
  PROTECTED_ATTRIBUTE_HEADER_TOKENS,
  PROTECTED_PHRASES,
  scanCellForPii,
} from '@/lib/imports/piiGuard';
import {
  hasInjection,
  maskText,
  POLICY_PATTERNS,
} from '@/lib/moderation/backends/regex';
import {
  PipelineGuardrailError,
  PipelineValidationError,
} from '@/lib/pipeline/schemas';

const SCRIPT_OR_STYLE_BLOCK_RE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi;
const HTML_TAG_RE = /<[^>]*>/g;
const CONTROL_CHARS_EXCEPT_NEWLINE_TAB_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
const ZERO_WIDTH_AND_BIDI_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const CONTROL_CHAR_TEST_RE = /[\u0000-\u001F\u007F-\u009F]/;
const ZERO_WIDTH_AND_BIDI_TEST_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/;
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const ROOM_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9 _:-]{1,63}$/;
const SECRET_QUERY_PARAM_RE = /(?:^|_)(?:token|secret|password|pwd|passwd|api_key|apikey|access_token)(?:$|_)/;

const PII_SUGGESTION_PT =
  'Remova dados pessoais (CPF, CNPJ, RG, e-mail, telefone, endereço, CEP ou data de nascimento) deste campo.';
const PROTECTED_SUGGESTION_PT =
  'Use critérios objetivos e relacionados às competências da vaga.';
const INJECTION_SUGGESTION_PT = 'Texto bloqueado pelas políticas de segurança.';

export const DISCRIMINATORY_PHRASES = [
  'muito velho',
  'muito velha',
  'muito nova',
  'muito novo',
  'acima da idade',
  'idade avancada',
  'gestante',
  'gravida',
  'vai ter filhos',
  'maternidade',
  'licenca maternidade',
  'estado civil',
  'casada',
  'casado',
  'solteira',
  'solteiro',
  'raca',
  'etnia',
  'religiao',
  'orientacao sexual',
  'deficiencia',
  'pcd',
  'partido politico',
  'nacionalidade',
  'cor da pele',
] as const;

const EXTRA_PROTECTED_TOKENS = [
  'genero',
  'raca',
  'etnia',
  'religiao',
  'pcd',
  'deficiencia',
  'gestante',
  'gravida',
  'orientacao_sexual',
  'estado_civil',
] as const;

const PIPELINE_PROTECTED_TOKENS: ReadonlySet<string> = (() => {
  const tokens = new Set<string>(EXTRA_PROTECTED_TOKENS);
  for (const token of PROTECTED_ATTRIBUTE_HEADER_TOKENS) {
    if (token !== 'bairro' && token !== 'neighborhood') {
      tokens.add(token);
    }
  }
  return tokens;
})();

function normalizeForMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function collapseTagsForScan(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(SCRIPT_OR_STYLE_BLOCK_RE, '')
    .replace(HTML_TAG_RE, '')
    .replace(ZERO_WIDTH_AND_BIDI_RE, '')
    .replace(CONTROL_CHARS_EXCEPT_NEWLINE_TAB_RE, '');
}

export function sanitizePipelineText(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(SCRIPT_OR_STYLE_BLOCK_RE, ' ')
    .replace(HTML_TAG_RE, ' ')
    .replace(ZERO_WIDTH_AND_BIDI_RE, '')
    .replace(CONTROL_CHARS_EXCEPT_NEWLINE_TAB_RE, '')
    .trim();
}

export function redactPipelineText(value: string): string {
  return maskText(sanitizePipelineText(value));
}

function containsNormalizedPhrase(normalizedText: string, phrase: string): boolean {
  if (!normalizedText || !phrase) {
    return false;
  }
  const normalizedPhrase = normalizeForMatch(phrase);
  if (!normalizedPhrase) {
    return false;
  }
  return ` ${normalizedText} `.includes(` ${normalizedPhrase} `);
}

function hasProtectedPhraseOrToken(text: string): boolean {
  if (POLICY_PATTERNS.some((pattern) => pattern.test(text))) {
    return true;
  }

  const normalizedSpace = normalizeForMatch(text);
  for (const phrase of DISCRIMINATORY_PHRASES) {
    if (containsNormalizedPhrase(normalizedSpace, phrase)) {
      return true;
    }
  }

  const normalizedKey = normalizeHeaderKey(text);
  for (const phrase of PROTECTED_PHRASES) {
    if (
      normalizedKey === phrase ||
      normalizedKey.startsWith(`${phrase}_`) ||
      normalizedKey.endsWith(`_${phrase}`) ||
      normalizedKey.includes(`_${phrase}_`)
    ) {
      return true;
    }
  }

  const tokens = normalizedKey.split('_').filter(Boolean);
  for (const token of tokens) {
    if (PIPELINE_PROTECTED_TOKENS.has(token)) {
      return true;
    }
  }

  return false;
}

export function assertSafePipelineText(value: string, fieldLabel: string): string {
  const collapsed = collapseTagsForScan(value);
  const sanitized = sanitizePipelineText(value);

  if (
    scanCellForPii(value).length > 0 ||
    scanCellForPii(sanitized).length > 0 ||
    scanCellForPii(collapsed).length > 0
  ) {
    throw new PipelineGuardrailError(
      'pii_detected',
      `O campo ${fieldLabel} contém padrão de dado pessoal não permitido.`,
      PII_SUGGESTION_PT,
    );
  }

  if (hasProtectedPhraseOrToken(sanitized) || hasProtectedPhraseOrToken(collapsed)) {
    throw new PipelineGuardrailError(
      'protected_attribute_blocked',
      `O campo ${fieldLabel} contém referência a atributo protegido ou critério discriminatório não permitido.`,
      PROTECTED_SUGGESTION_PT,
    );
  }

  if (hasInjection(sanitized) || hasInjection(collapsed)) {
    throw new PipelineGuardrailError(
      'content_policy_blocked',
      `O campo ${fieldLabel} foi bloqueado pelas políticas de segurança.`,
      INJECTION_SUGGESTION_PT,
    );
  }

  return sanitized;
}

function isDisallowedHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) {
    return true;
  }
  if (host === 'localhost' || host.endsWith('.local')) {
    return true;
  }

  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const octets = host.split('.').map((part) => Number.parseInt(part, 10));
    if (octets.length !== 4 || octets.some((n) => !Number.isFinite(n))) {
      return true;
    }
    const [a, b] = octets;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    // Block all bare IPv4 literals for meeting references.
    return true;
  }

  if (ipVersion === 6) {
    // Block loopback (::1), ULA (fc00::/7), link-local (fe80::/10), and all bare IPv6 literals.
    return true;
  }

  if (
    host === '::1' ||
    host.startsWith('fc00:') ||
    host.startsWith('fd00:') ||
    host.startsWith('fe80:') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(?:1[6-9]|2\d|3[01])\./.test(host)
  ) {
    return true;
  }

  return false;
}

export function assertSafeMeetingRef(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }

  if (
    CONTROL_CHAR_TEST_RE.test(raw) ||
    ZERO_WIDTH_AND_BIDI_TEST_RE.test(raw) ||
    /[<>]/.test(raw)
  ) {
    throw new PipelineValidationError(
      'invalid_meeting_ref',
      'Referência de reunião inválida.',
      'Informe um link HTTPS válido ou um código simples de sala.',
    );
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.length > 500) {
    throw new PipelineValidationError(
      'invalid_meeting_ref',
      'Referência de reunião excede o limite de 500 caracteres.',
      'Use um link HTTPS mais curto ou um código simples de sala.',
    );
  }

  if (trimmed.includes('://') || SCHEME_PREFIX_RE.test(trimmed)) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new PipelineValidationError(
        'invalid_meeting_ref',
        'URL de reunião inválida.',
        'Informe um link HTTPS válido (ex.: https://meet.google.com/abc-defg-hij).',
      );
    }

    if (url.protocol !== 'https:') {
      throw new PipelineValidationError(
        'unsafe_meeting_ref',
        'Apenas links HTTPS são permitidos para reuniões.',
        'Substitua o link por uma URL iniciada com https://.',
      );
    }

    if (url.username || url.password) {
      throw new PipelineValidationError(
        'unsafe_meeting_ref',
        'Links de reunião não podem conter credenciais embutidas.',
        'Remova usuário e senha da URL da reunião.',
      );
    }

    if (isDisallowedHostname(url.hostname)) {
      throw new PipelineValidationError(
        'unsafe_meeting_ref',
        'Host da reunião não permitido.',
        'Informe um endereço HTTPS público válido.',
      );
    }

    for (const key of url.searchParams.keys()) {
      const normalizedKey = normalizeHeaderKey(key);
      if (SECRET_QUERY_PARAM_RE.test(normalizedKey)) {
        throw new PipelineValidationError(
          'unsafe_meeting_ref',
          'Links de reunião não podem conter parâmetros de segredo ou token na URL.',
          'Remova tokens ou senhas da query string antes de salvar.',
        );
      }
    }

    return url.toString();
  }

  if (!ROOM_CODE_RE.test(trimmed)) {
    throw new PipelineValidationError(
      'invalid_meeting_ref',
      'Código de sala inválido.',
      'Use um link HTTPS válido ou um código alfanumérico simples (2 a 64 caracteres).',
    );
  }

  return trimmed;
}

export function sanitizeMeetingRefForAudit(ref: string | null): string | null {
  if (!ref) {
    return null;
  }
  const trimmed = ref.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.toLowerCase().startsWith('https://')) {
    try {
      const url = new URL(trimmed);
      if (url.protocol === 'https:' && url.hostname) {
        return `https://${url.hostname}`;
      }
    } catch {
      return '[invalid_url]';
    }
  }
  return '[room_code]';
}
