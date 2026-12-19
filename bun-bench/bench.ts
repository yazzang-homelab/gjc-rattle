// TypeScript / Bun baseline implementing the same 5 hot-path workloads as gjc-hot / gjc-rattle.

function countNewlines(buf: Buffer): number {
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = buf.indexOf(10, pos);
    if (idx === -1) break;
    count++;
    pos = idx + 1;
  }
  return count;
}

function newlineOffsets(buf: Buffer): number[] {
  const out: number[] = [];
  let pos = 0;
  while (true) {
    const idx = buf.indexOf(10, pos);
    if (idx === -1) break;
    out.push(idx);
    pos = idx + 1;
  }
  return out;
}

function findBytes(hay: Buffer, needle: Buffer): number {
  return hay.indexOf(needle);
}

function sseEventEnd(buf: Buffer, start: number): [number, number] | null {
  const len = buf.length;
  let i = start;
  while (i < len) {
    const nl = buf.indexOf(10, i);
    const crOff = nl === -1 ? buf.indexOf(13, i) : buf.subarray(i, nl).indexOf(13);
    const next = crOff !== -1 ? (nl === -1 ? crOff : i + crOff) : nl;
    if (next === -1) return null;

    const lineEnd = next - start;
    let j = next;
    if (buf[j] === 13) {
      j++;
      if (j >= len) return null;
      if (buf[j] === 10) j++;
    } else {
      j++;
    }
    if (j >= len) return null;
    if (buf[j] === 10) {
      return [lineEnd, j + 1 - start];
    }
    if (buf[j] === 13) {
      if (j + 1 >= len) return null;
      const end = buf[j + 1] === 10 ? j + 2 : j + 1;
      return [lineEnd, end - start];
    }
    i = j;
  }
  return null;
}

function splitSse(buf: Buffer): [number, number] {
  let i = 0;
  let n = 0;
  let acc = 0;
  while (true) {
    const res = sseEventEnd(buf, i);
    if (res === null) break;
    acc = (acc + (res[0] ^ res[1])) >>> 0;
    i += res[1];
    n++;
  }
  return [n, acc];
}

function utf8Floor(buf: Buffer, max: number): number {
  const len = buf.length;
  if (max >= len) return len;
  let i = max;
  while (i > 0 && (buf[i]! & 0xc0) === 0x80) {
    i--;
  }
  return i;
}

function runUtf8(buf: Buffer): number {
  let sum = 0;
  const len = buf.length;
  for (let max = 1; max < len; max += 7) {
    sum += utf8Floor(buf, max);
  }
  return sum;
}

function time<T>(reps: number, fn: () => T): [number, T] {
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

// Generate exact 64 MiB xorshift 0x2545F4914F6CDD1D buffer matching Rust & Rattle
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
const text = rawBuf.subarray(0, totalLen);
const mib = text.length / (1 << 20);

const sseSample = Buffer.from(
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello world lorem ipsum"}}\n\n',
);
const sseChunks: Buffer[] = [];
let sseLen = 0;
while (sseLen < 4 << 20) {
  sseChunks.push(sseSample);
  sseLen += sseSample.length;
}
const sse = Buffer.concat(sseChunks);
const sseMib = sse.length / (1 << 20);

const needle = Buffer.from("zzzz-not-present-needle");

const utf8Sample = Buffer.from("가나다abc라마바xyz", "utf8");
const utf8Chunks: Buffer[] = [];
let utf8Len = 0;
while (utf8Len < 4 << 20) {
  utf8Chunks.push(utf8Sample);
  utf8Len += utf8Sample.length;
}
const utf8Buf = Buffer.concat(utf8Chunks);
const utf8Mib = utf8Buf.length / (1 << 20);

const [tCnt, cCnt] = time(3, () => countNewlines(text));
const [tOff, cOff] = time(1, () => {
  const v = newlineOffsets(text);
  return [v.length, v.length > 0 ? v[v.length - 1]! : 0] as const;
});
const [tFind, cFind] = time(3, () => findBytes(text, needle));
const [tSse, cSse] = time(5, () => splitSse(sse));
const [tUtf8, cUtf8] = time(5, () => runUtf8(utf8Buf));

console.log(`text_bytes=${text.length} sse_bytes=${sse.length} utf8_bytes=${utf8Buf.length}`);
console.log(
  `checksums: count=${cCnt} offsets=(${cOff[0]}, ${cOff[1]}) find=${cFind === -1 ? "None" : cFind} sse=(${cSse[0]}, ${cSse[1]}) utf8_sum=${cUtf8}`,
);
console.log("function            Bun-TS MiB/s   best_ms");
console.log(`${"count_newlines".padEnd(18)}${(mib / tCnt).toFixed(1).padStart(12)}${(tCnt * 1000).toFixed(3).padStart(10)}`);
console.log(`${"newline_offsets".padEnd(18)}${(mib / tOff).toFixed(1).padStart(12)}${(tOff * 1000).toFixed(3).padStart(10)}`);
console.log(`${"find(miss)".padEnd(18)}${(mib / tFind).toFixed(1).padStart(12)}${(tFind * 1000).toFixed(3).padStart(10)}`);
console.log(`${"sse_event_end".padEnd(18)}${(sseMib / tSse).toFixed(1).padStart(12)}${(tSse * 1000).toFixed(3).padStart(10)}`);
console.log(`${"utf8_floor(ops)".padEnd(18)}${(utf8Mib / tUtf8).toFixed(1).padStart(12)}${(tUtf8 * 1000).toFixed(3).padStart(10)}`);
