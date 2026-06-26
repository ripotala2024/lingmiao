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
      {/* 整个 wrap 作为定位锚点：完整尺寸的 relative 容器，浮层据此对齐输入框。
          不再用 absolute 箭头当 Popover.Trigger（会导致参照矩形塌陷到 0,0）。 */}
      <Popover.Anchor asChild>
        <div style={s.comboBoxWrap}>
          <input
            role="textbox"
            style={s.comboBoxInput}
            value={value}
            placeholder={placeholder}
            onChange={(e) => onChange(e.target.value)}
            onFocus={() => setOpen(true)}
          />
          {/* 箭头仅作视觉切换按钮，不参与 Popover 定位 */}
          <button
            type="button"
            style={s.comboBoxArrow}
            tabIndex={-1}
            aria-label="展开选项"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setOpen((v) => !v)}
          >
            <ChevronDown size={14} />
          </button>
        </div>
      </Popover.Anchor>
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
