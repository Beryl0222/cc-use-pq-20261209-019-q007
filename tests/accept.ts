import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { writeFixture } from "./material.js";

const fixture = await writeFixture();
const command = new URL("../src/cli.js", import.meta.url).pathname;
const invoke = (...args: string[]) => JSON.parse(execFileSync(process.execPath, [command,...args], { encoding:"utf8" }));
const src = ["--sources", fixture.manifest];
const before = join(fixture.dir, "published.json");
const after = join(fixture.dir, "revised.json");
try {
  const preview = invoke("preview","--rules",fixture.config,...src,"--width","1");
  assert.equal(preview.report.register.ready,true);
  assert.equal(preview.report.lists[0].filled,8);
  assert.equal(preview.report.lists[1].filled,2);
  const original = invoke("issue","--rules",fixture.config,...src,"--name","Opening","--minute","100","--out",before);
  assert.match(original.digest,/^[0-9a-f]{64}$/);
  const revised = invoke("withdraw","--chain",before,...src,"--withdrawals",fixture.changes,
    "--name","Updated","--minute","109","--out",after);
  assert.equal(revised.sheet.changes[0].replacement,"Ivy");
  const reread = invoke("verify","--chain",after,...src,"--width","5");
  assert.equal(reread.verified,true);
  assert.equal(reread.checks.length,2);
  const cited = invoke("original","--chain",after,...src,"--name","Updated","--division","main","--seat","6");
  assert.equal(cited.record.id,"Ivy");
  console.log(JSON.stringify({ issued: original.name, updated: revised.sheet.name,
    replacement: cited.record.id, original: cited.source.name, replayed: reread.checks.length }));
} finally {
  await rm(fixture.dir,{recursive:true,force:true});
}
