//! Unity engine API pages.
//!
//! The engine ships as compiled DLLs: there is no C# source for `Transform`,
//! `GameObject` or `Vector3` anywhere on disk. What Unity does ship is the
//! generated `<assembly>.xml` documentation next to those DLLs. This module
//! turns that documentation into a readable page, clearly labelled as API
//! documentation rather than pretending to be source.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct Member {
    pub name: String,
    /// `T`/`M`/`P`/`F`/`E` from the XML id, mapped to a word.
    pub kind: String,
    pub summary: String,
    /// Unity writes one XML entry per overload; keep the count for the page.
    pub overloads: usize,
}

#[derive(Clone, Debug)]
pub struct TypeDoc {
    pub full_name: String,
    pub name: String,
    pub namespace: String,
    pub assembly: String,
    pub summary: String,
    pub members: Vec<Member>,
}

impl TypeDoc {
    /// The XML docs never say whether a type is a class, struct or interface,
    /// so the page uses the neutral keyword instead of guessing wrong.
    fn kind_word(&self) -> &'static str {
        "type"
    }
}

fn kind_word(prefix: char) -> &'static str {
    match prefix {
        'T' => "类型",
        'M' => "方法",
        'P' => "属性",
        'F' => "字段",
        'E' => "事件",
        _ => "成员",
    }
}

/// Strip the XML tags Unity puts inside `<summary>`, keeping the prose.
fn clean_summary(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut depth = 0usize;
    let mut chars = raw.chars().peekable();
    let mut seen_tag = String::new();
    while let Some(c) = chars.next() {
        match c {
            '<' => {
                seen_tag.clear();
                for t in chars.by_ref() {
                    if t == '>' {
                        break;
                    }
                    seen_tag.push(t);
                }
                let tag = seen_tag.trim();
                if tag.starts_with("/") {
                    depth = depth.saturating_sub(1);
                    if tag.starts_with("/para") || tag.starts_with("/p") {
                        out.push(' ');
                    }
                } else {
                    depth += 1;
                }
            }
            _ => {
                let _ = depth;
                out.push(c);
            }
        }
    }
    let mut s = out
        .replace("\r", " ")
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    while s.contains("  ") {
        s = s.replace("  ", " ");
    }
    s.trim().to_string()
}

/// Split `M:UnityEngine.Vector3.Distance(System.Single,System.Single)` into
/// `(owner_full_name, member_name)`.
fn split_member_id(id: &str) -> Option<(char, String, String)> {
    let mut chars = id.chars();
    let prefix = chars.next()?;
    if chars.next()? != ':' {
        return None;
    }
    let rest = chars.as_str();
    // Drop the parameter list: `Distance(System.Single,System.Single)`.
    let rest = match rest.find('(') {
        Some(i) => &rest[..i],
        None => rest,
    };
    let rest = rest.trim();
    let idx = rest.rfind('.')?;
    let (owner, member) = rest.split_at(idx);
    let member = member.trim_start_matches('.');
    let owner = owner.to_string();
    if owner.is_empty() || member.is_empty() {
        return None;
    }
    // `T:UnityEngine.Transform` declares the type itself, so the owner *is*
    // the full name and the member is just its short name.
    if prefix == 'T' {
        let full = format!("{}.{}", owner, member);
        return Some((prefix, full, member.to_string()));
    }
    Some((prefix, owner, member.to_string()))
}

/// Parse one Unity documentation XML file into `(type name, TypeDoc)`.
fn parse_doc_file(path: &Path, assembly: &str, out: &mut HashMap<String, TypeDoc>) {
    let Ok(text) = std::fs::read_to_string(path) else {
        return;
    };
    let mut current: Option<(char, String, String, String)> = None; // prefix, id, summary buffer, in_summary
    let mut pending: Vec<(char, String, String)> = Vec::new();

    for line in text.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("<member name=\"") {
            if let Some(end) = rest.find('"') {
                let id = &rest[..end];
                let prefix = id.chars().next().unwrap_or('T');
                current = Some((prefix, id.to_string(), String::new(), String::new()));
                continue;
            }
        }
        if let Some(cur) = current.as_mut() {
            if t == "<summary>" {
                cur.3 = String::from("S");
                continue;
            }
            if t == "</summary>" {
                cur.3.clear();
                continue;
            }
            if !cur.3.is_empty() {
                cur.2.push_str(t);
                cur.2.push('\n');
                continue;
            }
            if t == "</member>" {
                pending.push((cur.0, cur.1.clone(), clean_summary(&cur.2)));
                current = None;
            }
        }
    }

    for (prefix, id, summary) in pending {
        let Some((p, owner, member)) = split_member_id(&id) else {
            continue;
        };
        let entry = out.entry(owner.clone()).or_insert_with(|| {
            let namespace = match owner.rfind('.') {
                Some(i) => owner[..i].to_string(),
                None => String::new(),
            };
            let name = match owner.rfind('.') {
                Some(i) => owner[i + 1..].to_string(),
                None => owner.clone(),
            };
            TypeDoc {
                full_name: owner.clone(),
                name,
                namespace,
                assembly: assembly.to_string(),
                summary: String::new(),
                members: Vec::new(),
            }
        });
        if p == 'T' {
            if entry.summary.is_empty() {
                entry.summary = summary;
            }
        } else {
            // Every overload is its own XML entry, so the same name repeats with
            // near-identical docs. Show each name once and note the count.
            let kind = kind_word(prefix).to_string();
            if let Some(existing) = entry
                .members
                .iter_mut()
                .find(|m| m.name == member && m.kind == kind)
            {
                existing.overloads += 1;
            } else {
                entry.members.push(Member {
                    name: member,
                    kind,
                    summary,
                    overloads: 1,
                });
            }
        }
    }
}

fn hub_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for key in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Ok(pf) = std::env::var(key) {
            roots.push(PathBuf::from(pf).join("Unity").join("Hub").join("Editor"));
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        roots.push(PathBuf::from(local).join("Programs").join("Unity Hub").join("Editor"));
    }
    // Manual installs people commonly use.
    for drive in ["C:", "D:", "E:"] {
        roots.push(PathBuf::from(format!("{drive}/Software")));
        roots.push(PathBuf::from(format!("{drive}/Program Files")));
        roots.push(PathBuf::from(format!("{drive}/Unity")));
    }
    roots
}

/// Locate `<Editor>/Data/Managed` for the requested Unity version.
fn find_managed_dir(version: &str) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("MINIIDE_UNITY_EDITOR") {
        let direct = PathBuf::from(&explicit);
        for cand in [
            direct.join("Editor/Data/Managed"),
            direct.join("Data/Managed"),
            direct.join("Managed"),
        ] {
            if cand.is_dir() {
                return Some(cand);
            }
        }
    }
    if !version.is_empty() {
        for root in hub_roots() {
            // Hub layout: <root>/<version>/Editor/Data/Managed
            let cand = root.join(version).join("Editor").join("Data").join("Managed");
            if cand.is_dir() {
                return Some(cand);
            }
            // Manual layout: <root>/Unity <version>/Editor/Data/Managed
            let cand = root
                .join(format!("Unity {version}"))
                .join("Editor")
                .join("Data")
                .join("Managed");
            if cand.is_dir() {
                return Some(cand);
            }
        }
    }
    // Last resort: any version, so the feature still works after an upgrade.
    for root in hub_roots() {
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        for e in entries.flatten() {
            let cand = e.path().join("Editor").join("Data").join("Managed");
            if cand.is_dir() {
                return Some(cand);
            }
        }
    }
    None
}

pub struct ApiDocs {
    pub editor_version: String,
    types: HashMap<String, TypeDoc>,
    /// Short type name -> full names, for resolving `Transform` from context.
    by_short: HashMap<String, Vec<String>>,
}

impl ApiDocs {
    /// Parse every XML doc file that sits next to the engine assemblies.
    pub fn load(unity_version: &str) -> Option<ApiDocs> {
        let managed = find_managed_dir(unity_version)?;
        let mut types: HashMap<String, TypeDoc> = HashMap::new();

        // Aggregated docs cover most of the engine surface.
        for file in ["UnityEngine.xml", "UnityEditor.xml"] {
            let p = managed.join(file);
            if p.is_file() {
                parse_doc_file(&p, file.trim_end_matches(".xml"), &mut types);
            }
        }
        // Per-module docs (`UnityEngine.UI.xml`, ...) live one level down.
        for dir in [managed.join("UnityEngine"), managed.clone()] {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                continue;
            };
            for e in entries.flatten() {
                let p = e.path();
                if p.extension().and_then(|x| x.to_str()) != Some("xml") {
                    continue;
                }
                let stem = p.file_stem().unwrap_or_default().to_string_lossy().to_string();
                if stem == "UnityEngine" || stem == "UnityEditor" {
                    continue;
                }
                parse_doc_file(&p, &stem, &mut types);
            }
        }
        if types.is_empty() {
            return None;
        }

        let mut by_short: HashMap<String, Vec<String>> = HashMap::new();
        for (full, doc) in types.iter() {
            by_short
                .entry(doc.name.clone())
                .or_default()
                .push(full.clone());
        }
        Some(ApiDocs {
            editor_version: unity_version.to_string(),
            types,
            by_short,
        })
    }

    pub fn type_count(&self) -> usize {
        self.types.len()
    }

    /// Resolve `word` (optionally `Qualifier.word`) to an engine type.
    pub fn lookup(&self, word: &str, qualifier: &str) -> Option<&TypeDoc> {
        if !qualifier.is_empty() {
            let last = qualifier.rsplit('.').next().unwrap_or(qualifier);
            if let Some(names) = self.by_short.get(last) {
                for n in names {
                    if let Some(d) = self.types.get(n) {
                        if d.members.iter().any(|m| m.name == word) {
                            return Some(d);
                        }
                    }
                }
                if names.len() == 1 {
                    return self.types.get(&names[0]);
                }
            }
        }
        let names = self.by_short.get(word)?;
        // Prefer the shortest full name (`UnityEngine.UI.Image` over a nested twin).
        names
            .iter()
            .min_by_key(|n| n.matches('.').count())
            .and_then(|n| self.types.get(n))
    }

    /// Render a human-readable page. `text` is plain text so the read-only
    /// editor can show it without any extra highlighting machinery.
    pub fn page(&self, doc: &TypeDoc, focus_member: Option<&str>) -> String {
        let mut out = String::new();
        out.push_str("// Unity API 文档（引擎只发布编译后的 DLL，没有可跳转的 C# 源码）\n");
        out.push_str(&format!("// 程序集：{}.dll\n", doc.assembly));
        out.push_str(&format!("// 命名空间：{}\n", doc.namespace));
        out.push('\n');
        out.push_str(&format!("{} {}\n", doc.kind_word(), doc.full_name));
        if !doc.summary.is_empty() {
            out.push_str("/// <summary>\n");
            for line in wrap(&doc.summary, 96) {
                out.push_str(&format!("/// {line}\n"));
            }
            out.push_str("/// </summary>\n");
        }
        out.push_str("{\n");

        let mut members = doc.members.clone();
        members.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));

        // Focused member first so F12 on `Vector3.Distance` lands on the answer.
        if let Some(focus) = focus_member {
            if let Some(pos) = members.iter().position(|m| m.name == focus) {
                let m = members.remove(pos);
                out.push_str(&render_member(&m, true));
                out.push('\n');
            }
        }
        for m in members.iter().take(400) {
            out.push_str(&render_member(m, false));
        }
        if members.len() > 400 {
            out.push_str(&format!("    // …还有 {} 个成员未列出\n", members.len() - 400));
        }
        out.push_str("}\n");
        out
    }
}

fn render_member(m: &Member, focused: bool) -> String {
    let mut s = String::new();
    if !m.summary.is_empty() {
        s.push_str("    /// <summary>\n");
        for line in wrap(&m.summary, 92) {
            s.push_str(&format!("    /// {line}\n"));
        }
        s.push_str("    /// </summary>\n");
    }
    s.push_str(&format!(
        "    {}{} {}{}\n",
        if focused { "▶ " } else { "" },
        m.kind,
        m.name,
        if m.overloads > 1 {
            format!("（{} 个重载）", m.overloads)
        } else {
            String::new()
        }
    ));
    s
}

fn wrap(text: &str, width: usize) -> Vec<String> {
    let mut lines = Vec::new();
    let mut cur = String::new();
    for word in text.split_whitespace() {
        // CJK text has no spaces; hard-split overlong runs.
        if word.chars().count() > width {
            for chunk in word.chars().collect::<Vec<_>>().chunks(width) {
                if !cur.is_empty() {
                    lines.push(std::mem::take(&mut cur));
                }
                lines.push(chunk.iter().collect());
            }
            continue;
        }
        if cur.is_empty() {
            cur.push_str(word);
        } else if cur.chars().count() + 1 + word.chars().count() <= width {
            cur.push(' ');
            cur.push_str(word);
        } else {
            lines.push(std::mem::take(&mut cur));
            cur.push_str(word);
        }
    }
    if !cur.is_empty() {
        lines.push(cur);
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_ids() {
        let (p, owner, name) =
            split_member_id("M:UnityEngine.Vector3.Distance(System.Single,System.Single)").unwrap();
        assert_eq!(p, 'M');
        assert_eq!(owner, "UnityEngine.Vector3");
        assert_eq!(name, "Distance");

        let (p, owner, name) = split_member_id("T:UnityEngine.Transform").unwrap();
        assert_eq!(p, 'T');
        assert_eq!(owner, "UnityEngine.Transform");
        assert_eq!(name, "Transform");
    }

    #[test]
    fn cleans_summary_markup() {
        let s = clean_summary("<para>Shorthand for writing <see cref=\"Vector3\" /> (0, 0, -1).</para>");
        assert!(s.contains("Shorthand for writing"));
        assert!(!s.contains('<'));
    }

    #[test]
    fn wraps_long_text() {
        let lines = wrap("a b c d", 3);
        assert_eq!(lines, vec!["a b", "c d"]);
    }
}
