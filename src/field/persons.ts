import { compareRank } from "./admissions.js";
import { componentsAt, type ArbitrationDecision } from "./arbitration.js";
import type { Entry } from "./register.js";
import { order, type Lane } from "./rules.js";

export interface Person {
  division: string;
  representative: string;
  aliases: string[];
  lane: Lane;
}

const LANE_PRIORITY: Record<Lane, number> = {
  protected: 0,
  invite: 1,
  direct: 2,
};

/**
 * Collapse active entries into one person per arbitration component. Each
 * component keeps a single representative entry: the best protected lane wins
 * over invite, and invite over direct; within one lane the repository's
 * existing rank / minute / identifier ordering decides. Entrants without a
 * decision remain one-person components.
 */
export function buildPersons(
  division: string,
  entries: readonly Entry[],
  decisions: readonly ArbitrationDecision[],
  asOf: number,
): { persons: Person[]; representatives: Entry[] } {
  const inDivision = entries.filter(entry => entry.division === division);
  const byId = new Map(inDivision.map(entry => [entry.id, entry]));
  const groups = new Map<string, string[]>();
  for (const group of componentsAt(decisions, asOf, division)) {
    for (const id of group) {
      groups.set(id, group);
    }
  }
  const assigned = new Set<string>();
  const persons: Person[] = [];
  for (const [id, group] of [...groups.entries()].sort((a, b) => order(a[0], b[0]))) {
    if (assigned.has(id)) {
      continue;
    }
    group.forEach(member => assigned.add(member));
    const active = group.filter(member => byId.has(member));
    if (!active.length) {
      continue;
    }
    const ranked = active.map(member => byId.get(member)!).sort(compareRank);
    const bestLane = ranked.reduce((best, entry) =>
      LANE_PRIORITY[entry.lane] < LANE_PRIORITY[best] ? entry.lane : best, ranked[0].lane);
    const representative = ranked.find(entry => entry.lane === bestLane)!;
    persons.push({
      division,
      representative: representative.id,
      aliases: active.slice().sort(order),
      lane: representative.lane,
    });
  }
  for (const entry of inDivision) {
    if (!assigned.has(entry.id)) {
      persons.push({ division, representative: entry.id, aliases: [entry.id], lane: entry.lane });
    }
  }
  persons.sort((a, b) => order(a.representative, b.representative));
  const representatives = persons.map(person => byId.get(person.representative)!);
  return { persons, representatives };
}
