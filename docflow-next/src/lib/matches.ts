import { z } from 'zod';
import { type RequestContext } from '@/lib/auth/context';
import { getJob, type Job } from '@/lib/jobs';
import { searchTalents, TalentSenioritySchema, type Talent } from '@/lib/talents';

export const JobMatchSchema = z.object({
  talent_id: z.string(),
  display_name: z.string(),
  role: z.string(),
  seniority: TalentSenioritySchema,
  skills: z.array(z.string()),
  location: z.string(),
  shortlisted: z.boolean(),
  match_ats: z.number().int().min(0).max(100),
});

export const JobMatchListSchema = z.object({
  job_id: z.string(),
  matches: z.array(JobMatchSchema),
});

export const ListMatchesOptionsSchema = z.object({
  limit: z.number().int().min(1).max(100).optional(),
});

export type JobMatch = z.infer<typeof JobMatchSchema>;
export type JobMatchList = z.infer<typeof JobMatchListSchema>;
export type ListMatchesOptions = z.input<typeof ListMatchesOptionsSchema>;

export function matchAtsForJob(talent: Talent, job: Job | null): number {
  const baseline = talent.match_ats;

  if (job === null) {
    return baseline;
  }

  const jobSkills = job.skills.map((skill) => skill.toLowerCase());
  const hits = talent.skills.filter((skill) => jobSkills.includes(skill.toLowerCase())).length;
  const skillScore = (hits / Math.max(jobSkills.length, 1)) * 100;
  const seniorityBoost = talent.seniority === job.seniority
    ? 8
    : talent.seniority === 'staff'
      ? 4
      : 0;
  const blended = skillScore * 0.75 + baseline * 0.25 + seniorityBoost;

  return Math.min(99, Math.max(32, Math.round(blended)));
}

export const matchAts = matchAtsForJob;

export async function listMatches(
  jobId: string,
  options: ListMatchesOptions = {},
  ctx?: RequestContext,
): Promise<JobMatchList> {
  const { limit } = ListMatchesOptionsSchema.parse(options);
  const job = await getJob(jobId, ctx);
  const talents = await searchTalents({}, ctx);
  const matches = talents
    .map((talent) => JobMatchSchema.parse({
      talent_id: talent.talent_id,
      display_name: talent.display_name,
      role: talent.role,
      seniority: talent.seniority,
      skills: talent.skills,
      location: talent.location,
      shortlisted: talent.shortlisted,
      match_ats: matchAtsForJob(talent, job),
    }))
    .sort((left, right) => {
      const scoreOrder = right.match_ats - left.match_ats;
      if (scoreOrder !== 0) return scoreOrder;
      if (left.talent_id < right.talent_id) return -1;
      if (left.talent_id > right.talent_id) return 1;
      return 0;
    });

  return JobMatchListSchema.parse({
    job_id: job.job_id,
    matches: limit === undefined ? matches : matches.slice(0, Math.max(1, limit)),
  });
}
