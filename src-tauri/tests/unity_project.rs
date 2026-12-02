use mini_ide_lib::project::{Project, SearchOpts};
use std::path::PathBuf;

/// A Unity project to run these integration tests against.
///
/// Defaults to the checked-in sample so the suite runs for anyone who clones the
/// repo; point `MINIIDE_TEST_PROJECT` at a real project for a heavier shakedown:
///
/// ```text
/// MINIIDE_TEST_PROJECT=D:/Work/MyGame cargo test
/// ```
fn unity_root() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("MINIIDE_TEST_PROJECT") {
        let root = PathBuf::from(path);
        return root.join("Assets").is_dir().then_some(root);
    }
    let sample = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../examples/SampleGame");
    sample.join("Assets").is_dir().then_some(sample)
}

#[test]
fn indexes_real_unity_project() {
    let Some(root) = unity_root() else {
        eprintln!("skip: set MINIIDE_TEST_PROJECT to a Unity project to run this");
        return;
    };
    let project = Project::load(&root).expect("load project");
    println!(
        "files={} package_files={} symbols={} index={}ms",
        project.files.len(),
        project.package_files,
        project.symbols.len(),
        project.index_ms
    );
    assert!(project.files.len() > 20, "文件太少");
    assert!(project.symbols.len() > 100, "符号太少");
    assert!(project.index_ms < 5000, "索引太慢: {}ms", project.index_ms);

    // Every file's declarations should be inside the file's line count.
    for f in &project.files {
        let lines = f.text.lines().count() as u32;
        for id in &f.symbols {
            let s = &project.symbols[*id];
            assert!(s.line <= lines.max(1), "{}:{} 行号越界 (共 {} 行)", s.file_rel, s.line, lines);
            assert!(s.end_line >= s.line, "{}:{} 结束行小于开始行", s.file_rel, s.line);
        }
    }

    // Types should be resolvable as definitions from another file.
    let types: Vec<_> = project
        .symbols
        .iter()
        .filter(|s| s.kind == "class" && !s.modifiers.contains("private"))
        .take(40)
        .collect();
    assert!(!types.is_empty());

    let mut found_defs = 0;
    for t in types.iter() {
        let res = project.references(&t.file_rel, t.line, 5, 50);
        let total: usize = res.files.iter().map(|x| x.hits.len()).sum();
        if total > 1 {
            found_defs += 1;
        }
    }
    println!("有引用的类型: {}/{}", found_defs, types.len());
    assert!(found_defs > 2, "实际代码里几乎找不到引用，说明引用索引有问题");
}

#[test]
fn finds_definition_of_known_symbol() {
    let Some(root) = unity_root() else {
        eprintln!("skip: set MINIIDE_TEST_PROJECT to a Unity project to run this");
        return;
    };
    let project = Project::load(&root).expect("load project");

    // Pick a class with a distinctive name, then look it up by name from a
    // *different* file's line that mentions it.
    let target = project
        .symbols
        .iter()
        .filter(|s| s.kind == "class")
        .find(|s| {
            project
                .files
                .iter()
                .any(|f| f.rel != s.file_rel && f.text.contains(&format!("{} ", s.name)))
        });
    let Some(target) = target else {
        eprintln!("跳过：没有合适的类");
        return;
    };

    let other = project
        .files
        .iter()
        .find(|f| f.rel != target.file_rel && f.text.contains(&format!("{} ", target.name)))
        .unwrap();
    let needle = format!("{} ", target.name);
    let pos = other
        .text
        .lines()
        .enumerate()
        .find_map(|(li, l)| {
            let chars: Vec<char> = l.chars().collect();
            let nlen = needle.chars().count();
            (0..=chars.len()).find_map(|c| {
                if c + nlen > chars.len() {
                    return None;
                }
                let seg: String = chars[c..c + nlen].iter().collect();
                if seg == needle {
                    Some((li as u32 + 1, c as u32 + 1))
                } else {
                    None
                }
            })
        })
        .unwrap();
    let def = project.definition(&other.rel, pos.0, pos.1);
    println!("word={} candidates={}", def.word, def.candidates.len());
    assert_eq!(def.word, target.name);
    assert!(!def.candidates.is_empty(), "没有找到定义候选");
    let best = &def.candidates[0];
    assert_eq!(best.symbol.name, target.name);
    println!("best -> {}:{} ({} {})", best.symbol.file_rel, best.symbol.line, best.symbol.kind, best.reason);
}

#[test]
fn searches_text() {
    let Some(root) = unity_root() else {
        eprintln!("skip: set MINIIDE_TEST_PROJECT to a Unity project to run this");
        return;
    };
    let project = Project::load(&root).expect("load project");
    let res = project.search("void", &SearchOpts::default()).unwrap();
    println!("搜索 void: {} 处 / {} 文件 / {}ms", res.total, res.files.len(), res.elapsed_ms);
    assert!(res.total > 5);
    assert!(res.elapsed_ms < 3000);
}

#[test]
fn indexes_package_sources() {
    let Some(root) = unity_root() else {
        eprintln!("skip: set MINIIDE_TEST_PROJECT to a Unity project to run this");
        return;
    };
    let mut project = Project::load(&root).expect("load project");
    let added = project.index_packages();
    println!(
        "files={} package_files={} symbols={} index={}ms",
        project.files.len(),
        project.package_files,
        project.symbols.len(),
        project.index_ms
    );
    if added == 0 {
        eprintln!("跳过：该项目没有 Library/PackageCache");
        return;
    }
    assert!(project.package_files > 100, "包源码太少");

    // A ugui / TMP / Timeline type should now be resolvable, because its real
    // source lives in Library/PackageCache.
    let hay = ["Image", "TMP_Text", "TimelineAsset", "Button"];
    let hit = project.symbols.iter().find(|s| {
        s.kind == "class" && hay.contains(&s.name.as_str()) && s.file_rel.starts_with("Library/PackageCache/")
    });
    assert!(hit.is_some(), "包源码里没有索引到任何熟悉的 Unity 类");
    println!("命中包源码类: {} -> {}", hit.unwrap().name, hit.unwrap().file_rel);

    // Indexing everything must still stay quick enough to feel instant.
    assert!(project.index_ms < 12_000, "索引太慢: {}ms", project.index_ms);}

#[test]
fn renders_unity_api_page() {
    let Some(root) = unity_root() else {
        eprintln!("skip: set MINIIDE_TEST_PROJECT to a Unity project to run this");
        return;
    };
    let project = Project::load(&root).expect("load project");
    let Some(docs) = mini_ide_lib::apidocs::ApiDocs::load(&project.unity_version) else {
        eprintln!("跳过：本机找不到 Unity 安装目录的 XML 文档");
        return;
    };
    println!("Unity API 类型数: {}", docs.type_count());
    let Some(doc) = docs.lookup("Vector3", "") else {
        panic!("Vector3 不在 API 索引里");
    };
    let page = docs.page(doc, Some("Distance"));
    assert!(page.contains("Unity API 文档"), "页面没有标注来源");
    assert!(page.contains("UnityEngine.Vector3"));
    assert!(page.contains("Distance"));
    println!("{}…", page.lines().take(6).collect::<Vec<_>>().join("\n"));
}

