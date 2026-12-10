import type { Command, Evidence } from "../wire/edition-file.js";
import { order } from "./rules.js";

export type ArbitrationCommand = Extract<Command, { action: "merge" | "unmerge" }>;

export type ArbitrationStatus =
  | "effective"
  | "duplicate"
  | "merge_repeated"
  | "unmerge_absent"
  | "ambiguous_arbitration"
  | "merge_self";

export interface ArbitrationOutcome {
  division: string;
  action: "merge" | "unmerge";
  ids: [string, string];
  minute: number;
  issuer: string;
  status: ArbitrationStatus;
  evidence: Evidence;
}

export interface ArbitrationDecision {
  action: "merge" | "unmerge";
  division: string;
  ids: [string, string];
  minute: number;
  evidence: Evidence;
}

export interface ArbitrationWork {
  issuer: string;
  command: ArbitrationCommand;
}

export function pairKey(division: string, ids: readonly string[]): string {
  const [a, b] = [...ids].sort(order);
  return division + "|" + a + "|" + b;
}

function canonical(command: ArbitrationCommand): ArbitrationDecision {
  const [a, b] = [...command.ids].sort(order) as [string, string];
  return {
    action: command.action,
    division: command.division,
    minute: command.minute,
    ids: [a, b],
    evidence: command.evidence,
  };
}

/**
 * Replay sealed arbitration originals. Conflicting versions of the same pair at
 * the same minute are quarantined explicitly: the result never depends on the
 * order in which files were delivered. Re-sending an identical decision within
 * the same handoff is idempotent and only the first copy takes effect.
 */
export function replayArbitration(work: ArbitrationWork[]): {
  outcomes: ArbitrationOutcome[];
  decisions: ArbitrationDecision[];
} {
  const timed = new Map<string, ArbitrationWork[]>();
  for (const item of work) {
    const key = pairKey(item.command.division, item.command.ids) + "@" + item.command.minute;
    const rows = timed.get(key) ?? [];
    rows.push(item);
    timed.set(key, rows);
  }
  const conflicts = new Set<string>();
  for (const [key, rows] of timed) {
    if (new Set(rows.map(row => row.command.action)).size > 1) {
      conflicts.add(key);
    }
  }

  const ordered = work.slice().sort((a, b) => {
    const left = a.command;
    const right = b.command;
    return left.minute - right.minute ||
      order(left.division, right.division) ||
      order(pairKey(left.division, left.ids), pairKey(right.division, right.ids)) ||
      order(left.action, right.action) ||
      order(left.evidence.name, right.evidence.name) ||
      left.evidence.from - right.evidence.from;
  });

  const seenRecords = new Set<string>();
  const activeEdges = new Set<string>();
  const outcomes: ArbitrationOutcome[] = [];
  const decisions: ArbitrationDecision[] = [];

  for (const item of ordered) {
    const command = item.command;
    const pair = pairKey(command.division, command.ids);
    const timedKey = pair + "@" + command.minute;
    const recordKey = command.action + "|" + timedKey;
    const base = { ...canonical(command), issuer: item.issuer };
    if (conflicts.has(timedKey)) {
      outcomes.push({ ...base, status: "ambiguous_arbitration" });
      continue;
    }
    if (seenRecords.has(recordKey)) {
      outcomes.push({ ...base, status: "duplicate" });
      continue;
    }
    seenRecords.add(recordKey);
    if (command.action === "merge") {
      if (command.ids[0] === command.ids[1]) {
        outcomes.push({ ...base, status: "merge_self" });
        continue;
      }
      if (activeEdges.has(pair)) {
        outcomes.push({ ...base, status: "merge_repeated" });
        continue;
      }
      activeEdges.add(pair);
    } else if (!activeEdges.has(pair)) {
      outcomes.push({ ...base, status: "unmerge_absent" });
      continue;
    } else {
      activeEdges.delete(pair);
    }
    outcomes.push({ ...base, status: "effective" });
    decisions.push(canonical(command));
  }
  return { outcomes, decisions };
}

/**
 * Connected identity components for a division, using only decisions known at
 * the given minute. A later unmerge simply removes the direct edge; components
 * are rebuilt from the surviving edge set, so a reversal never rewrites history
 * for sheets issued before it arrived.
 */
export function componentsAt(
  decisions: readonly ArbitrationDecision[],
  asOf: number,
  division: string,
): string[][] {
  const edges = new Set<string>();
  const members = new Set<string>();
  for (const decision of decisions) {
    if (decision.division !== division || decision.minute > asOf) {
      continue;
    }
    const [a, b] = decision.ids;
    members.add(a);
    members.add(b);
    const key = a + "|" + b;
    if (decision.action === "merge") {
      edges.add(key);
    } else {
      edges.delete(key);
    }
  }
  const adjacency = new Map<string, Set<string>>();
  for (const id of members) {
    adjacency.set(id, new Set());
  }
  for (const edge of edges) {
    const [a, b] = edge.split("|");
    adjacency.get(a)!.add(b);
    adjacency.get(b)!.add(a);
  }
  const visited = new Set<string>();
  const components: string[][] = [];
  for (const start of [...members].sort(order)) {
    if (visited.has(start)) {
      continue;
    }
    const group: string[] = [];
    const queue = [start];
    visited.add(start);
    while (queue.length) {
      const current = queue.shift()!;
      group.push(current);
      for (const neighbour of adjacency.get(current)!) {
        if (!visited.has(neighbour)) {
          visited.add(neighbour);
          queue.push(neighbour);
        }
      }
    }
    components.push(group.sort(order));
  }
  return components;
}

export function decisionsKnownAt(
  decisions: readonly ArbitrationDecision[],
  asOf: number,
): ArbitrationDecision[] {
  return decisions
    .filter(decision => decision.minute <= asOf)
    .slice()
    .sort((a, b) => a.minute - b.minute ||
      order(a.division, b.division) ||
      order(pairKey(a.division, a.ids), pairKey(b.division, b.ids)) ||
      order(a.action, b.action) ||
      order(a.evidence.name, b.evidence.name) ||
      a.evidence.from - b.evidence.from);
}
