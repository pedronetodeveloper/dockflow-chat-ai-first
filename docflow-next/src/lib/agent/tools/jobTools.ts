import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import type { RequestContext } from '@/lib/auth/context';
import {
  getJob,
  JobStatusSchema,
  JobStatusValidationError,
  searchJobs,
  setJobStatus,
  type Job,
} from '@/lib/jobs';

function normalizeJobStatus(status: string | null | undefined): string | null | undefined {
  if (status == null) return status;

  const normalized = status.trim().toLowerCase();
  const aliases: Record<string, 'aberta' | 'fechada' | 'pausada'> = {
    open: 'aberta',
    active: 'aberta',
    ativa: 'aberta',
    aberto: 'aberta',
    closed: 'fechada',
    fechado: 'fechada',
    encerrada: 'fechada',
    paused: 'pausada',
    pausado: 'pausada',
  };

  return aliases[normalized] ?? normalized;
}

export function createLocalJobTools({ ctx }: { ctx?: RequestContext } = {}): ToolSet {
  return {
    job_list: tool({
      description:
        'Propósito: consulta vagas autorizadas no tenant atual, opcionalmente por status. Tenant: servidor aplica o escopo da empresa da sessão. Inputs: objeto estrito com status opcional e status canonical de enum {aberta, pausada, fechada}; null ou omissão remove o filtro. Aliases em português ou inglês podem ser normalizados internamente pelo servidor. Output: array de vagas públicas com ID, dados profissionais e status, sem PII ou atributos protegidos. Segurança: não usar PII como filtro nem inferir atributos protegidos.',
      inputSchema: z.object({
        status: z.enum(['aberta', 'pausada', 'fechada']).nullable().optional(),
      }).strict(),
      execute: async ({ status }: { status?: 'aberta' | 'pausada' | 'fechada' | string | null }): Promise<Job[]> => {
        const normalizedStatus = normalizeJobStatus(status);
        const parsedStatus = JobStatusSchema.nullable().safeParse(normalizedStatus);
        if (!parsedStatus.success) {
          throw new JobStatusValidationError(status);
        }
        return searchJobs({ status: parsedStatus.data }, ctx);
      },
    }),
    job_get: tool({
      description:
        'Propósito: obtém uma vaga pública pelo ID autoritativo. Tenant: somente vagas visíveis ao tenant atual. Inputs: objeto estrito com job_id no formato JOB_<id>, texto trimado de 1 a 256 caracteres. Output: dados públicos da vaga; nenhum PII ou atributo protegido autorizado por esta operação. Segurança: não substituir o ID por nome, pessoa ou filtro indireto.',
      inputSchema: z.object({
        job_id: z.string().trim().min(1).max(256).regex(/^JOB_[A-Za-z0-9_-]{1,128}$/),
      }).strict(),
      execute: async ({ job_id }): Promise<Job> => getJob(job_id, ctx),
    }),
    job_open: tool({
      description:
        'Propósito: solicita a abertura de uma vaga pelo ID autoritativo. Tenant: servidor valida a vaga no tenant atual. Inputs: objeto estrito com job_id no formato JOB_<id>, texto trimado de 1 a 256 caracteres. Output: vaga atualizada somente após execução confirmada pelo servidor. Segurança e confirmação: requer confirmação humana independente antes da mutação; a confirmação, autorização e auditoria permanecem server-owned. Não enviar PII ou atributos protegidos.',
      inputSchema: z.object({
        job_id: z.string().trim().min(1).max(256).regex(/^JOB_[A-Za-z0-9_-]{1,128}$/),
      }).strict(),
      execute: async ({ job_id }): Promise<Job> => setJobStatus(job_id, 'open', ctx),
    }),
    job_close: tool({
      description:
        'Propósito: solicita o fechamento de uma vaga pelo ID autoritativo. Tenant: servidor valida a vaga no tenant atual. Inputs: objeto estrito com job_id no formato JOB_<id>, texto trimado de 1 a 256 caracteres. Output: vaga atualizada somente após execução confirmada pelo servidor. Segurança e confirmação: requer confirmação humana independente antes da mutação; a confirmação, autorização e auditoria permanecem server-owned. Não enviar PII ou atributos protegidos.',
      inputSchema: z.object({
        job_id: z.string().trim().min(1).max(256).regex(/^JOB_[A-Za-z0-9_-]{1,128}$/),
      }).strict(),
      execute: async ({ job_id }): Promise<Job> => setJobStatus(job_id, 'close', ctx),
    }),
  };
}
