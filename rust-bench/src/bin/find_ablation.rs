//! Controlled ablation for `find`:
//! 1) `memchr::memmem::find` (one-shot) vs `Finder::new` (pre-built)
//! 2) Synthetic uniform `[a-z]` vs real Rust source corpus vs adversarial SSE JSONL
//! 3) Tiny 256-byte haystack micro-test showing real `Finder::new` setup cost

use std::{env, fs, hint::black_box, time::Instant};

fn make_synth() -> Vec<u8> {
    let mut text = Vec::with_capacity(64 << 20);
    let mut x = 0x2545F4914F6CDD1Du64;
    while text.len() < 64 << 20 {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        let len = 10 + (x % 90) as usize;
        text.extend(std::iter::repeat_n(b'a' + (x % 26) as u8, len));
        text.push(b'\n');
    }
    text
}

fn make_sse() -> Vec<u8> {
    let mut sse = Vec::with_capacity(64 << 20);
    let sample = b"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"hello world lorem ipsum\"}}\n\n";
    while sse.len() < 64 << 20 {
        sse.extend_from_slice(sample);
    }
    sse
}

fn time_best<T>(reps: usize, mut f: impl FnMut() -> T) -> (f64, T) {
    let mut best = f64::MAX;
    let mut last = None;
    for _ in 0..5 {
        let t = Instant::now();
        for _ in 0..reps {
            last = Some(black_box(f()));
        }
        best = best.min(t.elapsed().as_secs_f64() / reps as f64);
    }
    (best, last.unwrap())
}

fn bench_corpus(label: &str, data: &[u8], needles: &[(&str, &[u8])]) {
    let mib = data.len() as f64 / (1 << 20) as f64;
    println!("\n=== Corpus: {label} ({} bytes, {:.2} MiB) ===", data.len(), mib);
    println!("{:<32}{:>12}{:>12}{:>10}{:>10}", "needle", "oneshot", "Finder", "ratio", "pos");
    for &(name, needle) in needles {
        let (t1, r1) = time_best(5, || memchr::memmem::find(black_box(data), black_box(needle)));
        let finder = memchr::memmem::Finder::new(needle);
        let (t2, r2) = time_best(5, || finder.find(black_box(data)));
        assert_eq!(r1, r2);
        println!(
            "{:<32}{:>12.1}{:>12.1}{:>10.2}{:>10}",
            name,
            mib / t1,
            mib / t2,
            t1 / t2,
            r1.map_or("None".to_string(), |p| p.to_string())
        );
    }
}

fn main() {
    let source_path = env::args().nth(1);
    let needles: &[(&str, &[u8])] = &[
        ("zzzz-not-present-needle", b"zzzz-not-present-needle"),
        ("aaaa-not-present-aaaa", b"aaaa-not-present-aaaa"),
        ("async fn execute_tool_call_never", b"async fn execute_tool_call_never"),
        ("\"type\":\"content_block_stop\"", b"\"type\":\"content_block_stop\""),
        ("fn gjc_hot_utf8_floor", b"fn gjc_hot_utf8_floor"),
    ];

    let synth = make_synth();
    bench_corpus("A_synth_gjc_hot", &synth, needles);

    if let Some(p) = source_path {
        let src = fs::read(&p).expect("read source corpus");
        bench_corpus("B_real_rust_src", &src, needles);
    }

    let sse = make_sse();
    bench_corpus("C_sse_jsonl", &sse, needles);

    // Tiny 256-byte haystack micro-test showing real Finder::new overhead
    let tiny = b"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"hello world lorem ipsum\"}}\n\nevent: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"abc\"}}\n\n";
    let needle = b"\"type\":\"content_block_stop\"";
    let finder = memchr::memmem::Finder::new(needle);
    let (t1, _) = time_best(100_000, || memchr::memmem::find(black_box(tiny), black_box(needle)));
    let (t2, _) = time_best(100_000, || finder.find(black_box(tiny)));
    println!(
        "\n=== Tiny 251-byte haystack (where Finder::new setup matters) ===\noneshot: {:.1} ns/op  Finder: {:.1} ns/op  speedup: {:.2}x",
        t1 * 1e9,
        t2 * 1e9,
        t1 / t2
    );
}
