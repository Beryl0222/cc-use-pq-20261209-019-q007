import type { Entry, Register } from "./register.js";
import { order, type Division, type Lane, type Rules } from "./rules.js";
import type { Person } from "./persons.js";

export type Seat = {
  number: number;
  origin: Lane;
  id: string | null;
  entry: Entry | null;
};

export type Reserve = {
  position: number;
  entry: Entry;
  origin: Lane;
};

export interface DivisionList {
  division: string;
  seats: Seat[];
  reserves: Reserve[];
  persons: Person[];
  filled: number;
  vacancies: number;
}

export function compareRank(a: Entry, b: Entry): number {
  return a.rank - b.rank || a.at - b.at || order(a.id, b.id);
}

function seat(number: number, origin: Lane, entry: Entry | undefined): Seat {
  return {
    number,
    origin,
    id: entry?.id ?? null,
    entry: entry ?? null,
  };
}

function group(entries: Entry[], division: string): Map<Lane, Entry[]> {
  const result: Map<Lane, Entry[]> = new Map([
    ["direct", []],
    ["protected", []],
    ["invite", []],
  ]);
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.division !== division) {
      continue;
    }
    if (seen.has(entry.id)) {
      throw new Error("duplicate active entry in " + division);
    }
    seen.add(entry.id);
    result.get(entry.lane)!.push(entry);
  }
  for (const lane of result.values()) {
    lane.sort(compareRank);
  }
  return result;
}

function take(
  entries: Entry[],
  places: number,
  origin: Lane,
  seats: Seat[],
): void {
  for (let index = 0; index < places; index++) {
    seats.push(seat(seats.length + 1, origin, entries[index]));
  }
}

export function allocateDivision(rule: Division, entries: Entry[], persons: Person[] = []): DivisionList {
  const pools = group(entries, rule.id);
  const direct = pools.get("direct")!;
  const protectedPool = pools.get("protected")!;
  const invited = pools.get("invite")!;
  const held = Math.min(rule.protectedSlots, protectedPool.length);
  const invitedCount = Math.min(rule.inviteSlots, invited.length);
  const availableDirect = rule.slots - held - invitedCount;
  const seats: Seat[] = [];
  take(direct, availableDirect, "direct", seats);
  take(protectedPool, held, "protected", seats);
  take(invited, invitedCount, "invite", seats);

  const directRemainder = direct.slice(availableDirect);
  const protectedRemainder = protectedPool.slice(held);
  const invitedRemainder = invited.slice(invitedCount);
  const reserves = [...directRemainder, ...protectedRemainder, ...invitedRemainder]
    .map((entry, index) => ({
      position: index + 1,
      origin: entry.lane,
      entry,
    }));
  return buildDivisionList(rule.id, seats, reserves, persons);
}

export function buildDivisionList(
  division: string,
  seats: Seat[],
  reserves: Reserve[],
  persons: Person[] = [],
): DivisionList {
  const filled = seats.filter(row => row.entry !== null).length;
  return {
    division,
    seats,
    reserves,
    persons,
    filled,
    vacancies: seats.length - filled,
  };
}

export function allocate(rules: Rules, register: Register): DivisionList[] {
  return rules.divisions.map(division => allocateDivision(division, register.active));
}

export function reindexReserves(reserves: readonly Reserve[]): Reserve[] {
  return reserves.map((reserve, index) => ({
    ...reserve,
    position: index + 1,
  }));
}

export function firstReserve(
  reserves: readonly Reserve[],
  lane: Lane,
  unavailable: ReadonlySet<string>,
): Reserve | undefined {
  const eligible = (row: Reserve) => !unavailable.has(row.entry.id);
  const sameLane = reserves.find(row => row.origin === lane && eligible(row));
  return sameLane ?? reserves.find(row => row.origin === "direct" && eligible(row));
}
