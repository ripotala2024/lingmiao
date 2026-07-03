import { useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { GitBranch, X, Folder } from "lucide-react";
import { useI18n } from "../i18n";
import { deriveRepoName } from "../utils/gitUrl";
import s from "../styles";

export function GitImportDialog({
  onClose,
  onSubmit,
}: {
  onClose: () => void;
  onSubmit: (gitUrl: string, parentDir: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [gitUrl, setGitUrl] = useState("");
  const [parentDir, setParentDir] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const repoName = deriveRepoName(gitUrl);
  const canSubmit = !loading && gitUrl.trim() !== "" && parentDir !== "" && repoName !== null;

  const handleChooseDir = async () => {
    try {
      const selected = await openDialog({ directory: true, multiple: false });
      if (selected) setParentDir(selected as string);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleSubmit = async () => {
    if (!canSubmit) return;
    setLoading(true);
    setError("");
    try {
      await onSubmit(gitUrl.trim(), parentDir);
    } catch (e) {
      setError(String(e));
      setLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && canSubmit) handleSubmit();
    if (e.key === "Escape" && !loading) onClose();
  };

  return (
    <div
      style={s.modalOverlay}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !loading) onClose();
      }}
    >
      <div style={s.gitImportDialogBox} onKeyDown={handleKeyDown}>
        <div style={s.gitImportHeader}>
          <div style={s.gitImportHeaderTitle}>
            <GitBranch size={16} strokeWidth={2} color="var(--text-hint)" />
            <span style={s.branchDialogTitle}>{t("gitImport.title")}</span>
          </div>
          <button style={s.modalCloseBtn} onClick={onClose} disabled={loading}>
            <X size={15} />
          </button>
        </div>

        <div>
          <label style={s.modalLabel}>{t("gitImport.urlLabel")}</label>
          <input
            style={s.branchInput}
            placeholder={t("gitImport.urlPlaceholder")}
            value={gitUrl}
            onChange={(e) => setGitUrl(e.target.value)}
            disabled={loading}
            autoFocus
          />
        </div>

        <div>
          <label style={s.modalLabel}>{t("gitImport.parentLabel")}</label>
          <div style={s.gitImportDirRow}>
            <span style={s.gitImportDirPath}>{parentDir || t("gitImport.parentEmpty")}</span>
            <button style={s.gitImportChooseBtn} onClick={handleChooseDir} disabled={loading}>
              <Folder size={13} strokeWidth={2} />
              {t("gitImport.choose")}
            </button>
          </div>
        </div>

        <div style={s.gitImportPreview}>
          {gitUrl.trim() === ""
            ? null
            : repoName === null
              ? <span style={s.gitImportPreviewInvalid}>{t("gitImport.previewInvalid")}</span>
              : <span>{t("gitImport.previewPrefix")} {parentDir ? `${parentDir}/${repoName}` : repoName}</span>}
        </div>

        {error && <div style={s.gitImportError}>{error}</div>}

        <div style={s.gitImportFooter}>
          <button style={s.modalCancelBtn} onClick={onClose} disabled={loading}>
            {t("gitImport.cancel")}
          </button>
          <button
            style={canSubmit ? s.modalSaveBtn : s.gitImportSubmitDisabled}
            onClick={handleSubmit}
            disabled={!canSubmit}
          >
            {loading ? t("gitImport.cloning") : t("gitImport.submit")}
          </button>
        </div>
      </div>
    </div>
  );
}
