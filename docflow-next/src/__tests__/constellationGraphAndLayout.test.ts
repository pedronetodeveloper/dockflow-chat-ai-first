import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildConstellationSnapshot,
  type ConstellationJobRankingEntry,
  type ConstellationTalentFreshnessEntry,
} from '@/lib/constellation/graph';
import { computeConstellationLayout } from '@/lib/constellation/layout';
import {
  CONSTELLATION_VIEWBOX,
  ConstellationFilterSchema,
  ConstellationSnapshotSchema,
  DENSITY_LIMITS,
} from '@/lib/constellation/schemas';
import type { Job } from '@/lib/jobs';
import type { ProcessPublic } from '@/lib/processes';
import type { Talent } from '@/lib/talents';

const NOW = new Date('2026-12-23T12:00:00.000Z');
const MS_PER_DAY = 86_400_000;

function daysAgoIso(days: number): string {
  return new Date(NOW.getTime() - days * MS_PER_DAY).toISOString();
}

function makeJob(overrides: Partial<Job> & Pick<Job, 'job_id'>): Job {
  return {
    title: `Vaga ${overrides.job_id}`,
    team: 'Plataforma',
    seniority: 'senior',
    skills: ['TypeScript', 'Next.js'],
    location: 'Remoto BR',
    status: 'aberta',
    ...overrides,
  };
}

function makeTalent(overrides: Partial<Talent> & Pick<Talent, 'talent_id'>): Talent {
  return {
    display_name: `Talento ${overrides.talent_id}`,
    role: 'Engenheiro de Software',
    seniority: 'senior',
    skills: ['TypeScript', 'Next.js'],
    domains: ['plataforma'],
    summary: 'Resumo interno que não deve aparecer no snapshot',
    availability: 'Imediato',
    location: 'Remoto BR',
    shortlisted: false,
    match_ats: 80,
    ...overrides,
  };
}

function makeProcess(
  overrides: Partial<ProcessPublic> &
    Pick<ProcessPublic, 'process_id' | 'job_id' | 'talent_id' | 'stage'>,
): ProcessPublic {
  const ts = daysAgoIso(2);
  return {
    display_name: `Talento ${overrides.talent_id}`,
    owner_recruiter_id: 'MR.ROBOT',
    version: 1,
    updated_at: ts,
    created_at: ts,
    stage_entered_at: ts,
    last_activity_at: ts,
    last_candidate_response_at: ts,
    next_action: null,
    closed_at: null,
    closed_reason: null,
    previous_stage: null,
    sla: {
      stage_age_hours: 12,
      sla_limit_hours: 72,
      sla_status: 'on_track',
      is_unresponsive: false,
      unresponsive_hours: null,
    },
    ...overrides,
  };
}

function makeRankingEntry(
  scores: Record<string, { score: number; confidence_level?: 'high' | 'medium' | 'low' }>,
  options?: {
    ranking_version?: number | null;
    ranking_source?: 'persisted' | 'computed_live';
    ranking_applied_at?: string | null;
  },
): ConstellationJobRankingEntry {
  const scoreMap = new Map(
    Object.entries(scores).map(([talentId, value]) => [
      talentId,
      {
        score: value.score,
        confidence_level: value.confidence_level ?? 'high',
      },
    ]),
  );
  return {
    ranking_version: options?.ranking_version ?? 1,
    ranking_source: options?.ranking_source ?? 'persisted',
    ranking_applied_at:
      options?.ranking_applied_at !== undefined ? options.ranking_applied_at : daysAgoIso(1),
    scores: scoreMap,
  };
}

function distance(x1: number, y1: number, x2: number, y2: number): number {
  return Math.hypot(x2 - x1, y2 - y1);
}

describe('production constellation ownership', () => {
  it('routes the shell through the authoritative owner without synthetic graph data', () => {
    const shell = readFileSync(resolve(process.cwd(), 'src/components/layout/DocFlowShell.tsx'), 'utf8');
    const owner = readFileSync(resolve(process.cwd(), 'src/components/ContextualConstellation.tsx'), 'utf8');

    expect(shell).toContain('<ContextualConstellation');
    expect(shell).not.toContain('ConstellationView');
    expect(shell).not.toContain('ConstellationNodeItem');
    expect(owner).toContain('fetch(`/api/constellation?${params.toString()}`');
    expect(owner).not.toMatch(/edges\s*=\s*\[\]/);
  });
});

describe('buildConstellationSnapshot', () => {
  it('supports overview, job focus, and talent focus modes', () => {
    const jobs = [makeJob({ job_id: 'JOB_001' }), makeJob({ job_id: 'JOB_002' })];
    const talents = [makeTalent({ talent_id: 'TAL_001' }), makeTalent({ talent_id: 'TAL_002' })];
    const jobRankings = new Map<string, ConstellationJobRankingEntry>([
      ['JOB_001', makeRankingEntry({ TAL_001: { score: 88 }, TAL_002: { score: 62 } })],
      ['JOB_002', makeRankingEntry({ TAL_001: { score: 74 }, TAL_002: { score: 81 } })],
    ]);

    const overview = buildConstellationSnapshot({
      jobs,
      talents,
      processes: [],
      jobRankings,
      talentFreshness: new Map(),
      filters: ConstellationFilterSchema.parse({}),
      now: NOW,
    });
    expect(overview.focus_mode).toBe('overview');
    expect(overview.talents.every((t) => t.focus_score === null)).toBe(true);

    const jobFocused = buildConstellationSnapshot({
      jobs,
      talents,
      processes: [],
      jobRankings,
      talentFreshness: new Map(),
      filters: ConstellationFilterSchema.parse({ job_id: 'JOB_001' }),
      now: NOW,
    });
    expect(jobFocused.focus_mode).toBe('job');
    expect(jobFocused.talents.find((t) => t.talent_id === 'TAL_001')?.focus_score).toBe(88);
    expect(jobFocused.talents.find((t) => t.talent_id === 'TAL_002')?.focus_score).toBe(62);

    const talentFocused = buildConstellationSnapshot({
      jobs,
      talents,
      processes: [],
      jobRankings,
      talentFreshness: new Map(),
      filters: ConstellationFilterSchema.parse({ talent_id: 'TAL_002' }),
      now: NOW,
    });
    expect(talentFocused.focus_mode).toBe('talent');
    expect(talentFocused.talents[0]?.talent_id).toBe('TAL_002');
  });

  it('detects is_new honestly using created_at_hint and newThresholdDays', () => {
    const jobs = [makeJob({ job_id: 'JOB_001' })];
    const talents = [
      makeTalent({ talent_id: 'TAL_NEW' }),
      makeTalent({ talent_id: 'TAL_NULL' }),
      makeTalent({ talent_id: 'TAL_OLD' }),
      makeTalent({ talent_id: 'TAL_FUTURE' }),
    ];
    const freshness = new Map<string, ConstellationTalentFreshnessEntry>([
      ['TAL_NEW', { created_at_hint: daysAgoIso(3), source_updated_at: null }],
      ['TAL_NULL', { created_at_hint: null, source_updated_at: daysAgoIso(1) }],
      ['TAL_OLD', { created_at_hint: daysAgoIso(8), source_updated_at: null }],
      [
        'TAL_FUTURE',
        {
          created_at_hint: new Date(NOW.getTime() + MS_PER_DAY).toISOString(),
          source_updated_at: null,
        },
      ],
    ]);

    const snapshot = buildConstellationSnapshot({
      jobs,
      talents,
      processes: [],
      jobRankings: new Map([['JOB_001', makeRankingEntry({})]]),
      talentFreshness: freshness,
      filters: ConstellationFilterSchema.parse({}),
      now: NOW,
      newThresholdDays: 7,
    });

    const byId = new Map(snapshot.talents.map((t) => [t.talent_id, t]));
    expect(byId.get('TAL_NEW')?.is_new).toBe(true);
    expect(byId.get('TAL_NULL')?.is_new).toBe(false);
    expect(byId.get('TAL_OLD')?.is_new).toBe(false);
    expect(byId.get('TAL_FUTURE')?.is_new).toBe(false);
  });

  it('reports honest is_stale and deduplicated stale_reasons for jobs and talents', () => {
    const jobs = [
      makeJob({ job_id: 'JOB_LIVE' }),
      makeJob({ job_id: 'JOB_OLD' }),
      makeJob({ job_id: 'JOB_NEWER' }),
      makeJob({ job_id: 'JOB_SLA' }),
    ];
    const talents = [
      makeTalent({ talent_id: 'TAL_FRESH' }),
      makeTalent({ talent_id: 'TAL_NEWER' }),
      makeTalent({ talent_id: 'TAL_SLA' }),
      makeTalent({ talent_id: 'TAL_UNRESP' }),
    ];

    const jobRankings = new Map<string, ConstellationJobRankingEntry>([
      [
        'JOB_LIVE',
        makeRankingEntry(
          { TAL_FRESH: { score: 80 } },
          { ranking_version: null, ranking_source: 'computed_live', ranking_applied_at: null },
        ),
      ],
      [
        'JOB_OLD',
        makeRankingEntry(
          { TAL_FRESH: { score: 80 } },
          { ranking_applied_at: daysAgoIso(20) },
        ),
      ],
      [
        'JOB_NEWER',
        makeRankingEntry(
          { TAL_NEWER: { score: 82 } },
          { ranking_applied_at: daysAgoIso(5) },
        ),
      ],
      [
        'JOB_SLA',
        makeRankingEntry(
          { TAL_SLA: { score: 85 }, TAL_UNRESP: { score: 78 } },
          { ranking_applied_at: daysAgoIso(1) },
        ),
      ],
    ]);

    const processes: ProcessPublic[] = [
      makeProcess({
        process_id: 'PROC_1',
        job_id: 'JOB_SLA',
        talent_id: 'TAL_SLA',
        stage: 'triagem',
        sla: {
          stage_age_hours: 120,
          sla_limit_hours: 72,
          sla_status: 'breached',
          is_unresponsive: false,
          unresponsive_hours: null,
        },
      }),
      makeProcess({
        process_id: 'PROC_2',
        job_id: 'JOB_SLA',
        talent_id: 'TAL_SLA',
        stage: 'entrevista',
        sla: {
          stage_age_hours: 150,
          sla_limit_hours: 96,
          sla_status: 'breached',
          is_unresponsive: true,
          unresponsive_hours: 96,
        },
      }),
      makeProcess({
        process_id: 'PROC_3',
        job_id: 'JOB_SLA',
        talent_id: 'TAL_UNRESP',
        stage: 'aplicado',
        sla: {
          stage_age_hours: 90,
          sla_limit_hours: 48,
          sla_status: 'at_risk',
          is_unresponsive: true,
          unresponsive_hours: 72,
        },
      }),
    ];

    const freshness = new Map<string, ConstellationTalentFreshnessEntry>([
      ['TAL_NEWER', { created_at_hint: daysAgoIso(10), source_updated_at: daysAgoIso(1) }],
    ]);

    const snapshot = buildConstellationSnapshot({
      jobs,
      talents,
      processes,
      jobRankings,
      talentFreshness: freshness,
      filters: ConstellationFilterSchema.parse({}),
      now: NOW,
      staleThresholdDays: 14,
    });

    const jobsById = new Map(snapshot.jobs.map((j) => [j.job_id, j]));
    expect(jobsById.get('JOB_LIVE')?.is_stale).toBe(true);
    expect(jobsById.get('JOB_LIVE')?.stale_reasons).toEqual(['no_ranking_snapshot']);

    expect(jobsById.get('JOB_OLD')?.is_stale).toBe(true);
    expect(jobsById.get('JOB_OLD')?.stale_reasons).toEqual(['ranking_older_than_threshold']);

    expect(jobsById.get('JOB_NEWER')?.is_stale).toBe(true);
    expect(jobsById.get('JOB_NEWER')?.stale_reasons).toEqual(['source_newer_than_ranking']);

    const slaJobReasons = jobsById.get('JOB_SLA')?.stale_reasons ?? [];
    expect(jobsById.get('JOB_SLA')?.is_stale).toBe(true);
    expect(slaJobReasons).toContain('process_sla_breached');
    expect(slaJobReasons).toContain('process_unresponsive');
    expect(new Set(slaJobReasons).size).toBe(slaJobReasons.length);

    const talentsById = new Map(snapshot.talents.map((t) => [t.talent_id, t]));
    expect(talentsById.get('TAL_SLA')?.is_stale).toBe(true);
    expect(talentsById.get('TAL_SLA')?.stale_reasons).toEqual(['process_sla_breached']);
    expect(talentsById.get('TAL_UNRESP')?.stale_reasons).toEqual(['process_unresponsive']);
    expect(talentsById.get('TAL_NEWER')?.stale_reasons).toEqual(['source_newer_than_ranking']);
  });

  it('computes glow_intensity monotonically and clamps to [0, 1]', () => {
    const jobs = [makeJob({ job_id: 'JOB_001' })];
    const talents = [
      makeTalent({ talent_id: 'TAL_NONE' }),
      makeTalent({ talent_id: 'TAL_LOW' }),
      makeTalent({ talent_id: 'TAL_30' }),
      makeTalent({ talent_id: 'TAL_50' }),
      makeTalent({ talent_id: 'TAL_75' }),
      makeTalent({ talent_id: 'TAL_100' }),
      makeTalent({ talent_id: 'TAL_OVER' }),
    ];
    const jobRankings = new Map<string, ConstellationJobRankingEntry>([
      [
        'JOB_001',
        makeRankingEntry({
          TAL_LOW: { score: 0 },
          TAL_30: { score: 30 },
          TAL_50: { score: 50 },
          TAL_75: { score: 75 },
          TAL_100: { score: 100 },
          TAL_OVER: { score: 140 },
        }),
      ],
    ]);

    const snapshot = buildConstellationSnapshot({
      jobs,
      talents,
      processes: [],
      jobRankings,
      talentFreshness: new Map(),
      filters: ConstellationFilterSchema.parse({}),
      now: NOW,
    });

    const glow = (id: string) =>
      snapshot.talents.find((t) => t.talent_id === id)?.glow_intensity ?? -1;

    expect(glow('TAL_NONE')).toBe(0);
    expect(glow('TAL_LOW')).toBe(0);
    expect(glow('TAL_30')).toBe(0);
    expect(glow('TAL_50')).toBeGreaterThan(glow('TAL_30'));
    expect(glow('TAL_75')).toBeGreaterThan(glow('TAL_50'));
    expect(glow('TAL_100')).toBeGreaterThan(glow('TAL_75'));
    expect(glow('TAL_100')).toBe(1);
    expect(glow('TAL_OVER')).toBe(1);
  });

  it('enforces density caps, marks meta.truncated, and retains focused entities', () => {
    const jobs = Array.from({ length: 24 }, (_, idx) =>
      makeJob({
        job_id: `JOB_${String(idx + 1).padStart(3, '0')}`,
        status: idx === 23 ? 'fechada' : 'aberta',
      }),
    );
    const talents = Array.from({ length: 110 }, (_, idx) =>
      makeTalent({
        talent_id: `TAL_${String(idx + 1).padStart(3, '0')}`,
        shortlisted: false,
      }),
    );
    const scoreEntries: Record<string, { score: number }> = {};
    for (let i = 0; i < talents.length; i += 1) {
      scoreEntries[talents[i]!.talent_id] = { score: i === 109 ? 35 : 85 };
    }
    const jobRankings = new Map<string, ConstellationJobRankingEntry>(
      jobs.map((job) => [job.job_id, makeRankingEntry(scoreEntries)]),
    );

    for (const density of ['compact', 'balanced', 'expanded'] as const) {
      const limits = DENSITY_LIMITS[density];
      const snapshot = buildConstellationSnapshot({
        jobs,
        talents,
        processes: [],
        jobRankings,
        talentFreshness: new Map(),
        filters: ConstellationFilterSchema.parse({ density }),
        now: NOW,
      });

      expect(snapshot.meta.truncated).toBe(true);
      expect(snapshot.jobs.length).toBeLessThanOrEqual(limits.maxJobs);
      expect(snapshot.talents.length).toBeLessThanOrEqual(limits.maxTalents);
      expect(snapshot.edges.length).toBeLessThanOrEqual(limits.maxEdges);
    }

    const focusedJobSnap = buildConstellationSnapshot({
      jobs,
      talents,
      processes: [],
      jobRankings,
      talentFreshness: new Map(),
      filters: ConstellationFilterSchema.parse({
        density: 'compact',
        job_id: 'JOB_024',
        include_closed: false,
      }),
      now: NOW,
    });
    expect(focusedJobSnap.jobs.some((j) => j.job_id === 'JOB_024')).toBe(true);

    const focusedTalentSnap = buildConstellationSnapshot({
      jobs,
      talents,
      processes: [],
      jobRankings,
      talentFreshness: new Map(),
      filters: ConstellationFilterSchema.parse({
        density: 'compact',
        talent_id: 'TAL_110',
        shortlisted_only: true,
      }),
      now: NOW,
    });
    expect(focusedTalentSnap.talents.some((t) => t.talent_id === 'TAL_110')).toBe(true);
  });

  it('caps shortlist edges at 2 per talent in overview and keeps shortlist/pipeline below min_score', () => {
    const jobs = [
      makeJob({ job_id: 'JOB_001' }),
      makeJob({ job_id: 'JOB_002' }),
      makeJob({ job_id: 'JOB_003' }),
    ];
    const talents = [makeTalent({ talent_id: 'TAL_SL', shortlisted: true })];
    const jobRankings = new Map<string, ConstellationJobRankingEntry>([
      ['JOB_001', makeRankingEntry({ TAL_SL: { score: 62 } })],
      ['JOB_002', makeRankingEntry({ TAL_SL: { score: 58 } })],
      ['JOB_003', makeRankingEntry({ TAL_SL: { score: 55 } })],
    ]);
    const processes = [
      makeProcess({
        process_id: 'PROC_LOW',
        job_id: 'JOB_003',
        talent_id: 'TAL_SL',
        stage: 'triagem',
      }),
    ];

    const snapshot = buildConstellationSnapshot({
      jobs,
      talents,
      processes,
      jobRankings,
      talentFreshness: new Map(),
      filters: ConstellationFilterSchema.parse({ min_score: 80 }),
      now: NOW,
    });

    const strongEdges = snapshot.edges.filter((e) => e.kind === 'strong_match');
    const shortlistEdges = snapshot.edges.filter((e) => e.kind === 'shortlist');
    const pipelineEdges = snapshot.edges.filter((e) => e.kind === 'pipeline');

    expect(strongEdges).toHaveLength(0);
    expect(shortlistEdges).toHaveLength(2);
    expect(shortlistEdges.map((e) => e.job_id)).toEqual(['JOB_001', 'JOB_002']);
    expect(pipelineEdges).toHaveLength(1);
    expect(pipelineEdges[0]?.job_id).toBe('JOB_003');
  });

  it('masks PII via maskText and enforces strict output schema', () => {
    const jobs = [
      makeJob({
        job_id: 'JOB_PII',
        title: 'Dev contato@empresa.com CPF 123.456.789-00',
        team: 'Core (11) 98765-4321',
      }),
    ];
    const talents = [
      makeTalent({
        talent_id: 'TAL_PII',
        display_name: 'Maria maria@email.com',
        role: 'Eng 999.888.777-66 (21) 91234-5678',
      }),
    ];

    const snapshot = buildConstellationSnapshot({
      jobs,
      talents,
      processes: [],
      jobRankings: new Map([['JOB_PII', makeRankingEntry({})]]),
      talentFreshness: new Map(),
      filters: ConstellationFilterSchema.parse({}),
      now: NOW,
    });

    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('contato@empresa.com');
    expect(serialized).not.toContain('123.456.789-00');
    expect(serialized).not.toContain('98765-4321');
    expect(serialized).not.toContain('maria@email.com');
    expect(serialized).not.toContain('999.888.777-66');
    expect(serialized).not.toContain('91234-5678');
    expect(serialized).not.toContain('Resumo interno');
    expect(serialized).toContain('***@***');
    expect(serialized).toContain('***.***.***-**');
    expect(serialized).toContain('***-****');

    expect(ConstellationSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(
      ConstellationSnapshotSchema.safeParse({ ...snapshot, company_id: 'acme' }).success,
    ).toBe(false);
  });
});

describe('computeConstellationLayout', () => {
  const minX = CONSTELLATION_VIEWBOX.padding;
  const maxX = CONSTELLATION_VIEWBOX.width - CONSTELLATION_VIEWBOX.padding;
  const minY = CONSTELLATION_VIEWBOX.padding;
  const maxY = CONSTELLATION_VIEWBOX.height - CONSTELLATION_VIEWBOX.padding;

  it('produces byte-identical coordinates across repeated calls for the same snapshot', () => {
    const jobs = [makeJob({ job_id: 'JOB_001' }), makeJob({ job_id: 'JOB_002' })];
    const talents = Array.from({ length: 12 }, (_, idx) =>
      makeTalent({
        talent_id: `TAL_${String(idx + 1).padStart(3, '0')}`,
        shortlisted: idx % 3 === 0,
      }),
    );
    const jobRankings = new Map<string, ConstellationJobRankingEntry>([
      [
        'JOB_001',
        makeRankingEntry(
          Object.fromEntries(talents.map((t, i) => [t.talent_id, { score: 65 + i * 2 }])),
        ),
      ],
      [
        'JOB_002',
        makeRankingEntry(
          Object.fromEntries(talents.map((t, i) => [t.talent_id, { score: 90 - i * 2 }])),
        ),
      ],
    ]);

    const snapshot = buildConstellationSnapshot({
      jobs,
      talents,
      processes: [],
      jobRankings,
      talentFreshness: new Map(),
      filters: ConstellationFilterSchema.parse({}),
      now: NOW,
    });

    const first = computeConstellationLayout(snapshot);
    const second = computeConstellationLayout(snapshot);

    const serialize = (layout: ReturnType<typeof computeConstellationLayout>) =>
      JSON.stringify(layout.nodeList.map((n) => ({ id: n.id, x: n.x, y: n.y, r: n.r })));

    expect(serialize(first)).toBe(serialize(second));
  });

  it('yields finite clamped coordinates across empty, single-node, and dense snapshots', () => {
    const cases = [
      buildConstellationSnapshot({
        jobs: [],
        talents: [],
        processes: [],
        jobRankings: new Map(),
        talentFreshness: new Map(),
        filters: ConstellationFilterSchema.parse({}),
        now: NOW,
      }),
      buildConstellationSnapshot({
        jobs: [makeJob({ job_id: 'JOB_ONLY' })],
        talents: [],
        processes: [],
        jobRankings: new Map(),
        talentFreshness: new Map(),
        filters: ConstellationFilterSchema.parse({}),
        now: NOW,
      }),
      buildConstellationSnapshot({
        jobs: [],
        talents: [makeTalent({ talent_id: 'TAL_ONLY' })],
        processes: [],
        jobRankings: new Map(),
        talentFreshness: new Map(),
        filters: ConstellationFilterSchema.parse({}),
        now: NOW,
      }),
      (() => {
        const jobs = Array.from({ length: 20 }, (_, i) =>
          makeJob({ job_id: `JOB_${String(i + 1).padStart(3, '0')}` }),
        );
        const talents = Array.from({ length: 96 }, (_, i) =>
          makeTalent({
            talent_id: `TAL_${String(i + 1).padStart(3, '0')}`,
            shortlisted: i % 5 === 0,
          }),
        );
        const scores = Object.fromEntries(
          talents.map((t, i) => [t.talent_id, { score: 55 + (i % 40) }]),
        );
        return buildConstellationSnapshot({
          jobs,
          talents,
          processes: [],
          jobRankings: new Map(jobs.map((j) => [j.job_id, makeRankingEntry(scores)])),
          talentFreshness: new Map(),
          filters: ConstellationFilterSchema.parse({ density: 'expanded' }),
          now: NOW,
        });
      })(),
    ];

    for (const snapshot of cases) {
      const layout = computeConstellationLayout(snapshot);
      for (const node of layout.nodeList) {
        expect(Number.isFinite(node.x)).toBe(true);
        expect(Number.isFinite(node.y)).toBe(true);
        expect(Number.isFinite(node.r)).toBe(true);
        expect(node.x).toBeGreaterThanOrEqual(minX);
        expect(node.x).toBeLessThanOrEqual(maxX);
        expect(node.y).toBeGreaterThanOrEqual(minY);
        expect(node.y).toBeLessThanOrEqual(maxY);
      }
      for (const edge of layout.edges) {
        expect(Number.isFinite(edge.x1)).toBe(true);
        expect(Number.isFinite(edge.y1)).toBe(true);
        expect(Number.isFinite(edge.x2)).toBe(true);
        expect(Number.isFinite(edge.y2)).toBe(true);
      }
    }
  });

  it('pins focused job at (480, 280) and dims unrelated nodes', () => {
    const jobs = [makeJob({ job_id: 'JOB_FOCUS' }), makeJob({ job_id: 'JOB_OTHER' })];
    const talents = [
      makeTalent({ talent_id: 'TAL_CONNECTED' }),
      makeTalent({ talent_id: 'TAL_UNRELATED' }),
    ];
    const snapshot = buildConstellationSnapshot({
      jobs,
      talents,
      processes: [],
      jobRankings: new Map([
        ['JOB_FOCUS', makeRankingEntry({ TAL_CONNECTED: { score: 90 } })],
        ['JOB_OTHER', makeRankingEntry({ TAL_UNRELATED: { score: 88 } })],
      ]),
      talentFreshness: new Map(),
      filters: ConstellationFilterSchema.parse({ job_id: 'JOB_FOCUS' }),
      now: NOW,
    });

    const layout = computeConstellationLayout(snapshot);
    const focused = layout.nodes.get('job:JOB_FOCUS');
    const otherJob = layout.nodes.get('job:JOB_OTHER');
    const connected = layout.nodes.get('talent:TAL_CONNECTED');
    const unrelated = layout.nodes.get('talent:TAL_UNRELATED');

    expect(focused?.x).toBe(480);
    expect(focused?.y).toBe(280);
    expect(focused?.selected).toBe(true);
    expect(connected?.dimmed).toBe(false);
    expect(otherJob?.dimmed).toBe(true);
    expect(unrelated?.dimmed).toBe(true);
  });

  it('pins focused talent at (480, 280) and places higher-scoring jobs closer', () => {
    const jobs = [makeJob({ job_id: 'JOB_HIGH' }), makeJob({ job_id: 'JOB_LOW' })];
    const talents = [makeTalent({ talent_id: 'TAL_FOCUS' })];
    const snapshot = buildConstellationSnapshot({
      jobs,
      talents,
      processes: [],
      jobRankings: new Map([
        ['JOB_HIGH', makeRankingEntry({ TAL_FOCUS: { score: 95 } })],
        ['JOB_LOW', makeRankingEntry({ TAL_FOCUS: { score: 55 } })],
      ]),
      talentFreshness: new Map(),
      filters: ConstellationFilterSchema.parse({ talent_id: 'TAL_FOCUS', min_score: 50 }),
      now: NOW,
    });

    const layout = computeConstellationLayout(snapshot);
    const focused = layout.nodes.get('talent:TAL_FOCUS');
    const highJob = layout.nodes.get('job:JOB_HIGH');
    const lowJob = layout.nodes.get('job:JOB_LOW');

    expect(focused?.x).toBe(480);
    expect(focused?.y).toBe(280);
    expect(focused?.selected).toBe(true);
    expect(highJob).toBeDefined();
    expect(lowJob).toBeDefined();

    const distHigh = distance(focused!.x, focused!.y, highJob!.x, highJob!.y);
    const distLow = distance(focused!.x, focused!.y, lowJob!.x, lowJob!.y);
    expect(distHigh).toBeLessThan(distLow);
  });
});
