export const MAX_MINUTE = 1440;
export const LANES = ["direct", "protected", "invite"] as const;
export type Lane = typeof LANES[number];

export const order = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

export function shape(value: unknown, name: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(name + " must be an object");
  }
  return value as Record<string, unknown>;
}

export function permitted(value: Record<string, unknown>, keys: readonly string[], kind: string): void {
  const unknown = Object.keys(value).find(key => !keys.includes(key));
  if (unknown) {
    throw new Error(kind + " has unknown field " + unknown);
  }
}

export function count(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(name + " outside supported range");
  }
  return value;
}

export function token(value: unknown, name: string): string {
  if (typeof value !== "string" || !/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(value)) {
    throw new Error(name + " must be an identifier");
  }
  return value;
}

export function label(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim() || Buffer.byteLength(value) > 96 || /\p{Cc}/u.test(value)) {
    throw new Error(name + " must be a short display value");
  }
  return value.normalize("NFC");
}

export interface Division {
  id: string;
  slots: number;
  protectedSlots: number;
  inviteSlots: number;
  opens: number;
  closes: number;
}

export interface Rules {
  event: string;
  issuers: string[];
  arbiters: string[];
  divisions: Division[];
}

function list(value: unknown, name: string, max: number): unknown[] {
  if (!Array.isArray(value) || !value.length || value.length > max) {
    throw new Error(name + " requires a nonempty bounded list");
  }
  return value;
}

function unique<K>(rows: K[], keyFn: (row: K) => string, name: string): K[] {
  if (new Set(rows.map(keyFn)).size !== rows.length) {
    throw new Error("repeated " + name);
  }
  return rows.sort((a, b) => order(keyFn(a), keyFn(b)));
}

export function readRules(value: unknown): Rules {
  const rules = shape(value, "rules");
  permitted(rules, ["event", "issuers", "arbiters", "divisions"], "rules");
  const divisions = list(rules.divisions, "divisions", 12).map(raw => {
    const row = shape(raw, "division");
    permitted(row, ["id","slots","protectedSlots","inviteSlots","opens","closes"], "division");
    const slots = count(row.slots, "slots", 2, 128);
    if ((slots & (slots - 1)) !== 0) {
      throw new Error("draw size must be a power of two");
    }
    const opens = count(row.opens, "opens", 0, MAX_MINUTE - 1);
    const protectedSlots = count(row.protectedSlots, "protected slots", 0, slots - 1);
    return {
      id: token(row.id, "division"), slots, protectedSlots,
      inviteSlots: count(row.inviteSlots, "invite slots", 0, slots - protectedSlots - 1),
      opens, closes: count(row.closes, "closes", opens + 1, MAX_MINUTE),
    };
  });
  const issuers = unique(list(rules.issuers, "issuers", 50).map(x => token(x, "issuer")), x => x, "issuer");
  let arbiterInput: unknown[] = [];
  if (rules.arbiters !== undefined) {
    if (!Array.isArray(rules.arbiters) || rules.arbiters.length > 50) {
      throw new Error("arbiters requires a bounded list");
    }
    arbiterInput = rules.arbiters;
  }
  const arbiters = unique(arbiterInput.map(x => token(x, "arbiter")), x => x, "arbiter");
  if (arbiters.some(arbiter => issuers.includes(arbiter))) {
    throw new Error("an issuer cannot also be an arbiter");
  }
  return {
    event: token(rules.event, "event"),
    issuers,
    arbiters,
    divisions: unique(divisions, x => x.id, "division"),
  };
}

export function lane(value: unknown): Lane {
  const option = LANES.find(name => name === value);
  if (!option) {
    throw new Error("invalid entry lane");
  }
  return option;
}
