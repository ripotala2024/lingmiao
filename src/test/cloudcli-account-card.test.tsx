import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { AccountCard } from "../components/app-settings/cloudcli/AccountCard";
import {
  accountActionAvailability,
  generateStrongPassword,
  type CloudCliAuthStatus,
} from "../components/app-settings/cloudcli/types";
import { translations } from "../i18n";

vi.mock("../i18n", async () => {
  const actual = await vi.importActual<typeof import("../i18n")>("../i18n");
  return { ...actual, useI18n: () => ({ t: (k: string) => k }) };
});

const UNREACHABLE: CloudCliAuthStatus = {
  reachable: false,
  needsSetup: null,
  credentialsSaved: false,
  loginOk: null,
  baseUrl: "http://127.0.0.1:3001",
};

const FRESH: CloudCliAuthStatus = {
  reachable: true,
  needsSetup: true,
  credentialsSaved: false,
  loginOk: null,
  baseUrl: "http://127.0.0.1:3001",
};

/** 用户卡住的中间态：服务那边已注册，但灵妙不知道密码。 */
const STUCK: CloudCliAuthStatus = {
  reachable: true,
  needsSetup: false,
  credentialsSaved: false,
  loginOk: null,
  baseUrl: "http://127.0.0.1:3001",
};

const CONNECTED: CloudCliAuthStatus = {
  reachable: true,
  needsSetup: false,
  credentialsSaved: true,
  loginOk: true,
  baseUrl: "http://127.0.0.1:3001",
};

function renderCard(status: CloudCliAuthStatus, overrides = {}) {
  const props = {
    status,
    busy: false,
    onRegister: vi.fn().mockResolvedValue(undefined),
    onHandFill: vi.fn().mockResolvedValue(undefined),
    onCreateApiKey: vi.fn().mockResolvedValue("ck_test"),
    onReset: vi.fn().mockResolvedValue(""),
    onRefresh: vi.fn(),
    ...overrides,
  };
  render(<AccountCard {...props} />);
  return props;
}

describe("账号卡片的动作可用性", () => {
  it("未注册 → 可一键注册，不可手填（没账号可填）", () => {
    const a = accountActionAvailability(FRESH);
    expect(a.canRegister).toBe(true);
    expect(a.canHandFill).toBe(false);
  });

  it("已注册但灵妙没凭据 → 这正是用户卡住的中间态：必须可手填", () => {
    // Spec A §5.1 卡片四明文要求。唯一的替代出路是清空重置，
    // 那会毁掉已有账号与会话索引。
    const a = accountActionAvailability(STUCK);
    expect(a.canHandFill).toBe(true);
    expect(a.canRegister).toBe(false);
    expect(a.canReset).toBe(true);
    expect(a.canCreateApiKey).toBe(false);
  });

  it("已注册且凭据可用 → 可签发 api key", () => {
    const a = accountActionAvailability(CONNECTED);
    expect(a.canCreateApiKey).toBe(true);
    expect(a.canReset).toBe(true);
  });

  it("服务不可达 → 除手填外全部禁用（它们都要打服务）", () => {
    const a = accountActionAvailability(UNREACHABLE);
    expect(a.canRegister).toBe(false);
    expect(a.canCreateApiKey).toBe(false);
    expect(a.canReset).toBe(false);
    // 手填仍允许：用户可能先配好凭据再起服务
    expect(a.canHandFill).toBe(true);
  });

  it("凭据存了但登录失败 → 仍可手填以纠正密码", () => {
    // 这是改错密码的唯一入口；关掉它用户只能去清空重置
    const a = accountActionAvailability({ ...CONNECTED, loginOk: false });
    expect(a.canHandFill).toBe(true);
    // 登录不通时签发 api key 必然 401，不要给一个注定失败的按钮
    expect(a.canCreateApiKey).toBe(false);
  });
});

describe("强密码生成", () => {
  it("满足服务端规则（>=6）且实际远超", () => {
    expect(generateStrongPassword().length).toBeGreaterThanOrEqual(20);
  });

  it("每次不同", () => {
    expect(generateStrongPassword()).not.toBe(generateStrongPassword());
  });

  it("混合大小写、数字与符号", () => {
    const pw = generateStrongPassword();
    expect(pw).toMatch(/[a-z]/);
    expect(pw).toMatch(/[A-Z]/);
    expect(pw).toMatch(/[0-9]/);
    expect(pw).toMatch(/[^A-Za-z0-9]/);
  });
});

describe("手填凭据", () => {
  beforeEach(() => vi.clearAllMocks());

  it("提交走 onHandFill（后端保证先校验再写盘）", async () => {
    // Review Focus 2：前端不得有「先存后验」的路径，
    // 唯一入口是后端的 verify_and_save_credentials
    const props = renderCard(STUCK);
    fireEvent.click(screen.getByText("cloudcli.account.handFill").closest("button")!);
    fireEvent.change(screen.getByLabelText("cloudcli.account.username"), {
      target: { value: "popofish2024@gmail.com" },
    });
    fireEvent.change(screen.getByLabelText("cloudcli.account.password"), {
      target: { value: "secret-pw" },
    });
    fireEvent.click(screen.getByText("cloudcli.account.verifyAndSave").closest("button")!);
    await waitFor(() =>
      expect(props.onHandFill).toHaveBeenCalledWith(
        expect.objectContaining({
          username: "popofish2024@gmail.com",
          password: "secret-pw",
        }),
      ),
    );
  });

  it("空用户名或空密码时提交按钮禁用", () => {
    renderCard(STUCK);
    fireEvent.click(screen.getByText("cloudcli.account.handFill").closest("button")!);
    const submit = screen.getByText("cloudcli.account.verifyAndSave").closest("button")!;
    expect(submit.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("cloudcli.account.username"), {
      target: { value: "u" },
    });
    expect(submit.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("cloudcli.account.password"), {
      target: { value: "p" },
    });
    expect(submit.disabled).toBe(false);
  });

  it("密码输入框是 type=password", () => {
    renderCard(STUCK);
    fireEvent.click(screen.getByText("cloudcli.account.handFill").closest("button")!);
    expect(screen.getByLabelText("cloudcli.account.password").getAttribute("type")).toBe(
      "password",
    );
  });

  it("校验失败时展示错误且表单不关闭（用户要能改密码重试）", async () => {
    const props = renderCard(STUCK, {
      onHandFill: vi.fn().mockRejectedValue("cloudcli.login.badCredentials"),
    });
    fireEvent.click(screen.getByText("cloudcli.account.handFill").closest("button")!);
    fireEvent.change(screen.getByLabelText("cloudcli.account.username"), {
      target: { value: "u" },
    });
    fireEvent.change(screen.getByLabelText("cloudcli.account.password"), {
      target: { value: "wrong" },
    });
    fireEvent.click(screen.getByText("cloudcli.account.verifyAndSave").closest("button")!);
    await waitFor(() => expect(screen.getByText(/badCredentials/)).toBeTruthy());
    expect(props.onHandFill).toHaveBeenCalledTimes(1);
    // 表单仍在，密码还在输入框里
    expect(screen.getByLabelText("cloudcli.account.password")).toBeTruthy();
  });
});

describe("一键注册", () => {
  beforeEach(() => vi.clearAllMocks());

  it("注册成功后显示生成的密码供用户保存", async () => {
    const props = renderCard(FRESH);
    fireEvent.click(screen.getByText("cloudcli.account.register").closest("button")!);
    fireEvent.change(screen.getByLabelText("cloudcli.account.username"), {
      target: { value: "me@example.com" },
    });
    const submit = screen.getByText("cloudcli.account.doRegister").closest("button")!;
    fireEvent.click(submit);
    await waitFor(() => expect(props.onRegister).toHaveBeenCalledTimes(1));
    // 密码是我们生成的，只此一次能看到，必须呈现出来
    await waitFor(() => expect(screen.getByText("cloudcli.account.savePasswordHint")).toBeTruthy());
  });

  it("已注册时后端返回的 403 被翻成出路，而不是英文原文", async () => {
    // Review Focus 3：用户需要知道的是「改用手填或清空重置」
    renderCard(FRESH, {
      onRegister: vi.fn().mockRejectedValue("cloudcli.register.alreadyConfigured"),
    });
    fireEvent.click(screen.getByText("cloudcli.account.register").closest("button")!);
    fireEvent.change(screen.getByLabelText("cloudcli.account.username"), {
      target: { value: "me@example.com" },
    });
    fireEvent.click(screen.getByText("cloudcli.account.doRegister").closest("button")!);
    await waitFor(() => expect(screen.getByText(/alreadyConfigured/)).toBeTruthy());
  });

  it("文案把两条出路都写清楚了，且用词与按钮一致", () => {
    // 出路必须指名按钮上的词，否则用户读完还得猜点哪个
    expect(translations.zh["cloudcli.register.alreadyConfigured"]).toMatch(/手填|填写/);
    expect(translations.zh["cloudcli.register.alreadyConfigured"]).toMatch(/清空/);
    expect(translations.zh["cloudcli.account.reset"]).toMatch(/清空/);
    expect(translations.en["cloudcli.register.alreadyConfigured"]).toMatch(/fill|enter/i);
    expect(translations.en["cloudcli.register.alreadyConfigured"]).toMatch(/reset/i);
    expect(translations.en["cloudcli.account.reset"]).toMatch(/reset/i);
  });
});

describe("签发 api key", () => {
  beforeEach(() => vi.clearAllMocks());

  it("显示一次且说明能力边界", async () => {
    const props = renderCard(CONNECTED);
    fireEvent.click(screen.getByText("cloudcli.account.createApiKey").closest("button")!);
    await waitFor(() => expect(props.onCreateApiKey).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("ck_test")).toBeTruthy());
    // 实测 ck_ key 对 /api/providers/* 与 WS 一律 401，不说清用户会拿它去配接管
    expect(screen.getByText("cloudcli.account.apiKeyScopeHint")).toBeTruthy();
  });

  it("能力边界文案点明了它不能用于会话接管", () => {
    expect(translations.zh["cloudcli.account.apiKeyScopeHint"]).toMatch(/接管|providers|会话/);
    expect(translations.en["cloudcli.account.apiKeyScopeHint"]).toMatch(
      /handoff|providers|session/i,
    );
  });

  it("签发失败时显示的是译文，不是带状态码的裸 key", async () => {
    // t() 查不到 key 时原样返回 key（i18n.tsx:1745），所以后端若把状态码拼进 key
    // （"cloudcli.apiKey.failed:500"），用户看到的就是这串字面量。
    renderCard(CONNECTED, {
      onCreateApiKey: vi.fn().mockRejectedValue("cloudcli.apiKey.failed"),
    });
    fireEvent.click(screen.getByText("cloudcli.account.createApiKey").closest("button")!);
    await waitFor(() => expect(screen.getByText("cloudcli.apiKey.failed")).toBeTruthy());
    // 词典里必须有这个 key（无后缀），否则上面那条通过了也是假绿
    expect(translations.zh["cloudcli.apiKey.failed"]).toBeTruthy();
    expect(translations.en["cloudcli.apiKey.failed"]).toBeTruthy();
  });
});

describe("清空重置", () => {
  beforeEach(() => vi.clearAllMocks());

  it("必须二次确认后才调用 onReset", async () => {
    const props = renderCard(CONNECTED);
    fireEvent.click(screen.getByText("cloudcli.account.reset").closest("button")!);
    // 点一下只是开确认框，不能直接执行
    expect(props.onReset).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("cloudcli.account.confirmReset").closest("button")!);
    await waitFor(() => expect(props.onReset).toHaveBeenCalledTimes(1));
  });

  it("确认框文案说清丢什么、不丢什么", () => {
    // 丢的是 CloudCLI 的账号与会话索引；~/.claude/projects 下的 transcript 本体不受影响
    expect(translations.zh["cloudcli.reset.warning"]).toMatch(/会话索引|索引/);
    expect(translations.zh["cloudcli.reset.warning"]).toMatch(/不受影响|不会丢|仍然保留/);
    expect(translations.en["cloudcli.reset.warning"]).toMatch(/index/i);
    expect(translations.en["cloudcli.reset.warning"]).toMatch(/not affected|unaffected|intact/i);
  });

  it("文案提到会先备份", () => {
    // 备份是强制的（auth.db 含两万多条会话索引），用户该知道有退路
    expect(translations.zh["cloudcli.reset.warning"]).toMatch(/备份/);
    expect(translations.en["cloudcli.reset.warning"]).toMatch(/back ?up/i);
  });

  it("重置完成后展示备份路径", async () => {
    renderCard(CONNECTED, {
      onReset: vi.fn().mockResolvedValue("/Users/x/.cloudcli/auth.db.backup-1792900000000"),
    });
    fireEvent.click(screen.getByText("cloudcli.account.reset").closest("button")!);
    fireEvent.click(screen.getByText("cloudcli.account.confirmReset").closest("button")!);
    await waitFor(() =>
      expect(screen.getByText(/auth\.db\.backup-1792900000000/)).toBeTruthy(),
    );
  });

  it("服务是外部启动时后端的拒绝被展示出来，而非静默失败", async () => {
    // Review Focus 4 的前置：我们停不了别人的服务，所以也不能带着占用去删库
    renderCard(CONNECTED, {
      onReset: vi.fn().mockRejectedValue("cloudcli.reset.externalRunning"),
    });
    fireEvent.click(screen.getByText("cloudcli.account.reset").closest("button")!);
    fireEvent.click(screen.getByText("cloudcli.account.confirmReset").closest("button")!);
    await waitFor(() => expect(screen.getByText(/externalRunning/)).toBeTruthy());
  });
});

describe("手填入口的视觉权重与措辞随状态变化", () => {
  it("未接入时是主动作：primary 样式 + 「填写已有账号」", () => {
    // 浏览器核对时发现的问题：已接入状态下它仍是满色 primary，
    // 像在催用户再填一次，而此时它只是改密码的入口。
    renderCard(STUCK);
    const btn = screen.getByText("cloudcli.account.handFill").closest("button")!;
    expect(btn.style.background).toBe("var(--primary-action-bg)");
  });

  it("已接入时降为次要样式，且措辞改成「更换凭据」", () => {
    renderCard(CONNECTED);
    expect(screen.queryByText("cloudcli.account.handFill")).toBeNull();
    const btn = screen.getByText("cloudcli.account.changeCredentials").closest("button")!;
    expect(btn.style.background).toBe("var(--bg-card)");
    // 仍然可用——这是改错密码的唯一入口
    expect(btn.disabled).toBe(false);
  });

  it("凭据失效时仍是主动作（用户此刻就该去改）", () => {
    renderCard({ ...CONNECTED, loginOk: false });
    const btn = screen.getByText("cloudcli.account.handFill").closest("button")!;
    expect(btn.style.background).toBe("var(--primary-action-bg)");
  });
});

describe("卡片不泄露已存密码", () => {
  it("已接入状态下不渲染密码值（后端也不回传）", () => {
    renderCard(CONNECTED);
    // 已接入时只显示状态，不该有任何密码输入框预填
    expect(screen.queryByLabelText("cloudcli.account.password")).toBeNull();
  });
});
