// This file is copied to src/bin/h23-native.rs beside the exact locked V05
// source. Including the Rust source gives this research adapter access to the
// existing buffers without introducing a second kernel or native FFI contract.
include!("../lib.rs");

use std::io::{self, BufReader, BufWriter, Read, Write};

fn word(reader: &mut impl Read) -> io::Result<u32> {
    let mut bytes = [0; 4];
    reader.read_exact(&mut bytes)?;
    Ok(u32::from_le_bytes(bytes))
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn main() -> io::Result<()> {
    let mut input = BufReader::new(io::stdin().lock());
    let mut output = BufWriter::new(io::stdout().lock());
    let entries = word(&mut input)?;
    let mut kernel = MaskKernel::new();
    for _ in 0..entries {
        let x = word(&mut input)? as usize;
        let y = word(&mut input)? as usize;
        let z = word(&mut input)? as usize;
        let cells = word(&mut input)? as usize;
        let palette = word(&mut input)? as usize;
        let flat = word(&mut input)?;
        if flat > 1
            || ![x, y, z].iter().all(|side| (1..=MAX_SIDE).contains(side))
            || x * y * z != cells
            || !kernel.reserve(cells, palette)
        {
            return Err(invalid("Invalid H23 native dense grid dimensions"));
        }
        for cell in &mut kernel.cells {
            *cell = word(&mut input)?;
            if *cell as usize >= palette {
                return Err(invalid("H23 native cell exceeds palette"));
            }
        }
        for item in &mut kernel.palette {
            let mut bytes = [0; 8];
            input.read_exact(&mut bytes)?;
            *item = f64::from_le_bytes(bytes);
        }
        if !kernel.build(x, y, z, flat == 1) {
            return Err(invalid("V05 native kernel rejected grid"));
        }
        output.write_all(&(kernel.output_words() as u32).to_le_bytes())?;
        for entry in &kernel.output {
            output.write_all(&entry.to_le_bytes())?;
        }
    }
    let mut end = [0; 1];
    if input.read(&mut end)? != 0 {
        return Err(invalid("Unexpected trailing H23 native input"));
    }
    output.flush()
}
