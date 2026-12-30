import { z } from 'zod';

export const CONFIRMABLE_TOOL_NAMES = [
  'talent_register_from_document',
  'job_open',
  'job_close',
] as const;

const piiPatterns = [
  /\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/,
  /\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/,
  /(?:\+?\d[\d ()-]{8,}\d)/,
];

function piiSafeReviewTextSchema(maxLength = 240) {
  return z
    .string()
    .trim()
    .min(1)
    .max(maxLength)
    .refine(
      (value) => piiPatterns.every((pattern) => !pattern.test(value)),
      'Review value must not contain PII.',
    );
}

const ConfirmationReviewFieldSchema = z
  .object({
    label: piiSafeReviewTextSchema(40),
    value: piiSafeReviewTextSchema(),
    sensitivity: z.enum(['masked', 'non_sensitive']),
  })
  .strict();

export const ConfirmationReviewDetailsSchema = z
  .object({
    action: z.enum(['register_talent', 'open_job', 'close_job']),
    target_job_id: piiSafeReviewTextSchema(256),
    fields: z.array(ConfirmationReviewFieldSchema).min(1).max(8),
  })
  .strict();

export const ToolConfirmationChallengeSchema = z
  .object({
    id: z.string().uuid(),
    tool: z.enum(CONFIRMABLE_TOOL_NAMES),
    tool_call_id: z.string().trim().min(1).max(512),
    job_id: z.string().trim().min(1).max(256),
    expires_at: z
      .string()
      .datetime({ offset: true })
      .refine((value) => Date.parse(value) > Date.now(), 'Confirmation has expired.'),
    review_summary: piiSafeReviewTextSchema(),
    review_details: ConfirmationReviewDetailsSchema,
  })
  .strict()
  .superRefine((challenge, context) => {
    const expectedAction =
      challenge.tool === 'talent_register_from_document'
        ? 'register_talent'
        : challenge.tool === 'job_open'
          ? 'open_job'
          : 'close_job';
    if (challenge.review_details.action !== expectedAction) {
      context.addIssue({
        code: 'custom',
        path: ['review_details', 'action'],
        message: 'Review action must match the confirmation tool.',
      });
    }
    if (challenge.review_details.target_job_id !== challenge.job_id) {
      context.addIssue({
        code: 'custom',
        path: ['review_details', 'target_job_id'],
        message: 'Review target must match the confirmation job.',
      });
    }
  });

export const RegisteredTalentConfirmationResultSchema = z
  .object({
    talent_id: z.string().trim().min(1),
    job_id: z.string().trim().min(1),
    status: z.literal('registered'),
    proposed: z.record(z.unknown()),
    contact_preview: z.record(z.string().nullable()).optional(),
    highlights: z.array(z.string()).optional().default([]),
    document_id: z.string().trim().min(1),
    pdf_saved: z.boolean(),
    storage: z.string(),
    s3_key: z.string().optional(),
  })
  .strict();

export const ConfirmationExecutionResponseSchema = z
  .object({
    status: z.literal('completed'),
    confirmation_id: z.string().uuid(),
    tool: z.enum(CONFIRMABLE_TOOL_NAMES),
    tool_call_id: z.string().trim().min(1).max(512),
    result: z.unknown(),
  })
  .strict();

export type ToolConfirmationChallenge = z.infer<typeof ToolConfirmationChallengeSchema>;
export type ConfirmationExecutionResponse = z.infer<
  typeof ConfirmationExecutionResponseSchema
>;

export interface ValidatedConfirmationExecution {
  response: ConfirmationExecutionResponse;
  registeredTalentId: string | null;
  registeredJobId: string | null;
}

export function validateConfirmationExecutionResponse(
  value: unknown,
  challenge: ToolConfirmationChallenge,
): ValidatedConfirmationExecution | null {
  const parsed = ConfirmationExecutionResponseSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.confirmation_id !== challenge.id ||
    parsed.data.tool !== challenge.tool ||
    parsed.data.tool_call_id !== challenge.tool_call_id
  ) {
    return null;
  }

  if (challenge.tool !== 'talent_register_from_document') {
    return {
      response: parsed.data,
      registeredTalentId: null,
      registeredJobId: null,
    };
  }

  const result = RegisteredTalentConfirmationResultSchema.safeParse(parsed.data.result);
  if (!result.success || result.data.job_id !== challenge.job_id) return null;
  return {
    response: parsed.data,
    registeredTalentId: result.data.talent_id,
    registeredJobId: result.data.job_id,
  };
}

export function confirmationQueueKey(challenge: ToolConfirmationChallenge): string {
  return `${challenge.id}:${challenge.tool_call_id}`;
}
