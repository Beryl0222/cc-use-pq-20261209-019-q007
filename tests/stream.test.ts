import assert from "node:assert/strict";
import { test } from "node:test";
import { FileAdmission, makeFile } from "../src/wire/edition-file.js";
import { checksum, frame, RecordReader, type RecordEvent } from "../src/wire/netstring.js";
import { entry, event, example, original, read } from "./material.js";

const head = { event, issuer: "North", edition: "June" };

function readFrames(parts: Buffer[]): RecordEvent[] {
  const events: RecordEvent[] = [];
  const reader = new RecordReader(event => events.push(event));
  for (const part of parts) {
    reader.push(part);
  }
  reader.finish();
  reader.finish();
  return events;
}

test("NET records survive every two-chunk partition", () => {
  const value = { name: '兰台ð,"反斜杠"\\尾', note: "\n下一行", index: 18 };
  const bytes = frame(value);
  const value2 = { name: "第二段", marks: "1:3,5:" };
  const second = frame(value2);
  const buffer = Buffer.concat([bytes, second]);
  for (let offset = 0; offset <= buffer.length; offset++) {
    const records = readFrames([
      buffer.subarray(0, offset),
      Buffer.alloc(0),
      buffer.subarray(offset),
    ]);
    assert.equal(records.length, 2);
    assert.equal(records[0].kind, "value");
    assert.equal(records[1].kind, "value");
    if (records[0].kind === "value" && records[1].kind === "value") {
      assert.deepEqual(records[0].json, value);
      assert.deepEqual(records[1].json, value2);
    }
    assert.deepEqual(records[0].span, { from: 0, to: bytes.length, sha256: checksum(bytes) });
    assert.deepEqual(records[1].span, { from: bytes.length, to: buffer.length, sha256: checksum(second) });
  }
});

test("parallel readers retain isolated progress and do not re-emit after close", () => {
  const first: RecordEvent[] = [];
  const second: RecordEvent[] = [];
  const a = new RecordReader(x => first.push(x));
  const b = new RecordReader(x => second.push(x));
  const north = frame("北部");
  const tide = frame("耳潮");
  a.push(north.subarray(0, 4));
  b.push(tide.subarray(0, 5));
  a.push(north.subarray(4));
  b.finish();
  a.finish();
  assert.equal(first.length, 1);
  assert.equal(first[0].kind, "value");
  assert.equal(first[0].span.sha256, checksum(north));
  assert.equal(second.length, 1);
  assert.equal(second[0].kind, "invalid");
  assert.equal(second[0].span.sha256, checksum(tide.subarray(0, 5)));
  assert.throws(() => b.push(tide.subarray(5)), /already finished/);
});

test("a UTF-8 or JSON failure is confined to a known record extent", () => {
  const invalidUtf = Buffer.from([51, 58, 34, 0x80, 34, 44]);
  const invalidJson = Buffer.from("2:},,");
  const good = frame({ safe: "安" });
  const all = readFrames([...Buffer.concat([invalidUtf, invalidJson, good])].map(byte => Buffer.from([byte])));
  assert.deepEqual(all.map(row => row.kind), ["invalid", "invalid", "value"]);
  assert.deepEqual(all.map(row => row.kind === "invalid" ? row.code : null), ["utf8", "json", null]);
  assert.deepEqual(all[2].span, {
    from: invalidUtf.length + invalidJson.length,
    to: invalidUtf.length + invalidJson.length + good.length,
    sha256: checksum(good),
  });
});

test("a malformed length or separator cannot promote trailing bytes to a header", () => {
  const { northern } = example();
  for (const head of ["01:", "0:", "99999:", "1:x;", "e:"]) {
    const fault = Buffer.from(head);
    const bytes = Buffer.concat([fault, northern]);
    const report = read("unusable", bytes, 1);
    assert.equal(report.complete, false);
    assert.equal(report.header, null);
    assert.equal(report.hash, checksum(bytes));
    assert.equal(report.size, bytes.length);
    assert.equal(report.commands.length, 0);
    assert.match(report.faults[0].code, /^(length|separator)$/);
  }
});

test("checking final count and digest never unlocks a partially authentic file", () => {
  const opened = frame({ kind: "open", schema: 1, ...head });
  const command = frame(entry("Birch", 6));
  const valid = original("North", "June", [entry("Birch", 6)]);
  const wrong = frame({ kind: "close", count: 2, body: "0".repeat(64) });
  const bad = Buffer.concat([opened, command, wrong]);
  const review = read("bad", bad, 7);
  assert.deepEqual(review.faults.map(row => row.code), ["count", "body"]);
  assert.equal(review.commands.length, 1);
  assert.equal(review.complete, false);
  const incomplete = read("truncated", valid.subarray(0, -1), 1);
  assert.equal(incomplete.complete, false);
  assert.deepEqual(incomplete.faults.map(row => row.code), ["truncated", "missing_close"]);
  const tail = read("trailing", Buffer.concat([valid, command]));
  assert.equal(tail.complete, false);
  assert.equal(tail.faults[0].code, "after_end");
  assert.equal(tail.commands.length, 1);
});

test("accepted command evidence uses original bytes and normalized display text", () => {
  const name = "Cafe\u0301 顺序";
  const bytes = makeFile(head, [entry("Sky", 12, { name })]);
  const admissions = new FileAdmission("proof");
  admissions.push(bytes.subarray(0, 3));
  admissions.push(bytes.subarray(3));
  const report = admissions.finish();
  assert.equal(report.complete, true);
  assert.equal(report.commands.length, 1);
  const sky = report.commands[0];
  assert.ok(sky.action === "enter");
  assert.equal(sky.name, "Café 顺序");
  assert.equal(sky.evidence.name, "proof");
  assert.equal(checksum(bytes.subarray(sky.evidence.from, sky.evidence.to)), sky.evidence.sha256);
  assert.equal(admissions.finish(), report);
  assert.throws(() => admissions.push(Buffer.alloc(0)), /closed/);
});

test("schema rejects wrong channels, unknown keys and invalid time at collection", () => {
  assert.throws(() => makeFile(head, [entry("A", 1, { lane: "invite" })]), /citation/);
  assert.throws(() => makeFile(head, [entry("A", 1, { later: true })]), /unknown field/);
  assert.throws(() => makeFile(head, [entry("A", 1, { at: -1 })]), /outside/);
  assert.throws(() => makeFile(head, [entry("A", 0)]), /rank/);
  assert.throws(() => makeFile(head, [entry("A", 1, { name: "A\nB" })]), /display/);
  assert.throws(() => makeFile(head, [entry("A", 1, { citation: "Proof" })]), /citation/);
});
