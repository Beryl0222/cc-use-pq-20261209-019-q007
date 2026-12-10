import assert from "node:assert/strict";
import { test } from "node:test";
import { replay } from "../src/field/register.js";
import { readRules } from "../src/field/rules.js";
import { componentsAt, replayArbitration } from "../src/field/arbitration.js";
import { inspect, issue, append, readDocument, digest } from "../src/editions/snapshot.js";
import { verify } from "../src/editions/audit.js";
import { trace, sourceIssues, credits } from "../src/editions/evidence.js";
import { seatOriginal } from "../src/editions/original-span.js";
import { buildPersons } from "../src/field/persons.js";
import {
  arbitration, arbiterRules, arbiters, entry, exampleRead, leave, merge, original,
  read, rules, special, unmerge,
} from "./material.js";

const configured = readRules(arbiterRules);
const noArbiters = readRules(rules);

function panelFile(rows: unknown[], edition = "One") {
  return read("panel", arbitration("Panel", edition, rows));
}
function refFile(rows: unknown[], edition = "One") {
  return read("ref", arbitration("Ref", edition, rows));
}

test("sealed arbitration originals register two numbers as one person and leave entries untouched", () => {
  const docs = [
    ...exampleRead(3),
    panelFile([merge(["Aspen", "Elm"], 60)]),
    refFile([]),
  ];
  const register = replay(configured, docs);
  assert.equal(register.ready, true);
  assert.deepEqual(register.arbitersMissing, []);
  assert.equal(register.arbitration[0].status, "effective");
  assert.deepEqual(register.decisions[0].ids, ["Aspen", "Elm"]);
  // Both source entries remain active and unmodified.
  assert.deepEqual(register.active.filter(row => ["Aspen", "Elm"].includes(row.id)).map(row => row.id),
    ["Aspen", "Elm"]);
  const report = inspect(configured, docs);
  const main = report.lists[0];
  const person = main.persons.find(row => row.aliases.length > 1);
  assert.deepEqual(person?.aliases, ["Aspen", "Elm"]);
  assert.equal(person?.representative, "Aspen");
  assert.equal(main.seats.filter(seat => seat.id === "Aspen" || seat.id === "Elm").length, 1);
  // The freed position cascades to the next direct entrant.
  assert.ok(main.seats.some(seat => seat.id === "Oak"));
});

test("representative qualification prefers protected, then invite, then direct with existing ordering", () => {
  const docs = [
    read("n", original("North", "Base", [
      entry("Zed", 1),
      special("Zee", 9, "protected"),
      special("Zah", 9, "invite"),
    ])),
    read("t", original("Tide", "Base", [])),
    panelFile([merge(["Zed", "Zee"], 40), merge(["Zee", "Zah"], 41)]),
    refFile([]),
  ];
  const report = inspect(configured, docs);
  const person = report.lists[0].persons.find(row => row.aliases.length === 3);
  assert.deepEqual(person?.aliases, ["Zah", "Zed", "Zee"]);
  assert.equal(person?.representative, "Zee");
  assert.equal(person?.lane, "protected");
  assert.equal(report.lists[0].seats.find(seat => seat.origin === "protected")?.id, "Zee");

  const directDocs = [
    read("n", original("North", "Base", [entry("Zed", 5, { at: 46 }), entry("Zee", 5, { at: 45 })])),
    read("t", original("Tide", "Base", [])),
    panelFile([merge(["Zed", "Zee"], 40)]),
    refFile([]),
  ];
  const directRegister = replay(configured, directDocs);
  const directOnly = buildPersons("main", directRegister.active, directRegister.decisions,
    Number.MAX_SAFE_INTEGER).persons[0];
  assert.equal(directOnly.representative, "Zee"); // same rank, earlier entry minute wins
});

test("reversed id order at the same minute is the same resend, not a conflict", () => {
  const docs = [
    read("n", original("North", "B", [entry("A", 1), entry("B", 2)])),
    read("t", original("Tide", "B", [])),
    read("p", arbitration("Panel", "One", [merge(["A", "B"], 30)])),
    read("r", arbitration("Ref", "One", [merge(["B", "A"], 30)])),
  ];
  const register = replay(configured, docs);
  assert.deepEqual(register.arbitration.map(row => row.status).sort(), ["duplicate", "effective"]);
  assert.equal(register.decisions.length, 1);
  assert.equal(register.ready, true);
});

test("an exact duplicate arbitration file yields one accepted source and one duplicate", () => {
  const bytes = arbitration("Panel", "One", [merge(["A", "B"], 30)]);
  const docs = [
    read("n", original("North", "B", [entry("A", 1), entry("B", 2)])),
    read("t", original("Tide", "B", [])),
    read("zPanel", bytes),
    read("aPanel", bytes, 1),
    read("r", arbitration("Ref", "One", [])),
  ];
  const register = replay(configured, docs);
  assert.deepEqual(register.sources.filter(row => row.issuer === "Panel").map(row => [row.name, row.state]),
    [["aPanel", "accepted"], ["zPanel", "duplicate"]]);
  assert.equal(register.ready, true);
  assert.equal(register.decisions.length, 1);
});

test("rules without arbiters keep the entry-only workflow with empty arbitration lists", () => {
  const register = replay(noArbiters, [
    read("n", original("North", "B", [entry("A", 1)])),
    read("t", original("Tide", "B", [])),
  ]);
  assert.deepEqual(register.arbitersMissing, []);
  assert.deepEqual(register.arbitration, []);
  assert.deepEqual(register.decisions, []);
  assert.equal(register.ready, true);
});

test("an idempotent resend of the same merge takes effect once regardless of delivery order", () => {
  const decision = merge(["Aspen", "Elm"], 60);
  const docs = [
    ...exampleRead(2),
    panelFile([decision]),
    refFile([decision]),
  ];
  const register = replay(configured, docs);
  assert.deepEqual(register.arbitration.map(row => row.status).sort(), ["duplicate", "effective"]);
  assert.equal(register.decisions.length, 1);
  assert.equal(register.ready, true);
  assert.deepEqual(register, replay(configured, docs.slice().reverse()));
});

test("conflicting arbitration versions at the same minute are quarantined with an explicit reason", () => {
  const docs = [
    ...exampleRead(2),
    panelFile([merge(["Aspen", "Elm"], 60)]),
    refFile([unmerge(["Aspen", "Elm"], 60)]),
  ];
  const register = replay(configured, docs);
  assert.equal(register.ready, false);
  assert.deepEqual([...new Set(register.arbitration.map(row => row.status))], ["ambiguous_arbitration"]);
  assert.deepEqual(sourceIssues(register), [{ reason: "ambiguous_arbitration", count: 2 }]);
  assert.equal(register.decisions.length, 0);
  // Load order cannot pick a winner.
  assert.deepEqual(replay(configured, docs.slice().reverse()).arbitration.map(row => row.status),
    register.arbitration.map(row => row.status));
});

test("repeated merges, dormant unmerges and self merges are business rejects that do not block issue", () => {
  const result = replayArbitration([
    { issuer: "Panel", command: { action: "merge", ids: ["A", "B"], division: "main", minute: 30,
      evidence: { name: "panel", from: 0, to: 1, sha256: "x" } } },
    { issuer: "Panel", command: { action: "merge", ids: ["B", "A"], division: "main", minute: 31,
      evidence: { name: "panel", from: 1, to: 2, sha256: "y" } } },
    { issuer: "Panel", command: { action: "unmerge", ids: ["A", "B"], division: "main", minute: 32,
      evidence: { name: "panel", from: 2, to: 3, sha256: "z" } } },
    { issuer: "Panel", command: { action: "merge", ids: ["A", "B"], division: "main", minute: 33,
      evidence: { name: "panel", from: 3, to: 4, sha256: "q" } } },
    { issuer: "Panel", command: { action: "unmerge", ids: ["A", "B"], division: "main", minute: 34,
      evidence: { name: "panel", from: 4, to: 5, sha256: "w" } } },
    { issuer: "Panel", command: { action: "merge", ids: ["A", "A"], division: "main", minute: 35,
      evidence: { name: "panel", from: 5, to: 6, sha256: "v" } } },
  ]);
  assert.deepEqual(result.outcomes.map(row => row.status), [
    "effective", "merge_repeated", "effective", "effective", "effective", "merge_self",
  ]);
  assert.equal(result.decisions.length, 4);
});

test("withdrawing one alias lets the person downgrade lanes or keep a single entry on recalculation", () => {
  const docs = [
    read("n", original("North", "Base", [
      entry("Zed", 4),
      special("Zee", 4, "protected"),
    ])),
    read("t", original("Tide", "Base", [])),
    panelFile([merge(["Zed", "Zee"], 40)]),
    refFile([]),
  ];
  const merged = inspect(configured, docs);
  assert.equal(merged.lists[0].persons[0].representative, "Zee");
  const withdrawnDocs = [
    read("n2", original("North", "Add", [
      entry("Zed", 4),
      special("Zee", 4, "protected"),
      leave("Zee", 2, 55),
    ])),
    read("t", original("Tide", "Base", [])),
    panelFile([merge(["Zed", "Zee"], 40)]),
    refFile([]),
  ];
  const report = inspect(configured, withdrawnDocs);
  const person = report.lists[0].persons[0];
  assert.deepEqual(person.aliases, ["Zed"]); // Zee no longer active
  assert.equal(person.representative, "Zed");
  assert.equal(person.lane, "direct");
});

test("an unmerge only changes lists recomputed at a later minute; old sheets still replay", () => {
  const base = [
    read("n", original("North", "Base", [entry("Aspen", 5), entry("Elm", 6), entry("Oak", 7)])),
    read("t", original("Tide", "Base", [])),
  ];
  const panelOne = read("panel1", arbitration("Panel", "One", [merge(["Aspen", "Elm"], 60)]));
  const first = inspect(configured, [...base, panelOne, refFile([])]);
  const opening = issue(first, "Opening", 100);
  assert.equal(opening.sheet.decisions.length, 1);
  assert.ok(opening.sheet.lists[0].seats.some(seat => seat.id === "Oak"));
  // A later handoff delivers a new, separately sealed arbitration original;
  // every earlier byte remains untouched.
  const panelTwo = read("panel2", arbitration("Panel", "Two", [unmerge(["Aspen", "Elm"], 105)]));
  const later = inspect(configured, [...base, panelOne, panelTwo, refFile([])]);
  assert.deepEqual(componentsAt(later.register.decisions, 100, "main"), [["Aspen", "Elm"]]);
  assert.deepEqual(componentsAt(later.register.decisions, 105, "main"), [["Aspen"], ["Elm"]]);
  const reissue = issue(later, "Second", 110);
  assert.equal(reissue.sheet.decisions.length, 2);
  assert.ok(reissue.sheet.lists[0].seats.some(seat => seat.id === "Elm"));
  // The old sheet, verified against the grown set of originals, is unchanged:
  // verification is scoped to the source labels the sheet actually sealed.
  const chain = { releases: [opening] };
  const checked = verify(chain, [...base, panelOne, panelTwo, refFile([])]);
  assert.equal(checked.verified, true);
  assert.deepEqual(checked.rebuilt, chain);
});

test("trace follows either old number through the whole person and its sealed decisions", () => {
  const docs = [
    ...exampleRead(2),
    panelFile([merge(["Aspen", "Elm"], 60)]),
    refFile([]),
  ];
  const report = inspect(configured, docs);
  const viaElm = trace(report, "Elm", "main");
  const viaAspen = trace(report, "Aspen", "main");
  assert.equal(viaElm.id, "Elm");
  assert.equal(viaAspen.id, "Aspen");
  const { id: ignoredElm, ...elmBody } = viaElm;
  const { id: ignoredAspen, ...aspenBody } = viaAspen;
  assert.deepEqual(elmBody, aspenBody);
  assert.deepEqual(viaElm.aliases, ["Aspen", "Elm"]);
  assert.equal(viaElm.representative, "Aspen");
  assert.deepEqual(viaElm.actions.map(row => row.id).sort(), ["Aspen", "Elm"]);
  assert.equal(viaElm.decisions[0].ids.join(","), "Aspen,Elm");
  assert.ok(viaElm.priorMaterials.some(source => source.name === "panel"));
});

test("entry and arbitration streams cannot consume each other's originals", () => {
  const misfiledEntry = replay(configured, [
    ...exampleRead(2),
    read("badPanel", arbitration("Panel", "One", [entry("Aspen", 5)])),
    refFile([]),
  ]);
  assert.equal(misfiledEntry.sources.find(row => row.name === "badPanel")?.state, "misfiled");
  assert.equal(misfiledEntry.ready, false);
  assert.deepEqual(misfiledEntry.arbitersMissing, ["Panel"]);
  const misfiledArb = replay(configured, [
    read("northAsArb", arbitration("North", "One", [merge(["A", "B"], 30)])),
    ...exampleRead(1).slice(1),
    panelFile([]),
    refFile([]),
  ]);
  assert.equal(misfiledArb.sources.find(row => row.name === "northAsArb")?.state, "misfiled");
  // A rules file without arbiters treats panel-issued files as foreign.
  const foreign = replay(noArbiters, [
    ...exampleRead(2),
    read("panel", arbitration("Panel", "One", [merge(["Aspen", "Elm"], 60)])),
  ]);
  assert.equal(foreign.sources.find(row => row.name === "panel")?.state, "foreign");
  assert.equal(foreign.ready, false);
});

test("a late withdrawal aimed at a merged alias is rejected while the representative stays usable", () => {
  const chain = (() => {
    const report = inspect(configured, [
      ...exampleRead(2),
      panelFile([merge(["Aspen", "Elm"], 60)]),
      refFile([]),
    ]);
    return { releases: [issue(report, "Opening", 100)] };
  })();
  assert.throws(
    () => append(chain, "Next", 110, [{ division: "main", id: "Elm", minute: 105, reference: "N1" }]),
    /merged alias Elm/,
  );
  const ok = append(chain, "Next", 110, [{ division: "main", id: "Aspen", minute: 105, reference: "N1" }]);
  assert.equal(ok.releases[1].sheet.changes[0].replacement, "Alder");
});

test("decisions arriving after the issue minute are excluded from the sealed sheet", () => {
  const report = inspect(configured, [
    ...exampleRead(2),
    panelFile([merge(["Aspen", "Elm"], 60), merge(["Oak", "Yew"], 105)]),
    refFile([]),
  ]);
  const opening = issue(report, "Opening", 100);
  assert.deepEqual(opening.sheet.decisions.map(row => row.ids.join("+")), ["Aspen+Elm"]);
  assert.equal(opening.sheet.lists[0].persons.find(row => row.aliases.includes("Yew"))?.aliases.length, 1);
});

test("competing arbitration editions quarantine exactly like entry originals", () => {
  const register = replay(configured, [
    ...exampleRead(2),
    read("p1", arbitration("Panel", "One", [merge(["Aspen", "Elm"], 60)])),
    read("p2", arbitration("Panel", "One", [merge(["Aspen", "Oak"], 60)])),
    refFile([]),
  ]);
  assert.deepEqual(register.sources.filter(row => row.issuer === "Panel").map(row => row.state),
    ["competing", "competing"]);
  assert.equal(register.ready, false);
  assert.deepEqual(register.arbitersMissing, ["Panel"]);
});

test("credits and provenance cite the representative qualification and its decisions", async t => {
  // Build a small on-disk fixture including an arbitration original.
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "arb-inputs-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const northern = original("North", "Uno", [entry("Aspen", 5), entry("Elm", 6)]);
  const coastal = original("Tide", "Uno", []);
  const panel = arbitration("Panel", "One", [merge(["Aspen", "Elm"], 60)]);
  const ref = arbitration("Ref", "One", []);
  await Promise.all([
    writeFile(join(dir, "north.bin"), northern),
    writeFile(join(dir, "tide.bin"), coastal),
    writeFile(join(dir, "panel.bin"), panel),
    writeFile(join(dir, "ref.bin"), ref),
    writeFile(join(dir, "rules.json"), JSON.stringify(arbiterRules)),
    writeFile(join(dir, "manifest.json"), JSON.stringify({ files: [
      { name: "northern", file: "north.bin" },
      { name: "coastal", file: "tide.bin" },
      { name: "panel", file: "panel.bin" },
      { name: "ref", file: "ref.bin" },
    ] })),
  ]);
  const docs = [
    read("northern", northern), read("coastal", coastal),
    read("panel", panel), read("ref", ref),
  ];
  const release = issue(inspect(configured, docs), "Opening", 100);
  const row = credits(release, "main").find(item => item.id === "Aspen");
  assert.deepEqual(row?.aliases, ["Aspen", "Elm"]);
  const provenance = await seatOriginal(release, join(dir, "manifest.json"), "main",
    release.sheet.lists[0].seats.findIndex(seat => seat.id === "Aspen") + 1);
  assert.deepEqual(provenance.aliases, ["Aspen", "Elm"]);
  assert.equal(provenance.decisions.length, 1);
  assert.equal(provenance.decisions[0].source.name, "panel");
  assert.deepEqual((provenance.decisions[0].record as { ids: string[] }).ids.sort(), ["Aspen", "Elm"]);
  // The chain document itself remains self-verifying.
  assert.equal(readDocument({ releases: [release] }).releases.length, 1);
  assert.equal(digest(release.sheet), release.digest);
  assert.ok(arbiters.length === 2);
});
