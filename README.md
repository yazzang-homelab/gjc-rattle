# gjc-rattle

Formally verified AVX2 SIMD hot paths for [gajae-code (`gjc`)](https://github.com/Yeachan-Heo/gajae-code) written in [Rattle](https://github.com/yazzang-homelab/rattle), with a 3-way comparison and live P-core benchmarks against **`gjc` upstream (TypeScript / Bun)** and **`gjc-rust` (`gjcn` / `memchr`)**.

> **Scope note**: `gjc` / `gjc-rust` (~275k LOC) is a full coding agent with `tokio`, `reqwest`, `rustls`, `brush` shell, and TUI. Because Rattle is a research preview without Cargo/crates.io, proc-macros, or child-process spawning (`Command`), `gjc-rattle` targets the pure-compute byte-scanning hot-path crate (`gjc-hot`: 5 core kernels + chunked/helper variants, 8 `#[total]` functions total) where SIMD throughput and formal verification provide direct value.

---

## 1. 3-Way Comparison: `gjc` Upstream vs `gjc-rust` vs `gjc-rattle`

### 1.1 Architecture & Capabilities

| Dimension | `gjc` Upstream (`gajae-code`) | `gjc-rust` (`gjcn`) | `gjc-rattle` (this repo) |
|---|---|---|---|
| **Language / Runtime** | TypeScript + Bun 1.x | Rust (edition 2024, `x86-64-v3`) | Rattle (`#[targets("x86_64-linux")]`, AVX2 `u8x32`) + AnTT |
| **Scope** | Full coding agent (CLI, TUI, SDK, providers, tools, extensions) | Full drop-in Rust reimplementation (~275k LOC, 20 crates) | Pure-compute hot-path kernels (`gjc-hot`, 8 `#[total]` functions) |
| **System-level Headless / TUI** *(from `gajae-rust` bench)* | S3 wall/first-req ~5.7–8.1 s, 449–581 MB RSS; TUI 1,348 MB RSS | S3 ~0.37–0.75 s (10–14× faster), 44–76 MB RSS; TUI 108 MB RSS | Not applicable alone (intended as verified FFI/library component) |
| **Hot-path Binary Size** | Requires Bun runtime | `498 KB` (`rust-bench` release) | **`179 KB`** (`-O3` proved verdict) / `195 KB` (`-O3` unproved) |
| **Memory & UB Guarantees** | GC + JS runtime checks | Rust borrow checker (`unsafe` in `memchr` / optional Zig FFI) | **End-to-end AnTT proof**: memory-safe, panic-free, `#[total]` termination |
| **Build / Toolchain** | `bun` | `cargo` (1.88 s clean, 0.97 s inc) | `bazel` + bootstrapped `rattle` (0.34 s dev inc, 11.47 s verdict) |

### 1.2 Live Hot-Path Benchmark (Intel i7-1255U, P-core 0 `taskset -c 0`, 3-run median)

All 3 runtimes processed the exact same deterministic inputs (`64 MiB` xorshift text, `4 MiB` SSE stream, `4 MiB` UTF-8 text) and produced **100% identical checksums**:
`count=1209609`, `offsets=(1209609, 67108880)`, `find=None`, `sse=(30394, 60788)`, `utf8_sum=1256589960343`.

| Kernel | `gjc` Upstream (Bun 1.4.0 TS) | `gjc-rust` (Rust `memchr`, `x86-64-v3`) | `gjc-rattle` (`-O3 unproved`) | `gjc-rattle` (`-O3 proved verdict`) | Proved vs Bun | Proved vs Rust |
|---|---:|---:|---:|---:|---:|---:|
| `count_newlines` | 1,041.2 MiB/s (`61.47 ms`) | 14,245.5 MiB/s (`4.49 ms`) | 13,873.0 MiB/s (`4.61 ms`) | **14,061.2 MiB/s** (`4.55 ms`) | **13.5×** | **0.99×** |
| `newline_offsets` | 838.5 MiB/s (`76.33 ms`) | 2,111.3 MiB/s (`30.31 ms`) | 2,709.5 MiB/s (`23.62 ms`) | **2,838.9 MiB/s** (`22.54 ms`) | **3.39×** | **1.34×** |
| `find(miss)` | 8,951.6 MiB/s (`7.15 ms`) | 4,472.5 MiB/s (`14.31 ms`) | 9,807.8 MiB/s (`6.53 ms`) | **10,060.9 MiB/s** (`6.36 ms`) | **1.12×** | **2.25×** |
| `sse_event_end` | 542.8 MiB/s (`7.37 ms`) | 3,610.1 MiB/s (`1.11 ms`) | 3,980.9 MiB/s (`1.01 ms`) | **3,850.7 MiB/s** (`1.04 ms`) | **7.09×** | **1.07×** |
| `utf8_floor(ops)` | 2,011.9 MiB/s (`1.99 ms`) | 4,100.2 MiB/s (`0.98 ms`) | 1,825.7 MiB/s (`2.19 ms`) | **4,070.6 MiB/s** (`0.98 ms`) | **2.02×** | **0.99×** |

Key takeaways:
- **Proofs speed up code**: `utf8_floor` jumped **2.23×** from `--unproved` (`1,825.7 MiB/s`) to `proved verdict` (`4,070.6 MiB/s`), matching Rust because AnTT proves bounds checks unreachable.
- **SIMD prefilter**: Rattle's `u8x32` first+last byte prefilter in `find(miss)` beats both Bun's native C++ `Buffer.indexOf` (`1.12×`) and Rust's `memchr::memmem::find` (`2.25×`).
- **JS/Bun boundary overhead**: On per-line / per-event loops (`count_newlines`, `sse_event_end`, `newline_offsets`), Bun pays per-call JS/native crossing and GC costs, making native Rust/Rattle **3.4×–13.5×** faster.

---

## 2. Repository Layout

- `src/lib.rt` — 8 `#[total]` functions (`count_newlines`, `newline_offsets`, `newline_offsets_chunked`, `sse_event_end`, `find`, `utf8_floor_bytes`, `utf8_floor`, `slices_eq`) using `core::simd::prelude::u8x32`
- `proofs/Invariants.antt`, `proofs/Lib.antt` — Loop invariants & termination measures (67 lines; 0 manual lemmas, discharged automatically by `auto`)
- `bench/` — Parity test suite (unit tests + 20,000-round xorshift differential fuzzing) and `-O3` unproved benchmark
- `verified/` — End-to-end `proved = True, o3 = True` verdict benchmark binary
- `rust-bench/` — Self-contained Rust (`memchr`) benchmark
- `bun-bench/` — TypeScript / Bun benchmark
- `BENCHMARK.md` — Full benchmark methodology, build times, pros/cons, improvements, and conclusion

---

## 3. Reproducing

### Prerequisites
- Rattle compiler checked out at `../rattle` (configured in `MODULE.bazel` as `../rattle/rattle`) and bootstrapped (`./bootstrap.sh`), plus Bazelisk (`bazel` 9.3.1)
- Rust (`cargo`) for `rust-bench`
- Bun (`bun`) for `bun-bench`

### Run
```bash
# 1. Rattle: verify proofs + build all targets
bazel build //:gjc_hot //bench:gjc_hot_bench //verified:gjc_hot_verified

# 2. Rattle: differential & unit tests (20,000 rounds)
./bazel-bin/bench/gjc_hot_bench --test

# 3. 3-way P-core 0 benchmarks
taskset -c 0 bun run bun-bench/bench.ts
(cd rust-bench && RUSTFLAGS="-C target-cpu=x86-64-v3" cargo build --release)
taskset -c 0 ./rust-bench/target/release/rust-bench
taskset -c 0 ./bazel-bin/bench/gjc_hot_bench --bench
taskset -c 0 ./bazel-bin/verified/gjc_hot_verified
```

---

## 4. License & Attribution

MIT License ([LICENSE](LICENSE)). See [NOTICE](NOTICE) for third-party attributions (`Yeachan-Heo/gajae-code`, `yazzang-homelab/gajae-rust`, `anthropics/rattle` / `yazzang-homelab/rattle`).
