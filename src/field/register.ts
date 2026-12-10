import {
  isArbitration,
  type Command,
  type Evidence,
  type Header,
  type InputFile,
} from "../wire/edition-file.js";
import {
  replayArbitration,
  type ArbitrationDecision,
  type ArbitrationOutcome,
  type ArbitrationWork,
} from "./arbitration.js";
import { order, type Division, type Rules } from "./rules.js";

export type Entry = Extract<Command,{action:"enter"}> & { issuer: string };
type EntryCommand = Extract<Command, { action: "enter" | "withdraw" }>;
export type FileState = "accepted" | "unclosed" | "duplicate" | "foreign" | "competing" | "misfiled";
export interface Source {
  name: string;
  issuer: string | null;
  edition: string | null;
  state: FileState;
  sha256: string;
  size: number;
  rows: number;
}
export interface Outcome {
  id: string;
  issuer: string;
  division: string;
  action: Command["action"];
  status: string;
  version: number;
  at: number;
  evidence: Evidence;
  before: Evidence | null;
}
export interface Register {
  ready: boolean;
  sources: Source[];
  issuersMissing: string[];
  arbitersMissing: string[];
  active: Entry[];
  outcomes: Outcome[];
  arbitration: ArbitrationOutcome[];
  decisions: ArbitrationDecision[];
}

interface Work {
  source: Header;
  command: EntryCommand;
}

type Stream = "entry" | "arbitration";

interface StreamPlan {
  work: Work[];
  arbitration: ArbitrationWork[];
  sources: Source[];
}

/**
 * Entry originals and sealed arbitration originals are independent streams.
 * A file whose issuer belongs to the other stream, or whose records do not
 * match its issuer's stream, is misfiled and can never be silently consumed by
 * the wrong desk.
 */
function planStream(
  rules: Rules,
  files: InputFile[],
  stream: Stream,
  index: Map<string, Source>,
): StreamPlan {
  const expected = stream === "entry" ? rules.issuers : rules.arbiters;
  const other = stream === "entry" ? rules.arbiters : rules.issuers;
  const members = files.filter(file => {
    const issuer = file.header?.issuer;
    return file.complete && issuer !== undefined && expected.includes(issuer);
  });
  const versions = new Map<string, InputFile[]>();
  for (const file of members) {
    const h = file.header!;
    if (file.commands.some(command => stream === "arbitration" ? !isArbitration(command) : isArbitration(command))) {
      index.get(file.name)!.state = "misfiled";
      continue;
    }
    const id = h.issuer + "/" + h.edition;
    const values = versions.get(id) ?? [];
    values.push(file);
    versions.set(id, values);
  }

  const work: Work[] = [];
  const arbitration: ArbitrationWork[] = [];
  for (const group of versions.values()) {
    const first = group[0];
    if (group.some(file => file.hash !== first.hash)) {
      for (const file of group) index.get(file.name)!.state = "competing";
      continue;
    }
    index.get(first.name)!.state = "accepted";
    for (const file of group.slice(1)) index.get(file.name)!.state = "duplicate";
    for (const command of first.commands) {
      if (isArbitration(command)) {
        arbitration.push({ issuer: first.header!.issuer, command });
      } else {
        work.push({ source: first.header!, command });
      }
    }
  }
  // Files whose issuer is a known member of the other stream are misfiled here.
  for (const file of files) {
    const row = index.get(file.name)!;
    if (row.state === "unclosed" && file.header && other.includes(file.header.issuer)) {
      row.state = "misfiled";
    }
  }
  return { work, arbitration, sources: [...index.values()] };
}

function groupFiles(rules: Rules, files: InputFile[]): {
  work: Work[];
  arbitration: ArbitrationWork[];
  sources: Source[];
} {
  const list = files.slice().sort((a, b) => order(a.name, b.name));
  if (new Set(list.map(file => file.name)).size !== list.length) {
    throw new Error("each original must use a unique label");
  }
  const index = new Map<string, Source>();
  for (const file of list) {
    const h = file.header;
    const row: Source = { name: file.name, issuer: h?.issuer ?? null, edition: h?.edition ?? null,
      state: "unclosed", sha256: file.hash, size: file.size, rows: file.commands.length };
    index.set(file.name, row);
    if (!file.complete || !h) continue;
    if (h.event !== rules.event ||
        (!rules.issuers.includes(h.issuer) && !rules.arbiters.includes(h.issuer))) {
      row.state = "foreign";
    }
  }
  const entry = planStream(rules, list, "entry", index);
  const arbitrationPlan = planStream(rules, list, "arbitration", index);
  return {
    work: entry.work,
    arbitration: arbitrationPlan.arbitration,
    sources: [...index.values()],
  };
}

type Current = { version: number; entry: Entry | null; issuer: string; last: Evidence };

class EntryDesk {
  private readonly divisions: Map<string,Division>;
  private readonly current = new Map<string,Current>();
  private readonly citations = new Map<string,string>();
  constructor(rules: Rules) {
    this.divisions = new Map(rules.divisions.map(row => [row.id,row]));
  }

  private rejected(item: Work, prior?: Current): string | undefined {
    const { command, source } = item;
    const div = this.divisions.get(command.division);
    if (!div || command.at < div.opens || command.at >= div.closes) return "entry_window";
    if (command.version !== (prior?.version ?? 0) + 1) return "version";
    if (prior && prior.issuer !== source.issuer) return "issuer_changed";
    if (command.action === "withdraw") return prior?.entry ? undefined : "no_entry";
    const reference = command.citation;
    if (reference !== null) {
      const owner = this.citations.get(reference);
      if (owner && owner !== command.id + "/" + command.division) return "citation_used";
    }
  }

  process(item: Work, competing: boolean): Outcome {
    const { command, source } = item;
    const id = command.id + "/" + command.division;
    const prior = this.current.get(id);
    const status = competing ? "ambiguous_version" : this.rejected(item, prior);
    const row = { id: command.id, issuer: source.issuer, division: command.division, version: command.version,
      at: command.at, action: command.action, evidence: command.evidence, before: prior?.last ?? null };
    if (status) return { ...row, status };
    const entry = command.action === "enter" ? { ...command, issuer: source.issuer } : null;
    if (entry?.citation) this.citations.set(entry.citation, id);
    this.current.set(id, { version: command.version, entry, issuer: source.issuer, last: command.evidence });
    return { ...row, status: command.action === "withdraw" ? "withdrawn" : prior?.entry ? "replaced" : "entered" };
  }

  active(): Entry[] {
    return [...this.current.values()].flatMap(row => row.entry ? [row.entry] : [])
      .sort((a,b) => order(a.division,b.division) || order(a.id,b.id));
  }
}

function versionKey(row: EntryCommand): string {
  return [row.division,row.id,row.at,row.version].join("/");
}

export function replay(rules: Rules, input: InputFile[]): Register {
  const { work, arbitration, sources } = groupFiles(rules,input);
  const counts = new Map<string, number>();
  for (const { command } of work) {
    const key = versionKey(command);
    counts.set(key,(counts.get(key) ?? 0) + 1);
  }
  work.sort(({ command: a },{ command: b }) => a.at - b.at || order(a.division,b.division) ||
    order(a.id,b.id) || a.version - b.version || order(a.evidence.name,b.evidence.name) || a.evidence.from - b.evidence.from);
  const desk = new EntryDesk(rules);
  const outcomes = work.map(row => desk.process(row,(counts.get(versionKey(row.command)) ?? 0) > 1));
  const { outcomes: arbitrationOutcomes, decisions } = replayArbitration(arbitration);
  const accounted = new Set(sources.filter(row => row.state === "accepted").map(row => row.issuer));
  const issuersMissing = rules.issuers.filter(issuer => !accounted.has(issuer));
  const arbitersMissing = rules.arbiters.filter(issuer => !accounted.has(issuer));
  const ready = !issuersMissing.length && !arbitersMissing.length &&
    sources.every(row => row.state === "accepted" || row.state === "duplicate") &&
    outcomes.every(row => row.status !== "ambiguous_version") &&
    arbitrationOutcomes.every(row => row.status !== "ambiguous_arbitration");
  return {
    sources, issuersMissing, arbitersMissing, ready, outcomes,
    arbitration: arbitrationOutcomes, decisions, active: desk.active(),
  };
}
