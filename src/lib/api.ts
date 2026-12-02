import { invoke } from "@tauri-apps/api/core";

export type FileNode = {
  name: string;
  rel: string;
  is_dir: boolean;
  ext: string;
  size: number;
  children: FileNode[];
};

export type SymbolDto = {
  id: number;
  file: number;
  file_rel: string;
  name: string;
  kind: string;
  line: number;
  end_line: number;
  parent: number | null;
  container: string;
  ns: string;
  signature: string;
  modifiers: string;
  return_type: string;
  base_types: string;
  doc: string;
};

export type ProjectInfo = {
  root: string;
  name: string;
  unity_version: string;
  file_count: number;
  symbol_count: number;
  index_ms: number;
  tree: FileNode[];
  warnings: string[];
  /** Sources pulled from Library/PackageCache, indexed in a second phase. */
  package_files: number;
  /** True when the index was restored from the on-disk cache. */
  from_cache: boolean;
};

export type HitLine = {
  line: number;
  col: number;
  text: string;
  is_decl: boolean;
  container: string;
};

export type FileHits = { file: number; rel: string; hits: HitLine[] };

export type SearchResult = {
  files: FileHits[];
  total: number;
  truncated: boolean;
  elapsed_ms: number;
  files_scanned: number;
};

export type Candidate = { symbol: SymbolDto; score: number; reason: string };

export type DefinitionResult = {
  word: string;
  qualifier: string;
  candidates: Candidate[];
};

export type SearchOpts = {
  case_sensitive?: boolean;
  whole_word?: boolean;
  regex?: boolean;
  file_glob?: string;
  limit?: number;
};

export type StartupRequest = {
  root: string | null;
  rel: string | null;
  line: number;
  col: number;
};

export const api = {
  startupRequest: () => invoke<StartupRequest>("startup_request"),
  loadProject: (root: string, fresh = false) =>
    invoke<ProjectInfo>("load_project", { root, fresh }),
  /** Second phase: index Library/PackageCache sources. Returns [added, symbols, ms]. */
  indexPackages: () => invoke<[number, number, number]>("index_packages"),
  /** Read-only Unity engine API page for the word under the cursor. */
  apiPageAt: (rel: string, line: number, col: number) =>
    invoke<string | null>("api_page_at", { rel, line, col }),
  /** Engine API page for a bare word (used inside API pages). */
  apiPageFor: (word: string) => invoke<string | null>("api_page_for", { word }),
  apiDocStatus: () => invoke<string>("api_doc_status"),
  projectInfo: () => invoke<ProjectInfo | null>("project_info"),
  closeProject: () => invoke<void>("close_project"),
  readFile: (rel: string) => invoke<string>("read_file", { rel }),
  fileSymbols: (rel: string) => invoke<SymbolDto[]>("file_symbols", { rel }),
  findSymbols: (query: string, limit = 200) =>
    invoke<SymbolDto[]>("find_symbols", { query, limit }),
  search: (query: string, opts: SearchOpts = {}) =>
    invoke<SearchResult>("search", { query, opts }),
  definition: (rel: string, line: number, col: number) =>
    invoke<DefinitionResult>("definition", { rel, line, col }),
  references: (rel: string, line: number, col: number, limit = 500) =>
    invoke<SearchResult>("references", { rel, line, col, limit }),
};
