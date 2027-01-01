//! Fetches and converts what the desktop apps ship next to their program: the Tarnkappe model and ONNX Runtime.
//!
//!   cargo run -p schild-assets                      writes model/ for this machine
//!   cargo run -p schild-assets -- --os windows      for another system (macos, windows, linux)
//!   TARNKAPPE_DIR=../tarnkappe cargo run -p …       uses an existing Tarnkappe checkout
//!
//! The Tarnkappe commit is the one core/Cargo.toml pins, so the model always matches the code that runs it.
//! Needs git, curl and tar, which macOS, Windows 10 and later, and Linux bring along.
use sha2::{Digest, Sha256};
use std::error::Error;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const REPO: &str = "https://github.com/ncserny/betterprivacy-tarnkappe";
const ORT: &str = "1.24.4";
/// The official ONNX Runtime builds: (our name, archive, SHA-256, the library inside, the name it ships under).
const RUNTIMES: [(&str, &str, &str, &str, &str); 3] = [
    ("macos", "onnxruntime-osx-arm64-1.24.4.tgz", "93787795f47e1eee369182e43ed51b9e5da0878ab0346aecf4258979b8bba989", "lib/libonnxruntime.1.24.4.dylib", "libonnxruntime.dylib"),
    ("windows", "onnxruntime-win-x64-1.24.4.zip", "d2319fddfb6ea4db99ccc4b60c85c517bcd855721f5daa6a06d40d7cb2ee2357", "lib/onnxruntime.dll", "onnxruntime.dll"),
    ("linux", "onnxruntime-linux-x64-1.24.4.tgz", "", "lib/libonnxruntime.so.1.24.4", "libonnxruntime.so"),
];

fn run(program: &str, args: &[&str]) -> Result<()> {
    let status = Command::new(program).args(args).status().map_err(|e| format!("{program}: {e}"))?;
    if !status.success() {
        return Err(format!("{program} {} failed", args.join(" ")).into());
    }
    Ok(())
}

/// The commit in `tarnkappe = { git = …, rev = "…" }`.
fn pinned() -> &'static str {
    let toml = include_str!("../../../core/Cargo.toml");
    let line = toml.lines().find(|l| l.starts_with("tarnkappe ")).expect("tarnkappe in core/Cargo.toml");
    line.split("rev = \"").nth(1).and_then(|r| r.split('"').next()).expect("a rev")
}

/// One array of a .npy file (little-endian, C order): its type and its bytes.
fn npy(file: &[u8]) -> Result<(String, &[u8])> {
    if file.len() < 12 || &file[..6] != b"\x93NUMPY" {
        return Err("not a .npy file".into());
    }
    let (at, len) = if file[6] == 1 {
        (10, u16::from_le_bytes([file[8], file[9]]) as usize)
    } else {
        (12, u32::from_le_bytes([file[8], file[9], file[10], file[11]]) as usize)
    };
    let header = std::str::from_utf8(file.get(at..at + len).ok_or("short .npy header")?)?;
    let descr = header.split("'descr':").nth(1).and_then(|d| d.split('\'').nth(1)).ok_or("no descr")?;
    Ok((descr.to_string(), &file[at + len..]))
}

/// IEEE 754 half precision to single precision, exactly.
fn half(h: u16) -> f32 {
    let sign = u32::from(h >> 15) << 31;
    let (exp, frac) = (u32::from(h >> 10 & 31), u32::from(h & 1023));
    f32::from_bits(match (exp, frac) {
        (0, 0) => sign,
        (0, _) => {
            let shift = frac.leading_zeros() - 21;
            sign | (113 - shift) << 23 | (frac << shift & 1023) << 13
        }
        (31, _) => sign | 255 << 23 | frac << 13,
        _ => sign | (exp + 112) << 23 | frac << 13,
    })
}

/// vectors.npz to the three files per language that Tarnkappe's Rust runtime reads (its rust/export.py in Rust).
fn vectors(npz: &Path, out: &Path) -> Result<()> {
    let mut zip = zip::ZipArchive::new(fs::File::open(npz)?)?;
    let mut read = |name: &str| -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        zip.by_name(&format!("{name}.npy"))?.read_to_end(&mut bytes)?;
        Ok(bytes)
    };
    for lang in ["en", "de", "fr", "es"] {
        let file = read(&format!("{lang}_table"))?;
        let (descr, data) = npy(&file)?;
        if descr != "<f2" || data.len() != 20001 * 300 * 2 {
            return Err(format!("{lang}: unexpected vector table ({descr}, {} bytes)", data.len()).into());
        }
        let table: Vec<u8> = data.as_chunks::<2>().0.iter().flat_map(|b| half(u16::from_le_bytes(*b)).to_le_bytes()).collect();
        fs::write(out.join(format!("{lang}.f32")), table)?;

        let file = read(&format!("{lang}_words"))?;
        let words: Vec<&[u8]> = npy(&file)?.1.split(|b| *b == b'\n').collect();
        let file = read(&format!("{lang}_rows"))?;
        let (descr, data) = npy(&file)?;
        if descr != "<i4" || data.len() != words.len() * 4 {
            return Err(format!("{lang}: {} words, {} bytes of {descr} rows", words.len(), data.len()).into());
        }
        // One sorted byte buffer per language instead of millions of strings.
        let mut order: Vec<usize> = (0..words.len()).collect();
        order.sort_by_key(|&i| words[i]);
        let (mut lex, mut idx) = (Vec::new(), Vec::with_capacity(words.len() * 8));
        for i in order {
            lex.extend_from_slice(words[i]);
            idx.extend_from_slice(&u32::try_from(lex.len())?.to_le_bytes());
            idx.extend_from_slice(&data[i * 4..i * 4 + 4]);
        }
        fs::write(out.join(format!("{lang}.lex")), lex)?;
        fs::write(out.join(format!("{lang}.idx")), idx)?;
        println!("{lang}: {} words", words.len());
    }
    Ok(())
}

fn main() -> Result<()> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize()?;
    let args: Vec<String> = std::env::args().skip(1).collect();
    let value = |flag: &str| args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned();
    let os = value("--os").unwrap_or_else(|| std::env::consts::OS.to_string());
    let out = value("--out").map(PathBuf::from).unwrap_or_else(|| root.join("model"));
    let runtime = RUNTIMES.iter().find(|r| r.0 == os).ok_or_else(|| format!("no ONNX Runtime build for {os}"))?;
    fs::create_dir_all(&out)?;

    let source = match std::env::var_os("TARNKAPPE_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => {
            // Fetches exactly the pinned commit, and repairs a folder left behind by a failed run.
            let dir = root.join(".tarnkappe");
            fs::create_dir_all(&dir)?;
            let d = dir.to_str().ok_or("path is not UTF-8")?;
            if !dir.join(".git").exists() {
                run("git", &["-C", d, "init", "-q"])?;
            }
            run("git", &["-C", d, "fetch", "-q", "--depth", "1", REPO, pinned()])?;
            run("git", &["-C", d, "checkout", "-q", "--detach", pinned()])?;
            dir
        }
    };
    let model = source.join("tarnkappe").join("model");
    for name in ["tagger.int8.onnx", "thresholds.json"] {
        fs::copy(model.join(name), out.join(name))?;
    }
    fs::copy(model.join("LICENSE"), out.join("MODEL-LICENSE.txt"))?; // CC BY-SA 4.0, for the weights
    fs::copy(source.join("NOTICE"), out.join("MODEL-NOTICE.txt"))?; // training-data and word-vector credits
    vectors(&model.join("vectors.npz"), &out)?;

    let (_, archive, sha, inside, name) = *runtime;
    let cache = root.join("target").join("onnxruntime");
    fs::create_dir_all(&cache)?;
    let file = cache.join(archive);
    if !file.exists() {
        let url = format!("https://github.com/microsoft/onnxruntime/releases/download/v{ORT}/{archive}");
        println!("fetching {url}");
        let part = cache.join(format!("{archive}.part"));
        run("curl", &["-fsSL", "--retry", "3", "-o", part.to_str().ok_or("path")?, &url])?;
        fs::rename(part, &file)?;
    }
    let digest: String = Sha256::digest(fs::read(&file)?).iter().map(|b| format!("{b:02x}")).collect();
    if sha.is_empty() {
        println!("{archive}: sha256 {digest} (not pinned for {os})");
    } else if digest != sha {
        fs::remove_file(&file)?;
        return Err(format!("{archive} has SHA-256 {digest}, expected {sha}").into());
    }
    let unpacked = cache.join(&os);
    let _ = fs::remove_dir_all(&unpacked);
    fs::create_dir_all(&unpacked)?;
    // bsdtar, which macOS and Windows ship as tar, reads .zip as well. On Windows another tar may come first in
    // the search path (Git's, which cannot), so the system's own is named in full.
    let tar = match std::env::var("SystemRoot") {
        Ok(windows) if cfg!(windows) => format!("{windows}\\System32\\tar.exe"),
        _ => "tar".to_string(),
    };
    run(&tar, &["-xf", file.to_str().ok_or("path")?, "-C", unpacked.to_str().ok_or("path")?, "--strip-components", "1"])?;
    fs::copy(unpacked.join(inside), out.join(name))?;
    fs::copy(unpacked.join("LICENSE"), out.join("ONNXRUNTIME-LICENSE.txt"))?;
    fs::copy(unpacked.join("ThirdPartyNotices.txt"), out.join("ONNXRUNTIME-ThirdPartyNotices.txt"))?;
    println!("wrote {} (Tarnkappe {}, ONNX Runtime {ORT} for {os})", out.display(), &pinned()[..7]);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn half_precision() {
        for (h, f) in [(0x0000, 0.0), (0x3c00, 1.0), (0xc000, -2.0), (0x3555, 0.333_251_95), (0x7bff, 65504.0), (0x0001, 5.960_464_5e-8), (0x03ff, 6.097_555e-5), (0x0400, 6.103_515_6e-5)] {
            assert_eq!(half(h), f, "{h:#06x}");
        }
        assert!(half(0x8000).is_sign_negative() && half(0x8000) == 0.0);
        assert_eq!(half(0x7c00), f32::INFINITY);
        assert!(half(0x7e00).is_nan());
    }

    #[test]
    fn pin_is_a_commit() {
        assert!(pinned().len() == 40 && pinned().bytes().all(|b| b.is_ascii_hexdigit()));
    }
}
