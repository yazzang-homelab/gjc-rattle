# `gjc` Upstream vs `gjc-rust` vs `gjc-rattle` — Detailed Benchmark & Counter-Experiments

## 1. Environment & Bootstrap

- **Host CPU / RAM**: Intel Core i7-1255U (12 threads, AVX2), 22 GiB RAM (+ 11 GiB swap), Linux x86-64
- **Pinning**: `taskset -c 0` (P-core 0) on an idle host, 3 runs each, reporting median
- **Rattle Compiler Bootstrap**: Built from source (`yazzang-homelab/rattle`, `./bootstrap.sh`)
  - Duration: **10h 29m 14s** (Stages 0–5)
  - Stage 4 == Stage 5 byte-identical SHA-256: `f33002fbf311d44a0c1d4df229dbcbed5bdb06e401a992fb12f615fdc35747e0`
- **Rust Baseline**: `rustc 1.100.1`, `RUSTFLAGS="-C target-cpu=x86-64-v3"`, `memchr 2.8.4`
- **Bun Baseline**: `bun 1.4.0`

---

## 2. Counter-Experiment 1: Full Functional Correctness Proofs in AnTT (v2)

In v1, `ensures` clauses only verified output **bounds** (67 lines of invariants, 0 manual lemmas). v2 upgrades all 8 `#[total]` functions with formal specifications (`specs/Lib.antt`, 83 lines), loop invariants (`proofs/Invariants.antt`, 140 lines), and AnTT proofs (`proofs/Lib.antt`, 1,032 lines — **1,255 lines total**).

| Function | Contract (`ensures`) | Strength |
|---|---|---|
| `slices_eq` | `result ≡ true ↔ a.now ≡ b.now` | Full functional equivalence |
| `count_newlines` | `result ≡ specs.count_nl buf.now` | Full functional equivalence |
| `newline_offsets` | `result ≡ specs.nl_offsets buf.now 0` | Full functional equivalence |
| `newline_offsets_chunked` | `(result.0 ≤ length out.old) × (result.1 ≤ length buf.now) × (take result.0 out.new ≡ specs.nl_offsets (take (result.1 - s) (drop s buf.now)) s)` | Full functional equivalence |
| `find` | `hit`: `IsMatchAt hay needle p`; `first`: `∀ j < p, ¬ IsMatchAt ... j`; `miss`: `∀ j, ¬ IsMatchAt ... j` | Full soundness + minimality + completeness |
| `utf8_floor_bytes` | `bounds` + `lead`: non-continuation byte + `maximal`: `∀ k ∈ (result, max], IsCont buf[k]` | Full soundness + maximality |
| `utf8_floor` | Same as `utf8_floor_bytes` via `s.as_bytes()` | Full soundness + maximality |
| `sse_event_end` | `(b e : ℕ) → result ≡ Some (b, e) → specs.IsSseAt buf.now b e` | **Delimiter soundness only** (completeness & earliest-match verified by 20,000-round differential fuzzing) |

### 2.1 v2 Isolated Kernel Throughput (P-core 0, 3-run median)

Checksums identical across all runtimes:
`text_bytes=67108881`, `sse_bytes=4194372`, `utf8_bytes=4194312`,
`count=1209609`, `offsets=(1209609, 67108880)`, `find=None`, `sse=(30394, 60788)`, `utf8_sum=1256589960343`.

| Kernel | Bun 1.4.0 TS loop | Rust `memchr` | Rattle (`-O3 unproved`) | Rattle (`-O3 proved v2`) | Proved / Bun *(kernel)* | Proved / Rust *(kernel)* |
|---|---:|---:|---:|---:|---:|---:|
| `count_newlines` | 1,041.2 MiB/s (`61.47 ms`) | 14,245.5 MiB/s (`4.49 ms`) | 14,454.2 MiB/s (`4.43 ms`) | **14,532.9 MiB/s** (`4.40 ms`) | 14.0× | **1.02×** |
| `newline_offsets` | 838.5 MiB/s (`76.33 ms`) | 2,111.3 MiB/s (`30.31 ms`) | 2,730.7 MiB/s (`23.44 ms`) | **2,829.1 MiB/s** (`22.62 ms`) | 3.37× | **1.34×** |
| `find(miss)` *(synth)* | 8,951.6 MiB/s (`7.15 ms`) | 4,472.5 MiB/s (`14.31 ms`) | 10,179.7 MiB/s (`6.29 ms`) | **10,281.7 MiB/s** (`6.23 ms`) | 1.15× | 2.30×* |
| `sse_event_end` | 542.8 MiB/s (`7.37 ms`) | 3,610.1 MiB/s (`1.11 ms`) | 3,980.0 MiB/s (`1.01 ms`) | **3,851.4 MiB/s** (`1.04 ms`) | 7.09× | **1.07×** |
| `utf8_floor(ops)` | 2,011.9 MiB/s (`1.99 ms`) | 4,100.2 MiB/s (`0.98 ms`) | 1,576.8 MiB/s (`2.54 ms`) | **4,088.0 MiB/s** (`0.98 ms`) | 2.03× | **1.00×** |

*\*Synthetic uniform `[a-z]` + `"zzzz-not-present-needle"` artifact — see Section 3.*

### 2.2 `utf8_floor_bytes` Expression Choice & Codegen Regression Finding

Changing `buf[i].cast_signed() < -64` to `buf[i] >> 6 == 0b10` matched `specs.is_cont b = eqb (b / 64) 2` directly without an integer bridge, **but regressed proved `utf8_floor(ops)` by 38%**:

| Implementation | `-O3 unproved` | `-O3 proved verdict` |
|---|---:|---:|
| `buf[i] >> 6 == 0b10` | 1,670.7 MiB/s (`2.39 ms`) | 2,530.2 MiB/s (`1.58 ms`) |
| `buf[i].cast_signed() < -64` + `integers` bridge | 1,576.8 MiB/s (`2.54 ms`) | **4,088.0 MiB/s** (`0.98 ms`) |

Both proved variants verified the exact same `bounds`, `lead`, and `maximal` contracts. Proving bounds checks unreachable accelerated `utf8_floor` by **2.59×** over `--unproved` (`1,576.8 → 4,088.0 MiB/s`).

### 2.3 Build Times & Binary Sizes

| Metric | Rust (`--release`) | Rattle (`dev`, unproved) | Rattle (`-O3`, unproved) | Rattle (`-O3`, proved v2) |
|---|---:|---:|---:|---:|
| Clean / Cold stdlib proof | 1.88 s | 4.26 s | 2.52 s (after stdlib) | 450.96 s (incl. stdlib proofs) |
| Incremental trial (`gjc_hot.dev`) | 0.97 s | **0.28–0.31 s** | — | — |
| Full v2 verdict build (`3 targets`) | — | — | — | 33.02 s (full) / 24.53 s (`utf8_floor` edit) |
| Binary size | 498 KB | 208 KB | 195 KB | **179 KB** |

Differential & unit testing: `./bazel-bin/bench/gjc_hot_bench --test` passes `ALL TESTS PASSED (20,000 differential rounds + unit tests)`.

---

## 3. Counter-Experiment 2: `find(miss)` Ablation vs `memchr`

To test whether `rust-bench` rebuilt `memmem::Finder` inside the timing loop, we ran a controlled ablation across:
- **Corpus A**: synthetic uniform `[a-z]` + `\n` (`64 MiB`)
- **Corpus B**: real Rust source concatenated from 821 `.rs` files in `gajae-rust/gjcn/crates/` (`64 MiB`)
- **Corpus C**: adversarial SSE JSONL (`64 MiB`)
- **Tiny haystack**: `251 bytes` (to isolate `Finder::new` construction overhead)

### 3.1 Full 3-Corpus × 5-Needle Matrix (P-core 0, MiB/s)

| Corpus | Needle | Match | Rust one-shot | Rust `Finder::new` | `Finder` / one-shot | `gjc-rattle` | Bun `Buffer.indexOf` |
|---|---|---|---:|---:|---:|---:|---:|
| **A (synth)** | `zzzz-not-present-needle` | `None` | 4,411.7 | 4,420.2 | 1.00× | **9,159.1** | 8,800.3 |
| **A (synth)** | `aaaa-not-present-aaaa` | `None` | 8,941.3 | **9,034.7** | 1.01× | 3,418.9 | 9,009.7 |
| **A (synth)** | `async fn execute_tool_call_never` | `None` | 8,661.1 | 8,830.4 | 1.02× | **9,095.3** | 8,452.2 |
| **A (synth)** | `"type":"content_block_stop"` | `None` | 9,232.4 | 9,295.3 | 1.01× | **9,741.6** | 9,088.0 |
| **A (synth)** | `fn gjc_hot_utf8_floor` | `None` | **9,300.1** | 9,295.2 | 1.00× | 9,267.6 | 9,145.4 |
| **B (real `.rs`)** | `zzzz-not-present-needle` | `None` | 9,516.6 | 9,102.5 | 0.96× | **9,939.4** | 2,391.7 |
| **B (real `.rs`)** | `aaaa-not-present-aaaa` | `None` | 8,604.5 | **9,294.7** | 1.08× | 7,922.4 | 2,263.3 |
| **B (real `.rs`)** | `async fn execute_tool_call_never` | `None` | **9,279.5** | 9,177.9 | 0.99× | 7,925.2 | 2,403.9 |
| **B (real `.rs`)** | `"type":"content_block_stop"` | `Some(376264)` | 2,212,787.1 | 2,218,447.8 | 1.00× | 2,117,858.8 | **2,488,277.9** |
| **B (real `.rs`)** | `fn gjc_hot_utf8_floor` | `Some(11587227)` | **65,104.1** | 61,793.6 | 0.95× | 61,437.5 | 13,843.6 |
| **C (SSE JSONL)** | `zzzz-not-present-needle` | `None` | 9,497.6 | 9,574.9 | 1.01× | **10,036.4** | 7,810.0 |
| **C (SSE JSONL)** | `aaaa-not-present-aaaa` | `None` | 9,507.9 | 9,442.9 | 0.99× | **9,996.3** | 9,614.8 |
| **C (SSE JSONL)** | `async fn execute_tool_call_never` | `None` | 9,382.6 | 9,348.0 | 1.00× | 10,000.8 | **10,747.0** |
| **C (SSE JSONL)** | `"type":"content_block_stop"` | `None` | 8,301.6 | 7,724.2 | 0.93× | 4,160.9 | **10,118.5** |
| **C (SSE JSONL)** | `fn gjc_hot_utf8_floor` | `None` | 9,415.4 | 9,301.6 | 0.99× | **9,939.0** | 9,850.1 |

### 3.2 Tiny Haystack (251 bytes)

| Runtime | Latency | Relative to `Finder::new` |
|---|---:|---:|
| Rust `memmem::Finder::new` (reused) | **27.6 ns/op** | 1.00× |
| `gjc-rattle` | 57.9 ns/op | 2.10× slower |
| Rust `memmem::find` (one-shot) | 112.2 ns/op | **4.06× slower** |
| Bun `Buffer.indexOf` | 130.3 ns/op | 4.72× slower |

**Takeaway**: On 64 MiB, `Finder::new` setup cost was irrelevant (`0.93×–1.08×`). The earlier 2.25× claim was a **corpus/needle artifact** where synthetic uniform `[a-z]` + `"zzzz-not-present-needle"` ran at `4.42 GiB/s` in `memchr`. Meanwhile, `gjc-rattle`'s fixed first+last byte prefilter loses badly when both endpoints are common (e.g., `3.42 vs 9.03 GiB/s` on `aaaa`, `4.16 vs 7.72 GiB/s` on `"type":"content_block_stop"`), because `memchr` uses adaptive rare-byte selection / Two-Way fallback.

---

## 4. Counter-Experiment 3: Verbatim `gjc` Upstream Code Paths & Bottleneck Share

### 4.1 Verbatim Upstream Functions (`bun-bench/upstream_paths.ts`)

Extracted directly from `Yeachan-Heo/gajae-code` (verified checksums: `count_idx=1209609`, `count_split=1209609`, `split_parts=1209610`, `find=-1`, `sse=(30394, 60788)`, `utf8_sum=1256589960343`):

| Upstream Function & Source | Range (MiB/s) | Median (MiB/s) | Median (ms) |
|---|---:|---:|---:|
| `streaming-output.ts:280` `countNewlines` (JS `string`) | 1,170.8–1,183.4 | 1,180.5 | 54.2 ms |
| `session-manager.ts:6912` `split('\n').length - 1` | 784.4–811.2 | 787.9 | 81.2 ms |
| `session-manager.ts:1326` `split('\n')` (allocating array) | 641.6–650.3 | 647.5 | 98.8 ms |
| JS `string.indexOf(needle)` | 1,061.3–1,062.3 | 1,061.8 | 60.3 ms |
| `@anthropic-ai/sdk` & `openai` `src/internal/decoders/line.ts:106` `findDoubleNewlineIndex` | 713.0–764.6 | 727.4 | 5.5 ms |
| `streaming-output.ts:302` `findUtf8Backward` | 2,130.6–2,143.1 | 2,136.3 | 1.87 ms |

### 4.2 Real `.cpuprofile` & Headless Bottleneck Share (Amdahl's Law)

From `gajae-rust/appclone/bench/MEASUREMENT.md` and captured `.cpuprofile` traces:

- **Headless S1–S4**: **88%** of wall time is startup (`3.7–4.3 s` before first request); tool roundtrip is `23–108 ms`. `MEASUREMENT.md` §5 explicitly concluded byte-scanning is **not** the bottleneck.
- **`dev-stream-6000x1ms-mixed.cpuprofile`**: `managedChargeStringBytes` **44.9%**, `structuredClone` 5.5%, `stripTerminalEraseControls` 2.3%, markdown regex 1.4%, `split` **`0.8%`**.
- **`dev-stream-6000x1ms-korean.cpuprofile`**: `managedChargeStringBytes` **45.5%**, `structuredClone` 7.2%, `split` **`0.5%`**.
- **`dev-stream-4500x10ms-single-paragraph.cpuprofile`**: markdown regex **37.5%**, `managedChargeStringBytes` 7.5%, `realpathSync` 3.6%, `structuredClone` 3.3%.
- **`dev-resume-6006-entries.cpuprofile`**: `entries` 10.3%, `cloneJsonSemantic` 2.6%, `supportsLanguage` 2.2%, `JSON.parse` 2.0%, `structuredClone` 1.8%.
- **`dev-subagents-4.top.txt`**: `model-equivalence.ts` regex/normalization dominates (`getQualifiedNamespaceSuffixes` 6.9%, `structuredClone` 5.9%).

---

## 5. Honest Conclusions

1. **What held up**: Rattle can compile pure-compute AVX2 kernels with **full functional correctness proofs** (7/8 complete, 1/8 soundness) in AnTT, producing compact `179 KB` static binaries (`2.78×` smaller than Rust `498 KB`) that match or beat Rust/`memchr` on `count_newlines` (`1.02×`), `newline_offsets` (`1.34×`), `sse_event_end` (`1.07×`), and `utf8_floor` (`1.00×`) — and proofs accelerate tight scalar loops (`2.59×` on `utf8_floor`).
2. **What was overstated / wrong in v1**:
   - Calling v1 "formally verified" overstated bounds-only proofs (fixed in v2, except `sse_event_end` completeness).
   - Highlighting "`find(miss)` 2.25× faster than `memchr`" overstated a synthetic `[a-z]` + `zzzz` artifact; on real inputs `memchr::Finder` matches or beats Rattle's naive first+last prefilter.
   - Calling kernel ratios "13× faster than upstream `gjc`" ignored Amdahl's Law: byte-scanning is `<1%` of `gjc`'s real CPU profiles.
3. **Practical path forward**: Don't rewrite `gjc` in Rattle or expect byte-scanning FFI to transform `gjc` latency. Target Rattle where memory safety, termination, and full functional equivalence over pure-compute parsers/codecs/state machines genuinely matter (and upgrade `find` to rare-byte selection + prove `sse_event_end` completeness).
