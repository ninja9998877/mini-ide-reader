import type { Binding } from "../lib/keybindings";
import { formatCombo } from "../lib/keybindings";

type Props = {
  projectName: string | null;
  recent: string[];
  bindings: Binding[];
  onOpenProject: () => void;
  onOpenRecent: (root: string) => void;
  onQuickOpen: () => void;
};

export function Welcome({
  projectName,
  recent,
  bindings,
  onOpenProject,
  onOpenRecent,
  onQuickOpen,
}: Props) {
  const combo = (action: string, fallback: string) =>
    formatCombo(bindings.find((b) => b.action === action)?.combo || fallback);

  return (
    <div className="welcome">
      <div className="welcome-card">
        <h1>
          Mini<b>IDE</b>
        </h1>
        <p className="lead">
          只读的 Unity C# 浏览器：看代码、搜关键字、追引用、前后跳。没有编译、没有插件、没有等待。
          {projectName ? ` 当前项目：${projectName}。` : " 先打开一个 Unity 项目目录。"}
        </p>

        <div className="welcome-actions">
          <button className="btn small" onClick={onOpenProject}>
            📂 打开 Unity 项目
          </button>
          <button className="btn small ghost" onClick={onQuickOpen} disabled={!projectName}>
            🔎 快速打开文件 <span style={{ opacity: 0.7 }}>{combo("quickOpen", "Mod+P")}</span>
          </button>
        </div>

        <div className="feature-grid">
          <div className="feature">
            <div className="t">浏览代码</div>
            <div className="k">资源管理器 + 大纲 + 面包屑</div>
          </div>
          <div className="feature">
            <div className="t">查找关键字</div>
            <div className="k">{combo("searchProject", "Mod+Shift+F")} 全项目 / {combo("findInFile", "Mod+F")} 当前文件</div>
          </div>
          <div className="feature">
            <div className="t">查找引用</div>
            <div className="k">{combo("findReferences", "Shift+F12")} 光标处标识符</div>
          </div>
          <div className="feature">
            <div className="t">跳转定义</div>
            <div className="k">{combo("gotoDefinition", "F12")} 或 Ctrl+点击</div>
          </div>
          <div className="feature">
            <div className="t">前后页</div>
            <div className="k">{combo("navBack", "Alt+Left")} / {combo("navForward", "Alt+Right")}</div>
          </div>
          <div className="feature">
            <div className="t">快捷键</div>
            <div className="k">全部可自定义，兼容 VS Code / VS</div>
          </div>
        </div>

        {recent.length > 0 && (
          <ul className="recent-list">
            {recent.map((root) => (
              <li key={root} onClick={() => onOpenRecent(root)} title={root}>
                <span className="rname">{root.split(/[\\/]/).filter(Boolean).pop() || root}</span>
                <span className="rpath">{root}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
