import assert from "node:assert/strict";
import { test } from "node:test";
import { allocate, compareRank } from "../src/field/admissions.js";
import { replay } from "../src/field/register.js";
import { readRules } from "../src/field/rules.js";
import { buildDraw, seedOrder } from "../src/editions/draw.js";
import { sourceIssues, trace } from "../src/editions/evidence.js";
import { inspect } from "../src/editions/snapshot.js";
import { entry, example, exampleRead, leave, original, read, rules, special } from "./material.js";

const configured = readRules(rules);

test("closing a file makes withdrawals and corrections replay by domain minute", () => {
  const docs = [
    read("corrections", original("North", "Addendum", [
      entry("A", 8, { at: 40, version: 3 }),
      leave("A", 2, 35),
      entry("A", 3, { at: 20, version: 1 }),
      entry("A", 1, { at: 50, version: 5 }),
      leave("A", 4, 100),
    ]), 1),
    read("north", original("North", "Base", [
      entry("B", 4, { at: 15 }),
      entry("C", 4, { at: 14 }),
      leave("D", 1, 50),
    ])),
    read("tide", original("Tide", "Base", [entry("A", 2, { at: 81, version: 4 })])),
  ];
  const result = replay(configured, docs);
  assert.equal(result.ready, true);
  assert.deepEqual(result.issuersMissing, []);
  assert.deepEqual(result.active.map(row => [row.id, row.rank, row.version]), [["A", 8, 3], ["B", 4, 1]]);
  assert.deepEqual(result.outcomes.map(row => row.status), [
    "entry_window", "entered", "entered", "withdrawn", "entered",
    "version", "no_entry", "issuer_changed", "entry_window",
  ]);
  const a = result.outcomes.filter(row => row.id === "A");
  assert.equal(a[1].before?.sha256, a[0].evidence.sha256);
  assert.equal(a[2].before?.sha256, a[1].evidence.sha256);
  assert.equal(a[5].before?.sha256, a[2].evidence.sha256);
  assert.deepEqual(replay(configured, docs.slice().reverse()), result);
});

test("original-label ordering gives duplicate exact bytes one stable source", () => {
  const { northern, coastal } = example();
  const docs = [
    read("zCopy", northern, 1),
    read("coast", coastal, 37),
    read("aCopy", northern, 9),
  ];
  const result = replay(configured, docs);
  assert.equal(result.ready, true);
  assert.deepEqual(result.sources.map(row => [row.name, row.state]), [
    ["aCopy", "accepted"], ["coast", "accepted"], ["zCopy", "duplicate"],
  ]);
  assert.equal(result.active.find(row => row.id === "Aspen")?.evidence.name, "aCopy");
  assert.equal(result.outcomes.filter(row => row.id === "Aspen").length, 1);
  assert.throws(() => replay(configured, [docs[0], docs[0]]), /unique label/);
});

test("competing originals quarantine both editions and block issuing", () => {
  const { northern, coastal } = example();
  const other = original("North", "Uno", [entry("New", 3)]);
  const replayed = replay(configured, [
    read("a", northern), read("change", other), read("ok", coastal),
    read("bad", Buffer.from("broken")),
  ]);
  assert.equal(replayed.ready, false);
  assert.deepEqual(replayed.issuersMissing, ["North"]);
  assert.deepEqual(replayed.sources.map(row => row.state), ["competing", "unclosed", "competing", "accepted"]);
  assert.equal(replayed.active.some(row => row.issuer === "North"), false);
  assert.ok(replayed.active.some(row => row.issuer === "Tide"));
  assert.deepEqual(sourceIssues(replayed), [
    { reason: "competing", count: 2 },
    { reason: "unclosed", count: 1 },
  ]);
});

test("overlapping proposals for the same version cannot win by delivery order", () => {
  const docs = [
    read("initial", original("North", "One", [entry("A", 5)])),
    read("one", original("North", "Two", [entry("A", 6, { version: 2, at: 50 })])),
    read("two", original("North", "Three", [leave("A", 2, 50)])),
    read("empty", original("Tide", "One", [])),
  ];
  const result = replay(configured, docs);
  assert.equal(result.ready, false);
  assert.deepEqual(result.outcomes.map(row => row.status), ["entered", "ambiguous_version", "ambiguous_version"]);
  assert.equal(result.active[0].rank, 5);
  assert.equal(result.active[0].version, 1);
  assert.deepEqual(result.issuersMissing, []);
  assert.deepEqual(result, replay(configured, docs.slice().reverse()));
});

test("a citation already applied cannot transfer to another entry after withdrawal", () => {
  const docs = [
    read("n", original("North", "Proofs", [
      special("A", 3, "protected", { citation: "Unique", at: 15 }),
      leave("A", 2, 50),
      special("B", 2, "invite", { citation: "Unique", at: 51 }),
      special("A", 8, "protected", { citation: "Unique", at: 53, version: 3 }),
    ])),
    read("t", original("Tide", "Proofs", [])),
  ];
  const report = inspect(configured, docs);
  assert.deepEqual(report.register.outcomes.map(row => row.status), ["entered", "withdrawn", "citation_used", "entered"]);
  const found = trace(report, "A", "main");
  assert.equal(found.current?.citation, "Unique");
  assert.equal(found.actions.length, 3);
  assert.deepEqual(found.priorMaterials.map(row => row.name), ["n"]);
  assert.equal(trace(report, "B", "main").current, null);
  assert.throws(() => trace(report, "A", "unknown"), /unknown division/);
});

test("direct allocations consume unused special places without mixing reserve lanes", () => {
  const report = inspect(configured, exampleRead(1));
  const [main, west] = report.lists;
  assert.deepEqual(main.seats.map(row => [row.id, row.origin]), [
    ["Aspen","direct"], ["Elm","direct"], ["Oak","direct"], ["Birch","direct"], ["Yew","direct"],
    ["Reed","protected"], ["Flax","protected"], ["Fennel","invite"],
  ]);
  assert.deepEqual(main.reserves.map(row => row.entry.id), ["Maple", "Alder", "Pine", "Ivy", "Thyme"]);
  assert.deepEqual(main.reserves.map(row => row.position), [1,2,3,4,5]);
  assert.equal(main.filled, 8);
  assert.deepEqual(west.seats.map(row => row.id), ["Aster", "Daisy", null, null]);
  assert.equal(west.filled, 2);
  assert.equal(west.vacancies, 2);
  assert.deepEqual(west.seats.map(row => row.origin), ["direct","direct","direct","direct"]);
  assert.equal(report.register.active.some(row => row.id === "Rush"), false);
});

test("ties compare numeric rank, entry minute, and stable identifier in that order", () => {
  const doc = read("n", original("North", "Order", [
    entry("C", 3, { at: 21 }),
    entry("B", 3, { at: 21 }),
    entry("A", 3, { at: 22 }),
    entry("D", 2, { at: 45 }),
  ]));
  const register = replay(configured, [doc]);
  assert.deepEqual(register.active.slice().sort(compareRank).map(row => row.id), ["D","B","C","A"]);
  assert.deepEqual(allocate(configured, register)[0].seats.slice(0, 4).map(row => row.id), ["D","B","C","A"]);
  assert.equal(register.ready, false);
});

test("draw placements remain contiguous and byes are visible even in an empty division", () => {
  const report = inspect(configured, exampleRead(7));
  const [main, west] = report.lists;
  assert.deepEqual(seedOrder(8), [1,8,4,5,2,7,3,6]);
  assert.deepEqual(buildDraw(main).map(row => [row.homeEntrant,row.awayEntrant]), [
    ["Aspen","Fennel"], ["Birch","Yew"], ["Elm","Flax"], ["Oak","Reed"],
  ]);
  assert.deepEqual(buildDraw(west).map(row => [row.state,row.advances]), [
    ["advance","Aster"], ["advance","Daisy"],
  ]);
  const blank = allocate(configured, replay(configured, []));
  assert.ok(blank.flatMap(buildDraw).every(row => row.state === "open" && row.advances === null));
  assert.throws(() => seedOrder(5), /unsupported/);
  assert.throws(() => buildDraw({ ...west, seats: west.seats.map(row => ({ ...row, number: 1 })) }), /consecutively/);
});

test("division rules pin event scope and impossible quotas fail at configuration", () => {
  const first = rules.divisions[0];
  assert.throws(() => readRules({ ...rules, issuers: ["North", "North"] }), /repeated issuer/);
  assert.throws(() => readRules({ ...rules, divisions: [first, first] }), /repeated division/);
  assert.throws(() => readRules({ ...rules, divisions: [{ ...first, slots: 3 }] }), /power of two/);
  assert.throws(() => readRules({ ...rules, divisions: [{ ...first, inviteSlots: 7 }] }), /invite slots/);
  assert.throws(() => readRules({ ...rules, divisions: [{ ...first, closes: 15 }] }), /closes/);
  assert.throws(() => readRules({ ...rules, undocumented: true }), /unknown field/);
  const complete = exampleRead(17);
  const wrong = read("foreign", original("Other", "Uno", [entry("Tern", 3)]));
  const register = replay(configured, [...complete, wrong]);
  assert.equal(register.sources.find(row => row.name === "foreign")?.state, "foreign");
  assert.equal(register.active.some(row => row.id === "Tern"), false);
  assert.equal(register.ready, false);
});
