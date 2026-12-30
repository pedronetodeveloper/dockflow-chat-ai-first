import {
  isTerminalStage,
  type ProcessSla,
  type ProcessStage,
  type SlaSummary,
} from '@/lib/pipeline/schemas';

export const STAGE_SLA_LIMIT_HOURS: Record<ProcessStage, number | null> = {
  aplicado: 48,
  triagem: 72,
  entrevista: 120,
  avaliacao: 96,
  proposta: 72,
  contratado: null,
  recusado: null,
};

const DEFAULT_UNRESPONSIVE_HOURS = 120;
const MIN_UNRESPONSIVE_HOURS = 24;
const MAX_UNRESPONSIVE_HOURS = 720;
const AT_RISK_RATIO = 0.75;
const MS_PER_HOUR = 3_600_000;

export function getUnresponsiveThresholdHours(): number {
  const raw = process.env.DOCFLOW_PIPELINE_UNRESPONSIVE_HOURS?.trim();
  if (!raw) {
    return DEFAULT_UNRESPONSIVE_HOURS;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_UNRESPONSIVE_HOURS;
  }
  return Math.min(MAX_UNRESPONSIVE_HOURS, Math.max(MIN_UNRESPONSIVE_HOURS, parsed));
}

export function getSuggestedNextAction(stage: ProcessStage): string {
  switch (stage) {
    case 'aplicado':
      return 'Revisar perfil e iniciar triagem.';
    case 'triagem':
      return 'Concluir análise e agendar entrevista inicial.';
    case 'entrevista':
      return 'Confirmar horário ou registrar feedback da entrevista.';
    case 'avaliacao':
      return 'Consolidar pareceres e decidir sobre proposta.';
    case 'proposta':
      return 'Acompanhar retorno do candidato sobre a proposta.';
    case 'contratado':
      return 'Processo concluído — iniciar onboarding.';
    case 'recusado':
      return 'Processo encerrado — enviar devolutiva se pendente.';
  }
}

function roundOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function computeElapsedHours(isoTimestamp: string, nowMs: number): number {
  const parsedMs = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsedMs)) {
    return 0;
  }
  const elapsed = (nowMs - parsedMs) / MS_PER_HOUR;
  return roundOneDecimal(Math.max(0, elapsed));
}

export function computeProcessSla(
  input: {
    stage: ProcessStage;
    stage_entered_at: string;
    last_candidate_response_at?: string | null;
  },
  now: Date = new Date(),
): ProcessSla {
  if (isTerminalStage(input.stage)) {
    return {
      stage_age_hours: 0,
      sla_limit_hours: null,
      sla_status: 'completed',
      is_unresponsive: false,
      unresponsive_hours: null,
    };
  }

  const nowMs = now.getTime();
  const stageAgeHours = computeElapsedHours(input.stage_entered_at, nowMs);
  const slaLimitHours = STAGE_SLA_LIMIT_HOURS[input.stage];

  let slaStatus: ProcessSla['sla_status'] = 'on_track';
  if (slaLimitHours !== null) {
    if (stageAgeHours >= slaLimitHours) {
      slaStatus = 'breached';
    } else if (stageAgeHours >= slaLimitHours * AT_RISK_RATIO) {
      slaStatus = 'at_risk';
    }
  }

  const responseRef = input.last_candidate_response_at ?? input.stage_entered_at;
  const unresponsiveHours = computeElapsedHours(responseRef, nowMs);
  const unresponsiveThreshold = getUnresponsiveThresholdHours();

  return {
    stage_age_hours: stageAgeHours,
    sla_limit_hours: slaLimitHours,
    sla_status: slaStatus,
    is_unresponsive: unresponsiveHours >= unresponsiveThreshold,
    unresponsive_hours: unresponsiveHours,
  };
}

export function buildSlaSummary(
  processes: Array<{ stage: ProcessStage; sla: ProcessSla }>,
): SlaSummary {
  const byStage: Record<ProcessStage, number> = {
    aplicado: 0,
    triagem: 0,
    entrevista: 0,
    avaliacao: 0,
    proposta: 0,
    contratado: 0,
    recusado: 0,
  };

  let totalActive = 0;
  let onTrack = 0;
  let atRisk = 0;
  let breached = 0;
  let completed = 0;
  let unresponsiveCount = 0;

  for (const item of processes) {
    byStage[item.stage] += 1;
    if (item.sla.sla_status === 'completed') {
      completed += 1;
    } else {
      totalActive += 1;
      if (item.sla.sla_status === 'on_track') {
        onTrack += 1;
      } else if (item.sla.sla_status === 'at_risk') {
        atRisk += 1;
      } else if (item.sla.sla_status === 'breached') {
        breached += 1;
      }
      if (item.sla.is_unresponsive) {
        unresponsiveCount += 1;
      }
    }
  }

  return {
    total_active: totalActive,
    on_track: onTrack,
    at_risk: atRisk,
    breached,
    completed,
    unresponsive_count: unresponsiveCount,
    by_stage: byStage,
  };
}
