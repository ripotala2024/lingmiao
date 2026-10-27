import { useCallback, useEffect, useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Cloud, Laptop } from "lucide-react";
import { IconButton } from "../IconButton";
import { useToast } from "../Toast";
import { useI18n } from "../../i18n";
import s from "../../styles";
import { APP_SETTINGS_CHANGED_EVENT, type AppSettings } from "../app-settings/types";
import type { CloudCliAuthStatus, CloudCliServiceStatus } from "../app-settings/cloudcli/types";
import type {
  CloudCliRemote,
  RemoteHealth,
  RemoteProbeState,
} from "../app-settings/cloudcli/remoteState";
import { launchTargets, shouldShowMenu, type LaunchTargetItem } from "./launchState";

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
 * 平铺到右栏的单个目标按钮。
 *
 * **本机用 `Laptop`、远程用 `Cloud`**：平铺后两类目标并排，全用云朵就只能靠角标
 * 数字区分，而「本机」不该是「第 0 台远程」。本机因此也不带角标——序号的唯一用途
 * 是把多台远程彼此分开。
 *
 * **按钮不 `disabled`，由 `onOpen` 去报原因**：44px 宽的工具条放不下可见的原因文案，
 * 而禁用按钮的 `title` 多数浏览器不触发。禁用 + 无文案的组合就是「点了没反应」，
 * 与成功无法区分（与 `AccountCard` / `RemoteCard` 的错误行同一条原则）。
 */
function InlineTargetButton({
  item,
  title,
  opening,
  onOpen,
}: {
  item: LaunchTargetItem;
  title: string;
  opening: boolean;
  onOpen: (item: LaunchTargetItem) => Promise<void>;
}) {
  return (
    <div
      className="cloudcli-entry-slot"
      data-probe={item.probe ?? undefined}
      data-target={item.target}
    >
      <IconButton
        icon={item.kind === "local" ? <Laptop size={17} /> : <Cloud size={17} />}
        title={title}
        disabled={opening}
        onClick={() => void onOpen(item)}
      />
      {item.ordinal === null ? null : (
        <span className="cloudcli-entry-ordinal" aria-hidden>
          {item.ordinal}
        </span>
      )}
    </div>
  );
}

/**
 * 右栏的 CloudCLI 入口。点击开独立窗口，**不切换右栏面板**（Spec A §5.2）。
 *
 * **默认平铺：有几台服务器就几个按钮**（本机 + 每台远程），点一下直接开。曾经是
 * 单个云朵 + 下拉菜单，但那让日常最频繁的操作（开本机）从一次点击变成两次，
 * 而右栏纵向有空间。只有台数超过 `MAX_INLINE_TARGETS` 时才整组收回菜单——
 * 平铺会把下面的搜索与设置按钮挤出 `overflow: hidden` 的可见区，而设置正是
 * 删掉多余远程机的唯一入口。
 *
 * **返回的是 Fragment，不是单个按钮**：宿主 `RightToolbar` 直接把它排在 flex 列里，
 * 包一层自己的容器会让这些按钮与上面的面板开关组间距不同。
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
  const [remotes, setRemotes] = useState<CloudCliRemote[]>([]);
  const [probes, setProbes] = useState<Record<string, RemoteProbeState>>({});
  const [menuOpen, setMenuOpen] = useState(false);

  const probe = useCallback(async () => {
    // 四路各自降级：服务没跑时 auth 照样该出结果（credentialsSaved 只看本地文件），
    // 远程列表与本机状态彼此无关（远程机不依赖本机服务）。
    const [svc, au, settings, list] = await Promise.allSettled([
      invoke<CloudCliServiceStatus>("cloudcli_service_status"),
      invoke<CloudCliAuthStatus>("cloudcli_auth_status"),
      invoke<AppSettings>("load_app_settings"),
      invoke<CloudCliRemote[]>("cloudcli_list_remotes"),
    ]);
    setService(svc.status === "fulfilled" ? svc.value : SERVICE_UNKNOWN);
    setAuth(au.status === "fulfilled" ? au.value : AUTH_UNKNOWN);
    if (settings.status === "fulfilled") {
      setOpenInWebview(settings.value.cloudcli_open_in_webview !== false);
    }
    // 形状要验，不只看 fulfilled：非数组会让 `.map` 抛进 ErrorBoundary，
    // 而这个按钮挂在右栏——炸的是整个项目页，根因只是远程列表读不到。
    const entries = list.status === "fulfilled" && Array.isArray(list.value) ? list.value : [];
    setRemotes(entries);
    // **并行**探每台：串行时一台关机就要等 N×4 秒（REMOTE_PROBE_TIMEOUT 是 4 秒）。
    setProbes(Object.fromEntries(entries.map((r) => [r.id, "probing" as RemoteProbeState])));
    await Promise.allSettled(
      entries.map(async (r) => {
        try {
          const h = await invoke<RemoteHealth>("cloudcli_remote_health", { id: r.id });
          setProbes((p) => ({ ...p, [r.id]: h.reachable ? "online" : "offline" }));
        } catch {
          setProbes((p) => ({ ...p, [r.id]: "offline" }));
        }
      }),
    );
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

  const items = launchTargets(service, auth, remotes, probes);
  // **一个判据，不是两个**：`shouldShowMenu` 为假就平铺。各留一个布尔会在上限改动时
  // 漏改一侧，那时的表现是「既不平铺也不弹菜单」——入口整个消失。
  const showMenu = shouldShowMenu(items);

  const handleOpen = useCallback(
    async (item: LaunchTargetItem) => {
      if (opening) return;
      // **不能打开时报原因，不静默 return**。平铺到右栏后这是唯一能说出原因的地方：
      // 44px 宽的工具条放不下一行可见文案，而禁用按钮的 `title` 多数浏览器不触发
      // （鼠标事件被吞），于是「点了什么都没发生」与「成功」无法区分。
      if (item.blockedKey) {
        showToast(t(item.blockedKey));
        return;
      }
      setOpening(true);
      setMenuOpen(false);
      try {
        if (openInWebview) {
          // **target 显式传**，不靠「不传就是本机」：那个默认值是为了让批次 3 的
          // 既有调用继续成立，漏传会静默打开本机而不是报错。
          await invoke("cloudcli_open_window", { target: item.target });
        } else {
          // 退路：外部浏览器拿不到注入，停在登录页。这是已知代价，不是 bug。
          //
          // **地址跟着那一项走**（`item.url`）：本机项是 `auth.baseUrl || service.url`
          // ——前者由 `cloudcli_auth_status` 经 `resolve_base_url` 算出，与 webview 路径
          // 同一个来源；后者只是服务 marker。用户在凭据表单里填过地址时两者不同，拿
          // marker 去开就是同一个按钮在开关两态下打开两台服务器。远程项是它自己的
          // 地址，复用本机那个就是「菜单的两项打开同一台机器」。
          await openUrl(item.url);
        }
      } catch (e) {
        // 后端错误串是纯 i18n key（不拼状态码），直接 t() 即可。
        showToast(t(String(e)));
      } finally {
        setOpening(false);
      }
    },
    [opening, openInWebview, showToast, t],
  );

  const label = (item: LaunchTargetItem) => (item.nameKey ? t(item.nameKey) : item.name);

  // 平铺：本机 + 每台远程各一个按钮，直接点开，不再多一次「选哪台」。
  // 上限由 `shouldInlineTargets` 决定（右栏 overflow:hidden 会裁掉设置按钮）。
  if (!showMenu) {
    return (
      <>
        {items.map((item) => (
          <InlineTargetButton
            key={item.target}
            item={item}
            title={
              item.blockedKey
                ? `${label(item)} — ${t(item.blockedKey)}`
                : `${t("toolbar.cloudcli")} — ${label(item)}`
            }
            opening={opening}
            onOpen={handleOpen}
          />
        ))}
      </>
    );
  }

  return (
    <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
      {/*
        **不要再给 IconButton 挂自己的 onClick toggle**：`Popover.Trigger` 已经注入
        `onOpenToggle`，Slot 的 `composeEventHandlers` 会让两者都跑。目前两次 toggle
        恰好不互相抵消（实测开→合→开正常），但那是次数的巧合，不是契约。

        **`asChild` 要求子元素转发 ref**：`PopperAnchor` 拿它当定位锚点，ref 到不了
        真实 DOM 时 wrapper 的 transform 停在 `translate(0, -200%)`，菜单在 DOM 里
        却停在视口上方两屏高处——表现是「点了没反应」，不报错。见 `IconButton` 注释。
      */}
      <Popover.Trigger asChild>
        <IconButton
          icon={<Cloud size={17} />}
          title={t("toolbar.cloudcliCount", { count: items.length })}
          disabled={opening}
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="file-viewer-tab-menu"
          style={s.sessionActionsMenu}
          sideOffset={5}
          align="end"
          role="menu"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          {items.map((item) => (
            <button
              key={item.target}
              type="button"
              className="file-viewer-tab-menu-item"
              style={s.sessionActionsMenuItem}
              role="menuitem"
              disabled={Boolean(item.blockedKey) || opening}
              onClick={() => void handleOpen(item)}
            >
              <Cloud size={13} strokeWidth={2.1} />
              <span style={s.sessionActionsMenuItemBody}>
                <span>{label(item)}</span>
                {/* 禁用按钮的 title 多数浏览器不触发，原因必须另给一行可见文案。 */}
                {item.blockedKey ? (
                  <span style={s.sessionActionsMenuItemHint}>{t(item.blockedKey)}</span>
                ) : null}
              </span>
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
