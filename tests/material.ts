import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileAdmission, makeFile, type InputFile } from "../src/wire/edition-file.js";

export const event = "JuniperCup";
export const division = "main";
export const rules = {
  event,
  issuers: ["North", "Tide"],
  divisions: [
    { id: division, slots: 8, protectedSlots: 2, inviteSlots: 1, opens: 15, closes: 100 },
    { id: "west", slots: 4, protectedSlots: 1, inviteSlots: 1, opens: 10, closes: 80 },
  ],
};

export function entry(id: string, rank: number, extra: Record<string, unknown> = {}) {
  return {
    kind: "enter",
    id,
    division,
    name: id + "（合成）",
    lane: "direct",
    rank,
    version: 1,
    at: 45,
    citation: null,
    ...extra,
  };
}

export function special(
  id: string,
  rank: number,
  lane: "protected" | "invite",
  extra: Record<string, unknown> = {},
) {
  return entry(id, rank, {
    lane,
    citation: "Proof_" + id,
    ...extra,
  });
}

export function leave(id: string, version: number, at: number, group = division) {
  return { kind: "withdraw", id, division: group, at, version };
}

export function original(issuer: string, edition: string, rows: unknown[]) {
  return makeFile({ event, issuer, edition }, rows);
}

export const arbiters = ["Panel", "Ref"];

export const arbiterRules = {
  ...rules,
  arbiters,
};

export function merge(ids: [string, string], minute: number, group = division) {
  return { kind: "merge", ids, division: group, minute };
}

export function unmerge(ids: [string, string], minute: number, group = division) {
  return { kind: "unmerge", ids, division: group, minute };
}

export function arbitration(issuer: string, edition: string, rows: unknown[]) {
  return original(issuer, edition, rows);
}

export function read(name: string, bytes: Buffer, width = bytes.length): InputFile {
  const opened = new FileAdmission(name);
  for (let offset = 0; offset < bytes.length; offset += width) {
    opened.push(bytes.subarray(offset, offset + width));
  }
  return opened.finish();
}

export function example() {
  return {
    northern: original("North", "Uno", [
      entry("Aspen", 5, { name: '白桦 "甲"\\旅' }),
      entry("Elm", 6),
      entry("Oak", 7),
      entry("Birch", 8),
      entry("Yew", 10),
      entry("Maple", 11),
      entry("Alder", 12),
      special("Reed", 12, "protected"),
      special("Flax", 14, "protected"),
      special("Ivy", 15, "protected"),
      entry("Aster", 5, { division: "west", at: 18 }),
    ]),
    coastal: original("Tide", "Uno", [
      entry("Pine", 17),
      special("Fennel", 6, "invite"),
      special("Thyme", 10, "invite"),
      entry("Rush", 24, { division: "west" }),
      leave("Rush", 2, 50, "west"),
      entry("Daisy", 18, { division: "west" }),
    ]),
  };
}

export function exampleRead(width: number) {
  const { northern, coastal } = example();
  return [read("northern", northern, width), read("coastal", coastal, width)];
}

export async function writeFixture(directory?: string) {
  const dir = directory ?? await mkdtemp(join(tmpdir(), "court-inputs-"));
  const { northern, coastal } = example();
  const manifest = join(dir, "originals.json");
  const config = join(dir, "rules.json");
  const changes = join(dir, "withdrawals.json");
  await Promise.all([
    writeFile(join(dir, "north.bin"), northern),
    writeFile(join(dir, "tide.bin"), coastal),
    writeFile(config, JSON.stringify(rules)),
    writeFile(changes, JSON.stringify([{ division, id: "Reed", minute: 102, reference: "Notice_A" }])),
    writeFile(manifest, JSON.stringify({ files: [
      { name: "northern", file: "north.bin" },
      { name: "coastal", file: "tide.bin" },
    ] })),
  ]);
  return { dir, manifest, config, changes };
}
