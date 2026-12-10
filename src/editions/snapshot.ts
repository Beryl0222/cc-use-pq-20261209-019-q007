import { createHash } from "node:crypto";
import { allocateDivision, type DivisionList } from "../field/admissions.js";
import { decisionsKnownAt, type ArbitrationDecision } from "../field/arbitration.js";
import { buildPersons } from "../field/persons.js";
import { replay, type Register } from "../field/register.js";
import { count, readRules, shape, token, type Division, type Rules } from "../field/rules.js";
import { buildDraw, type Match } from "./draw.js";
import { readWithdrawals, reviseLists, type Change, type Withdrawal } from "./withdrawals.js";
import type { InputFile } from "../wire/edition-file.js";

export interface Inspection {
  rules: Rules;
  register: Register;
  files: { name: string; faults: InputFile["faults"] }[];
  lists: DivisionList[];
  draw: Match[];
}

export interface Sheet {
  schema: 1;
  event: string;
  name: string;
  minute: number;
  parent: string | null;
  rules: Rules;
  sources: Register["sources"];
  decisions: ArbitrationDecision[];
  lists: DivisionList[];
  draw: Match[];
  withdrawals: Withdrawal[];
  changes: Change[];
}

export interface Release {
  sheet: Sheet;
  digest: string;
}

export function stableJSON(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(stableJSON).join(",") + "]";
  }
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return "{" + Object.keys(object).sort()
      .filter(key => object[key] !== undefined)
      .map(key => JSON.stringify(key) + ":" + stableJSON(object[key]))
      .join(",") + "}";
  }
  throw new Error("unsupported value in canonical document");
}

export function digest(value: unknown): string {
  return createHash("sha256").update(stableJSON(value)).digest("hex");
}

export function allocatePersons(
  rules: Rules,
  register: Register,
  decisions: readonly ArbitrationDecision[],
  asOf: number,
): DivisionList[] {
  return rules.divisions.map((division: Division) => {
    const { persons, representatives } = buildPersons(division.id, register.active, decisions, asOf);
    return allocateDivision(division, representatives, persons);
  });
}

const MAX_AS_OF = Number.MAX_SAFE_INTEGER;

export function inspect(rawRules: unknown, files: InputFile[]): Inspection {
  const rules = readRules(rawRules);
  const register = replay(rules, files);
  const lists = allocatePersons(rules, register, register.decisions, MAX_AS_OF);
  return {
    rules,
    register,
    lists,
    draw: lists.flatMap(buildDraw),
    files: register.sources
      .map(source => ({ name: source.name, faults: files.find(file => file.name === source.name)!.faults })),
  };
}

function sealed(sheet: Sheet): Release {
  return { sheet, digest: digest(sheet) };
}

function timing(minute: unknown, rules: Rules): number {
  const latestClose = Math.max(...rules.divisions.map(division => division.closes));
  return count(minute, "issue minute", latestClose, 100_000);
}

export function issue(report: Inspection, name: unknown, at: unknown): Release {
  const edition = token(name, "sheet name");
  const minute = timing(at, report.rules);
  if (!report.register.ready) {
    throw new Error("source material cannot be issued");
  }
  const decisions = decisionsKnownAt(report.register.decisions, minute);
  const lists = allocatePersons(report.rules, report.register, decisions, minute);
  return sealed({
    schema: 1,
    event: report.rules.event,
    name: edition,
    minute,
    parent: null,
    rules: report.rules,
    sources: report.register.sources,
    decisions,
    lists,
    draw: lists.flatMap(buildDraw),
    withdrawals: [],
    changes: [],
  });
}

export function revise(
  original: Release,
  name: unknown,
  at: unknown,
  raw: unknown,
  earlierReferences: ReadonlySet<string>,
): Release {
  const before = original.sheet;
  const edition = token(name, "sheet name");
  const minute = timing(at, before.rules);
  if (minute <= before.minute) {
    throw new Error("new issue must follow preceding issue");
  }
  const withdrawals = readWithdrawals(raw);
  if (withdrawals.some(row => row.minute > minute)) {
    throw new Error("withdrawal has not arrived by issue minute");
  }
  const { lists, changes } = reviseLists(before.lists, withdrawals, before.minute, earlierReferences);
  return sealed({
    schema: 1,
    event: before.event,
    rules: before.rules,
    sources: before.sources,
    decisions: before.decisions,
    name: edition,
    minute,
    parent: original.digest,
    lists,
    draw: lists.flatMap(buildDraw),
    withdrawals,
    changes,
  });
}

export interface Document {
  releases: Release[];
}

export function readDocument(value: unknown): Document {
  const raw = shape(value, "issued documents");
  if (!Array.isArray(raw.releases) || raw.releases.length === 0 || raw.releases.length > 128 ||
      Object.keys(raw).length !== 1) {
    throw new Error("expected a nonempty release chain");
  }
  let predecessor: Release | undefined;
  const names = new Set<string>();
  const releases: Release[] = [];
  for (const item of raw.releases) {
    const node = shape(item, "release");
    const sheet = shape(node.sheet, "sheet");
    if (Object.keys(node).length !== 2 ||
        typeof node.digest !== "string" || node.digest !== digest(sheet) ||
        sheet.schema !== 1 || typeof sheet.minute !== "number" || !Number.isSafeInteger(sheet.minute) ||
        sheet.parent !== (predecessor?.digest ?? null)) {
      throw new Error("broken release chain");
    }
    const name = token(sheet.name, "sheet name");
    if (names.has(name) || (predecessor && sheet.minute <= predecessor.sheet.minute)) {
      throw new Error("release name or minute is out of order");
    }
    names.add(name);
    predecessor = node as unknown as Release;
    releases.push(predecessor);
  }
  return { releases };
}

export function append(
  original: Document,
  name: unknown,
  minute: unknown,
  raw: unknown,
): Document {
  if (original.releases.length >= 128) {
    throw new Error("release chain is full");
  }
  if (original.releases.some(row => row.sheet.name === name)) {
    throw new Error("sheet name already issued");
  }
  const used = new Set(original.releases.flatMap(row => row.sheet.withdrawals.map(item => item.reference)));
  const previous = original.releases.at(-1)!;
  return { releases: [...original.releases, revise(previous, name, minute, raw, used)] };
}
