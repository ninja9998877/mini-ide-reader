import { useEffect, useMemo, useState } from "react";
import {
  ACTIONS,
  comboFromEvent,
  findDuplicate,
  formatCombo,
  type ActionId,
  type Binding,
} from "../lib/keybindings";

type Props = {
  bindings: Binding[];
  onSave: (next: Binding[]) => void;
  onReset: () => void;
  onClose: () => void;
};

export function KeybindingsDialog({ bindings, onSave, onReset, onClose }: Props) {
  const [draft, setDraft] = useState<Binding[]>(() => bindings.map((b) => ({ ...b })));
  const [recording, setRecording] = useState<ActionId | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);

  // Global capture while recording, so any chord can be bound — including ones
  // that would otherwise trigger an action.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecording(null);
        setConflict(null);
        return;
      }
      const combo = comboFromEvent(e);
      if (!combo) return;
      const dup = findDuplicate(draft.filter((b) => b.action !== recording), combo);
      setDraft((prev) => prev.map((b) => (b.action === recording ? { ...b, combo } : b)));
      setConflict(dup ? `${formatCombo(dup.combo)} 已用于「${ACTIONS.find((a) => a.id === dup.action)?.label ?? dup.action}」` : null);
      setRecording(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording, draft]);

  const conflictFor = useMemo(() => {
    const map = new Map<ActionId, string>();
    for (const b of draft) {
      const dup = findDuplicate(draft.filter((x) => x.action !== b.action), b.combo);
      if (dup) {
        const other = ACTIONS.find((a) => a.id === dup.action)?.label ?? dup.action;
        map.set(b.action, `与「${other}」重复`);
      }
    }
    return map;
  }, [draft]);

  const hasConflict = conflictFor.size > 0;

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="dialog" onMouseDown={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <span>快捷键设置</span>
          <span className="spacer" />
          <button className="icon-btn" onClick={onClose} title="关闭">
            ✕
          </button>
        </div>
        <div className="dialog-body">
          {ACTIONS.map((action) => {
            const binding = draft.find((b) => b.action === action.id);
            const isRecording = recording === action.id;
            const bad = conflictFor.get(action.id);
            return (
              <div className="binding-row" key={action.id}>
                <span className="label">
                  {action.label}
                  <div className="hint">{action.hint}</div>
                </span>
                <button
                  className={`kbd ${isRecording ? "recording" : ""} ${bad ? "conflict" : ""}`}
                  title={bad || "点击后按下新的组合键"}
                  onClick={() => {
                    setConflict(null);
                    setRecording(isRecording ? null : action.id);
                  }}
                >
                  {isRecording ? "按键…" : formatCombo(binding?.combo || "")}
                </button>
              </div>
            );
          })}
        </div>
        <div className="dialog-foot">
          {conflict && <span style={{ color: "#ffb3b0", fontSize: 11 }}>{conflict}</span>}
          {hasConflict && !conflict && <span style={{ color: "#ffb3b0", fontSize: 11 }}>存在重复快捷键</span>}
          <span className="spacer" />
          <button
            className="btn small ghost"
            onClick={() => {
              setDraft(ACTIONS.map((a) => ({ action: a.id, combo: "" })));
              setConflict(null);
            }}
          >
            全部清除
          </button>
          <button className="btn small ghost" onClick={onReset}>
            恢复默认
          </button>
          <button
            className="btn small"
            disabled={hasConflict}
            onClick={() => {
              onSave(draft.filter((b) => b.combo));
              onClose();
            }}
          >
            保存
          </button>
        </div>
      </div>
    </div>
  );
}
