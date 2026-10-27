import { describe, it, expect } from "vitest";
import {
  cloudCliLaunchState,
  launchBlockedReasonKey,
  launchTargets,
  shouldInlineTargets,
  shouldShowMenu,
  MAX_INLINE_TARGETS,
} from "../components/cloudcli-entry/launchState";
import type {
  CloudCliAuthStatus,
  CloudCliServiceStatus,
} from "../components/app-settings/cloudcli/types";
import type {
  CloudCliRemote,
  RemoteProbeState,
} from "../components/app-settings/cloudcli/remoteState";

const SERVICE_RUNNING: CloudCliServiceStatus = {
  running: true,
  pid: 61058,
  host: "0.0.0.0",
  port: 3001,
  url: "http://localhost:3001",
  lanUrls: ["http://192.168.5.21:3001"],
  ownedByUs: true,
  version: "1.37.5.4",
};

const SERVICE_EXTERNAL: CloudCliServiceStatus = { ...SERVICE_RUNNING, ownedByUs: false };

const SERVICE_STOPPED: CloudCliServiceStatus = {
  running: false,
  pid: null,
  host: null,
  port: null,
  url: null,
  lanUrls: [],
  ownedByUs: false,
  version: null,
};

const AUTH_CONNECTED: CloudCliAuthStatus = {
  reachable: true,
  needsSetup: false,
  credentialsSaved: true,
  loginOk: true,
  baseUrl: "http://localhost:3001",
};

const AUTH_NO_CREDENTIALS: CloudCliAuthStatus = {
  ...AUTH_CONNECTED,
  credentialsSaved: false,
  loginOk: null,
};

const AUTH_BAD_PASSWORD: CloudCliAuthStatus = { ...AUTH_CONNECTED, loginOk: false };

const AUTH_UNREACHABLE: CloudCliAuthStatus = {
  reachable: false,
  needsSetup: null,
  credentialsSaved: false,
  loginOk: null,
  baseUrl: "",
};

describe("入口按钮的三态判定", () => {
  it("服务在跑 + 凭据可用 → ready", () => {
    expect(cloudCliLaunchState(SERVICE_RUNNING, AUTH_CONNECTED)).toBe("ready");
    expect(launchBlockedReasonKey("ready")).toBeNull();
  });

  it("服务没跑 → serviceDown，且给出可执行的下一步", () => {
    // Review Focus 5：不能开一个白窗口，也不能静默什么都不发生。
    expect(cloudCliLaunchState(SERVICE_STOPPED, AUTH_CONNECTED)).toBe("serviceDown");
    expect(launchBlockedReasonKey("serviceDown")).toBe("cloudcli.launch.serviceDown");
  });

  it("服务在跑但没存凭据 → noCredentials", () => {
    // 没凭据换不到 JWT，webview 开出来就是登录页，外部浏览器也一样。
    expect(cloudCliLaunchState(SERVICE_RUNNING, AUTH_NO_CREDENTIALS)).toBe("noCredentials");
    expect(launchBlockedReasonKey("noCredentials")).toBe("cloudcli.launch.noCredentials");
  });

  it("凭据存了但登不上去 → noCredentials，不是 ready", () => {
    // loginOk=false 的意思是密码不对。这时打开只会得到登录页，
    // 而「打开按钮能点」会让用户以为凭据没问题。
    expect(cloudCliLaunchState(SERVICE_RUNNING, AUTH_BAD_PASSWORD)).toBe("noCredentials");
  });

  it("外部启动的服务同样可以打开", () => {
    // ownedByUs=false 只限制「能不能停」（Spec A §3.8），不限制「能不能看」。
    // 把它一起挡掉会让用自己终端起服务的用户完全用不上这个入口。
    expect(cloudCliLaunchState(SERVICE_EXTERNAL, AUTH_CONNECTED)).toBe("ready");
  });

  it("服务在跑但 marker 里没有地址 → serviceDown，不猜地址", () => {
    // marker 的 url 字段是 Option（service.rs:29），所以 running && url=null 可达。
    // 用 DEFAULT_BASE_URL 兜底会打开一个猜出来的地址，而面板上显示的是另一个——
    // 与 Review Focus 2 同一类错配。
    const noUrl = { ...SERVICE_RUNNING, url: null };
    expect(cloudCliLaunchState(noUrl, AUTH_CONNECTED)).toBe("serviceDown");
  });

  it("服务没跑且没凭据 → 先报服务，不报凭据", () => {
    // 两个都缺时只能说一件事。先说服务：它是上游依赖，而且凭据状态在服务不可达时
    // 本来就探不准（reachable=false 时 needsSetup/loginOk 都是 null）。
    expect(cloudCliLaunchState(SERVICE_STOPPED, AUTH_UNREACHABLE)).toBe("serviceDown");
  });
});

function remote(id: string, name = id): CloudCliRemote {
  return { id, name, baseUrl: `https://${id}.example.com`, username: "me" };
}

describe("入口的多目标列表", () => {
  it("本机在首位，远程按登记顺序", () => {
    // 本机是最常点的那一个，而且它是唯一不需要用户配置就存在的目标。
    const items = launchTargets(SERVICE_RUNNING, AUTH_CONNECTED, [remote("r1"), remote("r2")], {
      r1: "online",
      r2: "online",
    });
    expect(items.map((i) => i.target)).toEqual(["local", "r1", "r2"]);
    // 本机项的显示名是 i18n key，远程项是用户填的名字——组件靠 nameKey 区分，
    // 不靠「名字以 cloudcli. 开头」这种脆判断。
    expect(items[0].nameKey).toBe("cloudcli.launch.localName");
    expect(items[1].nameKey).toBeNull();
    expect(items[1].name).toBe("r1");
  });

  it("blocks each target for its own reason", () => {
    // 本机服务没跑、第一台远程在线、第二台远程离线 —— 三项三种状态。
    // 用一个全局 blocked 判据会让「本机没起服务」把能用的远程机也禁掉，
    // 而远程机根本不依赖本机服务。
    const items = launchTargets(SERVICE_STOPPED, AUTH_CONNECTED, [remote("r1"), remote("r2")], {
      r1: "online",
      r2: "offline",
    });
    expect(items[0].blockedKey).toBe("cloudcli.launch.serviceDown");
    expect(items[1].blockedKey).toBeNull();
    expect(items[2].blockedKey).toBe("cloudcli.remote.offline");
  });

  it("把还在探测的远程机也挡住，并说它在探测", () => {
    // canOpenRemote 对 probing 返回 false（与卡片共用同一个判据）。
    // 漏掉这一态会用一个还没探到的地址去建窗口。
    const items = launchTargets(SERVICE_RUNNING, AUTH_CONNECTED, [remote("r1")], {});
    expect(items[1].blockedKey).toBe("cloudcli.remote.probing");
  });

  it("falls back to direct click when the local machine is the only target", () => {
    // Spec A §5.2 原文。为一个单元素列表弹下拉是多一次点击换零信息。
    expect(shouldShowMenu(launchTargets(SERVICE_RUNNING, AUTH_CONNECTED, [], {}))).toBe(false);
  });

  it("keeps an offline remote in the list instead of dropping it", () => {
    // 登记过的东西不见了会让用户以为配置丢了，而真相只是那台机器关着。
    const items = launchTargets(SERVICE_RUNNING, AUTH_CONNECTED, [remote("r1")], {
      r1: "offline" as RemoteProbeState,
    });
    expect(items).toHaveLength(2);
    expect(items[1].blockedKey).toBe("cloudcli.remote.offline");
  });

  it("本机与远程按 kind 区分，不靠 target 字符串", () => {
    // `target` 同时是后端的协议值（`"local"` / 条目 id）。拿它当渲染分支依据会让
    // 「换一个协议值」连带改掉图标，而那是两件无关的事。
    const items = launchTargets(SERVICE_RUNNING, AUTH_CONNECTED, [remote("r1")], { r1: "online" });
    expect(items[0].kind).toBe("local");
    expect(items[1].kind).toBe("remote");
  });

  it("只给远程编号，本机不参与序号", () => {
    // 本机不是「第 0 台远程」——序号的唯一用途是把多台远程彼此分开，
    // 而本机另有自己的图标（Laptop）。
    const items = launchTargets(
      SERVICE_RUNNING,
      AUTH_CONNECTED,
      [remote("r1"), remote("r2"), remote("r3")],
      { r1: "online", r2: "online", r3: "online" },
    );
    expect(items.map((i) => i.ordinal)).toEqual([null, 1, 2, 3]);
  });

  it("探测态随项带出，不要让调用方去解析 blockedKey", () => {
    // 平铺时的视觉态（在线/离线/探测中）需要三态，而 blockedKey 只有「有/无」两种
    // 信息量——从它反推探测态会把 probing 与 offline 合并，
    // 那正是 remoteState.ts 明令禁止的合并（慢网络下先显示离线再跳在线）。
    const items = launchTargets(SERVICE_RUNNING, AUTH_CONNECTED, [remote("r1"), remote("r2")], {
      r1: "online",
      r2: "offline",
    });
    expect(items[0].probe).toBeNull();
    expect(items[1].probe).toBe("online");
    expect(items[2].probe).toBe("offline");
  });
});

describe("平铺与收回的切换", () => {
  function withRemotes(n: number) {
    const remotes = Array.from({ length: n }, (_, i) => remote(`r${i + 1}`));
    const probes = Object.fromEntries(remotes.map((r) => [r.id, "online" as RemoteProbeState]));
    return launchTargets(SERVICE_RUNNING, AUTH_CONNECTED, remotes, probes);
  }

  it("恰好到上限时仍然平铺", () => {
    const items = withRemotes(MAX_INLINE_TARGETS - 1);
    expect(items).toHaveLength(MAX_INLINE_TARGETS);
    expect(shouldInlineTargets(items)).toBe(true);
    expect(shouldShowMenu(items)).toBe(false);
  });

  it("超过上限时整组收回菜单", () => {
    // **Why 有上限**：右栏是 `overflow: hidden` 的固定宽度条，下面还排着搜索与设置
    // 按钮。平铺十台会把设置按钮裁掉，而设置正是删掉多余远程机的唯一入口——
    // 用户会被锁在一个自己造出来的状态里。
    const items = withRemotes(MAX_INLINE_TARGETS);
    expect(items).toHaveLength(MAX_INLINE_TARGETS + 1);
    expect(shouldInlineTargets(items)).toBe(false);
    expect(shouldShowMenu(items)).toBe(true);
  });

  it("两个判据互为反面，不会同时为假", () => {
    // 组件只按 `shouldShowMenu` 二分。两个判据各自漂移的后果是「既不平铺也不弹菜单」
    // ——入口整个从右栏消失，而不是显示错。
    for (const n of [0, 1, MAX_INLINE_TARGETS - 1, MAX_INLINE_TARGETS, MAX_INLINE_TARGETS + 4]) {
      const items = withRemotes(n);
      expect(shouldInlineTargets(items)).toBe(!shouldShowMenu(items));
    }
  });

  it("每一项都带自己的地址，外部浏览器模式才有东西可开", () => {
    // 外部浏览器模式下点菜单项走 openUrl，所以地址必须跟着那一项，
    // 不能复用本机那个（那是「同一个菜单的两项打开同一台机器」）。
    const items = launchTargets(SERVICE_RUNNING, AUTH_CONNECTED, [remote("r1")], {
      r1: "online",
    });
    expect(items[0].url).toBe("http://localhost:3001");
    expect(items[1].url).toBe("https://r1.example.com");
  });
});
