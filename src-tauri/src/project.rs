//! Unity project loading, symbol index and the queries the UI needs.

use crate::csharp::{self, Decl};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

use crate::cache;

/// Extensions we are willing to read and show as text.
pub const TEXT_EXTS: &[&str] = &[
    "cs", "asmdef", "asmref", "md", "txt", "json", "xml", "yaml", "yml", "shader", "hlsl",
    "cginc", "compute", "proto", "csv", "ini", "cfg", "gradle", "properties", "lua", "py", "js",
    "ts", "html", "css", "bat", "sh",
];

/// Folders that never belong in a code browser.
const SKIP_DIRS: &[&str] = &[
    ".git", ".svn", ".hg", "Library", "Temp", "obj", "Logs", "Build", "Builds", "UserSettings",
    "node_modules", ".vs", ".idea", "bin", "Records", "MemoryCaptures", ".vscode", ".zed",
];

const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_INDEXED_FILES: usize = 60_000;
/// Hard cap on how much source text we keep resident.
const MAX_TOTAL_CHARS: usize = 160 * 1024 * 1024;
/// Where Unity drops the resolved package sources for a project.
const PACKAGE_CACHE: &str = "Library/PackageCache";

#[derive(Serialize, Clone, Debug)]
pub struct FileNode {
    pub name: String,
    pub rel: String,
    pub is_dir: bool,
    pub ext: String,
    pub size: u64,
    /// Not sent to the UI: only the index cache needs it, and the walk gets it
    /// for free from the directory entry it already looked at.
    #[serde(skip)]
    pub mtime: u64,
    pub children: Vec<FileNode>,
}

#[derive(Serialize, Clone, Debug, serde::Deserialize)]
pub struct SymbolDto {
    pub id: usize,
    pub file: usize,
    pub file_rel: String,
    pub name: String,
    pub kind: String,
    pub line: u32,
    pub end_line: u32,
    pub parent: Option<usize>,
    pub container: String,
    pub ns: String,
    pub signature: String,
    pub modifiers: String,
    pub return_type: String,
    pub base_types: String,
    pub doc: String,
}

pub struct CodeFile {
    pub rel: String,
    pub text: String,
    pub symbols: Vec<usize>,
    /// Declaration ranges, for labelling reference hits.
    decls: Vec<Decl>,
    pub usings: Vec<String>,
    pub namespaces: Vec<String>,
    /// 0 = 项目自己的源码, 1 = 包源码（Library/PackageCache）.
    pub origin: u8,
}

impl CodeFile {
    fn from_cached(f: crate::cache::CachedFile) -> CodeFile {
        CodeFile {
            rel: f.rel,
            text: f.text,
            symbols: f.symbols,
            decls: f.decls,
            usings: f.usings,
            namespaces: f.namespaces,
            origin: f.origin,
        }
    }

    fn to_cached(&self) -> crate::cache::CachedFile {
        crate::cache::CachedFile {
            rel: self.rel.clone(),
            origin: self.origin,
            text: self.text.clone(),
            symbols: self.symbols.clone(),
            decls: self.decls.clone(),
            usings: self.usings.clone(),
            namespaces: self.namespaces.clone(),
        }
    }
}


/// Turn one file's declarations into symbols, appending to `symbols` and
/// returning the ids it owns. Used both when parsing and when restoring a
/// cached index, so the two can never drift apart.
fn project_decls(
    file_idx: usize,
    rel: &str,
    decls: &[Decl],
    symbols: &mut Vec<SymbolDto>,
    by_name: &mut HashMap<String, Vec<usize>>,
) -> Vec<usize> {
    let base = symbols.len();
    let mut ids = Vec::with_capacity(decls.len());
    for (li, decl) in decls.iter().enumerate() {
        let id = base + li;
        symbols.push(SymbolDto {
            id,
            file: file_idx,
            file_rel: rel.to_string(),
            name: decl.name.clone(),
            kind: decl.kind.as_str().to_string(),
            line: decl.line,
            end_line: decl.end_line,
            parent: decl.parent.map(|p| base + p),
            container: decl.container.clone(),
            ns: decl.ns.clone(),
            signature: decl.signature.clone(),
            modifiers: decl.modifiers.clone(),
            return_type: decl.return_type.clone(),
            base_types: decl.base_types.clone(),
            doc: decl.doc.clone(),
        });
        by_name.entry(decl.name.clone()).or_default().push(id);
        ids.push(id);
    }
    ids
}

fn build_by_rel(files: &[CodeFile]) -> HashMap<String, usize> {
    files
        .iter()
        .enumerate()
        .map(|(i, f)| (f.rel.clone(), i))
        .collect()
}

pub struct Project {
    pub root: PathBuf,
    pub name: String,
    pub unity_version: String,
    pub files: Vec<CodeFile>,
    pub symbols: Vec<SymbolDto>,
    by_name: HashMap<String, Vec<usize>>,
    /// `rel` → index in `files`, so opening a file does not scan every one.
    by_rel: HashMap<String, usize>,
    pub tree: Vec<FileNode>,
    pub index_ms: u128,
    pub warnings: Vec<String>,
    /// Package sources live under `Library/PackageCache`, outside the normal
    /// tree walk. Their files are indexed so `F12` reaches ugui/TMP/Timeline
    /// code, but they are reported separately so the explorer stays readable.
    pub package_files: usize,
    total_chars: usize,
    /// True when this index came straight from the on-disk cache.
    pub from_cache: bool,
    /// True when the memory budget cut indexing short — such an index must not
    /// be cached, because it is missing files that do exist.
    truncated: bool,
}

#[derive(Serialize)]
pub struct ProjectInfo {
    pub root: String,
    pub name: String,
    pub unity_version: String,
    pub file_count: usize,
    pub symbol_count: usize,
    pub index_ms: u128,
    pub tree: Vec<FileNode>,
    pub warnings: Vec<String>,
    pub package_files: usize,
    /// True when this session restored the index from disk instead of re-parsing.
    pub from_cache: bool,
}

#[derive(Serialize)]
pub struct HitLine {
    pub line: u32,
    pub col: u32,
    pub text: String,
    pub is_decl: bool,
    pub container: String,
}

#[derive(Serialize)]
pub struct FileHits {
    pub file: usize,
    pub rel: String,
    pub hits: Vec<HitLine>,
}

#[derive(Serialize)]
pub struct SearchResult {
    pub files: Vec<FileHits>,
    pub total: usize,
    pub truncated: bool,
    pub elapsed_ms: u128,
    pub files_scanned: usize,
}

#[derive(Serialize, Clone)]
pub struct Candidate {
    pub symbol: SymbolDto,
    pub score: i32,
    pub reason: String,
}

#[derive(Serialize)]
pub struct DefinitionResult {
    pub word: String,
    pub qualifier: String,
    pub candidates: Vec<Candidate>,
}

#[derive(Default, serde::Deserialize)]
pub struct SearchOpts {
    pub case_sensitive: Option<bool>,
    pub whole_word: Option<bool>,
    pub regex: Option<bool>,
    pub file_glob: Option<String>,
    pub limit: Option<usize>,
}

fn ext_of(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn is_text_file(path: &Path) -> bool {
    TEXT_EXTS.contains(&ext_of(path).as_str())
}

/// Read a text file the way an editor would.
///
/// Unity projects on Chinese Windows contain UTF-16 files with a BOM, and a few
/// files that are simply not valid UTF-8. Refusing to read them is how a file
/// ends up visible in the explorer but missing from the index, so: honour a BOM,
/// otherwise assume UTF-8, and fall back to a lossy decode rather than erroring.
fn read_text_file(path: &Path) -> std::io::Result<String> {
    let bytes = std::fs::read(path)?;
    Ok(decode_text(&bytes))
}

fn decode_text(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let mut units = Vec::with_capacity(bytes.len() / 2);
        for chunk in bytes[2..].chunks_exact(2) {
            units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        return String::from_utf16_lossy(&units);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let mut units = Vec::with_capacity(bytes.len() / 2);
        for chunk in bytes[2..].chunks_exact(2) {
            units.push(u16::from_be_bytes([chunk[0], chunk[1]]));
        }
        return String::from_utf16_lossy(&units);
    }
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF][..]).unwrap_or(bytes);
    match std::str::from_utf8(body) {
        Ok(text) => text.to_string(),
        Err(_) => String::from_utf8_lossy(body).into_owned(),
    }
}

fn read_unity_version(root: &Path) -> String {
    let version_file = root.join("ProjectSettings").join("ProjectVersion.txt");
    if let Ok(text) = read_text_file(&version_file) {
        for line in text.lines() {
            if let Some(v) = line.trim().strip_prefix("m_EditorVersion:") {
                return v.trim().to_string();
            }
        }
    }
    String::new()
}

/// Returns `true` when the walk stopped early because of a depth or file cap —
/// then "this folder looks empty" may simply mean "we gave up looking".
fn walk_inner(
    dir: &Path,
    root: &Path,
    depth: usize,
    out: &mut Vec<FileNode>,
    count: &mut usize,
) -> bool {
    if depth > 32 || *count > MAX_INDEXED_FILES {
        return true;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    let mut items: Vec<_> = entries.flatten().collect();
    items.sort_by_key(|e| {
        let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let name = e.file_name().to_string_lossy().to_ascii_lowercase();
        (!is_dir, name)
    });

    for entry in items {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let Ok(ft) = entry.file_type() else { continue };
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        if ft.is_dir() {
            if SKIP_DIRS.contains(&name.as_str()) || name.starts_with('.') {
                continue;
            }
            let mut children = Vec::new();
            let truncated = walk_inner(&path, root, depth + 1, &mut children, count);
            // Directories holding nothing readable (only art, models, .meta …)
            // are pure noise in a code browser, so drop them entirely — but only
            // when we actually looked inside rather than hitting an index cap.
            if children.is_empty() && !truncated {
                continue;
            }
            out.push(FileNode {
                name,
                rel,
                is_dir: true,
                ext: String::new(),
                size: 0,
                mtime: 0,
                children,
            });
        } else if ft.is_file() {
            if name.ends_with(".meta") || !is_text_file(&path) {
                continue;
            }
            let meta = entry.metadata().ok();
            let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
            if size > MAX_FILE_BYTES {
                continue;
            }
            let mtime = meta.as_ref().and_then(|m| m.modified().ok()).and_then(|t| {
                t.duration_since(std::time::UNIX_EPOCH)
                    .ok()
                    .map(|d| d.as_nanos() as u64)
            });
            *count += 1;
            out.push(FileNode {
                name,
                rel,
                is_dir: false,
                ext: ext_of(&path),
                size,
                mtime: mtime.unwrap_or(0),
                children: Vec::new(),
            });
        }
    }
    false
}

fn collect_code_files(nodes: &[FileNode], out: &mut Vec<FileNode>) {
    for n in nodes {
        if n.is_dir {
            collect_code_files(&n.children, out);
        } else {
            out.push(n.clone());
        }
    }
}

/// Files whose contents get parsed into a symbol table. Everything else in the
/// tree is still indexed as text — the explorer shows it, so search has to find
/// it and the editor has to open it.
fn is_parsed_source(rel: &str) -> bool {
    rel.rsplit_once('.')
        .map(|(_, ext)| ext.eq_ignore_ascii_case("cs"))
        .unwrap_or(false)
}

/// Every `.cs` under `Library/PackageCache`, keyed by `Library/PackageCache/...`.
///
/// `Library` is skipped by the main walk (it is huge and machine-local), yet it
/// is exactly where Unity unpacks the packages a project actually depends on.
fn collect_package_files(root: &Path) -> Vec<(String, PathBuf)> {
    let base = root.join(PACKAGE_CACHE);
    if !base.is_dir() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut stack = vec![base];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            let path = entry.path();
            if ft.is_dir() {
                stack.push(path);
            } else if ft.is_file() {
                let name = entry.file_name().to_string_lossy().to_string();
                if !name.ends_with(".cs") || name.ends_with(".meta") {
                    continue;
                }
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                if size > MAX_FILE_BYTES {
                    continue;
                }
                let rel = path
                    .strip_prefix(root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .replace('\\', "/");
                out.push((rel, path));
            }
            if out.len() > MAX_INDEXED_FILES {
                return out;
            }
        }
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out
}

/// Read + parse one C# file into the project tables.
#[allow(clippy::too_many_arguments)]
fn ingest(
    root: &Path,
    rel: &str,
    abs: &Path,
    origin: u8,
    files: &mut Vec<CodeFile>,
    symbols: &mut Vec<SymbolDto>,
    by_name: &mut HashMap<String, Vec<usize>>,
    warnings: &mut Vec<String>,
    total_chars: &mut usize,
) -> bool {
    let text = match read_text_file(abs) {
        Ok(t) => t,
        Err(_) => {
            warnings.push(format!("无法读取 {}", rel));
            return false;
        }
    };
    *total_chars += text.len();
    if *total_chars > MAX_TOTAL_CHARS {
        warnings.push("项目源码超过内存预算，后续文件未索引。".to_string());
        return false;
    }

    let file_idx = files.len();
    // Only C# carries a symbol table. Every other readable file is indexed for
    // its text alone, so search and the editor treat it exactly like code —
    // the explorer shows it, so it must be openable and findable.
    let mut parsed = if is_parsed_source(rel) {
        csharp::parse(&text)
    } else {
        csharp::FileSymbols::default()
    };
    let file_symbol_ids = project_decls(file_idx, rel, &parsed.decls, symbols, by_name);
    let usings = std::mem::take(&mut parsed.usings);
    let namespaces = std::mem::take(&mut parsed.namespaces);
    files.push(CodeFile {
        rel: rel.to_string(),
        text,
        symbols: file_symbol_ids,
        decls: parsed.decls,
        usings,
        namespaces,
        origin,
    });
    let _ = root;
    true
}

impl Project {
    pub fn load(root: &Path) -> Result<Project, String> {
        let started = Instant::now();
        if !root.join("Assets").is_dir() {
            return Err(format!(
                "这不是 Unity 项目：{} 下找不到 Assets/ 目录。",
                root.display()
            ));
        }
        let unity_version = read_unity_version(root);

        let mut tree = Vec::new();
        let mut count = 0usize;
        walk_inner(root, root, 0, &mut tree, &mut count);
        tree.sort_by_key(|n| {
            let rank = match n.name.as_str() {
                "Assets" => 0,
                "Packages" => 1,
                "ProjectSettings" => 3,
                _ => 2,
            };
            (rank, n.name.to_ascii_lowercase())
        });

        let mut code_nodes = Vec::new();
        collect_code_files(&tree, &mut code_nodes);

        // The walk already told us every indexed file's size and modification
        // time, so noticing "nothing changed since last time" costs nothing.
        let sigs: Vec<cache::FileSig> = code_nodes
            .iter()
            .map(|n| cache::FileSig {
                rel: n.rel.clone(),
                size: n.size,
                mtime: n.mtime,
            })
            .collect();
        let fingerprint = cache::fingerprint(&sigs);
        let cached = cache::load(root, fingerprint);
        let from_cache = cached.is_some();

        let mut files: Vec<CodeFile> = Vec::with_capacity(code_nodes.len());
        let mut symbols: Vec<SymbolDto> = Vec::new();
        let mut by_name: HashMap<String, Vec<usize>> = HashMap::new();
        let mut warnings: Vec<String> = Vec::new();
        let mut total_chars = 0usize;

        if let Some(hit) = cached {
            total_chars = hit.total_chars;
            warnings = hit.warnings;
            files = hit.files.into_iter().map(CodeFile::from_cached).collect();
            // Symbols are a projection of the cached declarations: rebuild them
            // instead of paying 97 MB of duplicated cache to store them twice.
            for i in 0..files.len() {
                let ids = {
                    let f = &files[i];
                    project_decls(i, &f.rel, &f.decls, &mut symbols, &mut by_name)
                };
                files[i].symbols = ids;
            }
            let package_files = hit.package_files;
            return Ok(Project {
                root: root.to_path_buf(),
                name: root
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "Unity 项目".to_string()),
                unity_version,
                by_rel: build_by_rel(&files),
                files,
                symbols,
                by_name,
                tree,
                index_ms: started.elapsed().as_millis(),
                warnings,
                package_files,
                total_chars,
                from_cache: true,
                truncated: false,
            });
        }

        for node in code_nodes.iter() {
            let abs = root.join(&node.rel);
            let ok = ingest(
                root,
                &node.rel,
                &abs,
                0,
                &mut files,
                &mut symbols,
                &mut by_name,
                &mut warnings,
                &mut total_chars,
            );
            if !ok && total_chars > MAX_TOTAL_CHARS {
                break;
            }
        }

        let name = root
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Unity 项目".to_string());

        let truncated = total_chars > MAX_TOTAL_CHARS;
        Ok(Project {
            root: root.to_path_buf(),
            name,
            unity_version,
            by_rel: build_by_rel(&files),
            files,
            symbols,
            by_name,
            tree,
            index_ms: started.elapsed().as_millis(),
            warnings,
            package_files: 0,
            total_chars,
            from_cache,
            truncated,
        })
    }

    /// `Library/PackageCache` sources.
    ///
    /// Kept separate from `load` so the project opens in well under a second:
    /// the caller runs this right after the editor is usable. Returns how many
    /// files *this call* added: `0` means they were already indexed (or restored
    /// from the cache), and the caller can skip refreshing its copy.
    pub fn index_packages(&mut self) -> usize {
        if self.package_files > 0 {
            return 0;
        }
        let collected = collect_package_files(&self.root);
        if collected.is_empty() {
            self.save_cache();
            return 0;
        }
        let root = self.root.clone();
        let mut added = 0usize;
        for (rel, abs) in collected.iter() {
            if self.total_chars > MAX_TOTAL_CHARS {
                self.warnings
                    .push("包源码超过内存预算，后续文件未索引。".to_string());
                break;
            }
            if ingest(
                &root,
                rel,
                abs,
                1,
                &mut self.files,
                &mut self.symbols,
                &mut self.by_name,
                &mut self.warnings,
                &mut self.total_chars,
            ) {
                added += 1;
            }
        }
        self.package_files = added;
        self.by_rel = build_by_rel(&self.files);
        self.save_cache();
        added
    }

    /// Persist the finished index so the next launch skips walking, reading and
    /// parsing every file. Called once the project is fully indexed (package
    /// sources included), because a half-indexed cache would be wrong.
    fn save_cache(&self) {
        if self.truncated {
            return;
        }
        let index = cache::CachedIndex {
            version: cache::CACHE_VERSION,
            fingerprint: self.fingerprint(),
            files: self.files.iter().map(|f| f.to_cached()).collect(),
            warnings: self.warnings.clone(),
            total_chars: self.total_chars,
            package_files: self.package_files,
        };
        cache::save(&self.root, &index);
    }

    /// Fingerprint of the project's own sources, recomputed from the tree the
    /// walk produced — identical to what a fresh `load` will compute.
    fn fingerprint(&self) -> u64 {
        let mut code_nodes = Vec::new();
        collect_code_files(&self.tree, &mut code_nodes);
        let sigs: Vec<cache::FileSig> = code_nodes
            .iter()
            .map(|n| cache::FileSig {
                rel: n.rel.clone(),
                size: n.size,
                mtime: n.mtime,
            })
            .collect();
        cache::fingerprint(&sigs)
    }

    pub fn info(&self) -> ProjectInfo {
        ProjectInfo {
            root: self.root.to_string_lossy().replace('\\', "/"),
            name: self.name.clone(),
            unity_version: self.unity_version.clone(),
            file_count: self.files.len(),
            symbol_count: self.symbols.len(),
            index_ms: self.index_ms,
            tree: self.tree.clone(),
            warnings: self.warnings.clone(),
            package_files: self.package_files,
            from_cache: self.from_cache,
        }
    }

    pub fn file_index(&self, rel: &str) -> Option<usize> {
        self.by_rel.get(rel).copied()
    }

    /// Text of a file for display.
    ///
    /// Files the index parsed (C#) are served from memory. Everything else in
    /// the tree — `.shader`, `.hlsl`, `.json`, `.md`, … — is listed because it is
    /// readable, so it is read from disk on demand instead of being refused.
    pub fn file_text(&self, rel: &str) -> Result<(Option<usize>, String), String> {
        if let Some(idx) = self.file_index(rel) {
            return Ok((Some(idx), self.files[idx].text.clone()));
        }
        let path = self.root.join(rel);
        match read_text_file(&path) {
            Ok(text) => Ok((None, text)),
            Err(e) => Err(format!("无法读取 {rel}：{e}")),
        }
    }

    pub fn file_symbols(&self, rel: &str) -> Vec<SymbolDto> {
        self.files
            .iter()
            .find(|f| f.rel == rel)
            .map(|f| {
                f.symbols
                    .iter()
                    .filter_map(|i| self.symbols.get(*i).cloned())
                    .collect()
            })
            .unwrap_or_default()
    }

    fn symbols_for_name(&self, name: &str) -> &[usize] {
        self.by_name.get(name).map(|v| v.as_slice()).unwrap_or(&[])
    }

    /// Symbols matching `query`, best first — the data behind "转到符号".
    ///
    /// The whole symbol table is far too large to hand to the UI on every
    /// launch (a big Unity project is 300k+ symbols, ~120 MB of JSON), so the
    /// palette asks for the page it is about to show instead.
    pub fn find_symbols(&self, query: &str, limit: usize) -> Vec<SymbolDto> {
        let needle = query.trim().to_lowercase();
        let limit = limit.clamp(1, 500);
        let is_type = |kind: &str| {
            matches!(kind, "class" | "struct" | "interface" | "enum" | "record" | "delegate" | "namespace")
        };
        // Package sources are indexed too; they should never crowd out the code
        // the user is actually working on.
        let is_package = |rel: &str| -> bool {
            self.files
                .get(self.by_rel.get(rel).copied().unwrap_or(usize::MAX))
                .map(|f| f.origin != 0)
                .unwrap_or(false)
        };

        let mut hits: Vec<(i32, &SymbolDto)> = Vec::new();
        for s in &self.symbols {
            let name = s.name.to_lowercase();
            let score = if needle.is_empty() {
                // No query yet: lead with the project's own types, shallow first,
                // instead of whatever alphabetically-sorted third-party class
                // happens to live in `Assets/ThirdParty/.../crypto/...`.
                if !is_type(&s.kind) {
                    continue;
                }
                let depth = s.file_rel.matches('/').count() as i32;
                60 - depth.min(40) - if is_package(&s.file_rel) { 25 } else { 0 }
            } else if name == needle {
                100
            } else if name.starts_with(&needle) {
                70
            } else if name.contains(&needle) {
                40
            } else if s.container.to_lowercase().contains(&needle)
                || s.ns.to_lowercase().contains(&needle)
            {
                15
            } else {
                continue;
            };
            hits.push((score + if is_type(&s.kind) { 5 } else { 0 }, s));
        }
        // Stable, and types win ties so the list reads like an outline.
        hits.sort_by(|a, b| {
            b.0.cmp(&a.0)
                .then_with(|| a.1.name.len().cmp(&b.1.name.len()))
                .then_with(|| a.1.name.cmp(&b.1.name))
                .then_with(|| a.1.file_rel.cmp(&b.1.file_rel))
        });
        hits.into_iter().take(limit).map(|(_, s)| s.clone()).collect()
    }

    /// Word at a position plus the dotted qualifier in front of it (`A.B.` → `A.B`).
    pub fn word_at(&self, rel: &str, line: u32, col: u32) -> Option<(String, String)> {
        let file = self.files.get(self.file_index(rel)?)?;
        let raw = file.text.lines().nth(line.saturating_sub(1) as usize)?;
        let chars: Vec<char> = raw.chars().collect();
        if chars.is_empty() {
            return None;
        }
        let is_word = |c: char| c == '_' || c.is_alphanumeric();
        let mut at = (col.saturating_sub(1) as usize).min(chars.len() - 1);
        if !is_word(chars[at]) {
            if at > 0 && is_word(chars[at - 1]) {
                at -= 1;
            } else {
                return None;
            }
        }
        let mut start = at;
        while start > 0 && is_word(chars[start - 1]) {
            start -= 1;
        }
        let mut end = at;
        while end + 1 < chars.len() && is_word(chars[end + 1]) {
            end += 1;
        }
        let word: String = chars[start..=end].iter().collect();

        let mut q = start;
        let mut quals: Vec<String> = Vec::new();
        loop {
            let mut k = q;
            while k > 0 && chars[k - 1].is_whitespace() {
                k -= 1;
            }
            if k == 0 || chars[k - 1] != '.' {
                break;
            }
            k -= 1;
            while k > 0 && chars[k - 1].is_whitespace() {
                k -= 1;
            }
            let e2 = k;
            while k > 0 && is_word(chars[k - 1]) {
                k -= 1;
            }
            if k == e2 {
                break;
            }
            quals.push(chars[k..e2].iter().collect());
            q = k;
        }
        quals.reverse();
        Some((word, quals.join(".")))
    }

    pub fn definition(&self, rel: &str, line: u32, col: u32) -> DefinitionResult {
        let empty = DefinitionResult {
            word: String::new(),
            qualifier: String::new(),
            candidates: Vec::new(),
        };
        let Some((word, qualifier)) = self.word_at(rel, line, col) else {
            return empty;
        };
        let from_file = self.file_index(rel);
        let from_ns = from_file
            .and_then(|f| self.files.get(f))
            .and_then(|f| f.namespaces.first().cloned())
            .unwrap_or_default();
        let usings: Vec<String> = from_file
            .and_then(|f| self.files.get(f))
            .map(|f| f.usings.clone())
            .unwrap_or_default();

        let call_hint = from_file
            .and_then(|f| self.files.get(f))
            .and_then(|f| f.text.lines().nth(line.saturating_sub(1) as usize))
            .map(|l| {
                let after: String = l
                    .chars()
                    .skip(col.saturating_sub(1) as usize + word.chars().count())
                    .collect();
                after.trim_start().starts_with('(')
            })
            .unwrap_or(false);

        let mut candidates: Vec<Candidate> = Vec::new();
        for &id in self.symbols_for_name(&word) {
            let s = &self.symbols[id];
            let mut score = 0i32;
            let mut reasons: Vec<&str> = Vec::new();
            if Some(s.file) == from_file {
                score += 40;
                reasons.push("同文件");
            }
            if !from_ns.is_empty() && s.ns == from_ns {
                score += 20;
                reasons.push("同命名空间");
            }
            if !qualifier.is_empty() {
                let last_q = qualifier.rsplit('.').next().unwrap_or("");
                if s.container == last_q || s.container.ends_with(&format!(".{}", last_q)) {
                    score += 25;
                    reasons.push("容器匹配");
                }
            }
            if call_hint
                && matches!(
                    s.kind.as_str(),
                    "method" | "constructor" | "delegate" | "operator"
                )
            {
                score += 15;
                reasons.push("调用处");
            }
            if !call_hint
                && matches!(
                    s.kind.as_str(),
                    "class" | "struct" | "interface" | "enum" | "record" | "delegate"
                )
            {
                score += 8;
            }
            if s.modifiers.contains("public") {
                score += 4;
            }
            // A namespace the file actually imports beats an unrelated twin.
            // Without this, `Image` resolves to the Visual Studio plugin's
            // editor helper before `UnityEngine.UI.Image`.
            if !s.ns.is_empty() && usings.iter().any(|u| u == &s.ns) {
                score += 30;
                reasons.push("using");
            }
            if s.line == line && Some(s.file) == from_file {
                score += 30;
                reasons.push("此处声明");
            }
            candidates.push(Candidate {
                symbol: s.clone(),
                score,
                reason: reasons.join(" · "),
            });
        }
        candidates.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| a.symbol.file_rel.cmp(&b.symbol.file_rel))
                .then_with(|| a.symbol.line.cmp(&b.symbol.line))
        });
        DefinitionResult {
            word,
            qualifier,
            candidates,
        }
    }

    pub fn references(&self, rel: &str, line: u32, col: u32, limit: usize) -> SearchResult {
        let started = Instant::now();
        let empty = SearchResult {
            files: vec![],
            total: 0,
            truncated: false,
            elapsed_ms: 0,
            files_scanned: 0,
        };
        let Some((word, _)) = self.word_at(rel, line, col) else {
            return empty;
        };
        if word.len() < 1 {
            return empty;
        }
        let needle: Vec<char> = word.chars().collect();
        let is_word = |c: char| c == '_' || c.is_alphanumeric();
        let from_file = self.file_index(rel);
        let mut results: Vec<FileHits> = Vec::new();
        let mut total = 0usize;
        let mut truncated = false;
        let mut files_scanned = 0usize;

        let mut order: Vec<usize> = (0..self.files.len()).collect();
        if let Some(fi) = from_file {
            order.retain(|i| *i != fi);
            order.insert(0, fi);
        }

        'files: for fi in order {
            let file = &self.files[fi];
            files_scanned += 1;
            if !file.text.contains(word.as_str()) {
                continue;
            }
            let mut hits: Vec<HitLine> = Vec::new();
            for (ln, text) in file.text.lines().enumerate() {
                if !text.contains(word.as_str()) {
                    continue;
                }
                let chars: Vec<char> = text.chars().collect();
                let mut i = 0usize;
                while i + needle.len() <= chars.len() {
                    if chars[i..i + needle.len()] == needle[..] {
                        let before_ok = i == 0 || !is_word(chars[i - 1]);
                        let after = i + needle.len();
                        let after_ok = after >= chars.len() || !is_word(chars[after]);
                        if before_ok && after_ok {
                            let line_no = ln as u32 + 1;
                            let is_decl = file
                                .decls
                                .iter()
                                .any(|d| d.line == line_no && d.name == word);
                            let container = csharp::enclosing(&file.decls, line_no)
                                .map(|li| {
                                    let d = &file.decls[li];
                                    format!("{} {}", d.kind.as_str(), d.name)
                                })
                                .unwrap_or_default();
                            hits.push(HitLine {
                                line: line_no,
                                col: i as u32 + 1,
                                text: text.trim().chars().take(200).collect(),
                                is_decl,
                                container,
                            });
                            total += 1;
                            if total >= limit {
                                truncated = true;
                                break;
                            }
                        }
                        i += needle.len();
                    } else {
                        i += 1;
                    }
                }
                if truncated {
                    break;
                }
            }
            if !hits.is_empty() {
                results.push(FileHits {
                    file: fi,
                    rel: file.rel.clone(),
                    hits,
                });
            }
            if truncated {
                break 'files;
            }
        }

        SearchResult {
            files: results,
            total,
            truncated,
            elapsed_ms: started.elapsed().as_millis(),
            files_scanned,
        }
    }

    pub fn search(&self, query: &str, opts: &SearchOpts) -> Result<SearchResult, String> {
        let started = Instant::now();
        if query.trim().is_empty() {
            return Ok(SearchResult {
                files: vec![],
                total: 0,
                truncated: false,
                elapsed_ms: 0,
                files_scanned: 0,
            });
        }
        let limit = opts.limit.unwrap_or(2000).clamp(1, 20_000);
        let matcher = build_matcher(query, opts)?;
        let glob = opts
            .file_glob
            .as_ref()
            .map(|g| g.to_ascii_lowercase())
            .filter(|g| !g.trim().is_empty());
        let mut results = Vec::new();
        let mut total = 0usize;
        let mut truncated = false;

        for (fi, file) in self.files.iter().enumerate() {
            if let Some(g) = glob.as_ref() {
                if !file.rel.to_ascii_lowercase().contains(g) {
                    continue;
                }
            }
            if !matcher.may_contain(&file.text) {
                continue;
            }
            let mut hits = Vec::new();
            for (ln, text) in file.text.lines().enumerate() {
                for start in matcher.matches(text) {
                    hits.push(HitLine {
                        line: ln as u32 + 1,
                        col: start as u32 + 1,
                        text: text.trim().chars().take(200).collect(),
                        is_decl: false,
                        container: String::new(),
                    });
                    total += 1;
                    if total >= limit {
                        truncated = true;
                        break;
                    }
                }
                if truncated {
                    break;
                }
            }
            if !hits.is_empty() {
                results.push(FileHits {
                    file: fi,
                    rel: file.rel.clone(),
                    hits,
                });
            }
            if truncated {
                break;
            }
        }

        Ok(SearchResult {
            files: results,
            total,
            truncated,
            elapsed_ms: started.elapsed().as_millis(),
            files_scanned: self.files.len(),
        })
    }
}

enum Matcher {
    Literal(String),
    LiteralCi(String),
    Regex(regex::Regex),
}

impl Matcher {
    /// Cheap pre-filter before scanning line by line.
    fn may_contain(&self, hay: &str) -> bool {
        match self {
            Matcher::Literal(n) => hay.contains(n.as_str()),
            Matcher::LiteralCi(n) => hay.to_ascii_lowercase().contains(&n.to_ascii_lowercase()),
            Matcher::Regex(_) => true,
        }
    }

    /// Byte offsets of each match on one line.
    fn matches(&self, line: &str) -> Vec<usize> {
        match self {
            Matcher::Literal(n) => line.match_indices(n.as_str()).map(|(i, _)| i).collect(),
            Matcher::LiteralCi(n) => {
                let lower = line.to_ascii_lowercase();
                let needle = n.to_ascii_lowercase();
                lower.match_indices(&needle).map(|(i, _)| i).collect()
            }
            Matcher::Regex(re) => re
                .find_iter(line)
                .filter(|m| m.end() > m.start())
                .map(|m| m.start())
                .collect(),
        }
    }
}

fn build_matcher(query: &str, opts: &SearchOpts) -> Result<Matcher, String> {
    let case_insensitive = !opts.case_sensitive.unwrap_or(false);
    if opts.regex.unwrap_or(false) {
        let pattern = if opts.whole_word.unwrap_or(false) {
            format!(r"\b(?:{})\b", query)
        } else {
            query.to_string()
        };
        return regex::RegexBuilder::new(&pattern)
            .case_insensitive(case_insensitive)
            .size_limit(4 * 1024 * 1024)
            .build()
            .map(Matcher::Regex)
            .map_err(|e| format!("正则表达式无效：{e}"));
    }
    if opts.whole_word.unwrap_or(false) {
        let pattern = format!(r"\b{}\b", regex::escape(query));
        return regex::RegexBuilder::new(&pattern)
            .case_insensitive(case_insensitive)
            .size_limit(4 * 1024 * 1024)
            .build()
            .map(Matcher::Regex)
            .map_err(|e| e.to_string());
    }
    Ok(if case_insensitive {
        Matcher::LiteralCi(query.to_string())
    } else {
        Matcher::Literal(query.to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matcher_literal_and_ci() {
        let opts = SearchOpts::default();
        let m = build_matcher("Hero", &opts).unwrap();
        assert_eq!(m.matches("hero Hero HERO").len(), 3);
        let m = build_matcher("Hero", &SearchOpts { case_sensitive: Some(true), ..Default::default() }).unwrap();
        assert_eq!(m.matches("hero Hero HERO").len(), 1);
    }

    #[test]
    fn matcher_whole_word() {
        let m = build_matcher("hp", &SearchOpts { whole_word: Some(true), ..Default::default() }).unwrap();
        assert_eq!(m.matches("hp hpx xhp hp_ hp").len(), 2);
        let m = build_matcher("hp", &SearchOpts::default()).unwrap();
        assert_eq!(m.matches("hp hpx xhp").len(), 3);
    }

    /// A code browser should not list folders that hold nothing it can show:
    /// an art folder full of .png/.fbx/.meta is only noise.
    #[test]
    fn tree_drops_directories_without_readable_files() {
        let root = std::env::temp_dir().join(format!("miniide-tree-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("Assets/Scripts/Nested")).unwrap();
        std::fs::create_dir_all(root.join("Assets/Art/Textures")).unwrap();
        std::fs::create_dir_all(root.join("Assets/Art/Mixed")).unwrap();
        std::fs::write(root.join("Assets/Scripts/Nested/Deep.cs"), "class Deep {}").unwrap();
        std::fs::write(root.join("Assets/Art/Textures/sky.png"), [0u8, 1, 2]).unwrap();
        std::fs::write(root.join("Assets/Art/Textures/sky.png.meta"), "guid: 1").unwrap();
        std::fs::write(root.join("Assets/Art/Mixed/theme.json"), "{}").unwrap();

        let mut tree = Vec::new();
        let mut count = 0usize;
        walk_inner(&root, &root, 0, &mut tree, &mut count);
        let _ = std::fs::remove_dir_all(&root);

        fn names(nodes: &[FileNode], prefix: &str, out: &mut Vec<String>) {
            for n in nodes {
                let p = if prefix.is_empty() { n.name.clone() } else { format!("{prefix}/{}", n.name) };
                if n.is_dir {
                    names(&n.children, &p, out);
                } else {
                    out.push(p);
                }
            }
        }
        let mut found_any_empty = Vec::new();
        fn collect_empty(nodes: &[FileNode], prefix: &str, out: &mut Vec<String>) {
            for n in nodes {
                let p = if prefix.is_empty() { n.name.clone() } else { format!("{prefix}/{}", n.name) };
                if n.is_dir {
                    if n.children.is_empty() {
                        out.push(p);
                    } else {
                        collect_empty(&n.children, &p, out);
                    }
                }
            }
        }
        collect_empty(&tree, "", &mut found_any_empty);
        assert!(found_any_empty.is_empty(), "不应出现空目录: {found_any_empty:?}");

        let mut files = Vec::new();
        names(&tree, "", &mut files);
        assert!(files.iter().any(|f| f == "Assets/Scripts/Nested/Deep.cs"));
        assert!(files.iter().any(|f| f == "Assets/Art/Mixed/theme.json"));
    }

    /// Everything the explorer shows must be indexed: openable *and* findable.
    /// A shader has no C# symbols, but its text still belongs in the index.
    #[test]
    fn text_files_are_indexed_even_without_symbols() {
        let root = std::env::temp_dir().join(format!("miniide-shader-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("Assets/Shaders")).unwrap();
        std::fs::create_dir_all(root.join("ProjectSettings")).unwrap();
        std::fs::write(
            root.join("ProjectSettings/ProjectVersion.txt"),
            "m_EditorVersion: 2022.3.62f3c1\n",
        )
        .unwrap();
        std::fs::write(
            root.join("Assets/Shaders/Sky.shader"),
            "Shader \"Sky\" { SubShader { Pass { } } }\n",
        )
        .unwrap();

        crate::cache::invalidate(&root);
        let p = Project::load(&root).unwrap();

        // Indexed like any other text file...
        assert!(p.file_index("Assets/Shaders/Sky.shader").is_some());
        let (idx, text) = p.file_text("Assets/Shaders/Sky.shader").unwrap();
        assert!(idx.is_some());
        assert!(text.contains("SubShader"));
        // ...with no symbols, because it is not C#.
        assert!(p.file_symbols("Assets/Shaders/Sky.shader").is_empty());
        assert!(p.symbols.is_empty());

        // And it is searchable: that is the point of indexing it.
        let hits = p.search("SubShader", &SearchOpts::default()).unwrap();
        assert!(hits.files.iter().any(|f| f.rel == "Assets/Shaders/Sky.shader"));

        let _ = std::fs::remove_dir_all(&root);
    }

    /// The on-disk cache must round-trip a project exactly, and notice edits.
    #[test]
    fn index_cache_round_trips_and_reacts_to_edits() {
        let root = std::env::temp_dir().join(format!("miniide-cache-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("Assets/Scripts")).unwrap();
        std::fs::create_dir_all(root.join("ProjectSettings")).unwrap();
        std::fs::write(
            root.join("ProjectSettings/ProjectVersion.txt"),
            "m_EditorVersion: 2022.3.62f3c1\n",
        )
        .unwrap();
        let file = root.join("Assets/Scripts/Hero.cs");
        std::fs::write(&file, "namespace Game { public class Hero { public int Hp; } }").unwrap();

        crate::cache::invalidate(&root);
        let mut cold = Project::load(&root).unwrap();
        assert!(!cold.from_cache);
        cold.index_packages();

        let warm = Project::load(&root).unwrap();
        assert!(warm.from_cache, "第二次加载应命中缓存");
        assert_eq!(warm.files.len(), cold.files.len());
        assert_eq!(warm.symbols.len(), cold.symbols.len());
        assert_eq!(warm.symbols[0].name, cold.symbols[0].name);
        assert_eq!(warm.symbols[0].file_rel, cold.symbols[0].file_rel);
        assert_eq!(warm.file_text("Assets/Scripts/Hero.cs").unwrap().1, cold.file_text("Assets/Scripts/Hero.cs").unwrap().1);

        // Editing a file must invalidate it: the cached text would be stale.
        std::fs::write(&file, "namespace Game { public class Hero { public int Hp; public int Mp; } }").unwrap();
        let after = Project::load(&root).unwrap();
        assert!(!after.from_cache, "改动后必须重建索引");
        assert!(after.symbols.len() > cold.symbols.len());

        crate::cache::invalidate(&root);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The explorer and the index must agree: every file the tree shows is
    /// indexed, and nothing else is. Otherwise a visible file can be "not found".
    #[test]
    fn every_tree_file_is_indexed() {
        let root = std::env::temp_dir().join(format!("miniide-consistency-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("Assets/Scripts")).unwrap();
        std::fs::create_dir_all(root.join("Assets/Shaders")).unwrap();
        std::fs::create_dir_all(root.join("Assets/Data")).unwrap();
        std::fs::create_dir_all(root.join("ProjectSettings")).unwrap();
        std::fs::write(root.join("ProjectSettings/ProjectVersion.txt"), "m_EditorVersion: 2022.3.62f3c1\n").unwrap();
        std::fs::write(root.join("Assets/Scripts/Hero.cs"), "class Hero {}").unwrap();
        std::fs::write(root.join("Assets/Shaders/Sky.shader"), "Shader \"Sky\" {}").unwrap();
        std::fs::write(root.join("Assets/Data/table.json"), "{\"hp\": 1}").unwrap();
        std::fs::write(root.join("Assets/Data/notes.md"), "# notes").unwrap();
        std::fs::write(root.join("Assets/Data/skip.png"), [0u8, 1, 2]).unwrap();

        crate::cache::invalidate(&root);
        let p = Project::load(&root).unwrap();

        fn leaves(nodes: &[FileNode], out: &mut Vec<String>) {
            for n in nodes {
                if n.is_dir {
                    leaves(&n.children, out);
                } else {
                    out.push(n.rel.clone());
                }
            }
        }
        let mut in_tree = Vec::new();
        leaves(&p.tree, &mut in_tree);
        in_tree.sort();

        let mut indexed: Vec<String> = p.files.iter().map(|f| f.rel.clone()).collect();
        indexed.sort();

        assert_eq!(in_tree, indexed, "资源管理器列出的文件必须全部在索引里");

        let _ = std::fs::remove_dir_all(&root);
    }

    /// Unity projects on Chinese Windows hold UTF-16 files. Refusing them is how
    /// a file ends up listed in the explorer but missing from the index.
    #[test]
    fn text_files_decode_whatever_encoding_they_use() {
        let utf16le = [&[0xFFu8, 0xFE][..], &"class Hero { }".encode_utf16().flat_map(|u| u.to_le_bytes()).collect::<Vec<u8>>()].concat();
        assert_eq!(decode_text(&utf16le), "class Hero { }");

        let utf16be = [&[0xFEu8, 0xFF][..], &"class Hero { }".encode_utf16().flat_map(|u| u.to_be_bytes()).collect::<Vec<u8>>()].concat();
        assert_eq!(decode_text(&utf16be), "class Hero { }");

        let utf8_bom = [&[0xEFu8, 0xBB, 0xBF][..], b"class Hero { }".as_slice()].concat();
        assert_eq!(decode_text(&utf8_bom), "class Hero { }");

        // Neither UTF-8 nor BOM'd: still readable, just with replacement chars.
        assert!(decode_text(&[0x63, 0xFF, 0x64]).contains('c'));
    }
}
