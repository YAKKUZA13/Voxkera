use wasm_bindgen::prelude::*;

#[cfg(feature = "threaded")]
use rayon::prelude::*;
#[cfg(feature = "threaded")]
pub use wasm_bindgen_rayon::init_thread_pool;

const MAX_CELLS: usize = 128 * 128 * 128;
const MAX_SIDE: usize = 128;

#[wasm_bindgen]
pub struct MaskKernel {
    cells: Vec<u32>,
    palette: Vec<f64>,
    output: Vec<u32>,
    scratch: Scratch,
    threads: u32,
}

#[derive(Default)]
struct Scratch {
    keys: Vec<u64>,
    levels: Vec<u8>,
}

#[wasm_bindgen]
impl MaskKernel {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            cells: Vec::new(), palette: Vec::new(), output: Vec::new(),
            scratch: Scratch::default(), threads: 0,
        }
    }

    pub fn reserve(&mut self, cells: usize, palette: usize) -> bool {
        if cells > MAX_CELLS || palette == 0 || palette > MAX_CELLS + 1 {
            return false;
        }
        self.cells.resize(cells, 0);
        self.palette.resize(palette, 0.0);
        true
    }

    pub fn cells_ptr(&self) -> *const u32 { self.cells.as_ptr() }
    pub fn palette_ptr(&self) -> *const f64 { self.palette.as_ptr() }
    pub fn output_ptr(&self) -> *const u32 { self.output.as_ptr() }
    pub fn output_words(&self) -> usize { self.output.len() }
    pub fn thread_mask(&self) -> u32 { self.threads }

    pub fn build(&mut self, x: usize, y: usize, z: usize, flat: bool) -> bool {
        if x == 0 || y == 0 || z == 0 || x > MAX_SIDE || y > MAX_SIDE || z > MAX_SIDE
            || x * y * z != self.cells.len()
        {
            return false;
        }
        let grid = Grid {
            cells: &self.cells, palette: &self.palette,
            shape: [x, y, z], strides: [1, x, x * y], flat,
        };
        self.output.clear();
        #[cfg(not(feature = "threaded"))]
        {
            self.threads = 1;
            for axis in 0..3 {
                for layer in 0..=grid.shape[axis] {
                    build_plane(grid.plane(axis, layer), &mut self.scratch, &mut self.output);
                }
            }
        }
        #[cfg(feature = "threaded")]
        {
            let planes = (0..3).flat_map(|axis| (0..=grid.shape[axis]).map(move |layer| (axis, layer)))
                .collect::<Vec<_>>();
            let partitions = planes.par_iter().map_init(Scratch::default, |scratch, &(axis, layer)| {
                let mut output = Vec::new();
                build_plane(grid.plane(axis, layer), scratch, &mut output);
                (rayon::current_thread_index().map_or(0, |index| 1u32 << index), output)
            }).collect::<Vec<_>>();
            self.threads = 0;
            self.output.reserve(partitions.iter().map(|(_, output)| output.len()).sum());
            for (thread, output) in partitions {
                self.threads |= thread;
                self.output.extend(output);
            }
        }
        true
    }
}

#[wasm_bindgen]
pub fn wasm_memory() -> JsValue { wasm_bindgen::memory() }

struct Grid<'a> {
    cells: &'a [u32],
    palette: &'a [f64],
    shape: [usize; 3],
    strides: [usize; 3],
    flat: bool,
}

impl Grid<'_> {
    fn plane(&self, axis: usize, layer: usize) -> Plane<'_> {
        let u = (axis + 1) % 3;
        let v = (axis + 2) % 3;
        Plane {
            cells: self.cells, palette: self.palette, flat: self.flat, axis, layer,
            size: [self.shape[axis], self.shape[u], self.shape[v]],
            stride: [self.strides[axis], self.strides[u], self.strides[v]],
        }
    }
}

struct Plane<'a> {
    cells: &'a [u32],
    palette: &'a [f64],
    flat: bool,
    axis: usize,
    layer: usize,
    size: [usize; 3],
    stride: [usize; 3],
}

impl Plane<'_> {
    fn row(&self, layer: usize, u: usize) -> &[u32] {
        let start = layer * self.stride[0] + u * self.stride[1];
        &self.cells[start..]
    }

    fn at(&self, layer: isize, u: isize, v: isize) -> u32 {
        let (d, u, v) = (layer as usize, u as usize, v as usize);
        if d >= self.size[0] || u >= self.size[1] || v >= self.size[2] {
            0
        } else {
            self.cells[d * self.stride[0] + u * self.stride[1] + v * self.stride[2]]
        }
    }

    fn stamp(&self, scratch: &mut Scratch, u: usize, v: usize, lo: u32, hi: u32) {
        let positive = lo != 0;
        let material = if positive { lo } else { hi };
        let metadata = self.palette[material as usize] as u64;
        let front = self.layer as isize - if positive { 0 } else { 1 };
        let packed = if self.flat || metadata & 1 != 0 {
            255
        } else {
            self.ao(front, u as isize, v as isize)
        };
        let offset = u * self.size[2] + v;
        scratch.keys[offset] = (metadata & !7) + u64::from(packed & 3) * 2 + if positive { 2 } else { 1 };
        scratch.levels[offset] = packed;
    }

    fn ao(&self, front: isize, u: isize, v: isize) -> u8 {
        let left = self.at(front, u - 1, v) != 0;
        let right = self.at(front, u + 1, v) != 0;
        let down = self.at(front, u, v - 1) != 0;
        let up = self.at(front, u, v + 1) != 0;
        shade(left, down, self.at(front, u - 1, v - 1) != 0)
            | shade(right, down, self.at(front, u + 1, v - 1) != 0) << 2
            | shade(right, up, self.at(front, u + 1, v + 1) != 0) << 4
            | shade(left, up, self.at(front, u - 1, v + 1) != 0) << 6
    }
}

fn shade(a: bool, b: bool, c: bool) -> u8 {
    if a && b { 0 } else { 3 - u8::from(a) - u8::from(b) - u8::from(c) }
}

#[cfg(target_feature = "simd128")]
fn simd_row(plane: &Plane, scratch: &mut Scratch, u: usize) -> usize {
    use std::arch::wasm32::*;
    if plane.stride[2] != 1 || plane.layer == 0 || plane.layer == plane.size[0] {
        return 0;
    }
    let lo = plane.row(plane.layer - 1, u);
    let hi = plane.row(plane.layer, u);
    let limit = plane.size[2] & !3;
    for v in (0..limit).step_by(4) {
        // A group stays inside its contiguous row, including when that row ends the allocation.
        let candidates = unsafe {
            let low = v128_load(lo[v..].as_ptr().cast());
            let high = v128_load(hi[v..].as_ptr().cast());
            i32x4_bitmask(v128_xor(i32x4_eq(low, i32x4_splat(0)), i32x4_eq(high, i32x4_splat(0)))) as u32
        };
        let mut lanes = candidates;
        while lanes != 0 {
            let offset = v + lanes.trailing_zeros() as usize;
            plane.stamp(scratch, u, offset, lo[offset], hi[offset]);
            lanes &= lanes - 1;
        }
    }
    limit
}

fn build_plane(plane: Plane, scratch: &mut Scratch, output: &mut Vec<u32>) {
    let [_, rows, cols] = plane.size;
    let area = rows * cols;
    scratch.keys.resize(area, 0);
    scratch.keys.fill(0);
    scratch.levels.resize(area, 0);
    for u in 0..rows {
        #[cfg(target_feature = "simd128")]
        let from = simd_row(&plane, scratch, u);
        #[cfg(not(target_feature = "simd128"))]
        let from = 0;
        for v in from..cols {
            let layer = plane.layer as isize;
            let lo = plane.at(layer - 1, u as isize, v as isize);
            let hi = plane.at(layer, u as isize, v as isize);
            if (lo == 0) != (hi == 0) {
                plane.stamp(scratch, u, v, lo, hi);
            }
        }
    }
    for start in 0..area {
        let key = scratch.keys[start];
        if key == 0 { continue; }
        let packed = scratch.levels[start];
        let (u, v) = (start / cols, start % cols);
        let (mut width, mut height) = (1, 1);
        if packed % 85 == 0 {
            let matches = |i| scratch.keys[i] == key && scratch.levels[i] == packed;
            while v + width < cols && matches(start + width) { width += 1; }
            while u + height < rows && (0..width).all(|j| matches(start + height * cols + j)) { height += 1; }
        }
        for i in 0..height {
            let row = start + i * cols;
            scratch.keys[row..row + width].fill(0);
        }
        output.extend([
            plane.axis as u32, plane.layer as u32, u as u32, v as u32,
            height as u32, width as u32, u32::from(packed) * 2 + (key & 1) as u32,
        ]);
    }
}
