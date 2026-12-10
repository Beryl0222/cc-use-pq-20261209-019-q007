import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { revisions, verify } from "./editions/audit.js";
import { drawNotice } from "./editions/draw.js";
import { credits, sourceIssues, trace } from "./editions/evidence.js";
import { seatOriginal } from "./editions/original-span.js";
import { publishJSON, readJSON, readMaterials } from "./editions/files.js";
import { append, inspect, issue, readDocument, type Inspection } from "./editions/snapshot.js";
import { count, token } from "./field/rules.js";

const options = {
  rules: { type: "string" },
  sources: { type: "string" },
  width: { type: "string", default: "65536" },
  name: { type: "string" },
  minute: { type: "string" },
  out: { type: "string" },
  chain: { type: "string" },
  withdrawals: { type: "string" },
  division: { type: "string" },
  entrant: { type: "string" },
  seat: { type: "string" },
  from: { type: "string" },
  to: { type: "string" },
} as const;

type Arguments = Partial<Record<keyof typeof options, string>>;

function requireOption(args: Arguments, key: keyof Arguments): string {
  const value = args[key];
  if (!value) {
    throw new Error("missing --" + key);
  }
  return value;
}

function integer(value: string, label: string): number {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(label + " must use decimal digits");
  }
  return Number(value);
}

async function originals(args: Arguments) {
  return readMaterials(requireOption(args, "sources"), integer(args.width!, "width"));
}

async function loadInspection(args: Arguments): Promise<Inspection> {
  const rules = await readJSON(requireOption(args, "rules"));
  return inspect(rules, await originals(args));
}

function write(data: unknown): void {
  process.stdout.write(JSON.stringify(data, null, 2) + "\n");
}

const commands = ["preview", "trace", "issue", "withdraw", "verify", "compare", "credits", "original"];

export async function run(argv: string[]): Promise<number> {
  const [command, ...tail] = argv;
  if (!commands.includes(command)) {
    throw new Error("select an operation: " + commands.join(", "));
  }
  const { values: args } = parseArgs({ args: tail, options, allowPositionals: false });
  if (command === "preview") {
    const report = await loadInspection(args);
    write({
      report,
      issues: sourceIssues(report.register),
      arbitration: report.register.arbitration,
      notices: report.draw.map(drawNotice),
    });
    return report.register.ready ? 0 : 2;
  }
  if (command === "trace") {
    const report = await loadInspection(args);
    write(trace(report, requireOption(args, "entrant"), requireOption(args, "division")));
    return report.register.ready ? 0 : 2;
  }
  if (command === "issue") {
    const report = await loadInspection(args);
    const release = issue(report, requireOption(args, "name"), integer(requireOption(args, "minute"), "minute"));
    await publishJSON(requireOption(args, "out"), { releases: [release] });
    write({ name: release.sheet.name, digest: release.digest });
    return 0;
  }

  const raw = await readJSON(requireOption(args, "chain"));
  if (command === "verify") {
    const result = verify(raw, await originals(args));
    write({ verified: result.verified, checks: result.checks });
    return result.verified ? 0 : 3;
  }
  const chain = readDocument(raw);
  if (command === "withdraw") {
    const verified = verify(raw, await originals(args));
    if (!verified.verified) {
      throw new Error("current issue could not be replayed from originals");
    }
    const data = await readJSON(requireOption(args, "withdrawals"));
    const minute = count(integer(requireOption(args, "minute"), "minute"), "minute", 0, 100_000);
    const revised = append(chain, requireOption(args, "name"), minute, data);
    await publishJSON(requireOption(args, "out"), revised);
    write(revised.releases.at(-1));
    return 0;
  }
  if (command === "credits" || command === "original") {
    const name = token(requireOption(args, "name"), "sheet name");
    const release = chain.releases.find(row => row.sheet.name === name);
    if (!release) {
      throw new Error("no issue named " + name);
    }
    const division = requireOption(args, "division");
    if (command === "original") {
      const manifest = requireOption(args, "sources");
      const seat = integer(requireOption(args, "seat"), "seat");
      write(await seatOriginal(release, manifest, division, seat));
    } else {
      write(credits(release, division));
    }
    return 0;
  }
  const from = requireOption(args, "from");
  const to = requireOption(args, "to");
  const prior = chain.releases.find(row => row.sheet.name === from);
  const following = chain.releases.find(row => row.sheet.name === to);
  if (!prior || !following || prior.sheet.minute >= following.sheet.minute) {
    throw new Error("compare requires two issues in chronological order");
  }
  write(revisions(prior, following));
  return 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  run(process.argv.slice(2)).then(code => {
    process.exitCode = code;
  }).catch((error: unknown) => {
    process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
    process.exitCode = 1;
  });
}
