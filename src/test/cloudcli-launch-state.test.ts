import { describe, it, expect } from "vitest";
import {
  cloudCliLaunchState,
  launchBlockedReasonKey,
} from "../components/cloudcli-entry/launchState";
import type {
  CloudCliAuthStatus,
  CloudCliServiceStatus,
} from "../components/app-settings/cloudcli/types";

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
