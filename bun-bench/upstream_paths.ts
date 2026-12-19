// Actual upstream `gjc` (`Yeachan-Heo/gajae-code`) code paths extracted verbatim for fair comparison.
// File & line citations refer to Yeachan-Heo/gajae-code `dev` commit.

const NL = "\n";

// 1. packages/coding-agent/src/session/streaming-output.ts:280
function upstreamCountNewlines(text: string): number {
  let count = 0;
  let pos = text.indexOf(NL);
  while (pos !== -1) {
    count++;
    pos = text.indexOf(NL, pos + 1);
  }
  return count;
}

// 2. packages/coding-agent/src/session/session-manager.ts:6912
function upstreamSplitCountNewlines(text: string): number {
  return text.split("\n").length - 1;
}

// 3. packages/coding-agent/src/session/session-manager.ts:1326 / 15965
function upstreamSplitLines(text: string): string[] {
  return text.split("\n");
}

// 4. node_modules/@anthropic-ai/sdk/src/internal/decoders/line.ts:106
//    (and identical copy in node_modules/openai/src/internal/decoders/line.ts:106)
function upstreamFindDoubleNewlineIndex(buffer: Uint8Array, start: number): number {
  const newline = 0x0a; // \n
  const carriage = 0x0d; // \r
  for (let i = start; i < buffer.length - 1; i++) {
    if (buffer[i] === newline && buffer[i + 1] === newline) {
      return i + 2;
    }
    if (buffer[i] === carriage && buffer[i + 1] === carriage) {
      return i + 2;
    }
    if (
      buffer[i] === carriage &&
      buffer[i + 1] === newline &&
      i + 3 < buffer.length &&
      buffer[i + 2] === carriage &&
      buffer[i + 3] === newline
    ) {
      return i + 4;
    }
  }
  return -1;
}

function splitUpstreamSse(buf: Uint8Array): [number, number] {
  let i = 0;
  let n = 0;
  let acc = 0;
  while (i < buf.length) {
    const end = upstreamFindDoubleNewlineIndex(buf, i);
    if (end === -1) break;
    const relEnd = end - i;
    const bodyEnd = relEnd >= 4 && buf[end - 4] === 13 ? relEnd - 4 : relEnd - 2;
    acc = (acc + (bodyEnd ^ relEnd)) >>> 0;
    i = end;
    n++;
  }
  return [n, acc];
}

// 5. packages/coding-agent/src/session/streaming-output.ts:302
function upstreamFindUtf8BoundaryBackward(buf: Buffer, cut: number): number {
  let i = Math.min(buf.length, Math.max(0, cut));
  if (i >= buf.length) return buf.length;
  while (i > 0 && (buf[i]! & 0xc0) === 0x80) i--;
  return i;
}

function runUtf8(buf: Buffer): number {
  let sum = 0;
  for (let max = 1; max < buf.length; max += 7) {
    sum += upstreamFindUtf8BoundaryBackward(buf, max);
  }
  return sum;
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

// Exact same deterministic inputs as rust-bench and gjc-rattle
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
const textBuf = rawBuf.subarray(0, totalLen);
const textStr = textBuf.toString("utf8");
const mib = textBuf.length / (1 << 20);

const sseSample = Buffer.from(
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello world lorem ipsum"}}\n\n',
);
const sseCopies = Math.ceil((4 << 20) / sseSample.length);
const sseBuf = Buffer.allocUnsafe(sseCopies * sseSample.length);
for (let i = 0; i < sseCopies; i++) sseSample.copy(sseBuf, i * sseSample.length);
const sseMib = sseBuf.length / (1 << 20);

const utf8Sample = Buffer.from("가나다abc라마바xyz", "utf8");
const utf8Copies = Math.ceil((4 << 20) / utf8Sample.length);
const utf8Buf = Buffer.allocUnsafe(utf8Copies * utf8Sample.length);
for (let i = 0; i < utf8Copies; i++) utf8Sample.copy(utf8Buf, i * utf8Sample.length);
const utf8Mib = utf8Buf.length / (1 << 20);

const needleStr = "zzzz-not-present-needle";

const [tCntIdx, cCntIdx] = timeBest(3, () => upstreamCountNewlines(textStr));
const [tCntSplit, cCntSplit] = timeBest(1, () => upstreamSplitCountNewlines(textStr));
const [tSplit, cSplit] = timeBest(1, () => upstreamSplitLines(textStr).length);
const [tFindStr, cFindStr] = timeBest(5, () => textStr.indexOf(needleStr));
const [tSse, cSse] = timeBest(5, () => splitUpstreamSse(sseBuf));
const [tUtf8, cUtf8] = timeBest(5, () => runUtf8(utf8Buf));

console.log(`text_bytes=${textBuf.length} sse_bytes=${sseBuf.length} utf8_bytes=${utf8Buf.length}`);
console.log(
  `checksums: count_idx=${cCntIdx} count_split=${cCntSplit} split_parts=${cSplit} find=${cFindStr} sse=(${cSse[0]}, ${cSse[1]}) utf8_sum=${cUtf8}`,
);
console.log("upstream_path                              MiB/s     best_ms");
console.log(`${"streaming-output.ts countNewlines (str)".padEnd(40)}${(mib / tCntIdx).toFixed(1).padStart(8)}${(tCntIdx * 1000).toFixed(3).padStart(12)}`);
console.log(`${"session-manager.ts split('\\n').length-1".padEnd(40)}${(mib / tCntSplit).toFixed(1).padStart(8)}${(tCntSplit * 1000).toFixed(3).padStart(12)}`);
console.log(`${"session-manager.ts split('\\n') (lines)".padEnd(40)}${(mib / tSplit).toFixed(1).padStart(8)}${(tSplit * 1000).toFixed(3).padStart(12)}`);
console.log(`${"string.indexOf(needle) (JS str)".padEnd(40)}${(mib / tFindStr).toFixed(1).padStart(8)}${(tFindStr * 1000).toFixed(3).padStart(12)}`);
console.log(`${"anthropic/openai findDoubleNewlineIndex".padEnd(40)}${(sseMib / tSse).toFixed(1).padStart(8)}${(tSse * 1000).toFixed(3).padStart(12)}`);
console.log(`${"streaming-output.ts findUtf8Backward".padEnd(40)}${(utf8Mib / tUtf8).toFixed(1).padStart(8)}${(tUtf8 * 1000).toFixed(3).padStart(12)}`);
