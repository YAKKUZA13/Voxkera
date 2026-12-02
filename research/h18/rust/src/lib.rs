use wasm_bindgen::prelude::*;

#[cfg(feature = "threaded")]
use rayon::prelude::*;
#[cfg(feature = "threaded")]
pub use wasm_bindgen_rayon::init_thread_pool;

type Row = [f64; 6];
type Lane = (f64, usize);

#[inline]
fn transform(mut value: u32, velocity: u32, rounds: u32) -> f64 {
    for turn in 0..rounds {
        value = (value * 109 + velocity + turn) & 65_535;
    }
    f64::from(value)
}

fn process(records: &mut [Row], rounds: u32) -> f64 {
    let mut sum = 0.0;
    for [x, y, vx, vy, tx, ty] in records {
        *tx = transform(*x as u32, *vx as u32, rounds);
        *ty = transform(*y as u32, *vy as u32, rounds);
        sum += *tx + *ty;
    }
    sum
}

#[wasm_bindgen]
pub struct Fixture {
    records: Vec<Row>,
    results: Vec<Lane>,
}

#[wasm_bindgen]
impl Fixture {
    #[wasm_bindgen(constructor)]
    pub fn new(size: usize, lanes: usize) -> Fixture {
        Fixture {
            records: vec![[0.0; 6]; size],
            results: vec![(0.0, 0); lanes],
        }
    }

    pub fn address(&self) -> usize {
        self.records.as_ptr() as usize
    }

    pub fn sum(&self, lane: usize) -> f64 {
        self.results[lane].0
    }

    pub fn worker(&self, lane: usize) -> usize {
        self.results[lane].1
    }

    #[cfg(not(feature = "threaded"))]
    pub fn compute(&mut self, rounds: u32) {
        assert_eq!(self.results.len(), 1);
        self.results[0] = (process(&mut self.records, rounds), 0);
    }

    #[cfg(feature = "threaded")]
    pub fn compute(&mut self, rounds: u32) {
        let size = self.records.len();
        let lanes = self.results.len();
        let mut rest = self.records.as_mut_slice();
        let mut chunks = Vec::with_capacity(lanes);
        for lane in 0..lanes {
            let count = (lane + 1) * size / lanes - lane * size / lanes;
            let (chunk, tail) = std::mem::take(&mut rest).split_at_mut(count);
            chunks.push(chunk);
            rest = tail;
        }
        // Enter the pool even when the iterator can process a single job directly.
        rayon::scope(|_| {
            chunks
                .into_par_iter()
                .zip(self.results.par_iter_mut())
                .for_each(|(rows, result)| {
                    *result = (process(rows, rounds), rayon::current_thread_index().unwrap());
                });
        });
    }
}

#[wasm_bindgen]
pub fn wasm_memory() -> JsValue {
    wasm_bindgen::memory()
}

#[wasm_bindgen]
pub fn pool_size() -> usize {
    #[cfg(feature = "threaded")]
    return rayon::current_num_threads();
    #[cfg(not(feature = "threaded"))]
    1
}
