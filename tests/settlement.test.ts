import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { revisions, verify } from "../src/editions/audit.js";
import { credits } from "../src/editions/evidence.js";
import { parseManifest, publishJSON, readJSON, readMaterials } from "../src/editions/files.js";
import { seatOriginal } from "../src/editions/original-span.js";
import { append, digest, inspect, issue, readDocument, stableJSON } from "../src/editions/snapshot.js";
import { division, exampleRead, rules, writeFixture } from "./material.js";

function first() {
  const report = inspect(rules, exampleRead(3));
  return { releases: [issue(report, "Initial", 100)] };
}

function withdrawal(id: string, minute: number, reference: string, group = division) {
  return { id, division: group, minute, reference };
}

test("late withdrawal prefers matching lane and freezes earlier draw positions", () => {
  const chain = first();
  const newer = append(chain, "FollowUp", 105, [withdrawal("Reed", 104, "NoteA")]);
  assert.equal(newer.releases.length, 2);
  const [before, after] = newer.releases;
  assert.equal(before.sheet.lists[0].seats[5].id, "Reed");
  assert.equal(after.sheet.lists[0].seats[5].id, "Ivy");
  assert.equal(after.sheet.lists[0].seats[5].origin, "protected");
  assert.equal(after.sheet.lists[0].reserves[3].entry.id, "Thyme");
  assert.equal(after.sheet.changes[0].replacement, "Ivy");
  assert.equal(after.sheet.parent, before.digest);
  assert.equal(after.sheet.draw[3].awayEntrant, "Ivy");
  assert.equal(after.sheet.draw[3].homeEntrant, "Oak");
  assert.equal(after.sheet.draw[3].position, before.sheet.draw[3].position);
  const change = revisions(before, after);
  assert.deepEqual(change.changed, [{ division, seat: 6, previous: "Reed", current: "Ivy" }]);
  assert.equal(change.matches.length, 1);
  assert.equal(change.matches[0].awayEntrant, "Ivy");
  assert.equal(verify(newer, exampleRead(29)).verified, true);
});

test("coordinated withdrawals never promote a reserve who also withdrew", () => {
  const chain = first();
  const next = append(chain, "Second", 130, [
    withdrawal("Fennel", 112, "Notice1"),
    withdrawal("Thyme", 113, "Notice2"),
    withdrawal("Aspen", 115, "Notice3"),
  ]);
  const release = next.releases[1];
  assert.deepEqual(release.sheet.changes.map(row => [row.state,row.replacement]), [
    ["replaced","Maple"],
    ["removed_from_reserves",null],
    ["replaced","Alder"],
  ]);
  assert.deepEqual(release.sheet.lists[0].reserves.map(row => [row.position,row.entry.id]), [[1,"Pine"],[2,"Ivy"]]);
  assert.equal(release.sheet.lists[0].seats[7].origin, "invite");
  assert.equal(release.sheet.lists[0].seats[7].entry?.lane, "direct");
  assert.equal(release.sheet.draw[0].homeEntrant, "Alder");
  assert.equal(release.sheet.draw[0].awayEntrant, "Maple");
});

test("a later issue removes a no-reserve player without resetting neighboring matches", () => {
  const next = append(first(), "Vacancy", 140, [withdrawal("Daisy", 115, "Absent", "west")]);
  const after = next.releases[1];
  assert.equal(after.sheet.lists[1].filled, 1);
  assert.equal(after.sheet.lists[1].vacancies, 3);
  assert.equal(after.sheet.changes[0].state, "vacant");
  assert.equal(after.sheet.changes[0].seat, 2);
  assert.equal(after.sheet.changes[0].replacement, null);
  assert.deepEqual(after.sheet.draw.slice(4).map(row => [row.state,row.advances]), [["advance","Aster"],["open",null]]);
  assert.deepEqual(after.sheet.draw.slice(0,4), next.releases[0].sheet.draw.slice(0,4));
  assert.equal(verify(next, exampleRead(1)).verified, true);
});

test("one invalid request prevents the full issue and its predecessor remains usable", () => {
  const chain = first();
  const old = stableJSON(chain);
  const real = withdrawal("Reed", 103, "Real");
  assert.throws(() => append(chain,"Next",105,[real, withdrawal("Nobody",104,"Invalid")]), /no position/);
  assert.throws(() => append(chain,"Next",105,[real, withdrawal("Ivy",102,"Real")]), /references must be unique/);
  assert.throws(() => append(chain,"Next",105,[real, withdrawal("Reed",104,"Twin")]), /one withdrawal/);
  assert.throws(() => append(chain,"Next",105,[withdrawal("Reed",100,"Old")]), /must follow/);
  assert.throws(() => append(chain,"Next",105,[withdrawal("Reed",106,"Future")]), /not arrived/);
  assert.throws(() => append(chain,"Next",105,[withdrawal("Reed",103,"BadDivision","Sail")]), /unknown/);
  assert.throws(() => append(chain,"Next",100,[real]), /must follow/);
  assert.throws(() => append(chain,"Initial",105,[real]), /already issued/);
  assert.equal(stableJSON(chain), old);
  const accepted = append(chain, "Next", 105, [real]);
  assert.throws(() => append(accepted, "Last", 108, [withdrawal("Ivy",107,"Real")]), /reference already issued/);
  const final = append(accepted, "Last", 110, [withdrawal("Ivy",106,"LastNote")]);
  assert.equal(final.releases.length, 3);
  assert.equal(final.releases[2].sheet.changes[0].replacement, "Maple");
  assert.equal(verify(final, exampleRead(2).reverse()).verified, true);
});

test("verifier identifies a resealed field that disagrees with originals", () => {
  const chain = first();
  const edited = structuredClone(chain);
  const release = edited.releases[0];
  release.sheet.draw[0].homeEntrant = "Fabricated";
  assert.throws(() => readDocument(edited), /broken release/);
  release.digest = digest(release.sheet);
  assert.equal(readDocument(edited).releases.length, 1);
  const result = verify(edited, exampleRead(19));
  assert.equal(result.verified, false);
  assert.equal(result.checks[0].path, "sheet.draw[0].homeEntrant");
  assert.deepEqual(result.rebuilt, chain);
  assert.equal(digest({ b: 2, a: 1 }), digest({ a: 1, b: 2 }));
  assert.throws(() => digest(Number.NaN), /unsupported/);
});

test("seat evidence matches exact UTF-8 bytes and checks the entire original before returning", async t => {
  const fixture = await writeFixture();
  t.after(() => rm(fixture.dir, { recursive: true, force: true }));
  const release = first().releases[0];
  const material = await seatOriginal(release, fixture.manifest, division, 1);
  assert.equal(material.id, "Aspen");
  assert.equal(material.source.name, "northern");
  assert.equal((material.record as { name: string }).name, '白桦 "甲"\\旅');
  assert.equal(credits(release, division)[0].evidence.sha256, material.evidence.sha256);
  await assert.rejects(() => seatOriginal(release, fixture.manifest, "west", 4), /no issued entrant/);
  const original = join(fixture.dir, "north.bin");
  const bytes = await readFile(original);
  bytes[bytes.length - 3] = bytes[bytes.length - 3] === 0x65 ? 0x66 : 0x65;
  await writeFile(original, bytes);
  await assert.rejects(() => seatOriginal(release, fixture.manifest, division, 1), /checksum differs/);
});

test("file publication never overwrites an existing issue and validates inputs independently", async t => {
  const fixture = await writeFixture();
  t.after(() => rm(fixture.dir, { recursive: true, force: true }));
  const target = join(fixture.dir, "chain.json");
  const old = first();
  await Promise.all([
    publishJSON(target, old),
    readMaterials(fixture.manifest, 1).then(rows => assert.deepEqual(rows, exampleRead(4096))),
  ]);
  await assert.rejects(() => publishJSON(target, { releases: [] }), /EEXIST/);
  assert.deepEqual(await readJSON(target), old);
  assert.throws(() => parseManifest({ files:[{ name:"bad", file:"../top" }] }), /relative/);
  assert.throws(() => parseManifest({ files:[{ name:"dup", file:"a" },{ name:"dup", file:"b" }] }), /repeats/);
  const invalid = join(fixture.dir, "invalid.json");
  await writeFile(invalid, Buffer.from([123,255,125]));
  await assert.rejects(() => readJSON(invalid), /encoding|encoded/);
  const race = join(fixture.dir, "race.json");
  const attempts = await Promise.allSettled([publishJSON(race, { chosen: 1 }), publishJSON(race, { chosen: 2 })]);
  assert.equal(attempts.filter(row => row.status === "fulfilled").length, 1);
  assert.ok([1, 2].includes((await readJSON(race) as { chosen: number }).chosen));
});

test("CLI issue, withdrawal, cross-width verification, comparison and provenance agree", async t => {
  const fixture = await writeFixture();
  t.after(() => rm(fixture.dir, { recursive: true, force: true }));
  const executable = new URL("../src/cli.js", import.meta.url).pathname;
  const cli = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [executable, ...args], { encoding:"utf8" }));
  const a = join(fixture.dir, "a.json");
  const b = join(fixture.dir, "b.json");
  const sources = ["--sources",fixture.manifest];
  const opened = cli("issue","--rules",fixture.config,...sources,"--width","1","--name","Opening","--minute","100","--out",a);
  assert.match(opened.digest, /^[a-f0-9]{64}$/);
  const revised = cli("withdraw","--chain",a,...sources,
    "--withdrawals",fixture.changes,"--name","Update","--minute","110","--out",b);
  assert.equal(revised.sheet.parent, opened.digest);
  const proof = cli("verify","--chain",b,...sources,"--width","13");
  assert.equal(proof.verified, true);
  assert.deepEqual(proof.checks.map((row: { name: string })=>row.name), ["Opening","Update"]);
  const changes = cli("compare","--chain",b,"--from","Opening","--to","Update");
  assert.deepEqual(changes.changed.map((row: { current: string })=>row.current), ["Ivy"]);
  const evidence = cli("original","--chain",b,...sources,"--name","Update","--division","main","--seat","6");
  assert.equal(evidence.record.id, "Ivy");
  const missing = spawnSync(process.execPath, [executable, "verify","--chain",b,...sources,"--width","x"]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr.toString(), /decimal digits/);
});
