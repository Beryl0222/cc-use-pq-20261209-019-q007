import type { DivisionList, Seat } from "../field/admissions.js";

export interface Match {
  division: string;
  position: number;
  home: number;
  away: number;
  homeEntrant: string | null;
  awayEntrant: string | null;
  state: "contest" | "advance" | "open";
  advances: string | null;
}

export function seedOrder(size: number): number[] {
  if (!Number.isInteger(size) || size < 2 || size > 128 || (size & (size - 1)) !== 0) {
    throw new Error("unsupported draw size");
  }
  let result = [1, 2];
  for (let width = 4; width <= size; width *= 2) {
    result = result.flatMap(seed => [seed, width + 1 - seed]);
  }
  return result;
}

function participant(seat: Seat): string | null {
  return seat.entry?.id ?? null;
}

function match(division: string, position: number, home: Seat, away: Seat): Match {
  const homeEntrant = participant(home);
  const awayEntrant = participant(away);
  return {
    division,
    position,
    home: home.number,
    away: away.number,
    homeEntrant,
    awayEntrant,
    state: homeEntrant && awayEntrant ? "contest" : homeEntrant || awayEntrant ? "advance" : "open",
    advances: homeEntrant && awayEntrant ? null : homeEntrant ?? awayEntrant,
  };
}

export function buildDraw(list: DivisionList): Match[] {
  const seed = seedOrder(list.seats.length);
  const seats = new Map(list.seats.map(row => [row.number, row]));
  if (seats.size !== list.seats.length || seed.some(number => !seats.has(number))) {
    throw new Error("draw seats must be numbered consecutively");
  }
  const games: Match[] = [];
  for (let index = 0; index < seed.length; index += 2) {
    games.push(match(
      list.division,
      index / 2 + 1,
      seats.get(seed[index])!,
      seats.get(seed[index + 1])!,
    ));
  }
  return games;
}

export function drawNotice(match: Match): string {
  const label = match.division + "/" + match.position;
  if (match.state === "open") {
    return label + " 尚无双方确认";
  }
  if (match.state === "advance") {
    return label + " 轮空晋级 " + match.advances;
  }
  return label + " " + match.homeEntrant + " 对 " + match.awayEntrant;
}
