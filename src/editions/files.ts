import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, open, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { count, permitted, shape, token } from "../field/rules.js";
import { readFileAtWidth, type InputFile } from "../wire/edition-file.js";

const JSON_LIMIT = 32 * 1024 * 1024;
const IMPORT_LIMIT = 96 * 1024 * 1024;

export async function readJSON(path: string, limit = JSON_LIMIT): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(limit)) {
      throw new Error("expected bounded JSON file: " + path);
    }
    const decoded = new TextDecoder("utf-8", { fatal: true });
    const fragments: string[] = [];
    let read = 0;
    for await (const bytes of file.createReadStream({ autoClose: false })) {
      read += bytes.length;
      if (read > limit) {
        throw new Error("JSON grew while reading: " + path);
      }
      fragments.push(decoded.decode(bytes, { stream: true }));
    }
    fragments.push(decoded.decode());
    const after = await file.stat({ bigint: true });
    if (BigInt(read) !== before.size || before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new Error("JSON changed while reading: " + path);
    }
    return JSON.parse(fragments.join(""));
  } finally {
    await file.close();
  }
}

export async function publishJSON(path: string, value: unknown): Promise<void> {
  const temporary = join(dirname(path), "." + basename(path) + "." + randomUUID());
  const data = JSON.stringify(value, null, 2) + "\n";
  const fd = await open(temporary, "wx", 0o600);
  try {
    try {
      await fd.writeFile(data);
      await fd.sync();
    } finally {
      await fd.close();
    }
    await link(temporary, path);
  } finally {
    await unlink(temporary);
  }
}

function materialPath(value: unknown): string {
  if (typeof value !== "string" || !value.length || value.includes("\0") ||
      value.split(/[\\/]/).some(segment => segment === "" || segment === ".." || segment === ".")) {
    throw new Error("material file must be a relative path beneath its manifest");
  }
  return value;
}

interface SourceFile {
  name: string;
  path: string;
}

export function parseManifest(data: unknown): SourceFile[] {
  const manifest = shape(data, "source manifest");
  permitted(manifest, ["files"], "source manifest");
  if (!Array.isArray(manifest.files) || manifest.files.length === 0 || manifest.files.length > 64) {
    throw new Error("manifest needs one to 64 originals");
  }
  const rows = manifest.files.map(raw => {
    const row = shape(raw, "material");
    permitted(row, ["name", "file"], "material");
    return {
      name: token(row.name, "material name"),
      path: materialPath(row.file),
    };
  });
  if (new Set(rows.map(row => row.name)).size !== rows.length) {
    throw new Error("manifest repeats a material label");
  }
  return rows;
}

export async function readMaterials(path: string, width: unknown): Promise<InputFile[]> {
  const chunk = count(width, "read width", 1, 1024 * 1024);
  const items = parseManifest(await readJSON(path, 128 * 1024));
  const files: InputFile[] = [];
  let size = 0;
  for (const item of items) {
    const material = await readFileAtWidth(item.name, join(dirname(path), item.path), chunk);
    size += material.size;
    if (size > IMPORT_LIMIT) {
      throw new Error("originals exceed the maximum aggregate size");
    }
    files.push(material);
  }
  return files;
}
