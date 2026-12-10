import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Source } from "../field/register.js";
import { count, token } from "../field/rules.js";
import { MAX_BODY, RecordReader, type RecordEvent } from "../wire/netstring.js";
import type { Evidence } from "../wire/edition-file.js";
import { parseManifest, readJSON } from "./files.js";
import type { Release } from "./snapshot.js";
import type { ArbitrationDecision } from "../field/arbitration.js";

export interface SeatOriginal {
  id: string;
  division: string;
  aliases: string[];
  source: Source;
  evidence: Evidence;
  record: unknown;
  decisions: {
    decision: ArbitrationDecision;
    source: Source;
    record: unknown;
  }[];
}

function locate(release: Release, division: string, position: number) {
  const list = release.sheet.lists.find(row => row.division === division);
  const seat = list?.seats.find(row => row.number === position);
  if (!seat?.entry) {
    throw new Error("seat has no issued entrant");
  }
  const evidence = seat.entry.evidence;
  const source = release.sheet.sources.find(row => row.name === evidence.name);
  if (!source || source.state !== "accepted") {
    throw new Error("seat has no accepted original");
  }
  const person = list!.persons.find(row => row.representative === seat.id);
  return { seat, evidence, source, aliases: person?.aliases ?? [seat.id!] };
}

async function verifyRange(path: string, original: Source, evidence: Evidence): Promise<Buffer> {
  const length = evidence.to - evidence.from;
  if (!Number.isSafeInteger(evidence.from) || !Number.isSafeInteger(evidence.to) ||
      evidence.from < 0 || length < 1 || length > MAX_BODY + 8 || evidence.to > original.size) {
    throw new Error("issued evidence range is invalid");
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size !== BigInt(original.size) || original.size > 48 * 1024 * 1024) {
      throw new Error("original length differs from the issued sheet");
    }
    const bytes = Buffer.alloc(length);
    let rangeWritten = 0;
    let position = 0;
    const hash = createHash("sha256");
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      hash.update(chunk);
      const start = Math.max(evidence.from, position);
      const end = Math.min(evidence.to, position + chunk.length);
      if (start < end) {
        chunk.copy(bytes, start - evidence.from, start - position, end - position);
        rangeWritten += end - start;
      }
      position += chunk.length;
    }
    const after = await file.stat({ bigint: true });
    if (BigInt(position) !== before.size || before.mtimeNs !== after.mtimeNs ||
        before.ctimeNs !== after.ctimeNs || before.size !== after.size) {
      throw new Error("original changed during evidence verification");
    }
    if (rangeWritten !== bytes.length || hash.digest("hex") !== original.sha256) {
      throw new Error("original checksum differs from the issued sheet");
    }
    return bytes;
  } finally {
    await file.close();
  }
}

function readSingleRecord(bytes: Buffer, evidence: Evidence): unknown {
  const events: RecordEvent[] = [];
  const reader = new RecordReader(event => events.push(event));
  reader.push(bytes);
  reader.finish();
  const row = events[0];
  if (events.length !== 1 || row.kind !== "value" || row.span.sha256 !== evidence.sha256) {
    throw new Error("original does not confirm the cited record");
  }
  return row.json;
}

function verifyRecord(record: unknown, id: string, division: string): unknown {
  const fields = record as Partial<{ id: string; division: string; kind: string }> | null;
  if (!fields || fields.id !== id || fields.division !== division || fields.kind !== "enter") {
    throw new Error("cited record belongs to another entry");
  }
  return fields;
}

function verifyArbitration(
  record: unknown,
  decision: ArbitrationDecision,
): unknown {
  const fields = record as Partial<{ kind: string; division: string; ids: string[]; minute: number }> | null;
  const samePair = fields && Array.isArray(fields.ids) && fields.ids.length === 2 &&
    decision.ids.every(id => fields.ids!.includes(id));
  if (!fields || fields.kind !== decision.action || fields.division !== decision.division ||
      fields.minute !== decision.minute || !samePair) {
    throw new Error("arbitration original does not confirm the issued decision");
  }
  return fields;
}

export async function seatOriginal(
  release: Release,
  manifestPath: string,
  division: unknown,
  position: unknown,
): Promise<SeatOriginal> {
  const key = token(division, "division");
  const number = count(position, "seat number", 1, 128);
  const { seat, evidence, source, aliases } = locate(release, key, number);
  const items = parseManifest(await readJSON(manifestPath, 128 * 1024));
  const material = items.find(row => row.name === source.name);
  if (!material) {
    throw new Error("manifest is missing the cited original");
  }
  const bytes = await verifyRange(join(dirname(manifestPath), material.path), source, evidence);
  const record = verifyRecord(readSingleRecord(bytes, evidence), seat.id!, key);

  const decisions = [];
  for (const decision of release.sheet.decisions) {
    if (decision.division !== key || !decision.ids.some(id => aliases.includes(id))) {
      continue;
    }
    const arbiter = release.sheet.sources.find(row => row.name === decision.evidence.name);
    if (!arbiter || arbiter.state !== "accepted") {
      throw new Error("decision evidence refers to an absent source");
    }
    const arbiterFile = items.find(row => row.name === arbiter.name);
    if (!arbiterFile) {
      throw new Error("manifest is missing the cited arbitration original");
    }
    const arbiterBytes = await verifyRange(
      join(dirname(manifestPath), arbiterFile.path), arbiter, decision.evidence);
    decisions.push({
      decision,
      source: arbiter,
      record: verifyArbitration(readSingleRecord(arbiterBytes, decision.evidence), decision),
    });
  }
  return {
    id: seat.id!,
    division: key,
    aliases,
    source,
    evidence,
    record,
    decisions,
  };
}
