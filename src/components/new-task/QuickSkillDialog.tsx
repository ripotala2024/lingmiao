import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Sparkles } from "lucide-react";
import type { QuickSkill } from "../../config/quickSkills";
import { buildFullPrompt } from "../../config/quickSkills";
import { ComboBox } from "./ComboBox";
import s from "../../styles";

interface GitBranchInfo {
  name: string;
  current: boolean;
  remote: string | null;
}

export interface QuickSkillDialogProps {
  skill: QuickSkill;
  projectPath: string;
  onSubmit: (fullPrompt: string) => void;
  onClose: () => void;
  optimize?: (raw: string) => Promise<string>;
}

export function QuickSkillDialog({
  skill,
  projectPath,
  onSubmit,
  onClose,
  optimize,
}: QuickSkillDialogProps) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [branches, setBranches] = useState<string[]>([]);
  const [optimizing, setOptimizing] = useState(false);
  // 优化后覆盖预览正文；用户改动字段时丢弃
  const [override, setOverride] = useState<string | null>(null);

  // 仅当有 branches 类字段时才拉取，失败静默留空（仍可自由输入）
  useEffect(() => {
    if (!skill.fields.some((f) => f.optionsSource === "branches") || !projectPath) return;
    invoke<GitBranchInfo[]>("git_list_branches", { projectPath })
      .then((list) => setBranches(list.filter((b) => b.remote === null).map((b) => b.name)))
      .catch(() => setBranches([]));
  }, [skill, projectPath]);

  const body = useMemo(() => skill.buildPrompt(values).trim(), [skill, values]);
  const previewBody = override ?? body;
  const fullPrompt = previewBody ? `${previewBody}\n\n${skill.slashName}` : "";
  const canSubmit = skill.fields.every((f) => !f.required || (values[f.key] ?? "").trim());

  function setField(key: string, v: string) {
    // 用户改字段则丢弃旧的优化结果
    setOverride(null);
    setValues((prev) => ({ ...prev, [key]: v }));
  }

  async function handleOptimize() {
    if (!optimize || !body || optimizing) return;
    setOptimizing(true);
    try {
      const optimized = await optimize(body);
      // 仅当优化结果非空且与原正文不同才覆盖预览
      if (optimized.trim() && optimized.trim() !== body) {
        setOverride(optimized.trim());
      }
    } finally {
      setOptimizing(false);
    }
  }

  function handleSubmit() {
    const out = override ? `${override}\n\n${skill.slashName}` : buildFullPrompt(skill, values);
    if (out) onSubmit(out);
  }

  function handleOverlayClick(e: React.MouseEvent) {
    if (e.target === e.currentTarget) onClose();
  }

  return (
    <div style={s.modalOverlay} onClick={handleOverlayClick}>
      <div style={s.quickSkillDialogBox}>
        <div style={s.quickSkillDialogTitle}>{skill.label}</div>

        {skill.fields.map((f) => {
          const opts = f.optionsSource === "branches" ? branches : (f.options ?? []);
          return (
            <div key={f.key} style={s.quickSkillField}>
              <label htmlFor={`qs-${f.key}`} style={s.quickSkillLabel}>
                {f.required ? `${f.label} *` : f.label}
              </label>
              {f.type === "textarea" ? (
                <textarea
                  id={`qs-${f.key}`}
                  style={s.quickSkillTextarea}
                  value={values[f.key] ?? ""}
                  placeholder={f.placeholder}
                  onChange={(e) => setField(f.key, e.target.value)}
                />
              ) : f.type === "combobox" ? (
                <ComboBox
                  value={values[f.key] ?? ""}
                  options={opts}
                  placeholder={f.placeholder}
                  onChange={(v) => setField(f.key, v)}
                />
              ) : (
                <input
                  id={`qs-${f.key}`}
                  style={s.quickSkillInput}
                  value={values[f.key] ?? ""}
                  placeholder={f.placeholder}
                  onChange={(e) => setField(f.key, e.target.value)}
                />
              )}
            </div>
          );
        })}

        <div style={s.quickSkillPreviewHeader}>
          <span>最终提示词预览</span>
          <button
            type="button"
            style={s.quickSkillOptimizeBtn}
            disabled={!optimize || !body || optimizing}
            onClick={handleOptimize}
          >
            <Sparkles size={12} /> {optimizing ? "优化中…" : "优化提示词"}
          </button>
        </div>
        <pre style={s.quickSkillPreview}>{fullPrompt || "（填写上方字段后生成）"}</pre>

        <div style={s.quickSkillActions}>
          <button
            type="button"
            style={s.quickSkillSubmitBtn}
            disabled={!canSubmit}
            onClick={handleSubmit}
          >
            填入任务
          </button>
        </div>
      </div>
    </div>
  );
}
