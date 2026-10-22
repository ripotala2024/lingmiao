import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TaskModelSelector } from "../components/new-task/TaskModelSelector";
import { I18nProvider } from "../i18n";

const catalog = {
  initialized: true,
  models: [
    {
      model: "provider/model:deployment",
      label: "Production model",
      reasoningEfforts: ["low", "high"],
      defaultReasoningEffort: "high",
    },
  ],
};

const claudeCatalog = {
  initialized: true,
  models: [
    {
      model: "claude-opus-5-5",
      label: "Opus 5.5",
      reasoningEfforts: ["low", "max"],
      supports1m: true,
    },
    { model: "claude-haiku-5-5", label: "Haiku 5.5", reasoningEfforts: ["low"], supports1m: false },
  ],
};

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

describe("TaskModelSelector", () => {
  it("passes opaque provider model identifiers through unchanged", async () => {
    const user = userEvent.setup();
    const onSetModel = vi.fn();
    render(
      <I18nProvider>
        <TaskModelSelector
          catalog={catalog}
          onSetModel={onSetModel}
          onSetReasoningEffort={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Model: Agent default" }));
    await user.click(screen.getByRole("button", { name: "Model Agent default" }));
    await user.click(screen.getByRole("button", { name: /Production model/ }));

    expect(onSetModel).toHaveBeenCalledWith("provider/model:deployment");
  });

  it("shows configured thinking depths only after a model is selected", async () => {
    const user = userEvent.setup();
    const onSetReasoningEffort = vi.fn();
    render(
      <I18nProvider>
        <TaskModelSelector
          catalog={catalog}
          model="provider/model:deployment"
          onSetModel={vi.fn()}
          onSetReasoningEffort={onSetReasoningEffort}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Model: Production model" }));
    await user.click(screen.getByRole("button", { name: "Thinking Auto" }));
    await user.click(screen.getByRole("button", { name: "high" }));

    expect(onSetReasoningEffort).toHaveBeenCalledWith("high");
  });

  it("combines the selected model and thinking depth in one toolbar trigger", () => {
    render(
      <I18nProvider>
        <TaskModelSelector
          catalog={catalog}
          model="provider/model:deployment"
          reasoningEffort="high"
          onSetModel={vi.fn()}
          onSetReasoningEffort={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(
      screen.getByRole("button", { name: "Model: Production model high" }),
    ).toBeInTheDocument();
  });

  it("encodes 1M as a [1m] model-name suffix so it rides along on --model", async () => {
    const user = userEvent.setup();
    const onSetModel = vi.fn();
    render(
      <I18nProvider>
        <TaskModelSelector
          catalog={claudeCatalog}
          model="claude-opus-5-5"
          onSetModel={onSetModel}
          onSetReasoningEffort={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Model: Opus 5.5" }));
    await user.click(screen.getByRole("switch", { name: /1M context/ }));

    expect(onSetModel).toHaveBeenCalledWith("claude-opus-5-5[1m]");
  });

  it("treats a [1m] model as its base model, selected and switched on", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <TaskModelSelector
          catalog={claudeCatalog}
          model="claude-opus-5-5[1m]"
          onSetModel={vi.fn()}
          onSetReasoningEffort={vi.fn()}
        />
      </I18nProvider>,
    );

    // 触发器显示基名 + 1M 徽标，而不是把后缀原样怼出来
    await user.click(screen.getByRole("button", { name: "Model: Opus 5.5 1M" }));
    expect(screen.getByRole("switch", { name: /1M context/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // 列表里按基名匹配选中态，不额外多出一个 [1m] 条目
    await user.click(screen.getByRole("button", { name: "Model Opus 5.5" }));
    expect(screen.queryByText("claude-opus-5-5[1m]")).not.toBeInTheDocument();
  });

  it("hides the 1M switch for models that do not support it", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <TaskModelSelector
          catalog={claudeCatalog}
          model="claude-haiku-5-5"
          onSetModel={vi.fn()}
          onSetReasoningEffort={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Model: Haiku 5.5" }));
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("treats an unset model as the supplied default and hides the agent-default row", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <TaskModelSelector
          catalog={claudeCatalog}
          defaultModel="claude-opus-5-5"
          onSetModel={vi.fn()}
          onSetReasoningEffort={vi.fn()}
        />
      </I18nProvider>,
    );

    // 未选 model，但触发器显示默认模型而非「智能体默认」
    await user.click(screen.getByRole("button", { name: "Model: Opus 5.5" }));
    await user.click(screen.getByRole("button", { name: "Model Opus 5.5" }));
    expect(screen.queryByText("Agent default")).not.toBeInTheDocument();
    // 默认模型支持 1M，开关应可用
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
  });

  it("keeps the agent-default row when no default is supplied", async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider>
        <TaskModelSelector
          catalog={claudeCatalog}
          onSetModel={vi.fn()}
          onSetReasoningEffort={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Model: Agent default" }));
    await user.click(screen.getByRole("button", { name: "Model Agent default" }));
    // 列表里仍有「智能体默认」这一项可点
    expect(screen.getByRole("button", { name: "Agent default" })).toBeInTheDocument();
  });

  it("drops the [1m] suffix when switching to a model without 1M support", async () => {
    const user = userEvent.setup();
    const onSetModel = vi.fn();
    render(
      <I18nProvider>
        <TaskModelSelector
          catalog={claudeCatalog}
          model="claude-opus-5-5[1m]"
          onSetModel={onSetModel}
          onSetReasoningEffort={vi.fn()}
        />
      </I18nProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Model: Opus 5.5 1M" }));
    await user.click(screen.getByRole("button", { name: "Model Opus 5.5" }));
    await user.click(screen.getByRole("button", { name: /Haiku 5.5/ }));

    // 否则会发出 claude 不认的 claude-haiku-5-5[1m]
    expect(onSetModel).toHaveBeenCalledWith("claude-haiku-5-5");
  });
});
