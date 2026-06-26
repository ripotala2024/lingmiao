import { useMemo, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { ChevronDown } from "lucide-react";
import s from "../../styles";

export interface ComboBoxProps {
  value: string;
  options: string[];
  placeholder?: string;
  onChange: (v: string) => void;
}

export function ComboBox({ value, options, placeholder, onChange }: ComboBoxProps) {
  const [open, setOpen] = useState(false);

  // 按当前输入做子串过滤，空字符串展示全部候选
  const filtered = useMemo(() => {
    const q = value.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.toLowerCase().includes(q));
  }, [options, value]);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <div style={s.comboBoxWrap}>
        {/* Anchor 与 wrap 等宽，使下拉列表对齐输入框 */}
        <Popover.Anchor asChild>
          <div style={{ width: "100%", display: "flex", alignItems: "center" }}>
            <input
              role="textbox"
              style={s.comboBoxInput}
              value={value}
              placeholder={placeholder}
              onChange={(e) => onChange(e.target.value)}
              onFocus={() => setOpen(true)}
            />
          </div>
        </Popover.Anchor>
        {/* 箭头触发器叠加在输入框右侧 */}
        <Popover.Trigger asChild>
          <button
            type="button"
            style={s.comboBoxArrow}
            tabIndex={-1}
            aria-label="展开选项"
          >
            <ChevronDown size={14} />
          </button>
        </Popover.Trigger>
      </div>
      <Popover.Portal>
        <Popover.Content
          style={s.comboBoxList}
          sideOffset={4}
          align="start"
          // 阻止 Popover 打开时抢焦点，保持输入框焦点
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          {filtered.length === 0 ? (
            <div style={s.comboBoxEmpty}>无匹配，可直接输入</div>
          ) : (
            filtered.map((o) => (
              <div
                key={o}
                style={s.comboBoxOption}
                // onMouseDown + preventDefault 阻止 blur 先于 click 执行，确保选项能被点到
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(o);
                  setOpen(false);
                }}
              >
                {o}
              </div>
            ))
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
