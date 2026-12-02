# MiniIDE

一个**只读**的极轻量 C# 代码阅读器，只做六件事，但每件都顺手：

1. 浏览代码文件
2. 查找关键字（全项目 / 当前文件）
3. 查找引用
4. 前进 / 后退导航
5. 跳转定义（跳到类或声明）
6. 打开 Unity 项目

没有编译、没有调试器、没有插件市场。单个 exe 约 6.1 MB。

索引只在源码真的变了的时候重建：第一次打开后会把索引写到磁盘缓存（`%LOCALAPPDATA%\MiniIDE\cache`，按项目路径分文件，源码压缩后存），下次启动只做一次目录扫描确认文件没变，然后直接载入。实测两个真实项目：大一点的（21,310 文件 / 327,159 符号，43 MB 缓存）冷启索引约 4s、热启 **1.5s**；小一点的（4,905 文件）冷启 1.2s、热启 0.25s（含包源码与磁盘缓存）。

![欢迎页](docs/01-welcome.png)

## 技术栈

| 层 | 选型 | 理由 |
| --- | --- | --- |
| 外壳 | Tauri 2 | 复用系统 WebView2，产物是单个 exe，不用打包 Chromium |
| 界面 | React 19 + TypeScript + Vite | 与既有项目一致的构建链 |
| 编辑器 | CodeMirror 6 | 只加载 C# 高亮所需的部分，按需分包 |
| 语义分析 | **自建轻量 C# 解析器**（`src-tauri/src/csharp.rs`） | 手写词法 + 启发式符号表，零依赖、毫秒级；不引入 OmniSharp/Roslyn |
| 索引缓存 | `src-tauri/src/cache.rs` | 指纹（每文件大小 + mtime）+ bincode + deflate，命中就跳过读盘和解析 |
| 引擎 API | **Unity XML 文档渲染器**（`src-tauri/src/apidocs.rs`） | 引擎类只有 DLL，没源码；直接把 `UnityEngine.xml` 转成只读页 |

符号表是浅层的：解析 `namespace` / 类型 / 成员声明、容器链与行号，**不做语义绑定**。跳转定义靠候选打分解决重名（同文件 +40、`using` 导入的命名空间 +30、同命名空间 +20、同容器 +25、调用点 +15、类型 +8、public +4、同一行 +30），分数接近时弹出候选列表让你选，而不是猜一个。这条边界是有意的——真正需要语义时再接 LSP，命令层（`src-tauri/src/lib.rs`）不用动。

### 引用能一路跳到底

`F12` 对三类目标都能落地，不会停在“找不到定义”：

| 目标 | 落点 |
| --- | --- |
| 你自己项目的类 | 源码行（重名时弹候选） |
| Unity 包源码（ugui、TextMeshPro、Timeline…） | `Library/PackageCache` 里的**真实 `.cs` 文件** |
| Unity 引擎类（`Transform`、`MonoBehaviour`…） | 由 XML 文档生成的**只读 API 页**，顶部如实写着“引擎只发布编译后的 DLL，没有可跳转的 C# 源码” |

引擎页不是伪造的源码：它只展示 Unity 官方文档里的类型名、程序集、命名空间、summary 和成员清单，并在页内继续支持 F12。

## 快捷键

全部可在应用内改键（`Ctrl+K` 打开对话框），冲突会被拦下。

编辑器里**右键**就能看到主要是哪几个动作（跳定义 / 查找引用 / 文件内查找 / 跳符号），每个旁边标着当前快捷键——快捷键改过之后菜单里的字也跟着变。

快速打开（`Shift+Alt+O`）按“名字优先”排序：你打出整个文件名，那个文件就在第一行；只在目录名里雾散命中的文件往后排。`Foo.cs:12` 这种带行号的输入也认。

| 动作 | 默认 |
| --- | --- |
| 快速打开文件 | `Shift+Alt+O` |
| 全项目查找 | `Ctrl+Shift+F` |
| 转到符号 | `Ctrl+T` |
| 转到定义 | `F12` / `Ctrl+点击` / 右键菜单 |
| 查找引用 | `Shift+F12` / 右键菜单 |
| 当前文件内查找 | `Ctrl+F` / 右键菜单 |
| 后退 / 前进 | `Alt+←` / `Alt+→`（也支持鼠标侧键） |
| 显示/隐藏侧栏 | `Ctrl+B` |
| 关闭标签 / 下个 / 上个 | `Ctrl+W` / `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| 打开项目 / 重建索引 | `Ctrl+O` / `Ctrl+Shift+R` |

## 开发

```powershell
npm install
npm run tauri:dev      # 热重载开发
npx tauri build --no-bundle   # 出 release 单文件 exe
```

产物在 `src-tauri/target/release/MiniIDE.exe`，可带项目路径启动：

```powershell
.\src-tauri\target\release\MiniIDE.exe D:\Work\MyGame
```

也可以直接把**文件**丢给它，从 Unity 里双击 `.cs` 就是这个路径：MiniIDE 会从文件向上找 `Assets` 目录推断出项目根，连同项目一起打开并定位到那个文件。位置后缀也认：`.\MiniIDE.exe Foo.cs:21`、`Foo.cs:21:5`、`Foo.cs -g 21 5`。

MiniIDE 是单实例的：已经开着的时候再双击 `.cs`，不会再弹一个窗口，而是把路径转给现有窗口去打开——项目换了就重新加载，没换就只开文件。

> 出包请用 `npx tauri build --no-bundle`，不要用裸 `cargo build --release`——后者不会把前端 dist 写进二进制，程序会去找 `devUrl` 然后白屏。

### 测试

```powershell
cd src-tauri; cargo test
```
`csharp.rs` / `project.rs` / `apidocs.rs` / `cache.rs` 的解析、索引与缓存单测，加上 `lib.rs` 的启动参数解析。

`tests/unity_project.rs` 默认跑仓库自带的 `examples/SampleGame`，所以 clone 下来就能跑；想拿真实项目做压力测试就指定环境变量：

```powershell
$env:MINIIDE_TEST_PROJECT="D:\Work\MyGame"; cargo test
```

`examples/SampleGame` 是生成的假 Unity 工程（`python tools/make_sample_project.py` 可重建），测试和截图都用它——不依赖任何人的本地项目。

### 快速打开排序

`node --experimental-strip-types tools/rank.test.mjs` 跑一套固定样例，验证“你打出的名字排第一”——不依赖浏览器，也不用起窗口。

### UI 自动化

WebView2 的内容不在原生窗口的绘制层里，`PrintWindow` / 截屏都抓不到。所以用 DevTools 协议驱动真实窗口：

```powershell
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9222"
.\src-tauri\target\release\MiniIDE.exe .\examples\SampleGame
```

```powershell
node tools/smoke.mjs                       # 32 项端到端冒烟
node tools/shots.mjs                       # 重拍 docs/ 里的截图
node tools/cdp.mjs shot out.png            # 截图
node tools/cdp.mjs eval "document.title"   # 求值
node tools/cdp.mjs click ".selector"
node tools/cdp.mjs key "Alt+Shift+O"
node tools/cdp.mjs type "CombatSystem"
```

冒烟脚本不写死任何文件名：它从当前打开的项目里自己挑目标（第一个 `.cs`、第一个 `.shader`、一个引用了 `MonoBehaviour` 的文件……），所以对任何 Unity 工程都能跑。

## 图标

图标和标题栏标记是同一个形状：深靛蓝圆角瓦片里放一对尖括号，中间一道琥珀色光标——看起来像“代码”，和 md-viewer 的文稿图标完全不同。全套 PNG / ICO / ICNS 由脚本生成，不依赖 ImageMagick 或 Inkscape：

```powershell
python tools/make_icon.py     # 重写 src-tauri/icons/ 全套 + public/favicon.png
```

改完图标要重新出包，Windows 任务栏缓存才会刷新（`build.rs` 里声明了 `rerun-if-changed=icons/*`，否则改了图标 Cargo 不会重新编译 `.rc` 资源，exe 会一直带着旧图标）。

## 截图

| | |
| --- | --- |
| ![编辑器与大纲](docs/02-editor-outline.png) | ![右键菜单](docs/03-references.png) |
| 编辑器 + 底部大纲，点击即跳行 | 右键菜单：跳定义 / 查找引用 / 文件内查找 / 跳符号 |
| ![查找引用](docs/03b-references-panel.png) | ![全项目查找](docs/04-project-search.png) |
| 查找引用按文件分组，显示命中的行 | 全项目查找，支持大小写 / 全词 / 正则 / 文件过滤 |
| ![Unity API 文档](docs/05-unity-api.png) | |
| `F12` 到引擎类时的只读 API 页 | |

## 已知取舍

- 后退/前进记录的是“跳转”：打开文件、跳符号、跳定义、点搜索结果，以及光标停下来超过 1 秒的位置（和 VS Code 一样）。只是路过光标、还在同一个位置徘徊不会刷屏历史。
- 资源管理器只列出“读得到的东西”：一个目录及其子目录里如果没有可显示的文件（只有美术、模型、`.meta`），这整个目录就不显示。
- 只支持 Unity 项目（识别 `ProjectSettings/ProjectVersion.txt`，自动跳过 `Library`/`Temp`/`obj`，但会单独索引 `Library/PackageCache`）。
- 搜索（`Ctrl+Shift+F`）覆盖资源管理器里能看到的**所有**文本文件（源码、shader、json、md、本地化 txt…），不只是 `.cs`：树上看得见的，就能打开、就能搜到。只有 `.cs` 会解析出符号表，其余文件只有文本。
- 索引缓存放在 `%LOCALAPPDATA%\MiniIDE\cache`，不进项目目录。任何一个文件被改动，整个缓存就作废重建（不做增量）；想强制重建就点工具栏的 `⟳` 或 `Ctrl+Shift+R`，它会先删掉缓存。
- `转到符号`（`Ctrl+T`）每次按键都由后端查一页结果（最多 200 条），不把全量符号表塞进前端——30 万个符号的 JSON 有 120 MB，那是每次启动都多等一秒的代价。
- 只读：没有编辑、保存、git 操作。光标可以自由移动、选中、翻页，但不能输入字符。
- Unity 引擎类没有本地源码，只能给 XML 文档页；`System.*` / `.NET` 类既无源码也无本地文档，会明确提示找不到。
- 语义解析是浅层的，泛型约束、别名、条件编译不追踪；重名靠候选列表解决。
- 内置 `@codemirror/legacy-modes` 的 C# 高亮，够读代码，不做语义着色。
