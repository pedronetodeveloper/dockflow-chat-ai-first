import {
  CONSTELLATION_VIEWBOX,
  type ConstellationEdge,
  type ConstellationEdgeKind,
  type ConstellationSnapshot,
} from '@/lib/constellation/schemas';
import { isTerminalStage } from '@/lib/pipeline/schemas';

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const MIN_X = CONSTELLATION_VIEWBOX.padding;
const MAX_X = CONSTELLATION_VIEWBOX.width - CONSTELLATION_VIEWBOX.padding;
const MIN_Y = CONSTELLATION_VIEWBOX.padding;
const MAX_Y = CONSTELLATION_VIEWBOX.height - CONSTELLATION_VIEWBOX.padding;
const CENTER_X = CONSTELLATION_VIEWBOX.centerX;
const CENTER_Y = CONSTELLATION_VIEWBOX.centerY;

export interface LayoutNode {
  id: string;
  kind: 'job' | 'talent';
  x: number;
  y: number;
  r: number;
  orbit: number;
  dimmed: boolean;
  selected: boolean;
}

export interface LayoutEdge {
  id: string;
  kind: ConstellationEdgeKind;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  is_stale: boolean;
  strength: number;
  dimmed: boolean;
  highlighted: boolean;
}

export interface ConstellationLayoutResult {
  viewBox: { width: number; height: number };
  nodes: Map<string, LayoutNode>;
  nodeList: LayoutNode[];
  edges: LayoutEdge[];
}

export interface ConstellationLayoutSelection {
  jobId?: string | null;
  talentId?: string | null;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

function round2(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.round(value * 100) / 100;
}

function clampNodePosition(node: LayoutNode): void {
  const safeX = Number.isFinite(node.x) ? node.x : CENTER_X;
  const safeY = Number.isFinite(node.y) ? node.y : CENTER_Y;
  node.x = clamp(safeX, MIN_X, MAX_X);
  node.y = clamp(safeY, MIN_Y, MAX_Y);
}

function ellipsePoint(rx: number, ry: number, angle: number): { x: number; y: number } {
  return {
    x: clamp(CENTER_X + rx * Math.cos(angle), MIN_X, MAX_X),
    y: clamp(CENTER_Y + ry * Math.sin(angle), MIN_Y, MAX_Y),
  };
}

function resolveAnchorJobMap(
  snapshot: ConstellationSnapshot,
): Map<string, { jobId: string; score: number }> {
  const anchorByTalent = new Map<string, { jobId: string; score: number }>();

  for (const edge of snapshot.edges) {
    const scoreWeight =
      edge.score ?? (edge.kind === 'pipeline' ? 80 : edge.kind === 'shortlist' ? 60 : 50);
    const current = anchorByTalent.get(edge.talent_id);
    if (!current || scoreWeight > current.score) {
      anchorByTalent.set(edge.talent_id, { jobId: edge.job_id, score: scoreWeight });
    }
  }

  return anchorByTalent;
}

function computeOverviewNodes(
  snapshot: ConstellationSnapshot,
  selectedJobId: string | null,
  selectedTalentId: string | null,
): { nodes: LayoutNode[]; pinnedIds: Set<string> } {
  const nodes: LayoutNode[] = [];
  const pinnedIds = new Set<string>();
  const jobPositions = new Map<string, { x: number; y: number; angle: number }>();

  const jobCount = snapshot.jobs.length;
  for (let i = 0; i < jobCount; i += 1) {
    const job = snapshot.jobs[i]!;
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, jobCount);
    const pos = jobCount === 1 ? { x: CENTER_X, y: CENTER_Y } : ellipsePoint(210, 130, angle);
    jobPositions.set(job.job_id, { x: pos.x, y: pos.y, angle });

    const r = Math.round(clamp(16 + job.strong_match_count * 0.6, 16, 22));
    nodes.push({
      id: job.id,
      kind: 'job',
      x: pos.x,
      y: pos.y,
      r,
      orbit: 0,
      dimmed: false,
      selected: selectedJobId === job.job_id,
    });
    if (jobCount === 1) {
      pinnedIds.add(job.id);
    }
  }

  const anchorByTalent = resolveAnchorJobMap(snapshot);
  const talentsByJob = new Map<string, typeof snapshot.talents>();
  const unconnectedTalents: typeof snapshot.talents = [];

  for (const talent of snapshot.talents) {
    const anchor = anchorByTalent.get(talent.talent_id);
    if (anchor && jobPositions.has(anchor.jobId)) {
      const group = talentsByJob.get(anchor.jobId) ?? [];
      group.push(talent);
      talentsByJob.set(anchor.jobId, group);
    } else {
      unconnectedTalents.push(talent);
    }
  }

  for (const [jobId, group] of talentsByJob.entries()) {
    const anchor = jobPositions.get(jobId)!;
    const baseAngle = jobCount === 1 ? -Math.PI / 2 : anchor.angle;

    for (let i = 0; i < group.length; i += 1) {
      const talent = group[i]!;
      const bucket = Math.floor(i / 6);
      const localRadius =
        jobCount === 1 ? 150 + bucket * 56 : 74 + bucket * 34 + (i % 2) * 14;
      const spreadAngle = baseAngle + ((i + 1) * GOLDEN_ANGLE);
      const x = clamp(anchor.x + Math.cos(spreadAngle) * localRadius, MIN_X, MAX_X);
      const y = clamp(anchor.y + Math.sin(spreadAngle) * localRadius * 0.85, MIN_Y, MAX_Y);
      const r = talent.shortlisted ? 11 : 9;

      nodes.push({
        id: talent.id,
        kind: 'talent',
        x,
        y,
        r,
        orbit: 1 + bucket,
        dimmed: false,
        selected: selectedTalentId === talent.talent_id,
      });
    }
  }

  const haloCount = unconnectedTalents.length;
  for (let i = 0; i < haloCount; i += 1) {
    const talent = unconnectedTalents[i]!;
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, haloCount) + i * 0.03;
    const pos = ellipsePoint(410, 225, angle);
    nodes.push({
      id: talent.id,
      kind: 'talent',
      x: pos.x,
      y: pos.y,
      r: talent.shortlisted ? 10 : 8,
      orbit: 3,
      dimmed: false,
      selected: selectedTalentId === talent.talent_id,
    });
  }

  return { nodes, pinnedIds };
}

function computeJobFocusedNodes(
  snapshot: ConstellationSnapshot,
  focusJobId: string,
  selectedTalentId: string | null,
): { nodes: LayoutNode[]; pinnedIds: Set<string> } {
  const nodes: LayoutNode[] = [];
  const pinnedIds = new Set<string>();

  const edgesByTalentForFocus = new Map<string, ConstellationEdge[]>();
  for (const edge of snapshot.edges) {
    if (edge.job_id !== focusJobId) {
      continue;
    }
    const list = edgesByTalentForFocus.get(edge.talent_id) ?? [];
    list.push(edge);
    edgesByTalentForFocus.set(edge.talent_id, list);
  }

  const innerTalents: typeof snapshot.talents = [];
  const middleTalents: typeof snapshot.talents = [];
  const outerTalents: typeof snapshot.talents = [];
  const unrelatedTalents: typeof snapshot.talents = [];

  for (const talent of snapshot.talents) {
    const focusEdges = edgesByTalentForFocus.get(talent.talent_id) ?? [];
    const hasFocusConnection = focusEdges.length > 0 || talent.focus_score !== null;

    if (!hasFocusConnection) {
      unrelatedTalents.push(talent);
      continue;
    }

    const hasActivePipeline = focusEdges.some(
      (edge) => edge.kind === 'pipeline' && edge.stage !== null && !isTerminalStage(edge.stage),
    );
    const focusScore = talent.focus_score ?? focusEdges[0]?.score ?? null;

    if ((focusScore !== null && focusScore >= 85) || hasActivePipeline) {
      innerTalents.push(talent);
    } else if ((focusScore !== null && focusScore >= 70) || talent.shortlisted) {
      middleTalents.push(talent);
    } else {
      outerTalents.push(talent);
    }
  }

  const otherJobs = snapshot.jobs.filter((job) => job.job_id !== focusJobId);
  const focusedJob = snapshot.jobs.find((job) => job.job_id === focusJobId);
  if (focusedJob) {
    nodes.push({
      id: focusedJob.id,
      kind: 'job',
      x: CENTER_X,
      y: CENTER_Y,
      r: 22,
      orbit: 0,
      dimmed: false,
      selected: true,
    });
    pinnedIds.add(focusedJob.id);
  }

  const placeRing = (
    items: typeof snapshot.talents,
    rx: number,
    ry: number,
    orbit: number,
    dimmed: boolean,
    angleOffset: number,
  ) => {
    const count = items.length;
    for (let i = 0; i < count; i += 1) {
      const talent = items[i]!;
      const angle = angleOffset + (2 * Math.PI * i) / Math.max(1, count);
      const pos = ellipsePoint(rx, ry, angle);
      nodes.push({
        id: talent.id,
        kind: 'talent',
        x: pos.x,
        y: pos.y,
        r: dimmed ? 8 : talent.shortlisted ? 11 : 9,
        orbit,
        dimmed,
        selected: selectedTalentId === talent.talent_id,
      });
    }
  };

  placeRing(innerTalents, 165, 115, 1, false, -Math.PI / 2);
  placeRing(middleTalents, 290, 185, 2, false, -Math.PI / 2 + GOLDEN_ANGLE * 0.5);
  placeRing(outerTalents, 400, 232, 3, false, -Math.PI / 2 + GOLDEN_ANGLE);
  placeRing(unrelatedTalents, 424, 240, 4, true, Math.PI / 6);

  const otherCount = otherJobs.length;
  for (let i = 0; i < otherCount; i += 1) {
    const job = otherJobs[i]!;
    const angle = Math.PI + (2 * Math.PI * i) / Math.max(1, otherCount);
    const pos = ellipsePoint(424, 240, angle);
    nodes.push({
      id: job.id,
      kind: 'job',
      x: pos.x,
      y: pos.y,
      r: 12,
      orbit: 4,
      dimmed: true,
      selected: false,
    });
  }

  return { nodes, pinnedIds };
}

function computeTalentFocusedNodes(
  snapshot: ConstellationSnapshot,
  focusTalentId: string,
  selectedJobId: string | null,
): { nodes: LayoutNode[]; pinnedIds: Set<string> } {
  const nodes: LayoutNode[] = [];
  const pinnedIds = new Set<string>();

  const bestScoreByJob = new Map<string, number>();
  for (const edge of snapshot.edges) {
    if (edge.talent_id !== focusTalentId) {
      continue;
    }
    const candidateScore =
      edge.score ?? (edge.kind === 'pipeline' ? 80 : edge.kind === 'shortlist' ? 65 : 50);
    const existing = bestScoreByJob.get(edge.job_id);
    if (existing === undefined || candidateScore > existing) {
      bestScoreByJob.set(edge.job_id, candidateScore);
    }
  }

  const focusedTalent = snapshot.talents.find((talent) => talent.talent_id === focusTalentId);
  if (focusedTalent) {
    nodes.push({
      id: focusedTalent.id,
      kind: 'talent',
      x: CENTER_X,
      y: CENTER_Y,
      r: 16,
      orbit: 0,
      dimmed: false,
      selected: true,
    });
    pinnedIds.add(focusedTalent.id);
  }

  const connectedJobs = snapshot.jobs.filter((job) => bestScoreByJob.has(job.job_id));
  const unrelatedJobs = snapshot.jobs.filter((job) => !bestScoreByJob.has(job.job_id));

  const connectedCount = connectedJobs.length;
  for (let i = 0; i < connectedCount; i += 1) {
    const job = connectedJobs[i]!;
    const score = bestScoreByJob.get(job.job_id) ?? 50;
    const t = 1 - clamp(score / 100, 0, 1);
    const rx = 155 + 220 * t;
    const ry = 105 + 125 * t;
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, connectedCount);
    const pos = ellipsePoint(rx, ry, angle);

    nodes.push({
      id: job.id,
      kind: 'job',
      x: pos.x,
      y: pos.y,
      r: Math.round(clamp(16 + (1 - t) * 5, 16, 21)),
      orbit: score >= 85 ? 1 : score >= 70 ? 2 : 3,
      dimmed: false,
      selected: selectedJobId === job.job_id,
    });
  }

  const unrelatedCount = unrelatedJobs.length;
  for (let i = 0; i < unrelatedCount; i += 1) {
    const job = unrelatedJobs[i]!;
    const angle = Math.PI / 4 + (2 * Math.PI * i) / Math.max(1, unrelatedCount);
    const pos = ellipsePoint(420, 238, angle);
    nodes.push({
      id: job.id,
      kind: 'job',
      x: pos.x,
      y: pos.y,
      r: 12,
      orbit: 4,
      dimmed: true,
      selected: selectedJobId === job.job_id,
    });
  }

  const otherTalents = snapshot.talents.filter((talent) => talent.talent_id !== focusTalentId);
  const otherCount = otherTalents.length;
  for (let i = 0; i < otherCount; i += 1) {
    const talent = otherTalents[i]!;
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(1, otherCount) + GOLDEN_ANGLE * 0.25;
    const pos = ellipsePoint(418, 238, angle);
    nodes.push({
      id: talent.id,
      kind: 'talent',
      x: pos.x,
      y: pos.y,
      r: 8,
      orbit: 4,
      dimmed: true,
      selected: false,
    });
  }

  return { nodes, pinnedIds };
}

function runCollisionAvoidance(nodes: LayoutNode[], pinnedIds: Set<string>): void {
  const PASSES = 3;
  const GAP = 8;

  for (let pass = 0; pass < PASSES; pass += 1) {
    for (let i = 0; i < nodes.length; i += 1) {
      const a = nodes[i]!;
      for (let j = i + 1; j < nodes.length; j += 1) {
        const b = nodes[j]!;
        const minDist = a.r + b.r + GAP;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const distSq = dx * dx + dy * dy;

        if (distSq >= minDist * minDist) {
          continue;
        }

        let ux: number;
        let uy: number;
        let overlap: number;

        if (distSq < 1e-6) {
          const fallbackAngle = ((i * 7 + j * 13 + pass * 3) * GOLDEN_ANGLE) % (2 * Math.PI);
          ux = Math.cos(fallbackAngle);
          uy = Math.sin(fallbackAngle);
          overlap = minDist;
        } else {
          const dist = Math.sqrt(distSq);
          ux = dx / dist;
          uy = dy / dist;
          overlap = minDist - dist;
        }

        const aPinned = pinnedIds.has(a.id);
        const bPinned = pinnedIds.has(b.id);

        if (aPinned && !bPinned) {
          b.x += ux * overlap;
          b.y += uy * overlap;
        } else if (bPinned && !aPinned) {
          a.x -= ux * overlap;
          a.y -= uy * overlap;
        } else if (!aPinned && !bPinned) {
          const push = overlap * 0.5;
          a.x -= ux * push;
          a.y -= uy * push;
          b.x += ux * push;
          b.y += uy * push;
        }

        clampNodePosition(a);
        clampNodePosition(b);
      }
    }
  }
}

export function computeConstellationLayout(
  snapshot: ConstellationSnapshot,
  selection?: ConstellationLayoutSelection,
): ConstellationLayoutResult {
  const selectedJobId =
    selection?.jobId !== undefined ? selection.jobId : snapshot.filters.job_id ?? null;
  const selectedTalentId =
    selection?.talentId !== undefined
      ? selection.talentId
      : snapshot.filters.talent_id ?? null;

  const hasFocusJob =
    snapshot.focus_mode === 'job' &&
    snapshot.filters.job_id !== undefined &&
    snapshot.jobs.some((job) => job.job_id === snapshot.filters.job_id);
  const hasFocusTalent =
    snapshot.focus_mode === 'talent' &&
    snapshot.filters.talent_id !== undefined &&
    snapshot.talents.some((talent) => talent.talent_id === snapshot.filters.talent_id);

  let layoutResult: { nodes: LayoutNode[]; pinnedIds: Set<string> };
  if (hasFocusJob) {
    layoutResult = computeJobFocusedNodes(snapshot, snapshot.filters.job_id!, selectedTalentId);
  } else if (hasFocusTalent) {
    layoutResult = computeTalentFocusedNodes(
      snapshot,
      snapshot.filters.talent_id!,
      selectedJobId,
    );
  } else {
    layoutResult = computeOverviewNodes(snapshot, selectedJobId, selectedTalentId);
  }

  runCollisionAvoidance(layoutResult.nodes, layoutResult.pinnedIds);

  const nodeMap = new Map<string, LayoutNode>();
  const finalizedNodes: LayoutNode[] = [];

  for (const node of layoutResult.nodes) {
    clampNodePosition(node);
    const rounded: LayoutNode = {
      ...node,
      x: round2(node.x),
      y: round2(node.y),
    };
    nodeMap.set(rounded.id, rounded);
    finalizedNodes.push(rounded);
  }

  const hasActiveSelection = Boolean(selectedJobId || selectedTalentId);
  const layoutEdges: LayoutEdge[] = [];

  for (const edge of snapshot.edges) {
    const source = nodeMap.get(`job:${edge.job_id}`);
    const target = nodeMap.get(`talent:${edge.talent_id}`);
    if (!source || !target) {
      continue;
    }

    const touchesSelection =
      (selectedJobId !== null && edge.job_id === selectedJobId) ||
      (selectedTalentId !== null && edge.talent_id === selectedTalentId);

    const highlighted = hasActiveSelection && touchesSelection;
    const dimmed = hasActiveSelection ? !touchesSelection : false;

    layoutEdges.push({
      id: edge.id,
      kind: edge.kind,
      x1: source.x,
      y1: source.y,
      x2: target.x,
      y2: target.y,
      is_stale: edge.is_stale,
      strength: edge.strength,
      dimmed,
      highlighted,
    });
  }

  return {
    viewBox: {
      width: CONSTELLATION_VIEWBOX.width,
      height: CONSTELLATION_VIEWBOX.height,
    },
    nodes: nodeMap,
    nodeList: finalizedNodes,
    edges: layoutEdges,
  };
}
