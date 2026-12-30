import type { UIMessage } from 'ai';
import { z } from 'zod';
import { ToolConfirmationChallengeSchema } from '@/lib/agent/confirmationContract';

export const CandidateSchema = z.object({
  talent_id: z.string(),
  display_name: z.string().default(''),
  role: z.string().default(''),
  seniority: z.string().default(''),
  score: z.number().int().min(0).max(99).default(0),
  skills: z.array(z.string()).default([]),
  reason: z.string().default(''),
});

export const ShortlistSchema = z.object({
  job_id: z.string().nullable().default(null),
  reply: z.string().default(''),
  candidates: z.array(CandidateSchema).default([]),
  citations: z.array(z.string()).default([]),
  refused: z.boolean().default(false),
  refuse_reason: z.string().nullable().default(null),
});

export const JobMatchSchema = z
  .object({
    talent_id: z.string().trim().min(1),
    display_name: z.string(),
    role: z.string(),
    seniority: z.string(),
    skills: z.array(z.string()),
    location: z.string(),
    shortlisted: z.boolean(),
    match_ats: z.number().int().min(0).max(100),
  })
  .strict();

export const JobMatchListSchema = z
  .object({
    job_id: z.string().trim().min(1),
    matches: z.array(JobMatchSchema),
  })
  .strict();

export const JobMatchesInputSchema = z
  .object({
    job_id: z.string().trim().min(1),
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();

export const TalentShortlistInputSchema = z
  .object({
    talent_id: z.string().trim().min(1),
    note: z.string().max(500).nullable().optional(),
  })
  .strict();

export const TalentShortlistOutputSchema = z
  .object({
    talent_id: z.string().trim().min(1),
    shortlisted: z.literal(true),
    note: z.string().nullable(),
  })
  .strict();

export const ShortlistEventSchema = z
  .object({
    job_id: z.string().trim().min(1),
    talent_id: z.string().trim().min(1),
    source: z.enum(['job_matches', 'talent_shortlist']),
  })
  .strict();

export const DocumentAttachmentEventSchema = z.discriminatedUnion('status', [
  z
    .object({
      filename: z.string().trim().min(1),
      status: z.literal('selected'),
      document_id: z.null(),
      pages: z.null(),
      chunks: z.null(),
      message: z.string().nullable().optional(),
    })
    .strict(),
  z
    .object({
      filename: z.string().trim().min(1),
      status: z.literal('uploading'),
      document_id: z.null(),
      pages: z.null(),
      chunks: z.null(),
      message: z.string().nullable().optional(),
    })
    .strict(),
  z
    .object({
      filename: z.string().trim().min(1),
      status: z.literal('indexed'),
      document_id: z.string().trim().min(1),
      pages: z.number().int().min(0),
      chunks: z.number().int().min(0),
      message: z.string().nullable().optional(),
    })
    .strict(),
  z
    .object({
      filename: z.string().trim().min(1),
      status: z.literal('error'),
      document_id: z.null(),
      pages: z.null(),
      chunks: z.null(),
      message: z.string().nullable().optional(),
    })
    .strict(),
]);

export const RegistrationConfirmationInputSchema = z
  .object({
    document_id: z.string().trim().min(1),
    job_id: z.string().trim().min(1),
    confirm: z.literal(true),
    proposed: z.record(z.unknown()),
  })
  .strict();

export const RegistrationProposalSchema = z
  .object({
    talent_id: z.literal(null),
    job_id: z.string().trim().min(1).nullable(),
    status: z.literal('proposed'),
    proposed: z.record(z.unknown()),
    contact_preview: z.record(z.string().nullable()),
    highlights: z.array(z.string()),
    document_id: z.string().trim().min(1),
    pdf_saved: z.boolean(),
    storage: z.string(),
    s3_key: z.string().optional(),
  })
  .strict();

export const ChatDataPartSchemas = {
  session: z
    .object({
      sessionId: z.string(),
      resumed: z.boolean(),
      turnLockToken: z.string().optional(),
    })
    .strict(),
  moderation: z
    .object({
      action: z.string(),
      category: z.string().optional(),
      stage: z.string(),
      code: z.string().optional(),
      message: z.string().optional(),
    })
    .strict(),
  confirmation: ToolConfirmationChallengeSchema,
  shortlist: ShortlistEventSchema,
  document: DocumentAttachmentEventSchema,
} satisfies Record<string, z.ZodTypeAny>;

export type Candidate = z.infer<typeof CandidateSchema>;
export type Shortlist = z.infer<typeof ShortlistSchema>;
export type JobMatch = z.infer<typeof JobMatchSchema>;
export type JobMatchList = z.infer<typeof JobMatchListSchema>;
export type ShortlistEvent = z.infer<typeof ShortlistEventSchema>;
export type DocumentAttachmentEvent = z.infer<typeof DocumentAttachmentEventSchema>;
export type ChatDataParts = {
  [Name in keyof typeof ChatDataPartSchemas]: z.infer<(typeof ChatDataPartSchemas)[Name]>;
};
export type ChatUIMessage = UIMessage<never, ChatDataParts>;
