import {
  buildDivisionList, firstReserve, reindexReserves,
  type DivisionList, type Seat,
} from "../field/admissions.js";
import { count, order, permitted, shape, token } from "../field/rules.js";

export interface Withdrawal {
  division: string;
  id: string;
  reference: string;
  minute: number;
}

export interface Change {
  division: string;
  id: string;
  reference: string;
  minute: number;
  seat: number | null;
  state: "replaced" | "vacant" | "removed_from_reserves";
  replacement: string | null;
}

export function readWithdrawals(data: unknown): Withdrawal[] {
  if (!Array.isArray(data) || !data.length || data.length > 512) {
    throw new Error("withdrawals require one to 512 items");
  }
  const all = data.map(item => {
    const row = shape(item, "late withdrawal");
    permitted(row, ["division", "id", "reference", "minute"], "late withdrawal");
    return {
      division: token(row.division, "division"),
      id: token(row.id, "entrant"),
      reference: token(row.reference, "withdrawal reference"),
      minute: count(row.minute, "withdrawal minute", 1, 100_000),
    };
  });
  if (new Set(all.map(row => row.reference)).size !== all.length) {
    throw new Error("withdrawal references must be unique");
  }
  if (new Set(all.map(row => row.division + "/" + row.id)).size !== all.length) {
    throw new Error("one withdrawal per entrant and division");
  }
  return all.sort((a, b) => a.minute - b.minute || order(a.reference, b.reference));
}

function withReplacement(seat: Seat, entry: Seat["entry"]): Seat {
  return {
    ...seat,
    id: entry?.id ?? null,
    entry,
  };
}

function reviseDivision(
  list: DivisionList,
  rows: Withdrawal[],
  changes: Change[],
): DivisionList {
  let seats = list.seats.slice();
  let reserves = list.reserves.slice();
  const aliasOf = new Map<string, string>();
  for (const person of list.persons) {
    for (const alias of person.aliases) {
      aliasOf.set(alias, person.representative);
    }
  }
  const proposed = new Set(rows.map(row => row.id));
  for (const row of rows) {
    const representative = aliasOf.get(row.id);
    if (representative && representative !== row.id) {
      throw new Error("withdrawal targets merged alias " + row.id +
        "; the person's position is held by " + representative);
    }
    const current = seats.find(seat => seat.id === row.id);
    if (!current) {
      if (!reserves.some(reserve => reserve.entry.id === row.id)) {
        throw new Error("withdrawal has no position: " + row.division + "/" + row.id);
      }
      reserves = reserves.filter(reserve => reserve.entry.id !== row.id);
      changes.push({
        ...row,
        seat: null,
        state: "removed_from_reserves",
        replacement: null,
      });
      continue;
    }
    const best = firstReserve(reserves, current.origin, proposed);
    seats = seats.map(seat => seat.number === current.number ?
      withReplacement(seat, best?.entry ?? null) : seat);
    if (best) {
      reserves = reserves.filter(reserve => reserve.entry.id !== best.entry.id);
    }
    changes.push({
      ...row,
      seat: current.number,
      state: best ? "replaced" : "vacant",
      replacement: best?.entry.id ?? null,
    });
  }
  return buildDivisionList(list.division, seats, reindexReserves(reserves), list.persons);
}

export function reviseLists(
  original: readonly DivisionList[],
  data: unknown,
  earliest: number,
  used: ReadonlySet<string>,
): { lists: DivisionList[]; changes: Change[] } {
  const rows = readWithdrawals(data);
  for (const row of rows) {
    if (row.minute <= earliest) {
      throw new Error("late withdrawal must follow last issued list");
    }
    if (used.has(row.reference)) {
      throw new Error("withdrawal reference already issued: " + row.reference);
    }
    if (!original.some(list => list.division === row.division)) {
      throw new Error("unknown withdrawal division: " + row.division);
    }
  }
  const changes: Change[] = [];
  const lists = original.map(list => {
    const division = rows.filter(row => row.division === list.division);
    return division.length ? reviseDivision(list, division, changes) : list;
  });
  changes.sort((a, b) => a.minute - b.minute || order(a.reference, b.reference));
  return { lists, changes };
}
