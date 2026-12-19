// Controlled `find` ablation for Bun (Buffer.indexOf) on identical corpora.
import { readFileSync } from "node:fs";

function makeSynth(): Buffer {
  const rawBuf = Buffer.allocUnsafe((64 << 20) + 128);
  let totalLen = 0;
  let x = 0x2545f4914f6cdd1dn;
  const mask64 = 0xffffffffffffffffn;
  while (totalLen < 64 << 20) {
    x ^= (x << 13n) & mask64;
    x ^= x >> 7n;
    x ^= (x << 17n) & mask64;
    const len = 10 + Number(x % 90n);
    const ch = 97 + Number(x % 26n);
    rawBuf.fill(ch, totalLen, totalLen + len);
    rawBuf[totalLen + len] = 10;
    totalLen += len + 1;
  }
  return rawBuf.subarray(0, totalLen);
}

function makeSse(): Buffer {
  const sample = Buffer.from(
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello world lorem ipsum"}}\n\n',
  );
  const copies = Math.ceil((64 << 20) / sample.length);
  const out = Buffer.allocUnsafe(copies * sample.length);
  for (let i = 0; i < copies; i++) {
    sample.copy(out, i * sample.length);
  }
  return out;
}

function timeBest<T>(reps: number, fn: () => T): [number, T] {
  let best = Number.POSITIVE_INFINITY;
  let last!: T;
  for (let r = 0; r < 5; r++) {
    const t0 = Bun.nanoseconds();
    for (let k = 0; k < reps; k++) {
      last = fn();
    }
    const dt = (Bun.nanoseconds() - t0) / 1e9 / reps;
    if (dt < best) best = dt;
  }
  return [best, last];
}

function benchCorpus(label: string, data: Buffer, needles: Array<[string, Buffer]>) {
  const mib = data.length / (1 << 20);
  console.log(`\n=== Corpus: ${label} (${data.length} bytes) ===`);
  for (const [name, needle] of needles) {
    const [dt, pos] = timeBest(5, () => data.indexOf(needle));
    console.log(
      `${name.padEnd(32)} ${(mib / dt).toFixed(1).padStart(10)} MiB/s  pos=${pos === -1 ? "None" : pos}`,
    );
  }
}

const needles: Array<[string, Buffer]> = [
  ["zzzz-not-present-needle", Buffer.from("zzzz-not-present-needle")],
  ["aaaa-not-present-aaaa", Buffer.from("aaaa-not-present-aaaa")],
  ["async fn execute_tool_call_never", Buffer.from("async fn execute_tool_call_never")],
  ['"type":"content_block_stop"', Buffer.from('"type":"content_block_stop"')],
  ["fn gjc_hot_utf8_floor", Buffer.from("fn gjc_hot_utf8_floor")],
];

benchCorpus("A_synth_gjc_hot", makeSynth(), needles);
if (process.argv[2]) {
  benchCorpus("B_real_rust_src", Buffer.from(readFileSync(process.argv[2])), needles);
}
benchCorpus("C_sse_jsonl", makeSse(), needles);

const tiny = Buffer.from(
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello world lorem ipsum"}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"abc"}}\n\n',
);
const tinyNeedle = Buffer.from('"type":"content_block_stop"');
const [tTiny] = timeBest(100_000, () => tiny.indexOf(tinyNeedle));
console.log(`\n=== Tiny 251-byte haystack ===\nbun Buffer.indexOf: ${(tTiny * 1e9).toFixed(1)} ns/op`);
