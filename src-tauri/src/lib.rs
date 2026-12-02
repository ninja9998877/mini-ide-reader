pub mod apidocs;
pub mod cache;
pub mod csharp;
pub mod project;

use apidocs::ApiDocs;
use project::{DefinitionResult, Project, ProjectInfo, SearchOpts, SearchResult, SymbolDto};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};

struct AppState {
    project: Mutex<Option<Project>>,
    /// Parsed Unity XML documentation, built on first use.
    apidocs: Mutex<Option<ApiDocs>>,
}

/// Render the Unity engine API page for `word` (optionally `Qualifier.word`).
fn render_api_page(state: &State<'_, AppState>, word: &str, qualifier: &str) -> Result<Option<String>, String> {
    let version = {
        let guard = state.project.lock().map_err(|e| e.to_string())?;
        guard
            .as_ref()
            .map(|p| p.unity_version.clone())
            .unwrap_or_default()
    };
    let mut guard = state.apidocs.lock().map_err(|e| e.to_string())?;
    if guard.is_none() {
        *guard = ApiDocs::load(&version);
    }
    let Some(docs) = guard.as_ref() else {
        return Ok(None);
    };
    let Some(doc) = docs.lookup(word, qualifier) else {
        return Ok(None);
    };
    let focus = if doc.name == word { None } else { Some(word) };
    Ok(Some(docs.page(doc, focus)))
}

/// Engine API page for the identifier at a project position. `None` means the
/// word is ordinary project code, so the caller keeps its normal message.
#[tauri::command]
fn api_page_at(
    state: State<'_, AppState>,
    rel: String,
    line: u32,
    col: u32,
) -> Result<Option<String>, String> {
    let found = {
        let guard = state.project.lock().map_err(|e| e.to_string())?;
        let Some(p) = guard.as_ref() else {
            return Ok(None);
        };
        p.word_at(&rel, line, col)
    };
    let Some((word, qualifier)) = found else {
        return Ok(None);
    };
    render_api_page(&state, &word, &qualifier)
}

/// Engine API page for a bare word. Used when F12 is pressed inside an API page
/// itself, where there is no project file to look the word up in.
#[tauri::command]
fn api_page_for(state: State<'_, AppState>, word: String) -> Result<Option<String>, String> {
    render_api_page(&state, word.trim(), "")
}

#[tauri::command]
fn api_doc_status(state: State<'_, AppState>) -> Result<String, String> {
    let version = {
        let guard = state.project.lock().map_err(|e| e.to_string())?;
        guard
            .as_ref()
            .map(|p| p.unity_version.clone())
            .unwrap_or_default()
    };
    let mut guard = state.apidocs.lock().map_err(|e| e.to_string())?;
    if guard.is_none() {
        *guard = ApiDocs::load(&version);
    }
    Ok(match guard.as_ref() {
        Some(d) => format!("Unity API 文档：{} 个类型", d.type_count()),
        None => "未找到 Unity 安装目录，引擎类无法显示 API 文档".to_string(),
    })
}

#[tauri::command]
fn load_project(state: State<'_, AppState>, root: String, fresh: Option<bool>) -> Result<ProjectInfo, String> {
    let path = PathBuf::from(&root);
    if !path.is_dir() {
        return Err(format!("目录不存在：{}", root));
    }
    // "重新索引" must actually re-read the project, not hand back what the
    // previous run cached.
    if fresh.unwrap_or(false) {
        crate::cache::invalidate(&path);
    }
    let project = Project::load(&path)?;
    let info = project.info();
    let mut guard = state.project.lock().map_err(|e| e.to_string())?;
    *guard = Some(project);
    // A stale engine-doc cache from another project version must not linger.
    drop(guard);
    if let Ok(mut docs) = state.apidocs.lock() {
        *docs = None;
    }
    Ok(info)
}

/// Index `Library/PackageCache` sources. Runs after the project is already
/// usable, so opening stays fast; the UI reports it as a second phase.
#[tauri::command]
fn index_packages(state: State<'_, AppState>) -> Result<(usize, usize, u128), String> {
    let mut guard = state.project.lock().map_err(|e| e.to_string())?;
    let p = guard.as_mut().ok_or("尚未加载项目")?;
    let started = std::time::Instant::now();
    let added = p.index_packages();
    Ok((added, p.symbols.len(), started.elapsed().as_millis()))
}

#[tauri::command]
fn project_info(state: State<'_, AppState>) -> Result<Option<ProjectInfo>, String> {
    let guard = state.project.lock().map_err(|e| e.to_string())?;
    Ok(guard.as_ref().map(|p| p.info()))
}

#[tauri::command]
fn close_project(state: State<'_, AppState>) -> Result<(), String> {
    let mut guard = state.project.lock().map_err(|e| e.to_string())?;
    *guard = None;
    Ok(())
}

#[tauri::command]
fn read_file(state: State<'_, AppState>, rel: String) -> Result<String, String> {
    let guard = state.project.lock().map_err(|e| e.to_string())?;
    let p = guard.as_ref().ok_or("尚未加载项目")?;
    let (_idx, text) = p.file_text(&rel)?;
    Ok(text)
}

#[tauri::command]
fn file_symbols(state: State<'_, AppState>, rel: String) -> Result<Vec<SymbolDto>, String> {
    let guard = state.project.lock().map_err(|e| e.to_string())?;
    let p = guard.as_ref().ok_or("尚未加载项目")?;
    Ok(p.file_symbols(&rel))
}

#[tauri::command]
fn find_symbols(state: State<'_, AppState>, query: String, limit: Option<usize>) -> Result<Vec<SymbolDto>, String> {
    let guard = state.project.lock().map_err(|e| e.to_string())?;
    let p = guard.as_ref().ok_or("尚未加载项目")?;
    Ok(p.find_symbols(&query, limit.unwrap_or(200)))
}

#[tauri::command]
fn search(state: State<'_, AppState>, query: String, opts: SearchOpts) -> Result<SearchResult, String> {
    let guard = state.project.lock().map_err(|e| e.to_string())?;
    let p = guard.as_ref().ok_or("尚未加载项目")?;
    p.search(&query, &opts)
}

#[tauri::command]
fn definition(
    state: State<'_, AppState>,
    rel: String,
    line: u32,
    col: u32,
) -> Result<DefinitionResult, String> {
    let guard = state.project.lock().map_err(|e| e.to_string())?;
    let p = guard.as_ref().ok_or("尚未加载项目")?;
    Ok(p.definition(&rel, line, col))
}

#[tauri::command]
fn references(
    state: State<'_, AppState>,
    rel: String,
    line: u32,
    col: u32,
    limit: Option<usize>,
) -> Result<SearchResult, String> {
    let guard = state.project.lock().map_err(|e| e.to_string())?;
    let p = guard.as_ref().ok_or("尚未加载项目")?;
    Ok(p.references(&rel, line, col, limit.unwrap_or(500)))
}

/// What the command line asked for at launch.
///
/// Unity and Explorer hand us a *file* (`MiniIDE "D:/Game/Assets/Scripts/Foo.cs"`),
/// while a shell or a shortcut usually hands us the project folder. Both must work:
/// the project is whichever ancestor of that path owns an `Assets` directory.
#[derive(serde::Serialize)]
struct StartupRequest {
    root: Option<String>,
    /// Path of the file to open, relative to `root`, `/`-separated.
    rel: Option<String>,
    line: u32,
    col: u32,
}

/// Nearest ancestor of `path` that owns an `Assets` folder — i.e. the Unity project.
fn unity_root_of(path: &PathBuf) -> Option<PathBuf> {
    let start = if path.is_dir() {
        path.clone()
    } else {
        path.parent()?.to_path_buf()
    };
    let mut cur: Option<&std::path::Path> = Some(start.as_path());
    // Prefer a directory that also looks like a project, then fall back to any `Assets` owner.
    let mut loose: Option<PathBuf> = None;
    while let Some(dir) = cur {
        if dir.join("Assets").is_dir() {
            if dir.join("ProjectSettings").is_dir() || dir.join("Library").is_dir() {
                return Some(dir.to_path_buf());
            }
            if loose.is_none() {
                loose = Some(dir.to_path_buf());
            }
        }
        cur = dir.parent();
    }
    loose
}

/// `Foo.cs:12` / `Foo.cs:12:5` — the `--goto` shape some editors use.
fn split_position(arg: &str) -> (String, Option<u32>, Option<u32>) {
    // Peel up to two numeric tails off the right. A drive-letter colon is safe
    // because `D` is not numeric, so `D:\Game\Foo.cs` stays whole.
    let mut nums: Vec<u32> = Vec::new(); // collected right-to-left: col, then line
    let mut head = arg;
    for _ in 0..2 {
        let Some(i) = head.rfind(':') else { break };
        let tail = &head[i + 1..];
        if tail.is_empty() || !tail.chars().all(|c| c.is_ascii_digit()) {
            break;
        }
        let Ok(n) = tail.parse::<u32>() else { break };
        nums.push(n);
        head = &head[..i];
    }
    match nums.len() {
        0 => (arg.to_string(), None, None),
        1 => (head.to_string(), Some(nums[0]), None),
        _ => (head.to_string(), Some(nums[1]), Some(nums[0])),
    }
}

#[tauri::command]
fn startup_request() -> StartupRequest {
    request_from_args(std::env::args().skip(1))
}

fn request_from_args<I: Iterator<Item = String>>(args: I) -> StartupRequest {
    let args: Vec<String> = args.collect();
    // Editors disagree on how to spell a position: `FILE:12` / `FILE:12:5`
    // (VS Code's `-g`), or `FILE.cs -g 12 5` (Visual Studio).
    let mut numbers: Vec<u32> = Vec::new();
    let mut paths: Vec<String> = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = &args[i];
        if a == "-g" || a == "--goto" || a == "--line" || a == "--column" {
            i += 1;
            continue;
        }
        if a.starts_with('-') && a.len() > 1 {
            i += 1;
            continue;
        }
        if !a.is_empty() && a.chars().all(|c| c.is_ascii_digit()) {
            if let Ok(n) = a.parse::<u32>() {
                numbers.push(n);
            }
        } else {
            paths.push(a.clone());
        }
        i += 1;
    }

    for raw in &paths {
        let (head, suffix_line, suffix_col) = split_position(raw);
        let p = PathBuf::from(&head);
        let Some(root) = unity_root_of(&p) else { continue };
        let rel = if p.is_file() {
            p.strip_prefix(&root)
                .ok()
                .map(|r| r.to_string_lossy().replace('\\', "/"))
        } else {
            None
        };
        let line = suffix_line.or_else(|| numbers.first().copied());
        let col = suffix_col.or_else(|| numbers.get(1).copied());
        return StartupRequest {
            root: Some(root.to_string_lossy().to_string()),
            rel,
            line: line.unwrap_or(1).max(1),
            col: col.unwrap_or(1).max(1),
        };
    }

    StartupRequest { root: None, rel: None, line: 1, col: 1 }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Double-clicking a `.cs` while MiniIDE is already open must reach the
        // window that is already showing a project, not spawn a second copy.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let req = request_from_args(argv.into_iter().skip(1));
            if req.root.is_some() {
                let _ = app.emit("startup-open", &req);
            }
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }))
        .manage(AppState {
            project: Mutex::new(None),
            apidocs: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            startup_request,
            load_project,
            index_packages,
            project_info,
            close_project,
            read_file,
            file_symbols,
            find_symbols,
            search,
            definition,
            references,
            api_page_at,
            api_page_for,
            api_doc_status
        ])
        .run(tauri::generate_context!())
        .expect("error while running MiniIDE");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn position_suffix_is_split_off_the_path() {
        assert_eq!(split_position("Foo.cs"), ("Foo.cs".to_string(), None, None));
        assert_eq!(split_position("Foo.cs:12"), ("Foo.cs".to_string(), Some(12), None));
        assert_eq!(
            split_position("Foo.cs:12:5"),
            ("Foo.cs".to_string(), Some(12), Some(5))
        );
    }

    #[test]
    fn windows_drive_letters_survive_position_splitting() {
        assert_eq!(
            split_position(r"D:\Game\Assets\Foo.cs"),
            (r"D:\Game\Assets\Foo.cs".to_string(), None, None)
        );
        assert_eq!(
            split_position(r"D:\Game\Assets\Foo.cs:12"),
            (r"D:\Game\Assets\Foo.cs".to_string(), Some(12), None)
        );
    }

    #[test]
    fn a_source_file_finds_the_project_that_owns_it() {
        let tmp = std::env::temp_dir().join(format!("miniide_root_{}", std::process::id()));
        let root = tmp.join("Game");
        std::fs::create_dir_all(root.join("Assets/Scripts")).unwrap();
        std::fs::create_dir_all(root.join("ProjectSettings")).unwrap();
        let file = root.join("Assets/Scripts/Foo.cs");
        std::fs::write(&file, "class Foo {}\n").unwrap();

        assert_eq!(unity_root_of(&file), Some(root.clone()));
        assert_eq!(unity_root_of(&root), Some(root.clone()));

        std::fs::remove_dir_all(&tmp).ok();
    }
}
