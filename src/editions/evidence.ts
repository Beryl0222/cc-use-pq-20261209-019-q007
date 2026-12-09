import type { Entry, Outcome, Register, Source } from "../field/register.js";
import { order, token } from "../field/rules.js";
import type { Evidence } from "../wire/edition-file.js";
import type { Inspection, Release } from "./snapshot.js";

export interface Position {
  number: number;
  placement: "seat" | "reserve";
  evidence: Evidence;
  citation: string | null;
}

export interface Trace {
  id: string;
  division: string;
  current: Position | null;
  actions: Outcome[];
  priorMaterials: Source[];
}

function findPriorMaterials(
  sources: Source[],
  actions: Outcome[],
  active?: Entry,
): Source[] {
  const materials = new Set<string>();
  for (const action of actions) {
    materials.add(action.evidence.name);
    if (action.before) {
      materials.add(action.before.name);
    }
  }
  if (active) {
    materials.add(active.evidence.name);
  }
  return sources.filter(source => materials.has(source.name));
}

export function trace(report: Inspection, who: unknown, group: unknown): Trace {
  const id = token(who, "entrant");
  const division = token(group, "division");
  const list = report.lists.find(value => value.division === division);
  if (!list) {
    throw new Error("unknown division: " + division);
  }
  const current = list.seats.find(value => value.id === id);
  const reserve = list.reserves.find(value => value.entry.id === id);
  const actions = report.register.outcomes.filter(row => row.id === id && row.division === division);
  const entry = current?.entry ?? reserve?.entry;
  let position: Position | null = null;
  if (entry) {
    position = {
      number: current?.number ?? reserve!.position,
      placement: current ? "seat" : "reserve",
      evidence: entry.evidence,
      citation: entry.citation,
    };
  }
  return {
    id,
    division,
    current: position,
    actions,
    priorMaterials: findPriorMaterials(report.register.sources, actions, entry),
  };
}

export function sourceIssues(register: Register) {
  const reasons = new Map<string, number>();
  for (const source of register.sources) {
    if (source.state !== "accepted" && source.state !== "duplicate") {
      reasons.set(source.state, (reasons.get(source.state) ?? 0) + 1);
    }
  }
  for (const action of register.outcomes) {
    if (action.status !== "entered" && action.status !== "replaced" && action.status !== "withdrawn") {
      reasons.set(action.status, (reasons.get(action.status) ?? 0) + 1);
    }
  }
  return [...reasons.entries()]
    .sort(([a], [b]) => order(a, b))
    .map(([reason, count]) => ({ reason, count }));
}

export function credits(release: Release, division: unknown) {
  const key = token(division, "division");
  const list = release.sheet.lists.find(row => row.division === key);
  if (!list) {
    throw new Error("unknown division: " + key);
  }
  const byName = new Map(release.sheet.sources.map(source => [source.name, source]));
  return list.seats.flatMap(seat => {
    if (seat.entry === null) {
      return [];
    }
    const source = byName.get(seat.entry.evidence.name);
    if (!source || source.state !== "accepted") {
      throw new Error("seat evidence refers to an absent source");
    }
    return [{
      id: seat.id,
      seat: seat.number,
      origin: seat.origin,
      entrantLane: seat.entry.lane,
      evidence: seat.entry.evidence,
      originalHash: source.sha256,
      edition: source.edition,
    }];
  });
}
