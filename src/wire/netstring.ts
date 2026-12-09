import { createHash } from "node:crypto";
import { TextDecoder } from "node:util";

export const MAX_BODY = 16384;
const MAX_INPUT = 48 * 1024 * 1024;
const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function checksum(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}

export interface Span {
  from: number;
  to: number;
  sha256: string;
}

export type RecordEvent =
  | { kind: "value"; span: Span; json: unknown; payload: Buffer }
  | { kind: "invalid"; span: Span; code: string };

export class RecordReader {
  private from = 0;
  private offset = 0;
  private size = 0;
  private digits = 0;
  private leadingZero = false;
  private payload: Buffer | undefined;
  private written = 0;
  private ended = false;
  private abandon = false;
  private hash = createHash("sha256");
  private lengthByte = Buffer.alloc(1);

  constructor(private readonly onEvent: (value: RecordEvent) => void) {}

  private span(): Span {
    return { from: this.from, to: this.offset, sha256: this.hash.digest("hex") };
  }

  private reset(): void {
    this.from = this.offset;
    this.size = this.digits = this.written = 0;
    this.leadingZero = false;
    this.payload = undefined;
    this.hash = createHash("sha256");
  }

  private fault(code: string, abandon = false): void {
    this.onEvent({ kind: "invalid", span: this.span(), code });
    this.abandon = abandon;
    this.reset();
  }

  private prefix(byte: number): void {
    if (byte === 58 && this.digits && this.size > 0) {
      this.payload = Buffer.allocUnsafe(this.size);
      return;
    }
    if (byte < 48 || byte > 57 || this.leadingZero || ++this.digits > 5) {
      this.fault("length", true);
      return;
    }
    this.leadingZero = this.digits === 1 && byte === 48;
    this.size = this.size * 10 + byte - 48;
    if (this.size > MAX_BODY) {
      this.fault("length", true);
    }
  }

  private emit(byte: number): void {
    if (byte !== 44) {
      this.fault("separator", true);
      return;
    }
    let text: string;
    try {
      text = decode.decode(this.payload!);
    } catch {
      this.fault("utf8");
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      this.fault("json");
      return;
    }
    this.onEvent({ kind: "value", span: this.span(), json, payload: this.payload! });
    this.reset();
  }

  push(bytes: Buffer): void {
    if (this.ended) {
      throw new Error("record stream is already finished");
    }
    if (this.offset + bytes.length > MAX_INPUT) {
      throw new Error("input exceeds the configured byte limit");
    }
    for (let i = 0; i < bytes.length;) {
      if (this.abandon) {
        this.offset += bytes.length - i;
        break;
      }
      if (this.payload && this.written < this.size) {
        const amount = Math.min(this.size - this.written, bytes.length - i);
        const used = bytes.subarray(i, i + amount);
        used.copy(this.payload, this.written);
        this.hash.update(used);
        this.written += amount;
        this.offset += amount;
        i += amount;
        continue;
      }
      const byte = bytes[i++];
      this.offset++;
      this.lengthByte[0] = byte;
      this.hash.update(this.lengthByte);
      if (this.payload) {
        this.emit(byte);
      } else {
        this.prefix(byte);
      }
    }
  }

  finish(): void {
    if (this.ended) {
      return;
    }
    this.ended = true;
    if (this.from < this.offset && !this.abandon) {
      this.fault("truncated");
    }
  }
}

export function frame(value: unknown): Buffer {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new Error("record cannot be serialized");
  }
  const bytes = Buffer.from(serialized);
  if (!bytes.length || bytes.length > MAX_BODY) {
    throw new Error("invalid record size");
  }
  return Buffer.concat([Buffer.from(bytes.length + ":"), bytes, Buffer.from(",")]);
}
