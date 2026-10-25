import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, ExternalLink, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { buildHandoffConfirmPoints } from "./handoffActions";
import s from "../../styles";

/**
 * 切到 WEB 会话的二次确认。
 *
 * 文案里必须说清「会终止本地进程」与「当前这一轮会丢」两点——设计文档反目标
 * 第 3 条把「不可逆操作没有提示」本身列为失败。第三点提示检查 git diff：CLI 自己
 * 补的合成 tool_result 也警告了「这次调用是否生效未知」。
 */
export function HandOffDialog({
  open,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useI18n();

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay style={s.forkDialogOverlay} />
        <Dialog.Content style={s.forkDialogBox}>
          <div style={s.forkDialogHeader}>
            <div style={s.forkDialogHeading}>
              <span style={s.forkDialogIcon}>
                <ExternalLink size={16} strokeWidth={2.1} />
              </span>
              <Dialog.Title style={s.forkDialogTitle}>{t("handoff.dialogTitle")}</Dialog.Title>
            </div>
            <Dialog.Close asChild>
              <button type="button" style={s.modalCloseBtn} aria-label={t("common.close")}>
                <X size={15} />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description style={s.forkDialogDescription}>
            {t("handoff.dialogDescription")}
          </Dialog.Description>
          <div style={s.handoffDialogPoints}>
            {buildHandoffConfirmPoints().map((key) => (
              <div key={key} style={s.handoffDialogPoint}>
                <span style={s.handoffDialogPointIcon}>
                  <AlertTriangle size={13} strokeWidth={2.1} />
                </span>
                <span>{t(key)}</span>
              </div>
            ))}
          </div>
          <div style={s.forkDialogActions}>
            <Dialog.Close asChild>
              <button type="button" style={s.forkDialogCancelBtn}>
                {t("common.cancel")}
              </button>
            </Dialog.Close>
            <button
              type="button"
              style={s.forkDialogPrimaryBtn}
              onClick={() => {
                onConfirm();
                onOpenChange(false);
              }}
            >
              {t("handoff.dialogConfirm")}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
