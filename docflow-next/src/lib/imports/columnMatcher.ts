import {
  classifyHeaderBlock,
  type HeaderBlockReason,
  normalizeHeaderKey,
} from '@/lib/imports/piiGuard';
import type {
  ImportMappingEntry,
  ImportTargetField,
  ImportTransform,
} from '@/lib/imports/schemas';

export { normalizeHeaderKey };

const BLOCK_LABELS: Record<HeaderBlockReason, string> = {
  pii_header: 'Dado pessoal (PII) não permitido na importação',
  protected_attribute_header: 'Atributo protegido não permitido na importação',
  forbidden_header: 'Cabeçalho reservado/proibido',
};

export function isBlockedColumnHeader(header: string): {
  blocked: boolean;
  reason: HeaderBlockReason | null;
  label: string | null;
} {
  const result = classifyHeaderBlock(header);
  return {
    blocked: result.blocked,
    reason: result.reason,
    label: result.reason ? BLOCK_LABELS[result.reason] : null,
  };
}

const TARGET_ALIASES: ReadonlyArray<{
  field: ImportTargetField;
  aliases: readonly string[];
  transform: ImportTransform;
  required: boolean;
}> = [
  {
    field: 'external_id',
    aliases: [
      'external_id',
      'id_externo',
      'id',
      'codigo',
      'cod',
      'candidate_id',
      'id_candidato',
      'talent_id_externo',
      'matricula',
      'ref',
      'referencia',
    ],
    transform: 'text',
    required: true,
  },
  {
    field: 'display_name',
    aliases: [
      'display_name',
      'nome_completo',
      'nome',
      'full_name',
      'name',
      'candidato',
      'candidate',
      'candidate_name',
      'nome_candidato',
      'talento',
    ],
    transform: 'text',
    required: true,
  },
  {
    field: 'role',
    aliases: [
      'role',
      'cargo',
      'funcao',
      'titulo',
      'title',
      'headline',
      'posicao',
      'position',
      'especialidade',
      'vaga',
    ],
    transform: 'text',
    required: true,
  },
  {
    field: 'seniority',
    aliases: [
      'seniority',
      'senioridade',
      'nivel',
      'level',
      'experiencia',
      'experience_level',
      'grade',
      'faixa',
    ],
    transform: 'seniority_enum',
    required: true,
  },
  {
    field: 'skills',
    aliases: [
      'skills',
      'habilidades',
      'competencias',
      'tecnologias',
      'tech_stack',
      'stack',
      'ferramentas',
      'tools',
      'hard_skills',
    ],
    transform: 'list',
    required: false,
  },
  {
    field: 'domains',
    aliases: [
      'domains',
      'dominios',
      'dominio',
      'areas',
      'area',
      'setores',
      'setor',
      'industrias',
      'industries',
      'segmento',
      'vertical',
    ],
    transform: 'list',
    required: false,
  },
  {
    field: 'summary',
    aliases: [
      'summary',
      'resumo',
      'bio',
      'sobre',
      'about',
      'descricao',
      'description',
      'perfil',
      'profile',
      'observacoes',
    ],
    transform: 'text',
    required: false,
  },
  {
    field: 'availability',
    aliases: [
      'availability',
      'disponibilidade',
      'inicio',
      'start_date',
      'prazo',
      'status_disponibilidade',
      'available',
    ],
    transform: 'text',
    required: false,
  },
  {
    field: 'location',
    aliases: [
      'location',
      'localizacao',
      'local',
      'cidade',
      'city',
      'estado',
      'state',
      'uf',
      'regiao',
      'region',
      'remoto',
      'remote',
      'modelo_trabalho',
    ],
    transform: 'text',
    required: false,
  },
];

const ALIAS_TO_TARGET = new Map<
  string,
  { field: ImportTargetField; transform: ImportTransform; required: boolean }
>();

for (const entry of TARGET_ALIASES) {
  for (const alias of entry.aliases) {
    ALIAS_TO_TARGET.set(alias, {
      field: entry.field,
      transform: entry.transform,
      required: entry.required,
    });
  }
}

export function suggestColumnMappings(headers: string[]): {
  suggested: ImportMappingEntry[];
  blocked_headers: Array<{ header: string; reason: string }>;
  unmapped_headers: string[];
} {
  const suggested: ImportMappingEntry[] = [];
  const blocked_headers: Array<{ header: string; reason: string }> = [];
  const unmapped_headers: string[] = [];
  const usedTargets = new Set<ImportTargetField>();

  for (const header of headers) {
    const blockCheck = isBlockedColumnHeader(header);
    if (blockCheck.blocked && blockCheck.reason) {
      blocked_headers.push({ header, reason: blockCheck.reason });
      continue;
    }

    const normalized = normalizeHeaderKey(header);
    const match = ALIAS_TO_TARGET.get(normalized);

    if (!match || usedTargets.has(match.field)) {
      unmapped_headers.push(header);
      continue;
    }

    usedTargets.add(match.field);
    suggested.push({
      source_field: header,
      target_field: match.field,
      transform: match.transform,
      required: match.required,
    });
  }

  return { suggested, blocked_headers, unmapped_headers };
}
