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
  /** 智能路由开启时只产出结构化正文，slash 头留给 /aib:go（避免双 slash 头堆叠） */
  autoRoute?: boolean;
  onSubmit: (fullPrompt: string) => void;
  onClose: () => void;
  optimize?: (raw: string) => Promise<string>;
}

export function QuickSkillDialog({
  skill,
  projectPath,
  autoRoute = false,
  onSubmit,
  onClose,
  optimize,
}: QuickSkillDialogProps) {
  // 用静态默认值初始化 values（仅 combobox 的 defaultValue），动态 branches 字段在加载后再填
  const [values, setValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const f of skill.fields) {
      if (f.defaultValue && f.optionsSource !== "branches") init[f.key] = f.defaultValue;
    }
    return init;
  });
  const [branches, setBranches] = useState<string[]>([]);
  const [optimizing, setOptimizing] = useState(false);
  // 优化后覆盖预览正文；用户改动字段时丢弃
  const [override, setOverride] = useState<string | null>(null);

  // 仅当有 branches 类字段时才拉取，失败静默留空（仍可自由输入）
  useEffect(() => {
    const branchFields = skill.fields.filter((f) => f.optionsSource === "branches");
    if (branchFields.length === 0 || !projectPath) return;
    invoke<GitBranchInfo[]>("git_list_branches", { projectPath })
      .then((list) => {
        const local = list.filter((b) => b.remote === null);
        const names = local.map((b) => b.name);
        setBranches(names);
        // 为每个分支字段挑默认值（用户未填时）：优先 main/master，否则当前分支，再否则配置兜底
        const preferred =
          names.find((n) => n === "main" || n === "master") ??
          local.find((b) => b.current)?.name ??
          undefined;
        if (preferred) {
          setValues((prev) => {
            const next = { ...prev };
            for (const f of branchFields) {
              if (!(next[f.key] ?? "").trim()) next[f.key] = preferred;
            }
            return next;
          });
        }
      })
      .catch(() => setBranches([]));
  }, [skill, projectPath]);

  const body = useMemo(() => skill.buildPrompt(values).trim(), [skill, values]);
  const previewBody = override ?? body;
  // 命令/技能在前，正文在后；智能路由开启时省略 slash 头（由 /aib:go 占位）
  const fullPrompt = !previewBody
    ? ""
    : autoRoute
      ? previewBody
      : `${skill.slashName}\n\n${previewBody}`;
  const canSubmit = skill.fields.every((f) => !f.required || (values[f.key] ?? "").trim());

  function setField(key: string, v: string) {
    // 用户改字段则丢弃旧的优化结果
    setOverride(null);
    setValues((prev) => ({ ...prev, [key]: v }));
  }

  async function handleOptimize() {
    // 必填项未满足或正文为空时不允许优化（优化空内容没有意义）
    if (!optimize || !canSubmit || !body || optimizing) return;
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
    // 优化过的正文走 override 分支，未优化的走配置侧统一拼装；两者的头部规则必须一致
    const out = override
      ? autoRoute
        ? override
        : `${skill.slashName}\n\n${override}`
      : buildFullPrompt(skill, values, { autoRoute });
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
            disabled={!optimize || !canSubmit || !body || optimizing}
            onClick={handleOptimize}
          >
            <Sparkles size={12} /> {optimizing ? "优化中…" : "优化提示词"}
          </button>
        </div>
        <pre style={s.quickSkillPreview}>{fullPrompt || "（填写上方字段后生成）"}</pre>

        <div style={s.quickSkillActions}>
          <button type="button" style={s.modalCancelBtn} onClick={onClose}>
            取消
          </button>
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
