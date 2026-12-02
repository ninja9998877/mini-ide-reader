//! On-disk index cache.
//!
//! Parsing tens of thousands of C# files takes a second or two even with a fast
//! tokeniser, and there is no reason to pay it again on every launch of a
//! read-only browser. The whole index — file text included — is written next to
//! nothing the project owns, under the user's cache directory, and reloaded when
//! the file signatures still match.
//!
//! The key is a fingerprint of `(rel, size, mtime)` over every indexed file. The
//! directory walk has to happen anyway (the explorer needs the tree and it is
//! the cheapest way to notice added or deleted files), so the fingerprint comes
//! for free from the same pass.

use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use crate::csharp::Decl;

/// Bumped whenever the cached shape changes, so an old file is simply ignored.
pub const CACHE_VERSION: u32 = 3;
/// A cache has to be cheaper to read than to rebuild. Past this much source we
/// stop writing one.
const MAX_CACHE_CHARS: usize = 200 * 1024 * 1024;

/// Identity of one indexed file, as seen by the walk.
#[derive(Clone, Debug)]
pub struct FileSig {
    pub rel: String,
    pub size: u64,
    /// Modification time in nanoseconds since the Unix epoch (0 when unknown).
    pub mtime: u64,
}

#[derive(Serialize, Deserialize)]
pub struct CachedFile {
    pub rel: String,
    pub origin: u8,
    pub text: String,
    pub symbols: Vec<usize>,
    pub decls: Vec<Decl>,
    pub usings: Vec<String>,
    pub namespaces: Vec<String>,
}

/// Everything the in-memory index needs, minus anything derivable.
///
/// `SymbolDto` is deliberately **not** stored: it is a 1:1 projection of `Decl`
/// (see `project::ingest`), and caching both doubled the file for no reason —
/// 97 MB of the 258 MB first draft was duplicated symbol records.
#[derive(Serialize, Deserialize)]
pub struct CachedIndex {
    pub version: u32,
    pub fingerprint: u64,
    pub files: Vec<CachedFile>,
    pub warnings: Vec<String>,
    pub total_chars: usize,
    pub package_files: usize,
}

/// FNV-1a — tiny, dependency-free, and stable across runs (unlike `DefaultHasher`).
fn fnv1a(bytes: &[u8], mut hash: u64) -> u64 {
    for b in bytes {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

pub fn fingerprint(sigs: &[FileSig]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for sig in sigs {
        hash = fnv1a(sig.rel.as_bytes(), hash);
        hash = fnv1a(&sig.size.to_le_bytes(), hash);
        hash = fnv1a(&sig.mtime.to_le_bytes(), hash);
    }
    hash
}

/// `%LOCALAPPDATA%\MiniIDE\cache\<hash>.bin` on Windows, the XDG cache dir
/// elsewhere. Never inside the project: a read-only browser must not litter.
fn cache_dir() -> Option<PathBuf> {
    let base = if cfg!(windows) {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|p| p.join("MiniIDE").join("cache"))
    } else {
        std::env::var_os("XDG_CACHE_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
            .map(|p| p.join("miniide"))
    }?;
    Some(base)
}

pub fn cache_path(root: &Path) -> Option<PathBuf> {
    let canonical = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let key = canonical.to_string_lossy().to_ascii_lowercase();
    let hash = fnv1a(key.as_bytes(), 0xcbf2_9ce4_8422_2325);
    Some(cache_dir()?.join(format!("{hash:016x}.bin")))
}

/// Read the cache when it exists and still describes this exact file set.
pub fn load(root: &Path, fingerprint: u64) -> Option<CachedIndex> {
    let path = cache_path(root)?;
    let bytes = std::fs::read(&path).ok()?;
    let mut raw = Vec::new();
    flate2::read::DeflateDecoder::new(bytes.as_slice())
        .read_to_end(&mut raw)
        .ok()?;
    let cached: CachedIndex = bincode::deserialize(&raw).ok()?;
    if cached.version != CACHE_VERSION || cached.fingerprint != fingerprint {
        return None;
    }
    Some(cached)
}

/// Write the cache. Failure is never fatal — a project without a cache still
/// works, it is just slower next time.
pub fn save(root: &Path, index: &CachedIndex) -> bool {
    if index.total_chars > MAX_CACHE_CHARS {
        return false;
    }
    let Some(path) = cache_path(root) else {
        return false;
    };
    if let Some(dir) = path.parent() {
        if std::fs::create_dir_all(dir).is_err() {
            return false;
        }
    }
    let Ok(raw) = bincode::serialize(index) else {
        return false;
    };
    // Source code compresses to roughly a quarter of its size, which is the
    // difference between a 160 MB and a 40 MB file on disk.
    let mut encoder = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::fast());
    if encoder.write_all(&raw).is_err() {
        return false;
    }
    let Ok(bytes) = encoder.finish() else {
        return false;
    };
    // Write beside the target and rename, so a crash mid-write cannot leave a
    // half-file that deserialises into nonsense.
    let tmp = path.with_extension("tmp");
    if std::fs::write(&tmp, &bytes).is_err() {
        return false;
    }
    std::fs::rename(&tmp, &path).is_ok()
}

/// Drop the cache for one project (used when the index is rebuilt by hand).
pub fn invalidate(root: &Path) {
    if let Some(path) = cache_path(root) {
        let _ = std::fs::remove_file(path);
    }
}
