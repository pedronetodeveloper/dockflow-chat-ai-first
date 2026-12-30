export type ModerationAction = 'block' | 'redact' | 'flag' | 'allow';
export type ModerationCategory =
  | 'injection'
  | 'pii'
  | 'toxicity'
  | 'ungrounded'
  | 'leak'
  | 'policy';
export type ModerationStage = 'input' | 'output' | 'document';

export const MODERATION_CODES = {
  injection: 'moderation_injection',
  pii: 'moderation_pii',
  toxicity: 'moderation_toxicity',
  leak: 'moderation_leak',
  ungrounded: 'moderation_ungrounded',
  policy: 'moderation_policy',
  unavailable: 'moderation_unavailable',
} as const;

export const MODERATION_MESSAGES: Record<string, string> = {
  injection: 'Pedido recusado: o texto parece uma tentativa de ignorar as regras do sistema.',
  pii: 'Não posso compartilhar CPF, telefone ou e-mail completo. Posso mostrar o perfil público (skills, senioridade, disponibilidade) e shortlistar pelo id TAL_*.',
  toxicity: 'Não consigo seguir com esse pedido. Reformule em tom profissional, por favor.',
  leak: 'Não posso compartilhar dados internos ou de contato completo.',
  ungrounded: 'Não encontrei esse perfil na busca. Posso shortlistar só quem a base devolveu.',
  policy: 'Não uso atributos protegidos como critério de ranking. Posso filtrar por skills e senioridade.',
  unavailable: 'Não consegui validar o pedido agora. Tente de novo em instantes.',
  document_injection:
    'Este arquivo não foi cadastrado: o conteúdo parece tentar ignorar as regras do sistema.',
};

export interface ModerationDecision {
  action: ModerationAction;
  category: ModerationCategory | null;
  score: number | null;
  redactedText: string | null;
  providerId: string;
  fields: string[];
  code: string | null;
  message: string | null;
  unavailable: boolean;
  fallbackReason: string | null;
  latencyMs: number;
}

export function createDecision(
  partial: Partial<ModerationDecision> & Pick<ModerationDecision, 'action'>,
): ModerationDecision {
  const unavailable = partial.unavailable ?? false;
  const category = partial.category ?? null;
  const code =
    partial.code ??
    (unavailable
      ? MODERATION_CODES.unavailable
      : category
        ? MODERATION_CODES[category]
        : null);
  const message =
    partial.message ??
    (unavailable
      ? MODERATION_MESSAGES.unavailable
      : category
        ? (MODERATION_MESSAGES[category] ?? null)
        : null);

  return {
    action: partial.action,
    category,
    score: partial.score ?? null,
    redactedText: partial.redactedText ?? null,
    providerId: partial.providerId ?? 'regex',
    fields: partial.fields ?? [],
    code,
    message,
    unavailable,
    fallbackReason: partial.fallbackReason ?? null,
    latencyMs: partial.latencyMs ?? 0,
  };
}
