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

export interface SeatOriginal {
  id: string;
  division: string;
  source: Source;
  evidence: Evidence;
  record: unknown;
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
  return { seat, evidence, source };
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

function verifyRecord(bytes: Buffer, evidence: Evidence, id: string, division: string): unknown {
  const events: RecordEvent[] = [];
  const reader = new RecordReader(event => events.push(event));
  reader.push(bytes);
  reader.finish();
  const row = events[0];
  if (events.length !== 1 || row.kind !== "value" || row.span.sha256 !== evidence.sha256) {
    throw new Error("original does not confirm the cited record");
  }
  const fields = row.json as Partial<{ id: string; division: string; kind: string }> | null;
  if (!fields || fields.id !== id || fields.division !== division || fields.kind !== "enter") {
    throw new Error("cited record belongs to another entry");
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
  const { seat, evidence, source } = locate(release, key, number);
  const items = parseManifest(await readJSON(manifestPath, 128 * 1024));
  const material = items.find(row => row.name === source.name);
  if (!material) {
    throw new Error("manifest is missing the cited original");
  }
  const bytes = await verifyRange(join(dirname(manifestPath), material.path), source, evidence);
  const record = verifyRecord(bytes, evidence, seat.id!, key);
  return {
    id: seat.id!,
    division: key,
    source,
    evidence,
    record,
  };
}
