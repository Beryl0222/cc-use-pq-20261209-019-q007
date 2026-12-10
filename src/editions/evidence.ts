import type { Entry, Outcome, Register, Source } from "../field/register.js";
import { order, token } from "../field/rules.js";
import { pairKey, type ArbitrationDecision } from "../field/arbitration.js";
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
  representative: string | null;
  aliases: string[];
  actions: Outcome[];
  decisions: ArbitrationDecision[];
  priorMaterials: Source[];
}

function findPriorMaterials(
  sources: Source[],
  actions: Outcome[],
  decisions: ArbitrationDecision[],
  active?: Entry,
): Source[] {
  const materials = new Set<string>();
  for (const action of actions) {
    materials.add(action.evidence.name);
    if (action.before) {
      materials.add(action.before.name);
    }
  }
  for (const decision of decisions) {
    materials.add(decision.evidence.name);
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
  const person = list.persons.find(row => row.aliases.includes(id));
  const aliases = person ? person.aliases : [id];
  const representative = person?.representative ?? null;
  const current = list.seats.find(value => value.id === representative);
  const reserve = list.reserves.find(value => aliases.includes(value.entry.id));
  const actions = report.register.outcomes
    .filter(row => row.division === division && aliases.includes(row.id))
    .sort((a, b) => a.at - b.at || a.version - b.version ||
      order(a.evidence.name, b.evidence.name) || a.evidence.from - b.evidence.from);
  const involved = new Set(aliases);
  const decisions = report.register.decisions
    .filter(row => row.division === division &&
      row.ids.some(member => involved.has(member)))
    .sort((a, b) => a.minute - b.minute ||
      order(pairKey(a.division, a.ids), pairKey(b.division, b.ids)) || order(a.action, b.action));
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
    representative,
    aliases,
    actions,
    decisions,
    priorMaterials: findPriorMaterials(report.register.sources, actions, decisions, entry),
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
  for (const decision of register.arbitration) {
    if (decision.status !== "effective" && decision.status !== "duplicate" &&
        decision.status !== "merge_repeated" && decision.status !== "unmerge_absent" &&
        decision.status !== "merge_self") {
      reasons.set(decision.status, (reasons.get(decision.status) ?? 0) + 1);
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
  const personFor = new Map(list.persons.flatMap(person =>
    person.aliases.map(alias => [alias, person] as const)));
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
      aliases: personFor.get(seat.id!)?.aliases ?? [seat.id!],
      evidence: seat.entry.evidence,
      originalHash: source.sha256,
      edition: source.edition,
    }];
  });
}
