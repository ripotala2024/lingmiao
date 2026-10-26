import { describe, it, expect } from "vitest";
import {
  remoteFormErrorKey,
  remoteStatusLabelKey,
  canOpenRemote,
} from "../components/app-settings/cloudcli/remoteState";

describe("remoteFormErrorKey", () => {
  const ok = {
    name: "box",
    baseUrl: "https://box.example.com",
    username: "me",
    password: "pw",
  };

  it("accepts a complete draft", () => {
    expect(remoteFormErrorKey(ok, true)).toBeNull();
  });

  it("requires a name because the name is what the dropdown shows", () => {
    // 右栏下拉里每一项显示的就是这个名字。空名字会在菜单里渲染成一个
    // 点不出所以然的空行，而用户有两三台机器时那是唯一的区分依据。
    expect(remoteFormErrorKey({ ...ok, name: "   " }, true)).toBe("cloudcli.remote.nameRequired");
  });

  it("requires an http(s) address with a host", () => {
    // Review Focus 3：这一层挡在 Rust 校验之前，为的是在用户还看着表单时就说清
    // 哪里不对。Rust 侧仍然要校验（前端校验可以被绕过，而那是写盘路径）。
    for (const bad of ["", "   ", "box.example.com", "ssh://box", "http://", "https://"]) {
      expect(remoteFormErrorKey({ ...ok, baseUrl: bad }, true)).toBe("cloudcli.remote.badAddress");
    }
  });

  it("rejects a fullwidth colon the way the Rust side does", () => {
    // 中文输入法下极易发生。两侧校验必须同口径——前端放过、后端拒绝的话，
    // 用户看到的是一个没有字段指向的提交失败。
    expect(remoteFormErrorKey({ ...ok, baseUrl: "http://box.example.com：3001" }, true)).toBe(
      "cloudcli.remote.badAddress",
    );
  });

  it("accepts an address with surrounding whitespace", () => {
    expect(remoteFormErrorKey({ ...ok, baseUrl: "  https://box.example.com " }, true)).toBeNull();
  });

  it("requires a username", () => {
    expect(remoteFormErrorKey({ ...ok, username: " " }, true)).toBe(
      "cloudcli.remote.usernameRequired",
    );
  });

  it("requires a password when creating but not when editing", () => {
    // 编辑已有条目时密码框是空的（我们从不把密码回传给前端，`RemoteEntryView`
    // 不含它）。空密码在编辑态的含义是「不改密码」，当成错误会让用户只为改个
    // 名字就得重新输一遍密码。
    expect(remoteFormErrorKey({ ...ok, password: "" }, true)).toBe(
      "cloudcli.remote.passwordRequired",
    );
    expect(remoteFormErrorKey({ ...ok, password: "" }, false)).toBeNull();
  });

  it("reports the first offending field in form order", () => {
    // 顺序与表单字段的上下顺序一致，否则用户填完第一个字段看到的报错指向最后一个。
    expect(remoteFormErrorKey({ name: "", baseUrl: "", username: "", password: "" }, true)).toBe(
      "cloudcli.remote.nameRequired",
    );
  });
});

describe("remoteStatusLabelKey", () => {
  it("distinguishes probing from offline", () => {
    // 「还在探」与「探完了，离线」是两件事。合并的话用户在慢网络下会看到
    // 「离线」然后跳成「在线」，于是不再信这个指示器。
    expect(remoteStatusLabelKey("probing", null)).toBe("cloudcli.remote.probing");
    expect(remoteStatusLabelKey("offline", null)).toBe("cloudcli.remote.offline");
  });

  it("reports online even when the health body carried no version", () => {
    // 旧版远程机或被反代改过响应头时 version 可能缺。能连上就是在线——
    // 显示成离线会让用户去排查一个不存在的网络问题。
    expect(
      remoteStatusLabelKey("online", { reachable: true, version: null, installMode: null }),
    ).toBe("cloudcli.remote.online");
  });
});

describe("canOpenRemote", () => {
  it("only allows opening what we have reached", () => {
    // Review Focus 5：离线时点开会得到一个白窗口（导航失败），比禁用更糟。
    expect(canOpenRemote("online")).toBe(true);
    expect(canOpenRemote("offline")).toBe(false);
    expect(canOpenRemote("probing")).toBe(false);
  });
});
