use std::{hint::black_box, time::Instant};
fn fft(real: &mut [f64], imag: &mut [f64]) {
    let size = real.len();
    let mut j = 0;
    for i in 1..size {
        let mut bit = size >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            real.swap(i, j);
            imag.swap(i, j);
        }
    }
    let mut width = 2;
    while width <= size {
        let half = width / 2;
        for j in 0..half {
            let angle = -2.0 * std::f64::consts::PI * j as f64 / width as f64;
            let cos = angle.cos();
            let sin = angle.sin();
            for i in (j..size).step_by(width) {
                let k = i + half;
                let r = real[k] * cos - imag[k] * sin;
                let q = real[k] * sin + imag[k] * cos;
                real[k] = real[i] - r;
                imag[k] = imag[i] - q;
                real[i] += r;
                imag[i] += q;
            }
        }
        width *= 2;
    }
}
fn iq(raw: &[i16], x: &mut [f32], y: &mut [f32]) -> f64 {
    for i in 0..65536 {
        x[i] = raw[i] as f32 / 32768.0;
    }
    let (mut power, mut re, mut im) = (0., 0., 0.);
    for i in (0..32768).step_by(2) {
        let (a, b, c, d) = (
            x[i] as f64,
            x[i + 1] as f64,
            x[i + 32768] as f64,
            x[i + 32769] as f64,
        );
        power += a * a + b * b;
        re += a * c + b * d;
        im += b * c - a * d;
        let (r, q) = (a * c - b * d, b * c + a * d);
        y[i] = (0.8 * r - 0.6 * q) as f32;
        y[i + 1] = (0.6 * r + 0.8 * q) as f32;
    }
    for i in 14..32768 {
        let mut v = 0.;
        for k in 0..8 {
            v += y[i - 2 * k] as f64 * (k + 1) as f64 / 36.;
        }
        x[i] = v as f32;
    }
    power + re + im
}
fn main() {
    let mut raw: Vec<i16> = (0usize..65536)
        .map(|i| (((i * 7919 + i * i / 31) % 65536) as i32 - 32768) as i16)
        .collect();
    let mut x = vec![0f32; 65536];
    let mut y = vec![0f32; 32768];
    let mut real = vec![0.; 16384];
    let mut imag = vec![0.; 16384];
    for mode in 1..3 {
        let mut check = 0.;
        let mut times = vec![];
        for t in 0..240 {
            raw[0] = t;
            let input = black_box(&raw);
            let start = Instant::now();
            if mode == 1 {
                check += iq(input, &mut x, &mut y);
            } else {
                for i in 0..16384 {
                    real[i] = input[i * 2] as f64 / 32768.;
                    imag[i] = input[i * 2 + 1] as f64 / 32768.;
                }
                fft(&mut real, &mut imag);
            }
            let ms = start.elapsed().as_secs_f64() * 1000.;
            if t >= 40 {
                times.push(ms);
            }
            if mode == 1 {
                for i in 14..32768 {
                    check += x[i] as f64 * (i % 17) as f64;
                }
            } else {
                for i in 0..16384 {
                    check += real[i] * (i % 17) as f64 + imag[i] * (i % 31) as f64;
                }
            }
        }
        println!("{check}");
        for ms in times {
            println!("{ms}");
        }
    }
}
