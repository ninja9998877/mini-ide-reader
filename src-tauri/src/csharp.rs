//! A deliberately small, fast C# reader.
//!
//! It is not a compiler front end: it tokenises well enough to ignore strings,
//! comments and preprocessor lines, then walks brace depth to find declarations.
//! That gives the three things this IDE needs — an outline, "go to declaration"
//! and identifier references — while staying instant on multi-thousand-file
//! Unity projects.

#[derive(Clone, Copy, PartialEq, Eq, Debug, serde::Serialize, serde::Deserialize)]
pub enum Kind {
    Namespace,
    Class,
    Struct,
    Interface,
    Enum,
    Record,
    Delegate,
    Method,
    Constructor,
    Property,
    Indexer,
    Field,
    EnumMember,
    Event,
    Operator,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Namespace => "namespace",
            Kind::Class => "class",
            Kind::Struct => "struct",
            Kind::Interface => "interface",
            Kind::Enum => "enum",
            Kind::Record => "record",
            Kind::Delegate => "delegate",
            Kind::Method => "method",
            Kind::Constructor => "constructor",
            Kind::Property => "property",
            Kind::Indexer => "indexer",
            Kind::Field => "field",
            Kind::EnumMember => "enummember",
            Kind::Event => "event",
            Kind::Operator => "operator",
        }
    }

    pub fn is_type(self) -> bool {
        matches!(
            self,
            Kind::Class
                | Kind::Struct
                | Kind::Interface
                | Kind::Enum
                | Kind::Record
                | Kind::Delegate
        )
    }

    pub fn is_container(self) -> bool {
        matches!(
            self,
            Kind::Namespace
                | Kind::Class
                | Kind::Struct
                | Kind::Interface
                | Kind::Enum
                | Kind::Record
        )
    }
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct Decl {
    pub name: String,
    pub kind: Kind,
    pub line: u32,
    pub end_line: u32,
    pub parent: Option<usize>,
    /// Dotted path of the enclosing type, e.g. `Game.Hero`.
    pub container: String,
    pub ns: String,
    pub signature: String,
    pub modifiers: String,
    pub return_type: String,
    pub base_types: String,
    pub doc: String,
}

#[derive(Default, Debug)]
pub struct FileSymbols {
    pub decls: Vec<Decl>,
    pub namespaces: Vec<String>,
    pub usings: Vec<String>,
}

#[derive(Clone, Copy)]
struct Tok {
    start: u32,
    end: u32,
    line: u32,
}

/// Two-character operators. Every entry is exactly two chars wide, which is why
/// this answers with a plain `bool` instead of a string: the tokeniser only
/// needs to know how far to advance, and building a `Vec<char>` per candidate
/// per character made parsing the third of the time that mattered.
#[inline]
fn is_punct2(a: char, b: char) -> bool {
    matches!(
        (a, b),
        ('=', '>') | ('=', '=') | ('!', '=') | ('<', '=') | ('>', '=') | ('&', '&')
            | ('|', '|') | ('?', '.') | ('?', '?') | (':', ':') | ('-', '>') | ('+', '=')
            | ('-', '=') | ('*', '=') | ('/', '=') | ('%', '=') | ('&', '=') | ('|', '=')
            | ('^', '=') | ('<', '<') | ('>', '>') | ('+', '+') | ('-', '-')
    )
}

fn is_word_start(c: char) -> bool {
    c == '_' || c.is_alphabetic()
}

fn is_word_char(c: char) -> bool {
    c == '_' || c.is_alphanumeric()
}

fn is_ident(w: &str) -> bool {
    !w.is_empty()
        && w.chars().next().map(is_word_start).unwrap_or(false)
        && w.chars().all(is_word_char)
}

/// Tokenise, dropping whitespace, comments and preprocessor directives.
fn tokenize(src: &str) -> Vec<Tok> {
    let chars: Vec<char> = src.chars().collect();
    let mut byte_of: Vec<u32> = Vec::with_capacity(chars.len() + 1);
    {
        let mut acc = 0u32;
        for c in &chars {
            byte_of.push(acc);
            acc += c.len_utf8() as u32;
        }
        byte_of.push(acc);
    }

    let n = chars.len();
    let mut toks: Vec<Tok> = Vec::with_capacity(n / 4);
    let mut i = 0usize;
    let mut line = 1u32;
    let mut at_line_start = true;

    while i < n {
        let c = chars[i];
        if c == '\n' {
            line += 1;
            i += 1;
            at_line_start = true;
            continue;
        }
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        if c == '#' && at_line_start {
            while i < n && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        at_line_start = false;

        if c == '/' && i + 1 < n && chars[i + 1] == '/' {
            while i < n && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && i + 1 < n && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < n && !(chars[i] == '*' && chars[i + 1] == '/') {
                if chars[i] == '\n' {
                    line += 1;
                }
                i += 1;
            }
            i = (i + 2).min(n);
            continue;
        }

        if c == '"' || ((c == '@' || c == '$') && looks_like_string_start(&chars, i)) {
            let start_line = line;
            let mut j = i;
            let mut is_verbatim = false;
            while j < n && (chars[j] == '@' || chars[j] == '$') {
                if chars[j] == '@' {
                    is_verbatim = true;
                }
                j += 1;
            }
            let mut quotes = 0usize;
            while j + quotes < n && chars[j + quotes] == '"' {
                quotes += 1;
            }
            if quotes >= 3 {
                j += quotes;
                while j < n {
                    if chars[j] == '\n' {
                        line += 1;
                        j += 1;
                        continue;
                    }
                    if chars[j] == '"' {
                        let mut k = 0usize;
                        while k < quotes && j + k < n && chars[j + k] == '"' {
                            k += 1;
                        }
                        if k == quotes {
                            j += quotes;
                            break;
                        }
                        j += k;
                        continue;
                    }
                    j += 1;
                }
            } else {
                j += 1;
                while j < n {
                    let ch = chars[j];
                    if ch == '\n' {
                        if !is_verbatim {
                            break;
                        }
                        line += 1;
                        j += 1;
                        continue;
                    }
                    if ch == '\\' && !is_verbatim {
                        j += 2;
                        continue;
                    }
                    if ch == '"' {
                        if is_verbatim && j + 1 < n && chars[j + 1] == '"' {
                            j += 2;
                            continue;
                        }
                        j += 1;
                        break;
                    }
                    j += 1;
                }
            }
            let end = j.min(n);
            toks.push(Tok {
                start: byte_of[i],
                end: byte_of[end],
                line: start_line,
            });
            i = end;
            continue;
        }

        if c == '\'' {
            let mut j = i + 1;
            while j < n && chars[j] != '\'' && chars[j] != '\n' {
                if chars[j] == '\\' {
                    j += 1;
                }
                j += 1;
            }
            let end = (j + 1).min(n);
            toks.push(Tok {
                start: byte_of[i],
                end: byte_of[end],
                line,
            });
            i = end;
            continue;
        }

        let start = i;
        if is_word_start(c) {
            while i < n && is_word_char(chars[i]) {
                i += 1;
            }
        } else if i + 1 < n && is_punct2(c, chars[i + 1]) {
            i += 2;
        } else {
            // PUNCT or an unknown scalar: always advance one char.
            i += 1;
        }
        toks.push(Tok {
            start: byte_of[start],
            end: byte_of[i],
            line,
        });
    }
    toks
}

fn looks_like_string_start(chars: &[char], i: usize) -> bool {
    let n = chars.len();
    let mut j = i;
    while j < n && (chars[j] == '@' || chars[j] == '$') {
        j += 1;
    }
    j < n && chars[j] == '"'
}

struct Frame {
    kind: Kind,
    sym: Option<usize>,
    /// Dotted path used as container for members declared inside.
    path: String,
    ns: String,
    /// Body of a method / property / initialiser: tokens are skipped.
    code: bool,
}

const MODIFIERS: &[&str] = &[
    "public",
    "private",
    "protected",
    "internal",
    "static",
    "readonly",
    "const",
    "sealed",
    "abstract",
    "virtual",
    "override",
    "partial",
    "extern",
    "unsafe",
    "async",
    "new",
    "volatile",
    "file",
    "required",
    "fixed",
    "in",
    "out",
    "params",
    "this",
    "scoped",
];

const TYPE_KEYWORDS: &[&str] = &["class", "struct", "interface", "enum", "record"];

fn slice<'a>(src: &'a str, t: Tok) -> &'a str {
    let s = t.start as usize;
    let e = (t.end as usize).min(src.len());
    if s >= e || !src.is_char_boundary(s) || !src.is_char_boundary(e) {
        return "";
    }
    &src[s..e]
}

fn doc_above(lines: &[&str], line: u32) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut idx = line as usize;
    while idx >= 2 {
        let raw = lines.get(idx - 2).copied().unwrap_or("");
        let t = raw.trim();
        if t.starts_with("///") {
            out.push(t.trim_start_matches('/').trim_start().to_string());
            idx -= 1;
        } else if t.starts_with('#') && !out.is_empty() {
            idx -= 1;
        } else {
            break;
        }
    }
    if out.is_empty() {
        return String::new();
    }
    out.reverse();
    let v: Vec<String> = out
        .into_iter()
        .filter(|l| !(l.starts_with('<') && l.ends_with('>')))
        .collect();
    v.join(" ").split_whitespace().collect::<Vec<_>>().join(" ")
}

fn short_signature(lines: &[&str], line: u32) -> String {
    let raw = lines
        .get((line as usize).saturating_sub(1))
        .copied()
        .unwrap_or("");
    let t = raw.trim();
    let cut = t.char_indices().nth(200).map(|(i, _)| i).unwrap_or(t.len());
    t[..cut].to_string()
}

/// What ends the current declaration statement.
#[derive(Clone, Copy, PartialEq, Eq)]
enum End {
    Brace,
    Semi,
    Arrow,
    Comma,
}

/// Parse one C# file into its declarations.
pub fn parse(src: &str) -> FileSymbols {
    let toks = tokenize(src);
    let lines: Vec<&str> = src.lines().collect();
    let mut out = FileSymbols::default();

    let mut stack: Vec<Frame> = Vec::new();
    let mut pending: Vec<usize> = Vec::new();
    let mut paren: i32 = 0;
    let mut depth: usize = 0;
    // While inside a code body: brace depth of that body's opening.
    let mut code_at: Option<usize> = None;
    let mut expr_body = false;
    let mut i = 0usize;

    macro_rules! text {
        ($idx:expr) => {
            slice(src, toks[$idx])
        };
    }

    while i < toks.len() {
        let tok = toks[i];
        let s = text!(i);

        if let Some(at) = code_at {
            if s == "{" {
                depth += 1;
            } else if s == "}" {
                depth = depth.saturating_sub(1);
                if depth < at {
                    code_at = None;
                    if let Some(f) = stack.pop() {
                        if let Some(sym) = f.sym {
                            if let Some(d) = out.decls.get_mut(sym) {
                                d.end_line = d.end_line.max(tok.line);
                            }
                        }
                    }
                }
            }
            i += 1;
            continue;
        }

        // Attributes in front of a declaration.
        if s == "[" && pending.is_empty() && paren == 0 {
            let mut d = 0i32;
            while i < toks.len() {
                let t = text!(i);
                if t == "[" {
                    d += 1;
                } else if t == "]" {
                    d -= 1;
                }
                i += 1;
                if d <= 0 {
                    break;
                }
            }
            continue;
        }

        match s {
            "(" => {
                paren += 1;
                pending.push(i);
                i += 1;
                continue;
            }
            ")" => {
                paren -= 1;
                pending.push(i);
                i += 1;
                continue;
            }
            "[" | "]" => {
                pending.push(i);
                i += 1;
                continue;
            }
            _ => {}
        }

        if paren > 0 {
            pending.push(i);
            i += 1;
            continue;
        }

        if s == "{" {
            depth += 1;
            match classify(&toks, &pending, src, &stack, End::Brace) {
                Some(c) => {
                    let container = stack.last().map(|f| f.path.clone()).unwrap_or_default();
                    let parent = stack.last().and_then(|f| f.sym);
                    let ns = stack.last().map(|f| f.ns.clone()).unwrap_or_default();
                    let is_ns = c.kind == Kind::Namespace;
                    let path = if is_ns {
                        if container.is_empty() {
                            c.name.clone()
                        } else {
                            format!("{}.{}", container, c.name)
                        }
                    } else if c.kind == Kind::EnumMember {
                        container.clone()
                    } else if container.is_empty() {
                        c.name.clone()
                    } else {
                        format!("{}.{}", container, c.name)
                    };
                    let my_ns = if is_ns { path.clone() } else { ns };
                    let sym = out.decls.len();
                    out.decls.push(Decl {
                        name: c.name.clone(),
                        kind: c.kind,
                        line: c.line,
                        end_line: c.line,
                        parent,
                        container: container.clone(),
                        ns: my_ns.clone(),
                        signature: short_signature(&lines, c.line),
                        modifiers: c.modifiers.clone(),
                        return_type: c.return_type.clone(),
                        base_types: c.base_types.clone(),
                        doc: doc_above(&lines, c.line),
                    });
                    if is_ns {
                        out.namespaces.push(c.name.clone());
                    }
                    let is_code = !c.kind.is_container();
                    stack.push(Frame {
                        kind: c.kind,
                        sym: Some(sym),
                        path,
                        ns: my_ns,
                        code: is_code,
                    });
                    if is_code {
                        code_at = Some(depth);
                    }
                }
                None => {
                    stack.push(Frame {
                        kind: Kind::Class,
                        sym: None,
                        path: String::new(),
                        ns: String::new(),
                        code: true,
                    });
                    code_at = Some(depth);
                }
            }
            pending.clear();
            i += 1;
            continue;
        }

        if s == "}" {
            // Last enum member, or a `get; set;` tail that did not close.
            if !pending.is_empty() && stack.last().map(|f| f.kind == Kind::Enum).unwrap_or(false) {
                if let Some(c) = classify(&toks, &pending, src, &stack, End::Comma) {
                    declare(&mut out, &stack, &lines, c);
                }
            }
            pending.clear();
            depth = depth.saturating_sub(1);
            if let Some(f) = stack.pop() {
                if let Some(sym) = f.sym {
                    if let Some(d) = out.decls.get_mut(sym) {
                        d.end_line = d.end_line.max(tok.line);
                    }
                }
            }
            expr_body = false;
            i += 1;
            continue;
        }

        if s == ";" {
            if expr_body {
                expr_body = false;
                pending.clear();
                i += 1;
                continue;
            }
            if !pending.is_empty() {
                let first = text!(pending[0]);
                if first == "using" || first == "global" || first == "extern" {
                    if first != "extern" {
                        let mut parts: Vec<&str> = pending.iter().map(|&p| text!(p)).collect();
                        parts.retain(|p| *p != "using" && *p != "global" && *p != "static" && *p != ";");
                        let joined = parts.join("");
                        if !joined.is_empty() {
                            out.usings.push(joined);
                        }
                    }
                    pending.clear();
                    i += 1;
                    continue;
                }
                if let Some(c) = classify(&toks, &pending, src, &stack, End::Semi) {
                    let multi = declarators(&toks, &pending, src, c.kind);
                    if multi.len() > 1 {
                        for (name, ret) in multi {
                            let mut cc = c.clone();
                            cc.name = name;
                            cc.return_type = ret;
                            declare(&mut out, &stack, &lines, cc);
                        }
                    } else {
                        declare(&mut out, &stack, &lines, c);
                    }
                }
                pending.clear();
            }
            i += 1;
            continue;
        }

        if s == "=>" {
            if !pending.is_empty() {
                if let Some(c) = classify(&toks, &pending, src, &stack, End::Arrow) {
                    declare(&mut out, &stack, &lines, c);
                }
            }
            pending.clear();
            expr_body = true;
            i += 1;
            continue;
        }

        if s == "," {
            let in_enum = stack.last().map(|f| f.kind == Kind::Enum).unwrap_or(false);
            if in_enum && !pending.is_empty() {
                if let Some(c) = classify(&toks, &pending, src, &stack, End::Comma) {
                    declare(&mut out, &stack, &lines, c);
                }
                pending.clear();
                i += 1;
                continue;
            }
            pending.push(i);
            i += 1;
            continue;
        }

        pending.push(i);
        i += 1;
    }

    let last_line = lines.len().max(1) as u32;
    while let Some(f) = stack.pop() {
        if let Some(sym) = f.sym {
            if let Some(d) = out.decls.get_mut(sym) {
                if d.end_line <= d.line {
                    d.end_line = last_line;
                }
            }
        }
    }
    out
}

fn declare(out: &mut FileSymbols, stack: &[Frame], lines: &[&str], c: Classified) {
    let Some(top) = stack.last() else { return };
    if top.code {
        return;
    }
    if top.kind == Kind::Enum && c.kind != Kind::EnumMember {
        return;
    }
    if top.kind != Kind::Enum
        && !matches!(
            c.kind,
            Kind::Field
                | Kind::Property
                | Kind::Method
                | Kind::Constructor
                | Kind::Event
                | Kind::Operator
                | Kind::Indexer
                | Kind::EnumMember
                | Kind::Delegate
        )
    {
        return;
    }
    out.decls.push(Decl {
        name: c.name,
        kind: c.kind,
        line: c.line,
        end_line: c.line,
        parent: top.sym,
        container: top.path.clone(),
        ns: top.ns.clone(),
        signature: short_signature(lines, c.line),
        modifiers: c.modifiers,
        return_type: c.return_type,
        base_types: c.base_types,
        doc: doc_above(lines, c.line),
    });
}

/// `int a, b;` yields both names.
fn declarators(toks: &[Tok], pending: &[usize], src: &str, kind: Kind) -> Vec<(String, String)> {
    if !matches!(kind, Kind::Field | Kind::EnumMember) {
        return vec![];
    }
    let mut groups: Vec<Vec<&str>> = vec![vec![]];
    let mut p = 0i32;
    for &idx in pending {
        let t = slice(src, toks[idx]);
        match t {
            "(" | "[" | "<" | "{" => {
                p += 1;
                groups.last_mut().unwrap().push(t);
            }
            ")" | "]" | ">" | "}" => {
                p -= 1;
                groups.last_mut().unwrap().push(t);
            }
            "," if p == 0 => groups.push(vec![]),
            _ => groups.last_mut().unwrap().push(t),
        }
    }
    let ret_type = groups
        .first()
        .map(|g| {
            let words: Vec<&str> = g
                .iter()
                .copied()
                .filter(|w| !MODIFIERS.contains(w))
                .take_while(|w| *w != "=")
                .collect();
            let cut = words
                .iter()
                .position(|w| is_ident(w))
                .map(|i| i + 1)
                .unwrap_or(words.len());
            words[..cut.min(words.len())].join(" ")
        })
        .unwrap_or_default();

    let mut names = Vec::new();
    for (gi, g) in groups.iter().enumerate() {
        let cut = g.iter().position(|w| *w == "=").unwrap_or(g.len());
        let head: Vec<&str> = g[..cut]
            .iter()
            .copied()
            .filter(|w| !MODIFIERS.contains(w))
            .collect();
        let name = if gi == 0 {
            head.iter().rev().find(|w| is_ident(w)).copied()
        } else {
            head.iter().find(|w| is_ident(w)).copied()
        };
        if let Some(nm) = name {
            names.push((nm.to_string(), ret_type.clone()));
        }
    }
    names
}

#[derive(Clone)]
struct Classified {
    name: String,
    kind: Kind,
    line: u32,
    modifiers: String,
    return_type: String,
    base_types: String,
}

fn classify(
    toks: &[Tok],
    pending: &[usize],
    src: &str,
    stack: &[Frame],
    end: End,
) -> Option<Classified> {
    if pending.is_empty() {
        return None;
    }
    let words: Vec<&str> = pending.iter().map(|&i| slice(src, toks[i])).collect();
    if words.is_empty() {
        return None;
    }
    let line = toks[pending[0]].line;
    let modifiers: String = words
        .iter()
        .copied()
        .filter(|w| MODIFIERS.contains(w))
        .collect::<Vec<_>>()
        .join(" ");

    let mut depth = 0i32;
    let mut paren_at: Option<usize> = None;
    let mut colon_at: Option<usize> = None;
    let mut eq_at: Option<usize> = None;
    let mut comma_at: Option<usize> = None;
    for (i, w) in words.iter().enumerate() {
        match *w {
            "(" => {
                if depth == 0 && paren_at.is_none() {
                    paren_at = Some(i);
                }
                depth += 1;
            }
            ")" => depth -= 1,
            ":" if depth == 0 && colon_at.is_none() => colon_at = Some(i),
            "=" if depth == 0 && eq_at.is_none() => eq_at = Some(i),
            "," if depth == 0 && comma_at.is_none() => comma_at = Some(i),
            _ => {}
        }
    }
    let stmt_end = eq_at.unwrap_or(words.len());
    let head_end = [Some(words.len()), paren_at, colon_at, eq_at]
        .into_iter()
        .flatten()
        .min()
        .unwrap_or(words.len());

    if words[0] == "namespace" {
        let name = words[1..head_end.max(1).min(words.len())]
            .iter()
            .copied()
            .filter(|w| is_ident(w))
            .collect::<Vec<_>>()
            .join(".");
        return if name.is_empty() {
            None
        } else {
            Some(Classified {
                name,
                kind: Kind::Namespace,
                line,
                modifiers,
                return_type: String::new(),
                base_types: String::new(),
            })
        };
    }

    for (i, w) in words.iter().enumerate() {
        if i >= head_end.max(2) {
            break;
        }
        if let Some(pos) = TYPE_KEYWORDS.iter().position(|k| k == w) {
            let kid = match TYPE_KEYWORDS[pos] {
                "class" => Kind::Class,
                "struct" => Kind::Struct,
                "interface" => Kind::Interface,
                "enum" => Kind::Enum,
                "record" => Kind::Record,
                _ => Kind::Class,
            };
            let mut ni = i + 1;
            if kid == Kind::Record {
                while words
                    .get(ni)
                    .map(|w| *w == "class" || *w == "struct")
                    .unwrap_or(false)
                {
                    ni += 1;
                }
            }
            if let Some(name) = words.get(ni) {
                if is_ident(name) {
                    let bases = colon_at
                        .map(|c| {
                            let from = (c + 1).min(stmt_end);
                            words[from..stmt_end]
                                .iter()
                                .copied()
                                .filter(|w| is_ident(w))
                                .collect::<Vec<_>>()
                                .join(", ")
                        })
                        .unwrap_or_default();
                    return Some(Classified {
                        name: (*name).to_string(),
                        kind: kid,
                        line,
                        modifiers,
                        return_type: String::new(),
                        base_types: bases,
                    });
                }
            }
        }
    }

    if let Some(di) = words.iter().position(|w| *w == "delegate") {
        if let Some(p) = paren_at {
            if let Some(name) = words[..p]
                .iter()
                .rev()
                .find(|w| is_ident(w) && **w != "delegate")
            {
                let rt = if p > di + 1 {
                    words[(di + 1)..p]
                        .iter()
                        .copied()
                        .filter(|w| is_ident(w))
                        .collect::<Vec<_>>()
                        .join(" ")
                } else {
                    String::new()
                };
                return Some(Classified {
                    name: (*name).to_string(),
                    kind: Kind::Delegate,
                    line,
                    modifiers,
                    return_type: rt,
                    base_types: String::new(),
                });
            }
        }
    }

    if stack.last().map(|f| f.kind == Kind::Enum).unwrap_or(false) {
        let name = words.iter().copied().find(|w| is_ident(w))?;
        return Some(Classified {
            name: name.to_string(),
            kind: Kind::EnumMember,
            line,
            modifiers,
            return_type: String::new(),
            base_types: String::new(),
        });
    }

    if let Some(ei) = words.iter().position(|w| *w == "event") {
        let name = words[..head_end.max(1).min(words.len())]
            .iter()
            .rev()
            .find(|w| is_ident(w))?;
        let rt = words
            .iter()
            .copied()
            .skip(ei + 1)
            .take_while(|w| is_ident(w) || *w == "<" || *w == ">" || *w == "," || *w == ".")
            .collect::<Vec<_>>()
            .join("");
        return Some(Classified {
            name: (*name).to_string(),
            kind: Kind::Event,
            line,
            modifiers,
            return_type: rt,
            base_types: String::new(),
        });
    }

    if let Some(oi) = words.iter().position(|w| *w == "operator") {
        let opname: String = words[(oi + 1)..]
            .iter()
            .copied()
            .take_while(|w| *w != "(")
            .filter(|w| !is_ident(w) && !matches!(*w, "=>" | "==" | "<" | ">" | "[" | "]"))
            .collect();
        return Some(Classified {
            name: if opname.is_empty() {
                "operator".to_string()
            } else {
                format!("operator{}", opname)
            },
            kind: Kind::Operator,
            line,
            modifiers,
            return_type: words[..oi]
                .iter()
                .copied()
                .filter(|w| is_ident(w))
                .collect::<Vec<_>>()
                .join(" "),
            base_types: String::new(),
        });
    }
    if words.iter().any(|w| *w == "[") && words.iter().any(|w| *w == "this") {
        return Some(Classified {
            name: "this[]".to_string(),
            kind: Kind::Indexer,
            line,
            modifiers,
            return_type: words[..head_end]
                .iter()
                .copied()
                .filter(|w| is_ident(w) && *w != "this")
                .collect::<Vec<_>>()
                .join(" "),
            base_types: String::new(),
        });
    }

    if let Some(p) = paren_at {
        let name = words[..p].iter().rev().find(|w| is_ident(w)).copied()?;
        if name == "this" || name == "base" {
            return None;
        }
        let type_part: Vec<&str> = words[..p]
            .iter()
            .copied()
            .filter(|w| !MODIFIERS.contains(w))
            .collect();
        let idx = type_part
            .iter()
            .rposition(|w| *w == name)
            .unwrap_or(type_part.len());
        let ret_type = type_part[..idx].join(" ");
        if ret_type.is_empty() && modifiers.is_empty() {
            // `DoThing();` at the start of a statement is a call, not a decl.
            return None;
        }
        let enclosing_type = stack
            .iter()
            .rev()
            .find(|f| {
                matches!(
                    f.kind,
                    Kind::Class | Kind::Struct | Kind::Interface | Kind::Record
                )
            })
            .map(|f| f.path.rsplit('.').next().unwrap_or("").to_string());
        let kind = if Some(name.to_string()) == enclosing_type || ret_type.is_empty() {
            Kind::Constructor
        } else {
            Kind::Method
        };
        return Some(Classified {
            name: name.to_string(),
            kind,
            line,
            modifiers,
            return_type: ret_type,
            base_types: String::new(),
        });
    }

    // Property: `public int X { get; set; }` or `public int X => ...;`
    if matches!(end, End::Brace | End::Arrow) && comma_at.is_none() {
        if let Some(&last) = words.last() {
            if is_ident(last) && words.len() >= 2 {
                let type_words: Vec<&str> = words[..words.len() - 1]
                    .iter()
                    .copied()
                    .filter(|w| !MODIFIERS.contains(w))
                    .collect();
                let ret = type_words.join(" ");
                if !ret.is_empty() {
                    return Some(Classified {
                        name: last.to_string(),
                        kind: Kind::Property,
                        line,
                        modifiers,
                        return_type: ret,
                        base_types: String::new(),
                    });
                }
            }
        }
    }

    // Field: `Type name;` or `Type name = ...;`
    if words.len() >= 2 {
        let cut = eq_at.unwrap_or(words.len());
        if let Some(name) = words[..cut].iter().rev().find(|w| is_ident(w)) {
            let type_words: Vec<&str> = words[..cut]
                .iter()
                .copied()
                .filter(|w| !MODIFIERS.contains(w))
                .collect();
            let ret = type_words
                .split_last()
                .map(|(_, rest)| rest.join(" "))
                .unwrap_or_default();
            if !ret.is_empty() {
                return Some(Classified {
                    name: (*name).to_string(),
                    kind: Kind::Field,
                    line,
                    modifiers,
                    return_type: ret,
                    base_types: String::new(),
                });
            }
        }
    }
    None
}

/// The innermost declaration covering `line`, used to label reference hits.
pub fn enclosing(decls: &[Decl], line: u32) -> Option<usize> {
    decls
        .iter()
        .enumerate()
        .filter(|(_, d)| d.line <= line && line <= d.end_line.max(d.line))
        .min_by_key(|(i, d)| (d.end_line.saturating_sub(d.line), usize::MAX - i))
        .map(|(i, _)| i)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(src: &str) -> Vec<(String, &'static str)> {
        parse(src)
            .decls
            .into_iter()
            .map(|d| (d.name, d.kind.as_str()))
            .collect()
    }

    #[test]
    fn parses_types_and_members() {
        let src = r#"
namespace Game.Core {
    /// Health holder.
    public class Hero : MonoBehaviour, IDamageable {
        private int hp = 10;
        public int MaxHp { get; set; }
        public void TakeDamage(int amount) {
            if (amount > 0) { hp -= amount; }
            var x = new List<int> { 1, 2 };
        }
        public Hero() { }
        public static Hero operator +(Hero a, Hero b) => a;
    }
}
"#;
        let n = names(src);
        assert!(n.contains(&("Game.Core".to_string(), "namespace")), "{:?}", n);
        assert!(n.contains(&("Hero".to_string(), "class")), "{:?}", n);
        assert!(n.contains(&("hp".to_string(), "field")), "{:?}", n);
        assert!(n.contains(&("MaxHp".to_string(), "property")), "{:?}", n);
        assert!(n.contains(&("TakeDamage".to_string(), "method")), "{:?}", n);
        assert!(n.contains(&("Hero".to_string(), "constructor")), "{:?}", n);
        assert!(n.contains(&("operator+".to_string(), "operator")), "{:?}", n);
        assert!(!n.iter().any(|(x, _)| x == "amount" || x == "x"), "{:?}", n);

        let hero = parse(src).decls.into_iter().find(|d| d.name == "Hero").unwrap();
        assert_eq!(hero.base_types, "MonoBehaviour, IDamageable");
        assert_eq!(hero.ns, "Game.Core");
        assert_eq!(hero.doc, "Health holder.");
    }

    #[test]
    fn ignores_strings_and_comments() {
        let src = r#"
// class Fake {}
/* class Fake2 {} */
class Real {
    string s = "class Fake3 { }";
    string v = @"verbatim "" class Fake4 {";
    string r = """
        class Fake5 { get; set; }
        """;
}
"#;
        let n = names(src);
        assert_eq!(n.iter().filter(|(x, _)| x == "Real").count(), 1, "{:?}", n);
        assert!(!n.iter().any(|(x, _)| x.starts_with("Fake")), "{:?}", n);
    }

    #[test]
    fn multiple_fields_and_enums() {
        let src = r#"
enum Kind { A, B = 2, C }
class C1 { int a, b; }
"#;
        let n = names(src);
        assert!(n.contains(&("A".to_string(), "enummember")), "{:?}", n);
        assert!(n.contains(&("B".to_string(), "enummember")), "{:?}", n);
        assert!(n.contains(&("C".to_string(), "enummember")), "{:?}", n);
        assert!(n.contains(&("a".to_string(), "field")), "{:?}", n);
        assert!(n.contains(&("b".to_string(), "field")), "{:?}", n);
    }

    #[test]
    fn end_lines_are_reasonable() {
        let src = "class A {\n  void M() {\n    int x = 1;\n  }\n}\nclass B {\n}\n";
        let syms = parse(src).decls;
        let a = syms.iter().find(|d| d.name == "A").unwrap();
        assert_eq!(a.line, 1);
        assert_eq!(a.end_line, 5);
        let m = syms.iter().find(|d| d.name == "M").unwrap();
        assert_eq!(m.line, 2);
        assert_eq!(m.end_line, 4);
        let b = syms.iter().find(|d| d.name == "B").unwrap();
        assert_eq!(b.end_line, 7);
    }

    #[test]
    fn finds_enclosing_method() {
        let src = "class A {\n  void M() {\n    int x = 1;\n  }\n}\n";
        let syms = parse(src).decls;
        let e = enclosing(&syms, 3).unwrap();
        assert_eq!(syms[e].name, "M");
    }

    #[test]
    fn nested_types_and_containers() {
        let src = r#"
namespace N {
  class Outer {
    class Inner { public int F; }
    public void M() { }
  }
}
"#;
        let syms = parse(src).decls;
        let inner = syms.iter().find(|d| d.name == "Inner").unwrap();
        assert_eq!(inner.container, "N.Outer");
        let f = syms.iter().find(|d| d.name == "F").unwrap();
        assert_eq!(f.container, "N.Outer.Inner");
        assert_eq!(f.ns, "N");
        let m = syms.iter().find(|d| d.name == "M").unwrap();
        assert_eq!(m.container, "N.Outer");
        assert_eq!(m.return_type, "void");
    }

    #[test]
    fn parses_usings_and_unity_pieces() {
        let src = r#"
using System;
using System.Collections.Generic;
using static UnityEngine.Mathf;
namespace Game {
  [System.Serializable]
  public class Data {
    [SerializeField] private float speed = 1f;
    public event System.Action OnDone;
    public int this[int i] => i;
    public static implicit operator int(Data d) => 0;
  }
}
"#;
        let parsed = parse(src);
        assert!(parsed.usings.iter().any(|u| u == "System.Collections.Generic"), "{:?}", parsed.usings);
        let d = parsed.decls.iter().find(|x| x.name == "Data").unwrap();
        assert_eq!(d.kind, Kind::Class);
        let n = names(src);
        assert!(n.contains(&("speed".to_string(), "field")), "{:?}", n);
        assert!(n.contains(&("OnDone".to_string(), "event")), "{:?}", n);
        assert!(n.contains(&("this[]".to_string(), "indexer")), "{:?}", n);
    }
}
