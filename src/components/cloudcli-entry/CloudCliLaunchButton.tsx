import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Cloud } from "lucide-react";
import { IconButton } from "../IconButton";
import { useToast } from "../Toast";
import { useI18n } from "../../i18n";
import { APP_SETTINGS_CHANGED_EVENT, type AppSettings } from "../app-settings/types";
import type {
  CloudCliAuthStatus,
  CloudCliServiceStatus,
} from "../app-settings/cloudcli/types";
import { cloudCliLaunchState, launchBlockedReasonKey } from "./launchState";

/**
 * 探测失败时的降级值。服务常态不开，所以「探不到」不是错误态。
 *
 * **不复用 `CloudCliPanel` 的同名常量**：那些是面板的模块私有值，导出它们会让面板
 * 的降级值变成跨目录契约。
 */
const SERVICE_UNKNOWN: CloudCliServiceStatus = {
  running: false,
  pid: null,
  host: null,
  port: null,
  url: null,
  lanUrls: [],
  ownedByUs: false,
  version: null,
};

const AUTH_UNKNOWN: CloudCliAuthStatus = {
  reachable: false,
  needsSetup: null,
  credentialsSaved: false,
  loginOk: null,
  baseUrl: "",
};

/**
 * 右栏的 CloudCLI 入口。点击开独立窗口，**不切换右栏面板**（Spec A §5.2）。
 *
 * **自己探测，不从 `ProjectPage` 接 props**：它需要的两份状态没有别的右栏组件要用，
 * 提上去就是让一个 800 行的组件再多两个 state。代价是自己要管 `visible` 门控。
 *
 * **`visible` 门控是必须的**：`App.tsx` 对 `mountedProjects` 逐个常驻挂载、用
 * `visible` 切 CSS 显隐，`ProjectPage` 并不卸载。少这个守卫就是 N 个项目各一份探测
 * 打同一个本机服务（与 `OPEN_AGENT_UPGRADE_EVENT` 缺陷②同一类问题）。
 *
 * **探测时机：`visible` 变 true 时探一次，不轮询。** 服务状态会在设置面板里被改变，
 * 但那时用户正看着对话框；关掉回到右栏时 `visible` 没变化，状态可能过时。取舍：
 * 过时的代价是点一下得到一个 toast（`cloudcli_open_window` 自己会因服务不可达而
 * Err），轮询的代价是 N 份定时器打同一个服务。另外监听
 * `APP_SETTINGS_CHANGED_EVENT` 跟上打开方式开关——那个开关改完用户很可能立刻来点。
 */
export function CloudCliLaunchButton({ visible }: { visible: boolean }) {
  const { t } = useI18n();
  const { showToast } = useToast();
  const [service, setService] = useState<CloudCliServiceStatus>(SERVICE_UNKNOWN);
  const [auth, setAuth] = useState<CloudCliAuthStatus>(AUTH_UNKNOWN);
  const [openInWebview, setOpenInWebview] = useState(true);
  const [opening, setOpening] = useState(false);

  const probe = useCallback(async () => {
    // 三路各自降级：服务没跑时 auth 照样该出结果（credentialsSaved 只看本地文件）。
    const [svc, au, settings] = await Promise.allSettled([
      invoke<CloudCliServiceStatus>("cloudcli_service_status"),
      invoke<CloudCliAuthStatus>("cloudcli_auth_status"),
      invoke<AppSettings>("load_app_settings"),
    ]);
    setService(svc.status === "fulfilled" ? svc.value : SERVICE_UNKNOWN);
    setAuth(au.status === "fulfilled" ? au.value : AUTH_UNKNOWN);
    if (settings.status === "fulfilled") {
      setOpenInWebview(settings.value.cloudcli_open_in_webview !== false);
    }
  }, []);

  useEffect(() => {
    // 在 effect 里 return 而不是条件渲染组件——条件渲染会在 visible 翻转时丢掉
    // 组件内部状态，切回来时要重新闪一次 loading。
    if (!visible) return;
    probe();
    const onChanged = () => probe();
    window.addEventListener(APP_SETTINGS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(APP_SETTINGS_CHANGED_EVENT, onChanged);
  }, [visible, probe]);

  const state = cloudCliLaunchState(service, auth);
  const blockedKey = launchBlockedReasonKey(state);
  // 两条打开路径必须解析到同一个地址。`ready` 态蕴含它非空（见 launchState）。
  const launchUrl = auth.baseUrl.trim() || service.url;

  const handleClick = useCallback(async () => {
    if (blockedKey || opening) return;
    setOpening(true);
    try {
      if (openInWebview) {
        await invoke("cloudcli_open_window");
      } else {
        // 退路：外部浏览器拿不到注入，停在登录页。这是已知代价，不是 bug。
        //
        // **地址用 `auth.baseUrl` 而不是 `service.url`**：前者由
        // `cloudcli_auth_status` 经 `resolve_base_url` 算出（用户配置 > 服务 marker
        // > 默认），与 webview 路径同一个来源；后者只是服务 marker。用户在凭据表单
        // 里填过地址时两者不同（占位符明说「留空则跟随正在运行的服务」，所以非空是
        // 受支持的状态），拿 marker 去开就是同一个按钮在开关两态下打开两台服务器。
        await openUrl(launchUrl as string);
      }
    } catch (e) {
      // 后端错误串是纯 i18n key（不拼状态码），直接 t() 即可。
      showToast(t(String(e)));
    } finally {
      setOpening(false);
    }
  }, [blockedKey, opening, openInWebview, launchUrl, showToast, t]);

  return (
    <IconButton
      icon={<Cloud size={17} />}
      title={blockedKey ? t(blockedKey) : t("toolbar.cloudcli")}
      disabled={Boolean(blockedKey) || opening}
      onClick={handleClick}
    />
  );
}
