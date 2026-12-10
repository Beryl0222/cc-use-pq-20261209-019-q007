import type { InputFile } from "../wire/edition-file.js";
import { append, inspect, issue, readDocument, stableJSON, type Document, type Release } from "./snapshot.js";

export interface Check {
  name: string;
  digest: string;
  matches: boolean;
  path?: string;
}

function difference(expected: unknown, actual: unknown, path: string): string | undefined {
  if (expected === actual) {
    return;
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length !== actual.length) {
      return path + ".length";
    }
    for (const [index, item] of expected.entries()) {
      const issue = difference(item, actual[index], path + "[" + index + "]");
      if (issue) {
        return issue;
      }
    }
    return;
  }
  if (expected && actual && typeof expected === "object" && typeof actual === "object" &&
      !Array.isArray(expected) && !Array.isArray(actual)) {
    const lhs = expected as Record<string, unknown>;
    const rhs = actual as Record<string, unknown>;
    const keys = new Set([...Object.keys(lhs), ...Object.keys(rhs)]);
    for (const key of [...keys].sort()) {
      const issue = difference(lhs[key], rhs[key], path + "." + key);
      if (issue) {
        return issue;
      }
    }
    return;
  }
  return path;
}

function comparison(actual: Release, expected: Release): Check {
  const path = difference(expected.sheet, actual.sheet, "sheet");
  return {
    name: actual.sheet.name,
    digest: actual.digest,
    matches: !path && actual.digest === expected.digest,
    ...(path ? { path } : {}),
  };
}

export function verify(raw: unknown, files: InputFile[]): { verified: boolean; checks: Check[]; rebuilt: Document } {
  const supplied = readDocument(raw);
  const first = supplied.releases[0];
  // An old sheet must replay from only the originals it sealed. Originals that
  // reached the desk in a later handoff (including arbitration reversals) are
  // outside its scope and cannot change what it decided at the time.
  const known = new Set(first.sheet.sources.map(source => source.name));
  const scoped = files.filter(file => known.has(file.name));
  const report = inspect(first.sheet.rules, scoped);
  let rebuilt = { releases: [issue(report, first.sheet.name, first.sheet.minute)] };
  const checks = [comparison(first, rebuilt.releases[0])];
  for (const release of supplied.releases.slice(1)) {
    const { name, minute, withdrawals } = release.sheet;
    rebuilt = append(rebuilt, name, minute, withdrawals);
    checks.push(comparison(release, rebuilt.releases.at(-1)!));
  }
  return {
    verified: checks.every(check => check.matches),
    checks,
    rebuilt,
  };
}

export function revisions(before: Release, after: Release) {
  const changed = after.sheet.lists.flatMap(list => {
    const old = before.sheet.lists.find(row => row.division === list.division);
    if (!old) {
      throw new Error("release division is absent in base");
    }
    return list.seats.flatMap(seat => {
      const former = old.seats.find(row => row.number === seat.number);
      if (!former) {
        throw new Error("release seat is absent in base");
      }
      return former.id === seat.id ? [] : [{
        division: list.division,
        seat: seat.number,
        previous: former.id,
        current: seat.id,
      }];
    });
  });
  const matches = after.sheet.draw.filter(match => {
    const prior = before.sheet.draw.find(row => row.division === match.division && row.position === match.position);
    return !prior || stableJSON(match) !== stableJSON(prior);
  });
  return {
    from: before.sheet.name,
    to: after.sheet.name,
    changed,
    matches,
  };
}
