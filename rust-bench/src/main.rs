//! Self-contained Rust (`memchr`) benchmark matching `gjc-hot::reference` from gajae-rust (MIT).
use std::{hint::black_box, time::Instant};

mod gjc_hot_ref {
    pub fn count_newlines(buf: &[u8]) -> usize {
        memchr::memchr_iter(b'\n', buf).count()
    }

    pub fn newline_offsets(buf: &[u8]) -> Vec<usize> {
        memchr::memchr_iter(b'\n', buf).collect()
    }

    pub fn sse_event_end(buf: &[u8]) -> Option<(usize, usize)> {
        let mut i = 0;
        while let Some(off) = memchr::memchr2(b'\n', b'\r', &buf[i..]) {
            let line_end = i + off;
            let mut j = line_end;
            if buf[j] == b'\r' {
                j += 1;
                if j >= buf.len() {
                    return None;
                }
                if buf[j] == b'\n' {
                    j += 1;
                }
            } else {
                j += 1;
            }
            if j >= buf.len() {
                return None;
            }
            match buf[j] {
                b'\n' => return Some((line_end, j + 1)),
                b'\r' => {
                    if j + 1 >= buf.len() {
                        return None;
                    }
                    return Some((line_end, if buf[j + 1] == b'\n' { j + 2 } else { j + 1 }));
                }
                _ => i = j,
            }
        }
        None
    }

    pub fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
        memchr::memmem::find(hay, needle)
    }

    pub fn utf8_floor(s: &str, max: usize) -> usize {
        if max >= s.len() {
            return s.len();
        }
        let mut i = max;
        while !s.is_char_boundary(i) {
            i -= 1;
        }
        i
    }
}

fn time<T>(reps: usize, mut f: impl FnMut() -> T) -> (f64, T) {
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

fn main() {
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
    let mib = text.len() as f64 / (1 << 20) as f64;

    let mut sse = Vec::new();
    while sse.len() < 4 << 20 {
        sse.extend_from_slice(b"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"hello world lorem ipsum\"}}\n\n");
    }
    let sse_mib = sse.len() as f64 / (1 << 20) as f64;
    let needle = b"zzzz-not-present-needle";

    let split = |buf: &[u8]| -> (usize, usize) {
        let (mut i, mut n, mut acc) = (0, 0usize, 0usize);
        while let Some((body_end, end)) = gjc_hot_ref::sse_event_end(&buf[i..]) {
            acc = acc.wrapping_add(body_end ^ end);
            i += end;
            n += 1;
        }
        (n, acc)
    };

    let mut utf8_buf = String::with_capacity(4 << 20);
    while utf8_buf.len() < (4 << 20) {
        utf8_buf.push_str("가나다abc라마바xyz");
    }
    let utf8_bench = |s: &str| -> usize {
        let mut sum = 0usize;
        let mut max = 1usize;
        while max < s.len() {
            sum = sum.wrapping_add(gjc_hot_ref::utf8_floor(s, max));
            max += 7;
        }
        sum
    };

    let (t_cnt, c_cnt) = time(5, || gjc_hot_ref::count_newlines(&text));
    let (t_off, c_off) = time(3, || {
        let v = gjc_hot_ref::newline_offsets(&text);
        (v.len(), v.last().copied().unwrap_or(0))
    });
    let (t_find, c_find) = time(5, || gjc_hot_ref::find(&text, needle));
    let (t_sse, c_sse) = time(20, || split(&sse));
    let (t_utf8, c_utf8) = time(20, || utf8_bench(&utf8_buf));

    println!("text_bytes={} sse_bytes={} utf8_bytes={}", text.len(), sse.len(), utf8_buf.len());
    println!(
        "checksums: count={} offsets=({}, {}) find={:?} sse={:?} utf8_sum={}",
        c_cnt, c_off.0, c_off.1, c_find, c_sse, c_utf8
    );
    println!("{:<18}{:>12}{:>12}", "function", "Rust MiB/s", "best_ms");
    println!("{:<18}{:>12.1}{:>12.3}", "count_newlines", mib / t_cnt, t_cnt * 1000.0);
    println!("{:<18}{:>12.1}{:>12.3}", "newline_offsets", mib / t_off, t_off * 1000.0);
    println!("{:<18}{:>12.1}{:>12.3}", "find(miss)", mib / t_find, t_find * 1000.0);
    println!("{:<18}{:>12.1}{:>12.3}", "sse_event_end", sse_mib / t_sse, t_sse * 1000.0);
    println!(
        "{:<18}{:>12.1}{:>12.3}",
        "utf8_floor(ops)",
        (utf8_buf.len() as f64 / (1 << 20) as f64) / t_utf8,
        t_utf8 * 1000.0
    );
}
