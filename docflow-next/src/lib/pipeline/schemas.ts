import { z } from 'zod';

export const ProcessStageSchema = z.enum([
  'aplicado',
  'triagem',
  'entrevista',
  'avaliacao',
  'proposta',
  'contratado',
  'recusado',
]);
export type ProcessStage = z.infer<typeof ProcessStageSchema>;

export const TERMINAL_STAGES: ReadonlySet<ProcessStage> = new Set<ProcessStage>([
  'contratado',
  'recusado',
]);

export function isTerminalStage(stage: ProcessStage): boolean {
  return TERMINAL_STAGES.has(stage);
}

export const NextActionTypeSchema = z.enum([
  'call',
  'message',
  'review',
  'interview',
  'offer',
  'follow_up',
  'other',
]);
export type NextActionType = z.infer<typeof NextActionTypeSchema>;

export const ProcessNextActionSchema = z
  .object({
    type: NextActionTypeSchema,
    title: z.string().trim().min(1).max(160),
    due_at: z.string().datetime({ offset: true }).nullable().default(null),
    assignee_id: z.string().trim().min(1).max(128).nullable().default(null),
  })
  .strict();
export type ProcessNextAction = z.infer<typeof ProcessNextActionSchema>;

export const SlaStatusSchema = z.enum(['on_track', 'at_risk', 'breached', 'completed']);
export type SlaStatus = z.infer<typeof SlaStatusSchema>;

export const ProcessSlaSchema = z
  .object({
    stage_age_hours: z.number().min(0),
    sla_limit_hours: z.number().positive().nullable(),
    sla_status: SlaStatusSchema,
    is_unresponsive: z.boolean(),
    unresponsive_hours: z.number().min(0).nullable(),
  })
  .strict();
export type ProcessSla = z.infer<typeof ProcessSlaSchema>;

export const ProcessMovementSchema = z.object({
  movement_id: z.string().min(1),
  company_id: z.string().min(1),
  process_id: z.string().min(1),
  job_id: z.string().min(1),
  talent_id: z.string().min(1),
  from_stage: ProcessStageSchema.nullable(),
  to_stage: ProcessStageSchema,
  from_stage_entered_at: z.string().datetime({ offset: true }).nullable(),
  reason: z.string().max(1000).nullable(),
  confirmed: z.boolean(),
  is_undo: z.boolean(),
  undone_movement_id: z.string().min(1).nullable(),
  moved_by: z.string().min(1),
  moved_at: z.string().datetime({ offset: true }),
  process_version_after: z.number().int().min(1),
});
export type ProcessMovement = z.infer<typeof ProcessMovementSchema>;

export const ProcessMovementPublicSchema = ProcessMovementSchema.omit({ company_id: true });
export type ProcessMovementPublic = z.infer<typeof ProcessMovementPublicSchema>;

export const ProcessNoteSchema = z.object({
  note_id: z.string().min(1),
  company_id: z.string().min(1),
  process_id: z.string().min(1),
  body: z.string().min(1).max(4000),
  created_by: z.string().min(1),
  created_at: z.string().datetime({ offset: true }),
  updated_at: z.string().datetime({ offset: true }),
});
export type ProcessNote = z.infer<typeof ProcessNoteSchema>;

export const ProcessNotePublicSchema = ProcessNoteSchema.omit({ company_id: true });
export type ProcessNotePublic = z.infer<typeof ProcessNotePublicSchema>;

export const ProcessNoteCreateInputSchema = z
  .object({
    body: z.string().trim().min(1).max(4000),
  })
  .strict();
export type ProcessNoteCreateInput = z.infer<typeof ProcessNoteCreateInputSchema>;

export const ProcessNoteUpdateInputSchema = z
  .object({
    body: z.string().trim().min(1).max(4000),
  })
  .strict();
export type ProcessNoteUpdateInput = z.infer<typeof ProcessNoteUpdateInputSchema>;

export const TaskPrioritySchema = z.enum(['low', 'medium', 'high']);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

export const TaskStatusSchema = z.enum(['open', 'done', 'cancelled']);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const ProcessTaskSchema = z.object({
  task_id: z.string().min(1),
  company_id: z.string().min(1),
  process_id: z.string().min(1),
  title: z.string().min(1).max(160),
  description: z.string().max(2000).nullable(),
  priority: TaskPrioritySchema,
  status: TaskStatusSchema,
  assignee_id: z.string().min(1).max(128).nullable(),
  due_at: z.string().datetime({ offset: true }).nullable(),
  created_by: z.string().min(1),
  created_at: z.string().datetime({ offset: true }),
  updated_at: z.string().datetime({ offset: true }),
});
export type ProcessTask = z.infer<typeof ProcessTaskSchema>;

export const ProcessTaskPublicSchema = ProcessTaskSchema.omit({ company_id: true });
export type ProcessTaskPublic = z.infer<typeof ProcessTaskPublicSchema>;

export const ProcessTaskCreateInputSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    description: z.string().trim().max(2000).nullable().optional(),
    priority: TaskPrioritySchema.default('medium'),
    assignee_id: z.string().trim().min(1).max(128).nullable().optional(),
    due_at: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict();
export type ProcessTaskCreateInput = z.input<typeof ProcessTaskCreateInputSchema>;

export const ProcessTaskUpdateInputSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    priority: TaskPrioritySchema.optional(),
    status: TaskStatusSchema.optional(),
    assignee_id: z.string().trim().min(1).max(128).nullable().optional(),
    due_at: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict();
export type ProcessTaskUpdateInput = z.infer<typeof ProcessTaskUpdateInputSchema>;

export const InterviewTypeSchema = z.enum(['screening', 'technical', 'behavioral', 'final']);
export type InterviewType = z.infer<typeof InterviewTypeSchema>;

export const InterviewStatusSchema = z.enum(['scheduled', 'completed', 'cancelled', 'no_show']);
export type InterviewStatus = z.infer<typeof InterviewStatusSchema>;

export const ProcessInterviewSchema = z.object({
  interview_id: z.string().min(1),
  company_id: z.string().min(1),
  process_id: z.string().min(1),
  type: InterviewTypeSchema,
  status: InterviewStatusSchema,
  scheduled_at: z.string().datetime({ offset: true }),
  duration_minutes: z.number().int().min(15).max(480),
  interviewer_ids: z.array(z.string().trim().min(1).max(128)).max(20),
  meeting_ref: z.string().max(500).nullable(),
  notes: z.string().max(2000).nullable(),
  created_by: z.string().min(1),
  created_at: z.string().datetime({ offset: true }),
  updated_at: z.string().datetime({ offset: true }),
});
export type ProcessInterview = z.infer<typeof ProcessInterviewSchema>;

export const ProcessInterviewPublicSchema = ProcessInterviewSchema.omit({ company_id: true });
export type ProcessInterviewPublic = z.infer<typeof ProcessInterviewPublicSchema>;

export const ProcessInterviewCreateInputSchema = z
  .object({
    type: InterviewTypeSchema,
    scheduled_at: z.string().datetime({ offset: true }),
    duration_minutes: z.number().int().min(15).max(480),
    interviewer_ids: z.array(z.string().trim().min(1).max(128)).max(20).default([]),
    meeting_ref: z.string().trim().max(500).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();
export type ProcessInterviewCreateInput = z.input<typeof ProcessInterviewCreateInputSchema>;

export const ProcessInterviewUpdateInputSchema = z
  .object({
    type: InterviewTypeSchema.optional(),
    status: InterviewStatusSchema.optional(),
    scheduled_at: z.string().datetime({ offset: true }).optional(),
    duration_minutes: z.number().int().min(15).max(480).optional(),
    interviewer_ids: z.array(z.string().trim().min(1).max(128)).max(20).optional(),
    meeting_ref: z.string().trim().max(500).nullable().optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();
export type ProcessInterviewUpdateInput = z.infer<typeof ProcessInterviewUpdateInputSchema>;

export const NotificationTypeSchema = z.enum([
  'candidate_unresponsive',
  'sla_breach',
  'task_overdue',
  'interview_upcoming',
]);
export type NotificationType = z.infer<typeof NotificationTypeSchema>;

export const NotificationStatusSchema = z.enum(['unread', 'read', 'dismissed']);
export type NotificationStatus = z.infer<typeof NotificationStatusSchema>;

export const ProcessNotificationSchema = z.object({
  notification_id: z.string().min(1),
  company_id: z.string().min(1),
  process_id: z.string().min(1),
  type: NotificationTypeSchema,
  status: NotificationStatusSchema,
  title: z.string().min(1).max(160),
  message: z.string().min(1).max(500),
  dedupe_key: z.string().min(1).max(256),
  recipient_id: z.string().min(1).max(128).nullable(),
  created_at: z.string().datetime({ offset: true }),
  updated_at: z.string().datetime({ offset: true }),
});
export type ProcessNotification = z.infer<typeof ProcessNotificationSchema>;

export const ProcessNotificationPublicSchema = ProcessNotificationSchema.omit({
  company_id: true,
});
export type ProcessNotificationPublic = z.infer<typeof ProcessNotificationPublicSchema>;

export const NotificationUpdateInputSchema = z
  .object({
    status: z.enum(['read', 'dismissed']),
  })
  .strict();
export type NotificationUpdateInput = z.infer<typeof NotificationUpdateInputSchema>;

export const ProcessDetailUpdateInputSchema = z
  .object({
    next_action: ProcessNextActionSchema.nullable().optional(),
    owner_recruiter_id: z.string().trim().min(1).max(128).nullable().optional(),
    last_candidate_response_at: z.string().datetime({ offset: true }).nullable().optional(),
    expected_version: z.number().int().min(1).optional(),
  })
  .strict();
export type ProcessDetailUpdateInput = z.infer<typeof ProcessDetailUpdateInputSchema>;

export const ProcessUndoInputSchema = z
  .object({
    expected_version: z.number().int().min(1),
  })
  .strict();
export type ProcessUndoInput = z.infer<typeof ProcessUndoInputSchema>;

export const SlaSummarySchema = z
  .object({
    total_active: z.number().int().min(0),
    on_track: z.number().int().min(0),
    at_risk: z.number().int().min(0),
    breached: z.number().int().min(0),
    completed: z.number().int().min(0),
    unresponsive_count: z.number().int().min(0),
    by_stage: z.record(ProcessStageSchema, z.number().int().min(0)),
  })
  .strict();
export type SlaSummary = z.infer<typeof SlaSummarySchema>;

export class PipelineValidationError extends Error {
  readonly statusCode = 422;
  readonly code: string;
  readonly suggestion_pt?: string;

  constructor(code: string, message: string, suggestion_pt?: string) {
    super(message);
    this.name = 'PipelineValidationError';
    this.code = code;
    this.suggestion_pt = suggestion_pt;
  }
}

export class PipelineGuardrailError extends Error {
  readonly statusCode = 422;
  readonly code: string;
  readonly suggestion_pt: string;

  constructor(code: string, message: string, suggestion_pt: string) {
    super(message);
    this.name = 'PipelineGuardrailError';
    this.code = code;
    this.suggestion_pt = suggestion_pt;
  }
}

export class PipelineNotFoundError extends Error {
  readonly statusCode = 404;

  constructor(message: string) {
    super(message);
    this.name = 'PipelineNotFoundError';
  }
}

export class PipelineConflictError extends Error {
  readonly statusCode = 409;
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PipelineConflictError';
    this.code = code;
  }
}
