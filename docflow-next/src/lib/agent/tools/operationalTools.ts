import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { RequestContext } from '@/lib/auth/context';
import { listMatches } from '@/lib/matches';
import { getTalent } from '@/lib/talents';
import { listProcesses } from '@/lib/processes';
import { getPipelineSlaSummary, listProcessTasks, listProcessInterviews } from '@/lib/pipeline/service';
import { listIntegrations, listSyncRuns } from '@/lib/integrations';
import { listAuditLogs } from '@/lib/security/audit';

const jobIdSchema = z.string().trim().min(1).max(256).regex(/^JOB_[A-Za-z0-9_-]{1,128}$/);

export function createLocalOperationalTools({ ctx }: { ctx?: RequestContext } = {}): ToolSet {
  return {
    recruitment_brief: tool({
      description:
        'Propósito: gera briefing executivo de recrutamento para uma vaga ou para toda a empresa. Combina matches, processos ativos e SLA. Tenant: somente dados autorizados da empresa atual. Output: estágio por processo, risco SLA, candidatos por evidência profissional. Segurança: não usar atributos protegidos.',
      inputSchema: z.object({
        job_id: jobIdSchema.optional(),
        match_limit: z.number().int().min(1).max(50).optional(),
      }).strict(),
      execute: async ({ job_id, match_limit }) => {
        const [processes, sla, matchResult] = await Promise.all([
          listProcesses(ctx!, job_id ? { job_id } : undefined),
          getPipelineSlaSummary(ctx!, job_id ? { job_id } : undefined),
          job_id ? listMatches(job_id, { limit: match_limit ?? 10 }, ctx) : Promise.resolve(null),
        ]);

        return {
          scope: job_id ?? 'company',
          sla,
          active_processes: processes
            .filter((process) => !['contratado', 'recusado'].includes(process.stage))
            .slice(0, 50)
            .map((process) => ({
              process_id: process.process_id,
              talent_id: process.talent_id,
              stage: process.stage,
              next_action: process.next_action,
              sla_status: process.sla.sla_status,
            })),
          top_matches: matchResult?.matches.slice(0, match_limit ?? 10).map((match) => ({
            talent_id: match.talent_id,
            display_name: match.display_name,
            match_ats: match.match_ats,
            role: match.role,
            skills: match.skills,
          })) ?? [],
        };
      },
    }),

    process_next_actions: tool({
      description:
        'Propósito: mostra tarefas abertas e próximas entrevistas de um processo. Tenant: valida processo e empresa. Output: responsáveis, prazos, tipo e horário das entrevistas. Segurança: não retorna notas brutas nem PII.',
      inputSchema: z.object({
        process_id: z.string().trim().min(1).max(256).regex(/^PROC_[A-Za-z0-9_-]{1,128}$/),
      }).strict(),
      execute: async ({ process_id }) => {
        const [tasks, interviews] = await Promise.all([
          listProcessTasks(ctx!, process_id, { status: 'open' }),
          listProcessInterviews(ctx!, process_id),
        ]);

        return {
          process_id,
          open_tasks: tasks.map((task) => ({
            task_id: task.task_id,
            title: task.title,
            priority: task.priority,
            assignee_id: task.assignee_id,
            due_at: task.due_at,
          })),
          scheduled_interviews: interviews
            .filter((interview) => interview.status === 'scheduled')
            .map((interview) => ({
              interview_id: interview.interview_id,
              type: interview.type,
              scheduled_at: interview.scheduled_at,
              interviewer_count: interview.interviewer_ids.length,
            })),
        };
      },
    }),

    integration_health: tool({
      description:
        'Propósito: resume integrações e últimos Sync Runs sem credenciais. Tenant: empresa atual. Output: status, último sync, contagens e erros sanitizados.',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).optional(),
      }).strict(),
      execute: async ({ limit }) => {
        const integrations = await listIntegrations(ctx!);
        const selected = integrations.slice(0, limit ?? 20);
        const integrationsHealth = await Promise.all(selected.map(async (integration) => {
          const history = await listSyncRuns(ctx!, integration.integration_id, 3);
          return {
            integration_id: integration.integration_id,
            display_name: integration.display_name,
            source_type: integration.source_type,
            status: integration.status,
            last_sync_at: integration.last_sync_at,
            created: integration.created,
            updated: integration.updated,
            ignored: integration.ignored,
            errors: integration.errors,
            recent_runs: history.map((run) => ({
              run_id: run.run_id,
              status: run.status,
              started_at: run.started_at,
              finished_at: run.finished_at,
              errors: run.errors,
            })),
          };
        }));
        return { integrations: integrationsHealth };
      },
    }),

    talent_comparison: tool({
      description:
        'Propósito: compara 2 a 10 talentos por evidências profissionais autorizadas. Não usa atributos protegidos. Tenant: valida todos os IDs no servidor. Output: comparação factual e mascarada, sem conclusão discriminatória automática.',
      inputSchema: z.object({
        talent_ids: z.array(z.string().trim().min(1).max(256).regex(/^TAL_[A-Za-z0-9_-]{1,128}$/)).min(2).max(10),
      }).strict(),
      execute: async ({ talent_ids }) => {
        const profiles = await Promise.all(talent_ids.map(async (talent_id) => {
          const talent = await getTalent(talent_id, ctx);
          return {
            talent_id: talent.talent_id,
            display_name: talent.display_name,
            role: talent.role,
            seniority: talent.seniority,
            skills: talent.skills,
            location: talent.location,
            domains: talent.domains,
            match_ats: talent.match_ats,
          };
        }));
        return { comparison_mode: 'professional_evidence_only', talents: profiles };
      },
    }),

    audit_summary: tool({
      description:
        'Propósito: resume ações auditadas recentes. Restrita a administradores. Output: timestamps, ator, ação, entidade opaca e outcome. Nunca retorna payload bruto, PII, tokens ou secrets.',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(200).optional(),
        entity_type: z.string().trim().min(1).max(128).optional(),
        action: z.string().trim().min(1).max(128).optional(),
      }).strict(),
      execute: async ({ limit, entity_type, action }) => {
        const entries = await listAuditLogs(ctx!, { limit, entity_type, action });
        return entries.map((entry) => ({
          audit_id: entry.audit_id,
          ts: entry.ts,
          recruiter_id: entry.recruiter_id,
          action: entry.action,
          entity_type: entry.entity_type,
          entity_id: entry.entity_id,
          outcome: entry.outcome,
        }));
      },
    }),
  };
}
