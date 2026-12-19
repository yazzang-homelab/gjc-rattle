# gjc-rattle

Formally verified AVX2 SIMD hot paths for [gajae-code (`gjc`)](https://github.com/Yeachan-Heo/gajae-code) written in [Rattle](https://github.com/yazzang-homelab/rattle), with controlled benchmarks and **honest counter-experiments** against **`gjc` upstream (TypeScript / Bun)** and **`gjc-rust` (`gjcn` / `memchr`)**.

> **Scope & reality check**: `gjc` / `gjc-rust` (~275k LOC) is a full coding agent with `tokio`, `reqwest`, `rustls`, `brush` shell, and TUI. `gjc-rattle` only ports the pure-compute byte-scanning crate (`gjc-hot`: 8 `#[total]` functions). **In real `gjc` workloads, byte-scanning is `<1%` of CPU profiles and 88% of headless wall time is startup** — kernel speedups (`1.1×–14×`) are micro-benchmark results, **not** end-to-end `gjc` speedups. See [Section 4](#4-counter-experiment-3-actual-gjc-upstream-code-paths--bottleneck-share).

---

## 1. 3-Way Comparison & Kernel Micro-Benchmark

### 1.1 Architecture & Capabilities

| Dimension | `gjc` Upstream (`gajae-code`) | `gjc-rust` (`gjcn`) | `gjc-rattle` (this repo) |
|---|---|---|---|
| **Language / Runtime** | TypeScript + Bun 1.x | Rust (edition 2024, `x86-64-v3`) | Rattle (`#[targets("x86_64-linux")]`, AVX2 `u8x32`) + AnTT |
| **Scope** | Full coding agent (CLI, TUI, SDK, providers, tools) | Full Rust reimplementation (~275k LOC, 20 crates) | Pure-compute hot-path kernels (`gjc-hot`, 8 `#[total]` functions) |
| **Hot-path Binary Size** | Requires Bun runtime | `498 KB` (`rust-bench` release) | **`179 KB`** (`-O3` proved verdict) / `195 KB` (`-O3` unproved) |
| **Formal Guarantees** | GC + JS runtime checks | Borrow checker (`unsafe` in `memchr` / optional Zig FFI) | **AnTT machine-checked proofs**: memory-safe, panic-free, `#[total]` termination, **full functional correctness on 7/8 functions** + delimiter soundness on `sse_event_end` |
| **Build / Toolchain** | `bun` | `cargo` (1.88 s clean, 0.97 s inc) | `bazel` + bootstrapped `rattle` (0.31 s trial, 24.5 s full v2 verdict) |

### 1.2 Isolated Kernel Benchmark (Intel i7-1255U, P-core 0 `taskset -c 0`, 3-run median)

> **Warning**: These numbers measure **isolated 4–64 MiB byte-scanning kernels only**, not full `gjc` latency. And the `find(miss)` 2.30× gap over Rust below is a **corpus/needle artifact** — see [Section 3](#3-counter-experiment-2-findmiss-ablation-vs-memchr) for the real picture.

All runtimes processed identical deterministic inputs (`64 MiB` xorshift text, `4 MiB` SSE stream, `4 MiB` UTF-8 text) with **100% identical checksums**:
`count=1209609`, `offsets=(1209609, 67108880)`, `find=None`, `sse=(30394, 60788)`, `utf8_sum=1256589960343`.

| Kernel | Bun 1.4.0 TS bench loop | Rust `memchr` (`x86-64-v3`) | `gjc-rattle` (`-O3 unproved`) | `gjc-rattle` (`-O3 proved verdict`) | Proved / Bun *(kernel)* | Proved / Rust *(kernel)* |
|---|---:|---:|---:|---:|---:|---:|
| `count_newlines` | 1,041.2 MiB/s (`61.47 ms`) | 14,245.5 MiB/s (`4.49 ms`) | 14,454.2 MiB/s (`4.43 ms`) | **14,532.9 MiB/s** (`4.40 ms`) | 14.0× | **1.02×** |
| `newline_offsets` | 838.5 MiB/s (`76.33 ms`) | 2,111.3 MiB/s (`30.31 ms`) | 2,730.7 MiB/s (`23.44 ms`) | **2,829.1 MiB/s** (`22.62 ms`) | 3.37× | **1.34×** |
| `find(miss)` *(synth)* | 8,951.6 MiB/s (`7.15 ms`) | 4,472.5 MiB/s (`14.31 ms`) | 10,179.7 MiB/s (`6.29 ms`) | **10,281.7 MiB/s** (`6.23 ms`) | 1.15× | 2.30×* |
| `sse_event_end` | 542.8 MiB/s (`7.37 ms`) | 3,610.1 MiB/s (`1.11 ms`) | 3,980.0 MiB/s (`1.01 ms`) | **3,851.4 MiB/s** (`1.04 ms`) | 7.09× | **1.07×** |
| `utf8_floor(ops)` | 2,011.9 MiB/s (`1.99 ms`) | 4,100.2 MiB/s (`0.98 ms`) | 1,576.8 MiB/s (`2.54 ms`) | **4,088.0 MiB/s** (`0.98 ms`) | 2.03× | **1.00×** |

*\*On real Rust source and SSE JSONL, `memchr::Finder` matches or beats `gjc-rattle` (see Section 3).*

---

## 2. Counter-Experiment 1: Upgrading Bounds-Only Proofs to Full Functional Correctness

An earlier version (v1) of `gjc-rattle` only proved **output bounds** (`<= len`, `b < e <= len`, etc.) in 67 lines of invariants while relying on fuzzing for functional correctness. That critique was **completely valid**.

In v2, all 8 `#[total]` functions in `src/lib.rt` were upgraded with mathematical specifications (`specs/Lib.antt`, 83 lines), loop invariants (`proofs/Invariants.antt`, 140 lines), and full AnTT proofs (`proofs/Lib.antt`, 1,032 lines — **1,255 lines total**, verdict build **24.5 s**):

| Function | Verified Functional Contract (`ensures`) | Coverage |
|---|---|---|
| `slices_eq` | `result ≡ true ↔ a.now ≡ b.now` | Full equivalence |
| `count_newlines` | `result ≡ specs.count_nl buf.now` | Full equivalence |
| `newline_offsets` | `result ≡ specs.nl_offsets buf.now 0` | Full equivalence |
| `newline_offsets_chunked` | Bounds + `take result.0 out.new ≡ specs.nl_offsets (slice) start'` | Full equivalence |
| `find` | `hit`: `IsMatchAt p`; `first`: no match `< p`; `miss`: no match anywhere | Full soundness + minimality + completeness |
| `utf8_floor_bytes` | `bounds` + `lead`: non-continuation + `maximal`: all `(result, max]` are continuation | Full soundness + maximality |
| `utf8_floor` | Same as `utf8_floor_bytes` on `s.as_bytes()` | Full soundness + maximality |
| `sse_event_end` | `(b e : ℕ) → result ≡ Some (b, e) → specs.IsSseAt buf.now b e` | **Soundness only** (completeness & earliest-match checked by 20,000-round differential fuzzing) |

**Bonus codegen finding**: Expressing the continuation check as `buf[i] >> 6 == 0b10` matched `is_cont` directly, **but regressed proved `utf8_floor` by 38%** (`4,088.0 → 2,530.2 MiB/s`). Restoring `buf[i].cast_signed() < -64` with a small `integers` bridge proof recovered full **`4,088.0 MiB/s`** (**2.59× faster** than `--unproved`'s `1,576.8 MiB/s`).

---

## 3. Counter-Experiment 2: `find(miss)` Ablation vs `memchr`

**Critique**: *"Beating `memchr` by 2.25× on `find(miss)` is suspicious — did Rust rebuild `memmem::Finder` inside the loop?"*

**Result (P-core 0, 64 MiB corpora, MiB/s)**:
- **`Finder::new` was NOT the cause on 64 MiB**: one-shot `memchr::memmem::find` vs reused `memmem::Finder::new` differed by only **`0.93×–1.08×`** across all 15 tests.
- On a **tiny 251-byte haystack**, `Finder::new` **does** matter hugely: **`27.6 ns/op` vs `112.2 ns/op` (4.06× faster)** (Rattle `57.9 ns/op`, Bun `130.3 ns/op`).
- The 2.25×–2.30× gap came from **synthetic uniform `[a-z]` + `"zzzz-not-present-needle"`** triggering a slower `4.42 GiB/s` path in `memchr`. On real Rust source (**Corpus B**) and adversarial SSE JSONL (**Corpus C**), **`memchr::Finder` matches or beats `gjc-rattle`**, and `gjc-rattle`'s naive first+last prefilter suffers slowdowns when both endpoints occur frequently (`aaaa` on `[a-z]`, `"type":"content_block_stop"` on SSE JSONL):

| Corpus / Needle (64 MiB) | Result | Rust `memmem::find` | Rust `Finder::new` | `gjc-rattle` | Bun `Buffer.indexOf` |
|---|---|---:|---:|---:|---:|
| **A (synth `[a-z]`)** `zzzz-not-present-needle` | `None` | 4,411.7 | 4,420.2 | **9,159.1** | 8,800.3 |
| **A (synth `[a-z]`)** `aaaa-not-present-aaaa` | `None` | 8,941.3 | **9,034.7** | 3,418.9 | 9,009.7 |
| **B (real `gjcn` `.rs`)** `zzzz-not-present-needle` | `None` | 9,516.6 | 9,102.5 | **9,939.4** | 2,391.7 |
| **B (real `gjcn` `.rs`)** `aaaa-not-present-aaaa` | `None` | 8,604.5 | **9,294.7** | 7,922.4 | 2,263.3 |
| **B (real `gjcn` `.rs`)** `async fn execute_tool_call_never` | `None` | **9,279.5** | 9,177.9 | 7,925.2 | 2,403.9 |
| **C (SSE JSONL)** `"type":"content_block_stop"` | `None` | 8,301.6 | 7,724.2 | 4,160.9 | **10,118.5** |
| **C (SSE JSONL)** `fn gjc_hot_utf8_floor` | `None` | 9,415.4 | 9,301.6 | **9,939.0** | 9,850.1 |

Full 3×5 matrix (including hit cases) is in [BENCHMARK.md](BENCHMARK.md#3-counter-experiment-2-findmiss-ablation-vs-memchr).

---

## 4. Counter-Experiment 3: Actual `gjc` Upstream Code Paths & Bottleneck Share

**Critique**: *"There's no evidence these kernels are real `gjc` bottlenecks, and '13× vs upstream' used a custom bench TS loop."*

That critique is **completely valid** on end-to-end impact:
1. **Verbatim upstream helpers (`bun-bench/upstream_paths.ts`)** are actually *similar* to or slower than our custom bench loop (because `gjc` mostly scans JS UTF-16 `string`s, not `Buffer`s):
   - `streaming-output.ts:280` `countNewlines` (`string`): `1,180.5 MiB/s` (`54.2 ms`)
   - `session-manager.ts:6912` `split('\n').length - 1`: `787.9 MiB/s` (`81.2 ms`)
   - `session-manager.ts:1326` `split('\n')`: `647.5 MiB/s` (`98.8 ms`)
   - JS `string.indexOf(needle)`: `1,061.8 MiB/s` (`60.3 ms`) vs `Buffer.indexOf` `8,951.6 MiB/s`
   - `@anthropic-ai/sdk` & `openai` `src/internal/decoders/line.ts:106` `findDoubleNewlineIndex`: `727.4 MiB/s` (`5.5 ms`)
   - `streaming-output.ts:302` `findUtf8Backward`: `2,136.3 MiB/s` (`1.87 ms`)
2. **Real `.cpuprofile` & headless bottleneck share (Amdahl's Law)**:
   - Headless S1–S4 (`gajae-rust` `MEASUREMENT.md`): **88%** of wall time is startup (`3.7–4.3 s` before first request); tool roundtrip is `23–108 ms`. `MEASUREMENT.md` §5 explicitly concluded byte-scanning is **not** the bottleneck.
   - `dev-stream-6000x1ms-mixed.cpuprofile`: `managedChargeStringBytes` **44.9%**, `structuredClone` 5.5%, `stripTerminalEraseControls` 2.3%, markdown regex 1.4%, `split` **`0.8%`**.
   - `dev-stream-6000x1ms-korean.cpuprofile`: `managedChargeStringBytes` **45.5%**, `structuredClone` 7.2%, `split` **`0.5%`**.
   - `dev-stream-4500x10ms-single-paragraph.cpuprofile`: markdown regex **37.5%**, `managedChargeStringBytes` 7.5%, `realpathSync` 3.6%, `structuredClone` 3.3%.
   - `dev-resume-6006-entries.cpuprofile`: `entries` 10.3%, `cloneJsonSemantic` 2.6%, `supportsLanguage` 2.2%, `JSON.parse` 2.0%, `structuredClone` 1.8%.
   - `dev-subagents-4.top.txt`: `model-equivalence.ts` regex/normalization dominates (`getQualifiedNamespaceSuffixes` 6.9%, `structuredClone` 5.9%).

Even making every byte-scanning kernel **infinitely fast** would shave **`<1%`** off real `gjc` CPU profiles.

---

## 5. Repository Layout

- `src/lib.rt` — 8 `#[total]` AVX2 SIMD functions with full functional `ensures` contracts
- `specs/Lib.antt` — Formal functional specifications (83 lines)
- `proofs/Invariants.antt`, `proofs/Lib.antt` — Loop invariants, termination measures, and AnTT proofs (140 + 1,032 lines)
- `bench/` — Unit tests + 20,000-round differential fuzz suite (`gjc_hot_bench`), plus `find_ablation.rt`
- `verified/` — End-to-end `proved = True, o3 = True` verdict benchmark binary
- `rust-bench/` — Rust (`memchr`) main benchmark and `src/bin/find_ablation.rs`
- `bun-bench/` — Main benchmark (`bench.ts`), `find_ablation.ts`, and verbatim upstream helpers (`upstream_paths.ts`)
- `BENCHMARK.md` — Full methodology, 3×5 ablation matrix, upstream path timings, build times, and conclusions

## 6. Reproducing

```bash
# 1. Rattle: verify full functional proofs + build all targets
bazel build //:gjc_hot //bench:gjc_hot_bench //verified:gjc_hot_verified

# 2. Rattle: differential & unit tests (20,000 rounds)
./bazel-bin/bench/gjc_hot_bench --test

# 3. Main isolated kernel benchmarks (P-core 0)
taskset -c 0 bun run bun-bench/bench.ts
(cd rust-bench && RUSTFLAGS="-C target-cpu=x86-64-v3" cargo build --release)
taskset -c 0 ./rust-bench/target/release/rust-bench
taskset -c 0 ./bazel-bin/bench/gjc_hot_bench --bench
taskset -c 0 ./bazel-bin/verified/gjc_hot_verified

# 4. Counter-experiment 2: find(miss) ablation (optional 64 MiB real source corpus path arg)
bazel build //bench:find_ablation
(cd rust-bench && RUSTFLAGS="-C target-cpu=x86-64-v3" cargo build --release --bin find_ablation)
taskset -c 0 ./rust-bench/target/release/find_ablation /path/to/corpus_64m.bin
taskset -c 0 ./bazel-bin/bench/find_ablation /path/to/corpus_64m.bin
taskset -c 0 bun run bun-bench/find_ablation.ts /path/to/corpus_64m.bin

# 5. Counter-experiment 3: verbatim upstream gjc helpers
taskset -c 0 bun run bun-bench/upstream_paths.ts
```

## 7. License & Attribution

MIT License ([LICENSE](LICENSE)). See [NOTICE](NOTICE) for third-party attributions (`Yeachan-Heo/gajae-code`, `yazzang-homelab/gajae-rust`, `anthropics/rattle` / `yazzang-homelab/rattle`).
