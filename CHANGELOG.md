# Changelog

- feat(cloudcli): 右栏的 CloudCLI 入口改成平铺——有几台服务器就几个按钮，点一下直接开。原来是一个云朵图标 + 气泡菜单，于是日常最频繁的那个动作（打开本机）从一次点击变成了两次，而右栏纵向本来就有空间。本机用 `Laptop` 图标，远程用云朵 + 右下角序号；序号跟登记顺序，所以它就是用户看到的从上到下第几个。

  **本机不编号，也不是「第 0 台远程」。** 两类目标并排之后，全用云朵就只能靠数字区分彼此，而本机与远程在用户心里不是同一类东西（一个不需要任何配置就存在，另一个是自己登记的）。序号的唯一用途是把多台远程彼此分开，所以本机换图标、不带角标。渲染分支走 `LaunchTargetItem.kind` 而不是现场判 `target === "local"`——那个字符串同时是后端 `cloudcli_open_window` 的协议值，拿它当图标依据会让「改一个协议值」连带改掉 UI。

  **平铺有上限（`MAX_INLINE_TARGETS`，本机 + 5 台），超过就整组收回原来的气泡菜单。** 右栏是 44px 宽、`overflow: hidden` 的固定工具条，下面还排着搜索与设置按钮。登记十台远程机时平铺不是「挤一点」，是把设置按钮**裁出可见区**——而设置正是删掉多余远程机的唯一入口，用户会被锁在一个自己造出来的状态里。**只做两种形态，不做「平铺前 N 个 + 更多」的混合**：两套路径同时在屏上时用户要在两个地方找同一类东西，代码里也会多一份「这一项能不能点」的渲染。组件只按 `shouldShowMenu` 二分，`shouldInlineTargets` 恒为它的反面并有测试钉住——各留一个布尔会在上限改动时漏改一侧，那时的表现是「既不平铺也不弹菜单」，入口整个从右栏消失。

  **平铺的按钮不用 `disabled`，点击时把原因 toast 出来。** 气泡菜单里每一项有一行可见的原因文案（「离线」/「请先启动服务」），44px 宽的工具条放不下，而**禁用按钮的 `title` 多数浏览器不触发**（鼠标事件被吞）。于是禁用 + 无文案的组合对用户就是「点了什么都没发生」，与成功无法区分——与设置面板里每张卡片各带一条错误行是同一条原则。顺带把原来「服务没跑时禁用 + title」的本机按钮一并改成点击报原因，它此前属于同一类静默。

  **探测态随项带出（`LaunchTargetItem.probe` → `data-probe`），不让组件从 `blockedKey` 反推。** 角标要显示在线/离线/探测中三态（绿/灰/灰+脉动，`prefers-reduced-motion` 下不动），而 `blockedKey` 只有「有/无」两种信息量——从它反推必然把 `probing` 与 `offline` 合并成一个灰态，那正是远程卡片明令禁止的合并：合并后用户在慢网络下会先看到「离线」再跳成「在线」，于是不再信这个指示器。

  序号角标 `pointer-events: none`。它盖在按钮右下角，吃掉点击就是「点到数字上没反应」——同一个按钮有一块死区，而用户不会知道为什么。

- feat(cloudcli): 把灵妙的任务名同步到 CloudCLI 的会话上。两边索引的是同一批 claude 会话，但 CloudCLI 自己从 transcript 的 `last-prompt` 提标题，所以同一个会话在两处叫不同名字——接管时只能靠时间戳和项目路径猜，而那是用户手上最容易错的一步。现在转交会话时顺手写一次，设置面板另有一个按钮把存量一次对齐（本机实测 837 条任务命中 810 条，其余是会话文件已清理）。

  **sessionId 两边确实是同一个。** CloudCLI 的 `sessions` 表有 `session_id`（它自己的 app id）与 `provider_session_id`（claude 的）两列，但**从磁盘扫出来的会话两列同值**（实测 24250 条 claude 会话里 24242 条如此），而灵妙的任务全部属于这一类——是我们起的 claude 进程写出 transcript，它的 watcher 再扫到。只有通过 CloudCLI 网页新建的会话才分叉（`POST /api/providers/sessions` 先发 app id、provider id 等 SDK 跑起来才回填），而那些会话灵妙里没有对应任务。所以直接拿 `claudeSessionId` 查它的库就能命中。

  **走 REST 不写它的库。** `~/.cloudcli/auth.db` 是 better-sqlite3，服务常开时并发写有锁风险；而且绕过服务改名不会触发它的缓存失效与 WS 广播，网页上得刷新才看得到。现成通路是 `PUT /api/providers/sessions/:id` + `{summary}`。**前缀 `/api/providers` 漏掉不会得到 404，而是 200 + 一整篇 SPA 的 HTML**，然后在 JSON 解析处炸掉——与接管三端点同一个坑，所以拼 URL 有测试锁着。

  **写进去不会被它的下一轮扫描覆盖。** `claude-session-synchronizer.provider.ts` 在 `custom_name` 非空且不等于 `'Untitled Claude Session'` 时直接沿用，不再回头读 transcript 提标题。这是回填能稳定存在的前提——否则下一次 watcher 跑过就被打回原样，而那种失效是静默的。另外 `updateSessionCustomName` 只改 `custom_name` 不动 `updated_at`，所以回填八百条不会打乱对方的会话排序（按 `updated_at desc`）。

  **只同步 `claudeSessionId`，codex 任务一律跳过。** `codexSessionId` 在对方库里是另一个 provider 的行，拿它去 PUT 要么 404、要么把灵妙的名字写到一个无关的会话上——后者不报错。

  **「对方还没索引到」是跳过，不是失败。** 404 的常见原因不是会话不存在，而是会话文件已被清理，或它的 watcher 的 6 秒轮询还没跑到。算成失败会让一次正常的批量回填显示成「几十条出错」，用户据此去排查一个不存在的问题。反过来，**服务不可达必须算失败并立刻中止整轮**：静默跳过 805 条会让界面显示「同步完成，0 条」，与「全都已经一致」无法区分；而继续发剩下八百次注定失败的请求，只是让用户多等 805 × 10 秒的超时。

  **待同步列表在 Rust 侧扫盘，不从前端传 `tasks`。** 设置对话框拿不到任务列表（它挂在 `SidebarFooterActions` 下，与 `App.tsx` 的 `tasks` 隔着四层组件），为这一个动作透传会给四个组件各加一个它们都不用的 prop。更要紧的是**前端的 `tasks` 只含已加载项目的任务**——冷启动后没打开过项目时那是空数组，用户点下去会得到「没有可同步的」，而磁盘上有八百条。扫盘**不复用 `storage::load_project_tasks`**：那个函数对损坏的 `tasks.json` 会把文件挪到 `tasks.json.corrupt-<ts>`，那是启动路径该做的事；同步名字是个只读的附带动作，不该因为某个项目的文件坏了就动用户的数据，也不该因此中止另外 51 个项目的同步。

  **任务名按字符截断，不按字节。** CloudCLI 对超过 500 字符的 `summary` 返回 400。任务名以中文为主（一个字 3 字节），按字节截会切在 UTF-8 序列中间，而 `&s[..500]` 对那种位置是 panic 不是错误返回。

  **转交时的同步排在标记归属之前，且 `void` 吞掉结果。** 名字没写上是无害的（设置面板里有按钮可以补），而归属标记是整个转交的目的，不该让一个装饰性的动作挡在它前面，也不该在转交成功时为它弹一个警告。

- feat(settings): CloudCLI 设置面板批次 4——远程服务器列表 + Windows 全链路前置修复。用户可以登记自己准备的远程 CloudCLI 服务器，看到它活着没有、版本是多少，并像本机一样点一下就打开并已登录。Spec A 四批至此全部覆盖。

  **`TOKEN_CACHE` 必须按 `(base_url, username)` 分区，这是本批次唯一会静默串台的既有设计。** 原实现是 `Mutex<Option<String>>` 单值，注释写着「单用户单实例场景下不值得加分区」——那句话在只有本机一台时成立，远程机进来就不成立了。失败路径具体：用户点本机入口（缓存里存下本机 token），再点远程机入口，`token_usable` 判定通过（本机 token 也是 7 天有效的合法 JWT），于是**把本机的 token 注入到远程机的页面**。远程机的 JWT secret 不是本机那个（各自 `auth.db` 里生成），页面拿着它发第一个请求吃 401 → 退回登录页。**表现不是报错**，是「远程条目显示在线、点开停在登录页」，而用户刚在卡片里看到「凭据已校验」。这是最难归因的一条：单独点任一个都正常，只有按顺序点两下才出错。

  键里**必须有 username**——同一台机器换了账号（用户改了密码）时 `base_url` 不变而 token 该作废。且 **username 不许归一化成小写**：CloudCLI 按原串查库，归一化会把两个不同账号合成一个缓存项。`base_url` 则要去尾斜杠（marker 的 url 可能带、用户手填的更可能带），否则同一台机器被当成两个 target，代价是每次点击多一次登录往返——静默的浪费，没人会发现。读写两侧都走同一个 `token_key()`，两处各拼一遍的后果是缓存永不命中。

  **远程保存不做 login 校验，这是对约束②的有意偏离。** 约束②（凭据必须 login 校验成功才写盘）的前提是「服务就在本机、现在就能校验」，而远程机是「我先在家里把地址和密码填好，到了公司再连」的用法——要求校验成功才允许保存，等于远程机没开机时根本填不进去。**补偿是保存后探一次 `GET /health` 并把结果显示出来**（在线/离线/版本），用户能看到我们有没有连上；凭据对不对要等真正打开时才知道。

  **https 的 443 绝不能自己拼进 origin。** `Url::origin().ascii_serialization()` 对 `https://x.com:443` 返回 `https://x.com`（默认端口不输出），而页面里 `window.location.origin` 也不输出。自己拼 `scheme://host:port` 会得到 `https://x.com:443`，注入脚本的守卫永不匹配，**脚本一次也不执行，自动登录静默失效**。所以远程地址仍只能由 `resolve_launch` 产出同源对（约束⑨在远程场景的新实例），归一化走 `Url` 回取。远程地址由用户手填，比 marker 文件更容易是垃圾——`normalize_remote_address` 在**保存时**就拒绝无 scheme、非 http(s)、空 host、全角冒号（中文输入法下极易发生）等八类输入，而不是存下来等点击时才失败（那时的失败看起来像「远程机有问题」）。前端 `remoteFormErrorKey` 同口径再挡一层，只为「在用户还看着表单时就说清哪里不对」，不取代 Rust 侧（前端校验可绕过，而那是写盘路径）。

  **远程凭据与本机存同一个文件**（`~/.lingmiao/cloudcli.json`，0600），schema 从单对象扩成「本机三字段 + `remotes` 数组」。理由三条：① 那个文件已经是 0600 且只有 cloudcli 模块读写，另开一个就是第二处要记得设权限的地方，漏设一次就是明文密码 0644；② 「本机凭据」与「远程凭据」是同一类敏感度的同一类东西，分开存不会让任何一边更安全；③ `cloudcli_reset` 的文案承诺是「清本地凭据」，两个文件会让这个承诺含糊。旧文件没有 `remotes`，`#[serde(default)]` 读成空数组，不需要迁移代码。

  **连带改了 `cloudcli_reset` 的语义：只清本机三字段、保留 `remotes`。** 重置的管辖范围是本机的 CloudCLI 账号与会话索引，远程机的账号我们根本动不了（§4 硬约束），连带删掉等于用一个本机动作擦掉用户手填的几台服务器凭据。`remotes` 为空时才删文件——留一个全空的 json 会让 `load_config` 返回 `None` 而文件还在，行为等价但多一个让人困惑的残留文件。

  **窗口 label 必须是条目 id 的确定函数，且永不产出 `main`。** 本机是固定的 `cloudcli-local`，远程是 `cloudcli-remote-<id>`。label 决定「已存在则聚焦不重建」的查重，掺进时间戳或随机值就永远查不到自己；**用用户填的名字则会在改名后找不回已开着的窗口、重名时两台机器共用一个窗口**——撞 label 不报错，表现是「开了第一台之后点第二台只把第一台的窗口拉到前面」，用户以为打开了第二台。所以 id 由我们生成（`{时间戳:x}-{随机:x}`，带时间戳前缀是为了在日志和 label 里可读），不用用户填的名字。固定前缀使「永不是 main」由构造成立（`lib.rs` 的 hide-on-close 分支按 `label == "main"` 守卫，产出 `main` 会让那台远程机的窗口点红灯变成隐藏而找不回来）。`capabilities/default.json` 的 `windows: ["main"]` 是白名单语义，新 label 自动落在白名单外——**隔离对任何新 label 都成立，不需要改配置**。

  **删条目必须连带关窗口。** 窗口里是一个持有 token 的 webview，而它对应的凭据刚被删掉。不关的话用户以为撤销了访问，而那个页面还活着。新增 `cloudcli_close_window(target)`（幂等——删一个从没打开过的条目不该报错），由前端在删除成功后调；不放进 `cloudcli_delete_remote` 里是因为那需要 `AppHandle`，而那个命令不该依赖它。删除另有二次确认：删掉就要重新输密码，而密码我们不回传、用户可能也没留着。

  **`pid_alive` 在 Windows 上恒为 true 是既有缺陷，顺带发现 unix 分支也有一个。** 旧实现 `#[cfg(not(unix))]` 直接 `true`，它有四个调用点，每个在 Windows 上都坏：`service_status_from_marker` 让 marker 一存在就报「运行中」并给一个停不掉的停止按钮；`cloudcli_start_service` 把残留 marker 当成「外部服务在跑」→ **启动按钮永久失效**（全新机器第一次没问题，崩过一次就再也起不来）；`wait_service_gone` 恒 false → **清空重置必然 `stopTimeout`**。现在用 `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION) + GetExitCodeProcess`，`STILL_ACTIVE`（259）才算活着。**`STILL_ACTIVE` 的已知误判窗口**：一个进程真的以 259 作为退出码退出时会被当成存活。CloudCLI 的 server 不会以 259 退出（它用 0 / 1），而误判的代价只是「多等一轮轮询」，不是数据损坏，所以不为它加额外机制。依赖用 `windows-sys 0.61`（已在 Cargo.lock 里，Tauri/wry 侧带着，跟同版本不引入第二棵依赖树）而不是 `windows` crate——这里只要两个裸 FFI 调用。

  **unix 侧的那个**：`kill(pid, 0)` 对 0 / 负数有特殊语义（0 = 本进程组，-1 = 所有有权限的进程，负值 = 进程组），而 marker 里的 pid 来自一个我们不写的 json 文件、垃圾值可达。`u32::MAX as i32` 恰是 `-1`，于是 `kill(-1, 0)` 返回 0、把一个不可能存在的 pid 判成存活。现在先 `i32::try_from` 再挡 `raw <= 0`。本来计划里写的是「这条测试在 macOS 上本来就 PASS，真红只在 Windows 可见」，实测 macOS 上也红——所以这个修复覆盖两个平台。

  **远程探测超时取 4 秒，而不是既有的 `REQUEST_TIMEOUT`（10 秒）。** 远程机不在局域网，关机时请求会一直挂到超时，而面板打开时要并行探 N 台。10 秒 × 一张卡片 = 用户盯着转圈十秒才知道那台机器关着。4 秒对一个跨公网的 `GET /health`（内存读）够用，而「关机」这个结论本身不需要等那么久。探测**并行**（`Promise.allSettled`，每条各自降级），串行的话一台关机就要等 N×4 秒。`cloudcli_remote_health` **永不因远程机不可达而 `Err`**（约束①的语义对远程条目同样成立，人家关机是常态），只有「id 找不到」才 `Err`。

  **「探测中」与「离线」是两种状态，不许合并。** 合并的话用户在慢网络下会看到「离线」然后跳成「在线」，于是不再信这个指示器。`canOpenRemote` 只在 `online` 返回 true——离线时点开会得到一个白窗口（导航失败），比禁用更糟；`probing` 时点下去会用一个还没探到的地址去建窗口。这个判据**卡片与右栏菜单共用一个函数**，各写一遍的后果是其中一处漏了 `probing` 态。「连上了但没版本号」仍算在线：旧版远程机或被反代改过响应时 `version` 可能缺，显示成离线会让用户去排查一个不存在的网络问题。

  **远程卡片用一行说明表达「哪些动作不可用」，不渲染四个灰按钮。** §5.4 要求「禁用并说明原因，而不是隐藏」，而安装 / 更新 / 服务启停 / 清空重置本就属于本机卡片二三四——四个点不动的按钮比一句话更让人困惑，且会把远程卡片撑到和本机面板一样长。这是对那条规矩的**解释**而非违反：被禁用的是动作的可用性，表达方式是说明文字。卡片插在 `OpenModeCard` 之后：远程条目**不依赖前面任何一张**（既不需要本机 node、也不需要本机服务），放最后是因为它是「另一台机器的事」，混在本机卡片中间会让人以为前面那些对它也适用。

  **右栏入口：一台时直接点击，多台时弹 Popover 下拉**（Spec A §5.2）。每一项**各自带 `blockedKey`**——用一个全局 blocked 判据会让「本机没起服务」把能用的远程机也禁掉，而远程机根本不依赖本机服务。离线条目留在菜单里（禁用 + 可见原因，禁用按钮的 title 多数浏览器不触发），不从菜单里消失：用户登记过的东西不见了会以为配置丢了，而真相只是那台机器关着。`target` 从前端**显式传**（本机传 `"local"`），后端的「不传就是本机」只为兼容批次 3 的既有调用——依赖它会让「漏传 target」变成一个静默打开本机的 bug。**`visible` 守卫没动**：本批次把探测从 3 路加到 4+N 路，漏了它就是 N 个项目 × (4+N) 次请求。

  **两处同类缺陷由测试逮到：列表命令返回非数组时 `.map` 的 TypeError 会被 ErrorBoundary 吃成整页空白。** 卡片那侧炸掉的是 node / 安装 / 服务 / 账号四张卡片（`cloudcli-panel.test.tsx` 的 26 条全红就是这个表现），入口那侧炸掉的是整个项目页，而根因只是远程列表读不到。两处都加了 `Array.isArray` 守卫并各有一条测试钉住——只 catch 不验形状是不够的。

  **WebView2 丢弃 `for_main_frame_only`**（已核实 wry 0.54.3 源码：Windows 侧 `add_script_to_execute_on_document_created` 根本不接收这个参数），所以我们的 `initialization_script` 在 Windows 上实际注入**每个 iframe**。**预期 origin 守卫仍然成立**：守卫比的是 `window.location.origin`，而在 iframe 里那是 iframe 自己的 origin，第三方 iframe 不匹配；同源 iframe 会被注入，但它本来就能读父页面的 localStorage，没有新增暴露。**这是推理，Task 7 Step 4 第 4 条是唯一的验证**——在 iframe 上下文里查到 token 有值就是真漏洞。

  **`incognito(true)` 在 WebView2 上可能静默失效**：它走 `SetIsInPrivateModeEnabled`，而那需要 `ICoreWebView2Environment10`；拿不到接口时 wry 走 `else` 分支 `CreateCoreWebView2Controller`，**静默忽略 incognito**，于是 token 会被持久化到 WebView2 的 UserData 目录。判据不能用「重开还登录着」（我们每次都注入），得查 UserData 下 Local Storage 的 leveldb。待实测。

  **十一条未实测项，如实标注而不是含混过去：**

  1. **token 按 target 分区**——`token_key` 的四种分区（本机/远程、同机换账号、尾斜杠、大小写）有单测；**「先点本机再点远程」的真实串台由人工验**（Task 8 第 11 条）。
  2. **远程地址校验**——`normalize_remote_address` 八类输入 + 前端 `remoteFormErrorKey` 有单测，逻辑已覆盖。
  3. **https 无端口的 origin 守卫**——`resolve_launch` + `injection_script` 有单测；**真实 https 远程机的打开未实测**，需要一台配了 TLS 反代的机器，§4 把它划给用户自备。
  4. **远程机 health 探测**——`parse_health` 三种响应形状有单测；真实远程机的在线/离线由人工验。
  5. **多 webview 并存对终端的影响**——无自动化覆盖。批次 3 只有一个 webview，N 个并存是本批次新增的风险（Task 8 第 12 条）。
  6. **`pid_alive` 的 Windows 实现**——三条单测在 macOS 上现在也有意义（它们逮到了 unix 分支的缺陷），但**Windows 分支的四个调用点只有真机能证**。本机连 `cargo check --target x86_64-pc-windows-msvc` 都撞在 `aws-lc-sys` 的 MSVC 要求上，改用一个 scratch crate 交叉编译验证了那段 FFI 能编过（签名逐个核对 `windows-sys-0.61.2` 源码）。
  7. **WebView2 的 init script 注入所有 frame**——上游源码已核实，「守卫仍成立」是推理，待人工验 iframe 里拿不到 token。
  8. **`incognito(true)` 在 WebView2 上是否真生效**——上游源码已核实需要 `ICoreWebView2Environment10`，待人工查 leveldb。
  9. **远程条目的密码落盘权限**——`saving_keeps_the_file_owner_only` 钉住 0600；**Windows 无 POSIX 位，那边完全未保护**——与本机凭据同样的既有状况，不是本批次引入。
  10. **JWT 过期后自动重登**——`token_usable` 有单测；「进程开 8 天后点入口」未真机实测（造这个状态要改系统时钟，会连带影响 claude/codex 的 token 与 git 时间戳，不可归因）。
  11. **§7.1 的终端 sample 对照与 §7.2 的 Windows 全链路本身**——两份证据文档（`docs/superpowers/evidence/2026-10-27-cloudcli-webview-terminal-sample.md` 与 `2026-10-28-cloudcli-windows-chain.md`）已备好骨架、可照着跑的命令、已核实的上游源码事实与预期值，但格子需要真实桌面交互与一台 Windows 真机，agent 跑不了。**在这些格子填上之前，批次 4 不算交付完成。**

  **已知遗留**：`happy.rs:51` 的 `pid_alive` 是同一份缺陷实现（Windows 上恒 true，unix 上同样没挡非正 pid）。happy 入口当前下线（`HAPPY_ENABLED=false`）所以它不是现存 bug；改它要连带验 happy daemon 的状态显示，而那条路径整个关着、验不了，所以不动。

  **降级不兼容**：新版写的 `cloudcli.json` 被旧版灵妙读到时 `remotes` 会被忽略，且旧版下次写盘时丢失。降级场景，不处理。

  **分批偏差声明（沿用前三批）**：Spec A §3.10 要求首次合入即交齐全部证据，用户在 2026-10-25 明确要求分批，用户指示优先于设计文档的流程约束。**本批次是最后一批，§7.1 与 §7.2 的证据表在此备齐，偏差到此结束。**

  **三条由终审 reviewer 逮到的缺陷，都修了：**

  1. **`<RemoteForm>` 缺 `key`，换条目编辑会写错条目（数据损坏）。** `RemoteForm` 用 `useState(entry?.name ?? "")` 播种草稿，那只在挂载时跑一次。不取消就去编辑第二条时，表单继续显示第一条的值，而提交带的是**第二条的 id**——于是第二条被整体覆盖成第一条的名字、地址、用户名，列表里两行指向同一台机器，用户的第二台服务器登记被销毁。更糟的是空密码走「沿用原密码」分支，所以它保留自己的密码却穿着别人的地址和用户名——一组用户从没输入过的凭据配对，打开时 401 而卡片仍说它没问题。修法是 `key={editing?.id ?? "new"}`。

  2. **远程卡片完全没有错误出口，三条路径静默。** 后端为这些路径专门产出了 i18n key（`webview.rs` 把 `launch_token_for` 的错误原样冒泡，`auth.rs` 分类成 `badCredentials` / `unreachable`），而卡片用 `void invoke(...)` 把它丢掉：用户点一台「在线」机器的打开、密码是错的 → **没有窗口、没有提示、状态行还写着在线**，与「点了什么都没发生」无法区分。而右栏入口会 toast 同一个错误，所以同一个失败在一处有说法、在另一处静默。保存失败同理（表单看起来按了没反应）。**删除失败那条还有安全边**：`await cloudcli_delete_remote` 抛出使 `cloudcli_close_window` 永不执行——用户按的是「确认删除」，却既没看到失败，又留着一个持有 7 天 JWT 的窗口活着。现在卡片有自己的错误行（与 `AccountCard` 同形状），打开加了 `catch`，关窗口移到 `finally`、不挂在删除成功之后（两件事的目标都是「别再让那个页面用着这份凭据」，不该互相依赖，而 `cloudcli_close_window` 本身幂等）。

  3. **`cloudcli_reset` 丢弃「清本机凭据」的结果后仍报成功。** 那一步之前已经备份并删掉了 `auth.db`——不可逆、已经做了。清凭据失败却返回 `Ok` 的话，用户看到的是「重置成功 + 备份路径」，而磁盘上明文密码还在、面板仍显示「已接入」一个不复存在的账号。`remotes` 非空时这一步是**写**文件（比删文件更容易失败），所以比原来那句 `let _ = remove_file(..)` 更需要把结果带出来。抽成 `clear_local_credentials_at` 并 `?` 传播；文件本来就不存在仍算成功（用户的目标已经达成）。

  回归：前端 `pnpm test` **607/607**（基线 571 + 36 条新）、`pnpm build` 通过、`pnpm lint` 不新增（8 error + 17 warning 全在既有的 `.claude/skills/run-release/release.mjs` 与 `scripts/encrypt-config.ts`）；Rust `cargo +stable test` **384 passed / 7 ignored**（基线 355 + 29 条新）。UI 截图：远程卡片的空态 / 在线 / 离线 / 探测中 / 表单 / 删除确认，右栏入口的单台直接点击 / 多台下拉 / 离线项禁用，暗色与亮色各一套。

- fix(settings): 修掉「把命令送进内嵌终端」这条通路的无接收方与错投。agent 升级、happy 登录、CloudCLI 安装共用一条 window 事件通路，接收方是 `ProjectPage`。两个缺陷同源于「`ProjectPage` 为**每个**打开过的项目常驻挂载」（`App.tsx` 的 `mountedProjects.map`，用 `visible` prop 切 CSS 显隐，并不卸载）：① 冷启动后没打开过任何项目时 `mountedProjectIds` 是空数组，一个接收方都没有，命令派发出去无人执行、**完全静默**，而项目选择页自己有设置入口，这条路用户真能走到；② 开了多个项目时每个实例各收一遍，`npm install -g` 在几个终端并发跑抢同一个全局目录（CloudCLI 那条要 10 分钟且会编译 `better-sqlite3`），不可见的项目还被强行打开 shell 面板。

  **两端收口到 `app-settings/shellCommandEvent.ts`**，组件不再自己 `addEventListener` / `dispatchEvent`。② 由接收端只在 `enabled: visible` 时监听解决（同一时刻最多一个接收方，就是用户正看着的那个）。① 由接收端注册表解决：接收端挂载期间登记自己，派发方通过 `useShellCommandReceiverAvailable()` **提前**知道有没有人能接，没有就把按钮禁掉并说明原因（`shellCommand.needsOpenProject`），而不是派发出去等一个不会来的结果。禁用而非隐藏 + title 说明原因沿用仓库既有做法（`ServiceCard` / `InstallCard` 的 `needsNode`）。

  **为什么用注册表而不是让派发方判断「现在有没有活动项目」**：后者是在第二个地方重新推导同一个事实，接收端条件一改就会错位；注册表问的是真正的监听者。**注册表必须用 `useSyncExternalStore` 读**——真实结构里消费者（设置面板的按钮）是接收端的后代，子 effect 先跑，于是消费者先订阅、接收端后注册；自己写的 `useEffect` + `useState` 版本会在那个窗口里读到过期值，表现为「开着项目但按钮是灰的」。有一条测试专钉这个挂载顺序。

  **禁用按钮的 `title` 多数浏览器不触发**（鼠标事件被吞），所以原因另给一行可见文案，而不是只挂 title。那行只在确实有执行按钮时出现：`copyOnly` 态（node 版本不够，绝不自动切版本）没有按钮，这句会无所指；node 也不达标时先说 `needsNode`——它在依赖链上更靠前，开个项目但 node 还是不够按钮照样点不动，两句一起出会分散注意。

  **删掉了批次 2 那句 `cloudcli.install.needsProjectHint`**：它是无条件提示，在已经开着项目、命令本来就能跑的时候同样显示，属于不成立的告警。现在的说明由按钮旁边就地给出，且只在真的没有接收方时出现。

  **诊断提示词仍然走剪贴板，没有「统一」成事件派发**：`ShellTerminalPanel::sendCommand` 直接 `invoke("send_input")` 写 PTY 不做转义，多行 markdown 会被 shell 逐行当命令执行，其中的反引号还会触发命令替换。这条通路只能送单行命令。

  回归测试分三层：`shell-command-event.test.tsx` 钉通路本身（多项目只投可见那个、无接收端时派发方得知未送达、`visible` 翻转即时生效、挂载顺序）；`shell-command-wiring.test.ts` **全量扫 `git ls-files src`** 钉住两端不许绕过那个模块——绕过的写法在单元测试里照样「能跑」，只在真机特定状态下出错，没有这条护栏回归了不会有测试变红；`agent-upgrade-needs-project.test.tsx` 与各 CloudCLI 卡片测试钉界面两态。`pnpm test` 1176/1176、`pnpm build`、`pnpm lint` 均通过；Rust 侧零改动。

- feat(settings): 右栏新增 CloudCLI 入口，点一下开本机 CloudCLI 并且已经登录好（批次 3）。同时保留「用系统浏览器打开」作为可切换的退路——这样即使 §7.1 的实测发现 webview 干扰终端，摘掉的也只是一个开关的默认值，不是一整条功能。CloudCLI 前端只认 `localStorage['auth-token']`（不读 URL 参数，已核实上游 `authToken.ts`），所以免登录的唯一路径是导航前注入；窗口由灵妙自己建，注入脚本带 origin 守卫。

  **窗口在 Rust 侧建，不给前端 webview 权限。** `core:webview:allow-create-webview-window` 管的是「前端 JS 经 IPC 请求建窗口」，Rust 侧直接 `WebviewWindowBuilder::new(&app, ...).build()` 不经过 IPC authority，**不需要加任何 capability**。这不只是省一行配置：`capabilities/default.json` 的 `windows` 字段是 `["main"]`，而新窗口的 label 是 `cloudcli-local`，于是**那个远程页面调不到灵妙的任何 Tauri 命令**——那是我们要的隔离，加权限会把它打开。一条测试（`the_window_label_is_not_the_main_window`）把「label 不是 main」钉住。

  **注入脚本必须有 origin 守卫，这是本批次唯一能造成真实安全损害的路径。** `initialization_script` 不是「只在首次导航跑一次」：macOS 侧 wry 用 `WKUserScript` + `AtDocumentStart`，**每一次顶层文档创建都会跑**。用户在 CloudCLI 页面里点一个外链（它的 git 面板、文档链接都可能带外链）导航到第三方站点，脚本照样执行——于是一个 7 天有效、能读写整机会话历史的 JWT 被写进那个站点的 localStorage。所以脚本是 `if (window.location.origin !== <期望 origin>) return;`，守卫比对**完整 origin**（不是 hostname、不是前缀）且必须在 `setItem` 之前，三点各有测试。`origin` 与 `token` 都走 `serde_json` 转义后插入——token 是 base64url 不含引号，但 origin 来自用户配置的地址，而「拼字符串进 JS」出错一次就是注入。

  **`localhost` 与 `127.0.0.1` 是两个 origin，localStorage 不共享。** 本机 marker（`~/.cloudcli/local-server.json`）实测写的是 `"url": "http://localhost:3001"`，而代码里的 `DEFAULT_BASE_URL` 是 `http://127.0.0.1:3001`。JWT 本身不绑 origin（登录打哪个地址都拿到能用的 token），但 **localStorage 绑 origin**：往 `127.0.0.1` 注入再打开 `localhost` 的页面，页面读不到，自动登录白做。关键是**表现不是报错**，是「点了入口、弹出窗口、停在登录页」，而用户刚刚在面板里看到「账号已连接」。所以同源关系由构造保证：`resolve_launch` 一个函数返回 `(url, origin)` 对，`url` 从解析后的 `Url` 回取而不是把入参原样带出去，调用方不得各自推导。地址来源也与 `cloudcli_auth_status` 统一走 `resolve_base_url`（用户配置 > 服务 marker > 默认），否则面板上显示的地址与入口打开的地址会是两个。

  **JWT 加了本地 `exp` 判定，顺带改了既有接管路径的行为。** `TOKEN_CACHE` 原本没有过期判定，靠 401 自愈（请求被拒 → 清缓存 → 重登 → 重发）。对发请求的路径这够用，但**注入 webview 不发请求**，没有 401 可以触发自愈：注入一个过期 token，CloudCLI 前端的 `getStoredAuthToken` 会自己把它丢掉并退回登录页，而灵妙这边毫不知情。触发场景具体——进程开了 8 天（JWT 7 天过期）后点一次入口。所以缓存命中时先本地解析 `exp`（不验签，验签是服务端的事；本地解析只决定「要不要先重登」）。**对既有的 `cloudcli_handoff_eligibility` 等路径，行为从「拿旧 token → 吃 401 → 重登 → 重发」变成「判出过期 → 直接重登 → 发一次」，少一个往返，结果等价。** 这是本批次唯一触碰共享代码的地方。`EXPIRY_SKEW_SECS` 取 120（上游前端自己用 60）：注入之后页面还要加载、还要发第一个请求，这段时间里 token 必须仍有效；判早的代价是多一次登录往返，判晚的代价是用户看到登录页，两者不对称所以偏保守。解析不出来时一律判不可用——「保守沿用」会把一个坏 token 注进页面，用户看到登录页却不知道为什么。

  **`incognito(true)`：token 不落盘，代价是 CloudCLI 的界面偏好不持久。** 默认的 `defaultDataStore` 会把 localStorage 持久化到 WebKit 的磁盘存储，那等于 token 以另一种形式落了盘，还是 7 天有效的那种——而「token 绝不落盘」是这条功能的硬约束。`incognito` 走 `nonPersistentDataStore`。**代价说清**：CloudCLI 自己存在 localStorage 的界面偏好（主题、侧栏折叠）每次打开都是初始态。这个代价可见但轻，而且可逆（改一个 `true` 为 `false`），不值得为它放弃 token 不落盘。另外 `build()` 的 `Err` 被重新包装成 `cloudcli.launch.windowFailed` 而不是 `format!("{e}")`——错误里可能带着注入脚本片段，而脚本里有 token。

  **打开方式开关的存在理由是 §7.1 的退路，默认值是 webview。** 默认值应当是设计意图（webview 是在了解代价后选定的路径），§7.1 的退路是「实测发现干扰后能切」而不是「默认先退」。偏好存 `app_settings`（`~/.lingmiao/settings.json`）而不是 `cloudcli.json`：后者装的是凭据（0600，含明文密码），改一个 UI 开关不该重写含密码的文件，多一次把密码写坏的机会。缺字段时默认 `true`——默认 `false` 会让存量用户升级后静默从 webview 变成外部浏览器，自动登录消失而他们什么都没改过。

  **`on_window_event` 对所有窗口生效，所以主窗口的 hide-on-close 必须按 label 守卫。** 原本 macOS 分支是 `hide_window_to_dock + prevent_close`、Windows 分支是 `hide + prevent_close`，而这个 handler **不区分窗口**。本批次之前只有一个窗口，所以这是潜在缺陷；新增窗口后它是现存 bug：用户点 CloudCLI 窗口的红灯只是把它隐藏，进程里留着一个持有 JWT 的 webview，而且没有任何入口能把它找回来——托盘「显示灵妙」与 Dock Reopen 都只认 `main`。两个分支现在都加了 `window.label() == "main"`。

  **右栏入口自己探测，并且必须有 `visible` 守卫。** 它需要的两份状态（服务、认证）没有别的右栏组件要用，提到 `ProjectPage` 去就是让一个 800 行的组件再多两个 state。代价是自己管可见性——而这是必须的：`App.tsx` 对 `mountedProjects` 逐个常驻挂载、用 `visible` 切 CSS 显隐，`ProjectPage` 并不卸载，少这个守卫就是 N 个项目各一份探测打同一个本机服务（与 `OPEN_AGENT_UPGRADE_EVENT` 缺陷②同一类问题）。**探测时机是「`visible` 变 true 时探一次」，不轮询**：过时状态的代价是点一下得到一个 toast（`cloudcli_open_window` 自己会因服务不可达而 Err），轮询的代价是 N 份定时器打同一个服务。另外监听 `APP_SETTINGS_CHANGED_EVENT` 跟上打开方式开关——那个开关改完用户很可能立刻去点入口。禁用时 title 说明原因而不是隐藏按钮（沿用前两批的规矩）；服务在跑但 marker 里没有地址（`running && url === null` 在类型上可达）同样判 `serviceDown`，**不用 `DEFAULT_BASE_URL` 兜底**——那会打开一个猜出来的地址而面板上显示的是另一个。

  **分批偏差声明（沿用前两批）**：Spec A §3.10 要求首次合入即交齐全部证据，用户在 2026-10-25 明确要求分批，用户指示优先于设计文档的流程约束。§5.4 远程服务器列表与 §3.9 Windows 全链路实测随批次 4 交。**但 §7.1 的 sample 对照不在偏差范围内**——kickoff 明文把它列为本批次的交付门槛，见下条。

  **五条未实测项，如实标注而不是含混过去：**

  1. **§7.1 的终端性能实测本身未完成**，这是本批次的交付门槛而非可选项。证据文档（`docs/superpowers/evidence/2026-10-27-cloudcli-webview-terminal-sample.md`）已备好骨架、可照着跑的命令与已核实的前置状态，但 A/B 四步、卡顿现场的 sample 抓栈、十条人工验收全部需要真实桌面交互（拖选终端、切输入法、点原生窗口），agent 跑不了。**真实风险具体**：webview 里的 CloudCLI web 端自己也用 xterm.js（已核实其 `package.json` 有 `@xterm/xterm` + `addon-webgl`），而「主窗口与 CloudCLI 窗口是两个 WebContent 进程」这一条是基于「WebKit 按 origin 分进程」的**推理、未实测**——若实际是同一个进程，两套 xterm 就在抢同一个主线程，而红线章节的既有结论（IME 占用 99.7% → <5%）是在单套 xterm 下测出来的。
  2. **token 注入在真实 WebKit 里的行为**：origin 守卫的逻辑有纯函数单测（守卫存在、在 `setItem` 之前、比对完整 origin、两个参数都转义），但「点外链导航后 `localStorage.getItem('auth-token')` 是 null」只能人工验（证据文档验收清单第 5 条，安全项、优先级最高）。
  3. **「进程开 8 天后点入口」未真机实测**：`token_usable` 的判定（含 skew 窗口）有单测，但造这个状态要么等 7 天、要么改系统时钟（会连带影响 claude/codex 的 token 与 git 时间戳，观测到的现象不可归因）。不做。
  4. **Windows 的 WebView2 localStorage 注入时机完全未实测**，随批次 4 交。上游文档指出 Windows 的 init script 行为与 macOS 不同（「scripts are always added to subframes」）。
  5. **`incognito(true)` 下具体哪些 CloudCLI 界面偏好会丢，未逐项清点**。

  **全分支 review 抓出四条，全部已修（`f93029a`）：**

  1. **右栏入口无法从它自己 tooltip 指示的状态里恢复**，而且失败完全静默。入口只在 `visible` 翻转或收到 `APP_SETTINGS_CHANGED_EVENT` 时重探，但设置对话框挂在**同一个** `ProjectPage` 里（`TaskPanel` → `SidebarFooterActions`），开关对话框时 `visible` 不变；而整个 `app-settings/cloudcli/` 目录里只有 `OpenModeCard` 派发过那个事件——`ServiceCard` 的启停与 `AccountCard` 的存凭据都只更新面板自己的 state。于是：用户点入口看到「请先启动 CloudCLI 服务（设置 › CloudCLI）」，照做、启动服务、连好账号、关掉对话框、再点——**还是灰的，tooltip 还是那句**，唯一出路是切到别的项目再切回来。组件注释里「过时状态的代价是点一下得到一个 toast」那条权衡在这里不成立：过时状态是 `disabled`，而禁用的按钮点不出 click、也就拿不到 toast，用户得到的是沉默。改为 `CloudCliPanel::refresh` 广播该事件（监听方已存在）。
  2. **归属标记失败的 toast 把 i18n key 裸着插进中文句子。** `fetch_token` 的错误串本批次改成了纯 key（对设置面板那条路径是对的，它 `t(error)`），但 `cloudcli_hand_off_session` 经 `cached_or_fresh_token` 走到它，而 `App.tsx` 用 `String(e)` 插进 `"本地已放手，但 CloudCLI 没记上归属：{error}"`——用户看到的是一句中文里混着 `cloudcli.login.unreachable`。**JWT 过期判定还扩大了这条路径**：原先旧 token 会短路、连接错误以中文散文冒泡（`"CloudCLI 服务不可达"`），现在过期被判出、`fetch_token` 真跑、裸 key 胜出。抽了纯函数 `describeHandoffError` 统一过一道 `t()`——它查不到 key 时原样返回，所以对同一命令另外四个返回中文散文的分支是恒等变换。
  3. **两条打开路径解析到不同地址。** webview 走 `resolve_base_url`（用户配置 > marker > 默认），外部浏览器走 `service.url`（只是服务 marker）。凭据表单的地址字段占位符明说「留空则跟随正在运行的服务」，所以非空是受支持的状态——填过地址的用户翻一下 §7.1 的开关，同一个按钮会打开两台不同的服务器。改用 `auth.baseUrl`（由 `cloudcli_auth_status` 经同一个 `resolve_base_url` 算出）。token 注入在两种情况下都是同源的，所以这是一致性问题而非安全问题。
  4. **重开已开着的窗口先付一次登录往返。** `launch_token()` 可能发 `POST /api/auth/login`，而它排在 `get_webview_window` 查重**之前**；窗口已开时那次往返的结果没有用处（脚本只在建窗时注入），还把「查重 → 建窗」之间的窗口拉长了一个网络往返，而查重本来就是为了防重复建窗。早返回整段上移。

  > 第 2 条的**接线点没有测试覆盖**：纯函数有两条测试（key 被翻译 / 中文散文原样通过），但「`App.tsx` 的两处 `showToast` 真的改用了它」只有编译期保证——`App.tsx` 是 1969 行根组件，仓库里没有任何测试导入它。

  **reviewer 确认成立的安全面**（逐条读码核实，不是看注释）：origin 守卫用严格不等 + 完整 origin + 在 `setItem` 之前，两个参数都 `serde_json` 转义，而 `resolve_launch` 先挡掉非 http(s) 与 opaque origin，所以到不了格式化串的输入本来就会被引号包住；Tauri 的 `initialization_script` 是仅主框架（`initialization_script_for_all_frames` 是另一个 builder 方法），而 Windows 上 wry 无条件注入子框架时，iframe 的 `window.location.origin` 是它自己的 origin，守卫仍然 fail-closed；`incognito(true)` 确实映射到 `nonPersistentDataStore`，token 随窗口消失；`on_window_event` 的守卫在 macOS 与 Windows 两个分支都正确，非 `main` 不调 `prevent_close()` 所以真的会关。

  **顺带修了一个与批次 3 无关的既有 flaky 测试**（单独一个 commit）：`cloudcli::service::tests::stopping_*` 两条都往进程级单例 `SERVICE_CHILD` 塞自己的子进程，cargo 并行跑时后到的那条会 `take()` 走前一条的句柄，`terminate_service_child` 于是返回 `Ok(None)`、断言 panic。在基线 bd9f417 上实测 8 次失败 3 次。它会随机挡住每个 task 的测试门禁，所以作为前置先修（加测试专用串行锁，12 次复跑全绿）。

- feat(settings): CloudCLI 面板新增 Node 环境与安装/更新两张卡片（批次 2），并落地 Spec A §3.5 的三层降级。面板现在能回答「本机 node 够不够、CloudCLI 装没装、要不要更新」，缺环境时给一条可执行的出路——自动装、把带诊断上下文的提示词交给 Claude、或复制命令自己装。卡片顺序即依赖顺序（node → 安装 → 服务 → 账号），顺序错了用户会从最下面开始试、一路撞禁用按钮。

  **安装动作全部走内嵌 shell，不在 Rust 里 spawn。** 三条都是实测出来的硬理由：① 非 nvm 环境下 `npm install -g` 要写 `/usr/local/lib/node_modules`，需要密码，而 Rust spawn 的 stdin 是 `null`，密码提示无处输入，表现为进程**永久卡住而不是报错**；② nvm 是 shell function 不是可执行文件（本机实测 `which nvm` 返回的是 `.zshrc` 里的函数定义，`sh -c 'nvm --version'` 报 command not found），Rust 根本调不到；③ 10 分钟的编译需要实时输出，而内嵌 shell 本来就是实时的——Spec A §5.1 卡片二要求「进度反馈且不阻塞 UI」，走内嵌 shell 这条设计压力直接消失，不必自造日志流与进度条（§5.1 原文是「建议」后台任务 + 实时日志，属建议而非硬约束）。**代价是灵妙拿不到退出码与报错输出**，补偿是**探测结果就是判据**：装上了版本号就会变，这比解析退出码可靠（npm 有时退 0 但包是坏的）。连带后果是安装按钮的 busy 只能靠 3 秒超时自解（内嵌 shell 不回报完成，不自解按钮会永久禁用），防的是连点出并发 `npm install` 抢同一个全局目录，真正的完成判据是用户点刷新。

  **四段本机版本号 vs 三段 npm latest 判为「不需要更新」，这是正确行为而非 bug。** 本机 `cloudcli --version` 给 `1.37.5.4`，npm registry latest 实查是 `1.37.5`。上游自己的 `isNewerVersion`（`claudecodeui/server/modules/cli/cli.service.ts:70`）循环条件就是 `partIndex < 3`，**只比前三段**，所以照它的语义实现。朴素做法会错成两种：`local !== latest` 判「需要更新」，给出一个假的更新提示，用户跑一次 10 分钟的安装换来版本号没变；`parseFloat("1.37.5.4")` 得到 `1.37`，第三段整段丢失，连带把 `1.37.5` vs `1.37.9` 这种**真更新也漏报**。判定在 Rust（`cloudcli::env::needs_update`）与前端（`cloudcliUpdateAvailable`）各有一份——npm latest 由前端查，Rust 侧拿不到 latest，所以 Rust 那份没有生产调用方、是前端实现的跨语言语义锚点，两侧共用同一组测试用例。任一侧版本缺失或非法时一律判「不需要更新」：谎称有更新的代价是 10 分钟。

  **`cloudcli --version` 往 stderr 喷 dotenv 噪音**（本机实测 `No .env file found or error reading it: ENOENT: no such file or directory, open '.../@cloudcli-ai/cloudcli/.env'`）。整段 `output` 当版本串的表现是卡片上显示一长串英文报错而不是版本号。所以解析**只取 stdout 且按行挑**——返回第一条形如 `v?数字(.数字)+` 的行（手写字符判定，仓库没有正则 crate 依赖），整段无版本号时返回 `None` 而不是返回噪音。

  **「版本不够」只提示 + 给命令，绝不自动切版本**，这是本批次唯一能造成实际破坏的误操作路径。用户机器上的全局包（`@openai/codex`、bun、claude-mem worker、cloudcli 自己）都挂在当前 node 版本下，nvm 切版本会让它们集体从 PATH 消失、相关功能直接失效，而这是难以撤销的连带伤害，不该由一个「装 CloudCLI」的动作触发（Spec A §5.1 卡片一）。实现上 `canAutoInstallNode` **只在 `missing` 态返回 true**，`outdated` 与 `probeFailed` 一律 false；`DegradeActions` 另有一个 `copyOnly` prop 把「会执行的按钮」整组不渲染——做成 prop 而不是靠调用方不传 `onRunCommand`，后者在后续改动里容易失守。

  **「没装」「版本不够」「探测失败」是三种状态，不许合并。** 判据：可执行路径为空 → 没装；路径有但版本解析不出来 → 探测失败；解析出来但 < 22 → 版本不够。把「探测失败」显示成「没装」会让用户去装一个其实已经存在的环境。`nodeCardState` 的四态判定**顺序要紧**：先看 `probeFailed`，再看路径是否为空，最后才看 `nodeSatisfied`——顺序反了会把「读不出版本」吃进「版本不够」，于是界面说「版本不够」而我们根本不知道版本是多少。node 下限 22 的依据是 CloudCLI 的 `.nvmrc` 写 `v22`（其 `package.json` 没有 `engines` 字段）；版本解析不出来时**保守判不满足**，谎称满足会让用户装到一半（`better-sqlite3` 编译时）才发现环境不对。

  **`login_shell_path()` 是 `OnceLock`，应用启动时解析一次**，所以装完 node 后新路径不在缓存里，探测会报「还是没装」，而用户的合理反应是再装一遍。两层兜底：`detect_path` 走空时回退跑一次**交互**登录 shell（`$SHELL -l -i -c 'command -v node'`，交互 shell 会 source `.zshrc`，nvm 的 PATH 注入就在那里；只在探测走空时触发，不给常态加开销），以及界面上一句「刚装完还是显示没装？灵妙在启动时读一次 PATH，重启灵妙或点一次刷新」。同理 nvm 的探测**不能用 `detect_path`**——它是 shell function，判据改成 `$NVM_DIR/nvm.sh` 或 `~/.nvm/nvm.sh` 文件存在。

  **§3.5 的第二层从「失败时自动弹」改成「随时可点」，且改为复制到剪贴板而非送进 shell。** 前者是因为安装走内嵌 shell 后灵妙拿不到退出码，**没有可触发的失败时刻**；后者是读代码核实的结果——`ShellTerminalPanel::sendCommand` 直接 `invoke("send_input")` 把字节写进 PTY，不做任何转义，而诊断提示词是多行 markdown，送进去会被 shell 逐行当命令执行，其中的反引号（`` `@cloudcli-ai/cloudcli` ``、`` `--registry=...` ``）还会触发命令替换。**与 Spec A §3.5 的另一处偏差**：它明确列了「完整报错输出」作为提示词的一项，而灵妙拿不到，所以提示词末尾改为明确请用户自己把终端里的报错贴上，不假装有。提示词的其余内容全部来自探测、不依赖报错：操作系统与版本、实际 node 版本与是否达标、cloudcli 版本、探测到的包管理器、推荐命令、镜像源、卡在哪一步，并点名 `better-sqlite3` 本地编译是安装失败的主要来源（macOS 需 Xcode CLT，Windows 需 node-gyp + MSVC）。

  **Homebrew 那条命令必须带 `brew link`，否则用户被彻底锁死。** `node@22` 是 keg-only 的（实测 `brew info node@22` → "not symlinked into /opt/homebrew"，`ls /opt/homebrew/bin/node*` 无匹配），只跑 `brew install node@22` 的话 brew 报成功而 node 永远不在 PATH 上：卡片继续显示「未检测到 node」，`restartHint` 让用户重启也没用（keg-only 与 PATH 缓存无关），而 node 不达标又让 CloudCLI 的安装按钮一直禁用——「有 brew、没 nvm、没 node」的 mac 用户整个面板不可用，唯一出路是第二层的交给 Claude。所以命令是 `brew install node@22 && brew link --overwrite --force node@22`。**没有改用无版本号的 `brew install node`**：那是 current（26.x），而 `better-sqlite3` 对很新的 node 常常既没有预编译包也编译不过，而它正是安装失败的头号来源；保留 `node@22` 与上游 `.nvmrc` 一致。这条是分支审查从 `brew info` 推出来的——它落在 CHANGELOG 标注的「未真机实测」路径里，说明那批路径需要的是代码级复查而不只是延期。

  **兜底探测用 `which -p` 而不是 `command -v`。** nvm 的 lazy-load 配置把 `node` 定义成 shell function（本机 `~/.zshrc:113`），而 `command -v` 会按名字返回函数——实测 `zsh -l -i -c 'command -v node'` 输出裸 `node`，非绝对路径，被过滤掉。于是这个专为「刚用 nvm 装完 node」写的兜底，对 nvm 恰好失效。`which -p` 跳过函数与别名、只查 PATH，实测返回 `/Users/sirius/.nvm/versions/node/v22.12.0/bin/node`。之前看起来没问题只是因为本机 `.zshrc` 另外无条件把所有 nvm bin 目录塞进 PATH，`detect_path` 直接就命中了，兜底根本没被走到。

  **环境探测与安装计划合成一个命令（`cloudcli_env_and_plan`）。** 计划是探测结果的纯函数，分两个命令会让面板每次刷新把 `which node` / `which cloudcli` / `which brew` / `node --version` / `cloudcli --version` 跑两轮。代价最大的恰是出问题的那条路：每个「没装」的工具都触发一次交互登录 shell（`-l -i`），实测四次这样的 spawn 合计 4.3s，于是「完全没装 node」的用户每点一次刷新都要等两遍。

  **算不出安装计划时不渲染空命令的按钮。** node 卡片本来靠 `nodeCommands.length > 0` 挡住了，但安装卡片此前只看 `nodeReady`——而降级值里 `cloudcliCommand.command` 是空串，于是按钮可点、点了什么都不发生，还顺带把 busy 置 3 秒把旁边的刷新按钮一起变灰；「复制提示词」更糟，会静默复制一个空串，用户粘进 Claude 里什么都没有。现在命令为空时整组按钮不渲染，并明说「没能算出这台机器上该用的安装命令，点一次刷新；一直失败就照官方文档手动装」——第三层的文档链接不依赖探测，始终在。

  **版本解析放宽到接受 prerelease，但仍锚定行首。** 要求整行都是数字段的话，`node --version` 在 RC / nightly 上的 `v23.0.0-rc.1` 会解析失败 → 卡片说「找到了 node 但读不出版本号」且不给任何安装出路，而那是个合法安装。现在从行首截取 `数字(.数字)+` 并丢掉后缀。**锚定行首不可去**：否则 `Listening on http://127.0.0.1:3001` 会被当成版本 `127.0.0.1`，major 127 过门禁，界面报「node 环境就绪」而我们根本没读到版本。

  **两份版本比较实现现在共用一份 fixture**（`src/components/app-settings/cloudcli/version-cases.json`，Rust 侧走 `include_str!`）。此前两边各抄一组用例，所谓「跨语言语义锚点」是句空话——改坏其中一侧，那侧的测试照样全绿。改成共用后实测有效：把 fixture 里本机那条的期望值改成 `true`，Rust 与 TS 两侧同时红。

  **包管理器优先级是实现者判断**（Spec A §5.1 允许调整但要求在 PR 说明）：mac **nvm 优先**（装在用户目录、不要 sudo，且与本机现状一致），无则 Homebrew；Windows **winget 优先**（系统自带、无需先装工具），无则 nvm-windows。一个包管理器都探测不到时 `node_install_commands` 返回**空 Vec**，前端据此落到第三层（可复制的命令串 + 官方文档链接）——不能给一个点下去什么都不发生的按钮。安装命令统一带 `--registry=https://registry.npmmirror.com`（AGENTS.md 镜像源规范，10 分钟里下载占相当一部分），更新命令钉 `@latest`（不钉的话 npm 可能直接复用本地缓存里的旧版本）。

  **「没装 node」「node 版本不够」「Windows 的 winget / nvm-windows」三条路径未真机实测**，如实标注而不是含混过去。原因是本机 node 22.12.0 已达标且由 nvm 管理、且无 winget。覆盖到什么程度：判定与呈现有纯函数单测 + 组件测试（`missing` / `outdated` / `probeFailed` 三态各自渲染、`canAutoInstallNode` 在 `outdated` 下返回 false），Windows 的命令串有分支测试（`is_windows` 做成参数而非 `cfg!`，两平台分支都参与编译、都在 mac 上被覆盖——这是 §3.9 在本机唯一能验的部分）；**真实安装、真实切版本、Windows 真机全链路都没有证据**，随批次 4 交。**明确没有用临时 PATH 隔离硬造**：`env PATH=/usr/bin:/bin` 起灵妙能造出「没 node」，但那同时废掉 claude / codex / git 的路径，面板之外的功能全坏，观测到的现象不可归因。本批次最大的未知是「没装 node → 装 → 立刻识别到」这条好路径——兜底逻辑（交互 shell 回退 + 重启提示）有测试，但兜底是否够用没有真机证据。

  **本机已验的**：node 22.12.0 绿勾、cloudcli 1.37.5.4、npm latest 实查 1.37.5、**不出更新按钮**（本批次核心交付，`live_probe_matches_this_machine` 固化了这个状态）；探测出的版本串干净（dotenv 噪音被滤掉）；包管理器探到 `nvm` 与 `brew`；诊断提示词导出后人工检查，带着真实的 `macos 27.0.1` / node / cloudcli 版本 / 包管理器 / 镜像源 / `better-sqlite3` 提示（`live_install_plan_for_manual_review` 可重跑）；latest 查询失败（离线）时既不说「已是最新」也不说「要更新」——查 latest 是网络请求，离线是常态，闪一下假结论比什么都不说更糟。

  **顺带记录一个既有缺陷**（本批次不修，只在文案上说清）：`OPEN_AGENT_UPGRADE_EVENT` 这条「把单行命令送进内嵌终端」的通路有两个问题，claude / codex 的升级按钮与 happy 登录同样命中，是既有缺陷而非本批次引入。① **冷启动后没打开过任何项目时没有接收方**——`mountedProjectIds` 初值是空数组、只在用户点开项目时填，而项目选择页左下角自己有设置入口，所以「启动 → 不开项目 → 进设置 → 点安装」这条路上事件派发出去无人监听，完全静默。② **开了多个项目时命令投给全部 `ProjectPage`**——监听器是每个实例各挂一个且回调里没有 `visible` 判断，开 3 个项目就 3 个终端各跑一遍，`npm install -g` 并发抢同一个全局目录（CloudCLI 那条要 10 分钟且会编译 `better-sqlite3`），不可见的项目还被强制打开了 shell 面板。本批次在有安装动作时加一句「安装命令会送到你当前打开的那个项目的内嵌终端，请先打开一个项目」，不改事件机制（超范围）。修复提示词见 `docs/superpowers/prompts/fix-agent-upgrade-event-no-receiver.md`。

  > **更正（2026-10-26）**：这条缺陷最初被归因为「`ProjectPage` 与 `WelcomePage` 互斥渲染」，**那是错的**。`App.tsx` 对 `mountedProjects` 逐个常驻挂载 `ProjectPage`，用 `visible` prop 切 CSS 显隐（`display: none`），而 `WelcomePage` 只是叠在上层的一个 layer——它出现时 `ProjectPage` 并没有卸载，监听器仍然挂着。错误来源是只看了 `App.tsx` 的 `!activeProject` 分支就下结论，没读到上面的 `mountedProjects.map`。真实原因是上面那两条。
  >
  > **已修（2026-10-26）**：两条缺陷与那句无条件提示都已处理，见下面「shell 命令通路」那条。

  **沿用批次 1 的分批偏差声明**：Spec A §3.10 要求首次合入即交齐全部证据，用户在 2026-10-25 明确要求分批，用户指示优先于设计文档的流程约束。推迟项：§5.2 右栏入口、§5.3 webview + token 注入、§7.1 sample 对照（批次 3）；§5.4 远程服务器列表、§3.9 Windows 全链路实测（批次 4）。

  查 npm latest 复用 `fetch_latest_agent_version`（`agent_npm_package` 加一条 `"cloudcli" => "@cloudcli-ai/cloudcli"`），直接继承它的 15 分钟缓存与 8s 超时。**没有改 `useAgentLatestVersion`**——它的 `UpgradeAgent` 是 `"claude" | "codex" | "happy"` 的联合类型且 `triggerUpgrade` 里有 claude 专属分支，改它会牵动 `HappyPanel` 与 `agent-upgrade.test.tsx`，超出「只新增」的约束。

- feat(settings): 设置对话框 agents 分区新增 CloudCLI 面板（批次 1：服务状态 + 账号与凭据两张卡片）。此前要启用会话接管只能手写 `~/.lingmiao/cloudcli.json` 再 `chmod 600`，现在面板里就能接入。

  **「手填已有账号」是这一批的核心交付，而不是一个便利选项。** CloudCLI 是单用户硬锁（`auth.service.ts` 在已有用户时直接抛 403 `AUTH_USER_ALREADY_CONFIGURED`），已经用官方桌面版或终端注册过的用户会卡在一个中间态：`needsSetup` 是 `false`，但灵妙不知道密码。没有手填入口时，这类用户唯一的出路是清空重置——而那会毁掉已有账号连同整个 `auth.db`（本机实测 24256 条会话索引）。所以注册与手填是互斥呈现的：未注册给「注册账号」，已注册给「填写已有账号」，点错了的那条路本来也会被服务端拒掉。

  **凭据先校验、后写盘，顺序是硬要求。** 反过来会把一个错密码永久留在 `~/.lingmiao/cloudcli.json` 里，而后续每次窗口获焦的对账都静默 401，用户没有任何线索知道密码存错了一个字符。写盘的授权抽成 `login_authorizes_persist` 以便测试，并且**服务不可达时同样不授权**——无法校验的凭据落盘和错密码落盘是同一个坑。真机实测：错密码被拒且磁盘内容一字不变，对密码落盘且权限 0600。

  **注册冲突的 403 翻译成出路，不是英文原文。** 用户需要知道的是「手填那个账号的密码，或者清空 CloudCLI 数据重新开始」，而不是 `User already exists. This is a single-user system.`。出路里指名的词与按钮上的词一致（测试断言了这一点），否则用户读完提示还得猜该点哪个按钮。

  **外部启动的服务不给停止按钮**，且做成**禁用加 title 说明**而非隐藏。`local-server.json` 里的 pid 不是灵妙的子进程时，那就是用户自己在终端起的或官方桌面版起的——停它属于越界。隐藏会让用户以为功能缺失，禁用加原因才能把「这不是灵妙的进程」传达出去。服务状态因此是三态而不是两态：「运行中（灵妙启动）」与「运行中（灵妙之外启动）」必须分开，否则用户看到一个点不动的停止按钮却不知道为什么。归属判定存 `Child` 句柄而非裸 pid——`kill_on_drop` 需要句柄才生效，而 pid 复用（服务退出后系统把同一 pid 分给别的进程）只有持句柄才能排除。另外 `running` 要求 marker 里的 pid **活着**：服务被 `kill -9` 后 marker 会留在磁盘上，只看文件存在会误报运行中，用户点停止则打到一个不存在的 pid；联调时真撞到了这个状态。

  **启动服务必须注入 `CLAUDE_CLI_PATH`。** claude 走原生安装在 `~/.local/bin/claude`，而 CloudCLI 缺省用 PATH 里的 `claude`。不注入的失败态是「服务起来了但 web 里点不动 claude」，没有任何报错指向真因，归因成本极高。复用 `app_settings.claude_path`，空则回退全局探测；路径为空时**不设**该变量而不是设成空串（空串会让 CloudCLI 去 spawn 一个空路径，比回退 PATH 查找更糟）。注入内容抽成 `spawn_env` 才能测——`ps eww` 在 macOS 上读不到其他进程的环境（SIP），只能在构造处验证。

  **绑定地址是安全提示项，不是普通配置项。** CloudCLI 默认绑 `0.0.0.0` 且能读整机 Claude 会话历史，所以面板会显眼地写明「同一局域网内的任何设备打开这个地址，都能读到你全部项目的会话历史，并且有完整的写权限」。提示目的是让用户知情，不是劝其绑回环——局域网访问正是手机看任务这个场景的前提。局域网地址只在绑 `0.0.0.0` 时列出，绑回环时列出来是误导（手机连不上）。

  **清空重置先停服务、再备份、才删库，且备份是强制的。** SQLite 被占用时删文件在 macOS 上会成功，但进程仍持有旧 fd，表现为「重置后服务还在用老账号」——所以要等进程真的退出（轮询上限 10 秒）才动文件。服务是外部启动的则直接拒绝，因为我们停不了别人的进程，带着占用去删库等于埋坑。`auth.db` 名为 auth，实际含会话索引、项目列表、JWT secret、api keys、偏好与 vapid keys，所以备份无条件执行并把路径回显给用户；`~/.claude/projects/` 下的会话正文不受影响，这一点写进了确认文案。

  **探测走 `Promise.allSettled` 而非 `Promise.all`。** 服务没跑是常态（人不在电脑前），而此时账号探测照样该出结果——`credentialsSaved` 只看本地文件，不需要服务。一路失败就整个面板空白是不能接受的，两路各自失败都退回降级态。相应地 `cloudcli_auth_status` **永不因服务不可达而报错**：返回 `reachable=false` 加其余为 `null`，让面板显示「未运行」而不是错误。

  **api key 的能力边界写在界面上。** 实测 `ck_` 前缀的 key 对 `/api/providers/*` 与 WS 一律 401，只对 `POST /api/agent` 有效。不写清楚用户会拿它去配会话接管，然后撞一个没有线索的 401。

  **端点有两种响应形状，不能混。** `/api/providers/*` 包 `{success, data}` 信封，而 `/api/auth/*` 与 `/api/settings/*` 直出（settings 路由是 `res.json(await operation(req))`），api key 还嵌在 `apiKey.apiKey` 两层里。混用的后果是静默取空而非报错，所以有一条测试专门钉住「两种形状并存」，并交叉喂各自的 payload 确认都认不出对方。错误体统一是 `{success:false, error:{code,message}}`，错误分类同时看状态码与 `code`，上游改状态码时仍能把用户导向正确出路。

  **登录字段名必须是 `username`**——填 email 值也认，但字段名用 `email` 会失败。

  **本批次是 Spec A 四批中的第一批**，也是其余三批的宿主（面板骨架、导航入口、凭据与 JWT 都在这里）。推迟项：Node 环境检测与 CloudCLI 安装/更新（含三层降级）、右栏入口与内嵌 webview + token 注入、远程服务器列表、Windows 全链路实测。**与 Spec A §3.10「首次合入即交齐全部证据」有意偏差**：用户在 2026-10-25 明确要求分批实施，用户指示优先于设计文档的流程约束。因此本次的验证证据只覆盖本批次范围，§7.1 的 sample 对照随批次 3 的 webview 一起交（本批次不引入 webview，不触发终端性能红线），Windows 实测随批次 4 交。这不是验收漏项。

  `CLOUDCLI_ENABLED`（`src/featureFlags.ts`）默认 `true`。它和 `HAPPY_ENABLED` 的用途不同：不是为了下线，而是后续批次出问题时能一键摘掉整个面板入口，不必回滚已合入的代码。

- feat(agent): 新增「会话驱动权切换」——一条 Claude 会话可以在灵妙的本地 PTY 和 CloudCLI 之间来回交接，人离开电脑后能在手机上接着盯进度、答决策，回来再接回本地终端。新增 `handed_off` 任务状态，运行中的 claude 任务头部多一个「切到 WEB 会话」入口（二次确认写明「会终止本地进程」「当前这一轮会丢」「建议看一眼 git diff」），转走后会话界面变成只读占位 + 外部浏览器链接 + 「接管回来」。

  **`handed_off` 刻意不进 `isActiveTaskStatus`，且 `taskNormalize.ts` 开头显式跳过它。** 它的形状恰恰是「非活跃 + 无活子进程」，而启动归一化会把这个形状一律改写成 `interrupted`——不跳过的话重启一次归属信息（`handedOffAt`）就没了。两道防线都要在：不进活跃态是当下正确，显式跳过是防将来有人把它加进去。

  **对账谓词只看归属，不看进程。** CloudCLI 的 `handOffSession()` 只写一条 DB 标记再广播，**不动任何进程**——所以「它抢走了会话」和「本地进程还活着」可以同时为真，这个链路现在就通、不需要任何新代码。原先想当然的谓词「registry 文件不存在且 handedOffAt 非空」在这种情况下永不成立，而双写窗口已经开了：两个活写者指向同一条转录，CloudCLI 的 `dropSupersededPromptBranches` 会静默丢弃其中一支。现在的判据只有一条——对方说它持有、而我这边还当成自己的，就立即 SIGTERM 自己的子进程并置 `handed_off`，**不询问**（接管是用户自己在手机上点的，灵妙这边没有需要保护的用户意图；而双写每多开一秒都有丢对话的风险），但会 toast 告知。查询时机是窗口重新获得焦点，不是常驻轮询——人不在的时候查没有意义。

  **发 SIGTERM 后必须继续消费 PTY 输出**，否则 CLI 跑不完 cleanup。A/B 实测：同一个 `busy` 态进程，读端持续消费时 registry 文件 0.46s 消失、进程干净退出；读端一停就是 25 秒后进程仍活、`~/.claude/sessions/<pid>.json` 残留着 `status:"busy"`。真因是 cleanup 阶段 CLI 还要往 pty 写（删 registry 就在 cleanup 里），读端不消费 → buffer 满 → `write` 阻塞。所以 `hand_off_task` 只发信号、由 exit monitor 善后，绝不照 `reset_task_process` 的顺序先摘 pty。这条写进了 AGENTS.md 的红线章节，并有回归测试 `draining_pty_lets_term_trap_finish_writing` 固化真因本身。顺带修正了首轮探测的误判——最初测出「busy 下 SIGTERM 被忽略」，其实是探测脚本自己发完信号就不读 fd 了；单次实验不足以下结论，A/B 才锁住真因。

  **`POST /handoff` 失败不回滚。** 进程已经没了，退不回去，所以状态仍置 `handed_off` 并提示用户去 CloudCLI 上手动接管——不尝试「重启本地进程」那种假回滚。

  **`handed_off` 要能抵抗迟到的状态事件。** 转走后子进程还要跑约 0.5s cleanup，而我们**刻意不摘 pty**（摘了 cleanup 会写阻塞），于是 `event_watcher::emit_active_status` 的 `child_handles` 守卫在这段窗口里仍为真——一个迟到的 hook 事件就能把状态覆盖回 `running`，并让 `updateTaskStatus` 把 `handedOffAt` 擦成 `undefined`。卡在决策点切走时尤其会踩：最后状态是 `input_required`，一个 `Stop` 事件就能穿过去重。现在 `shouldIgnoreTaskStatusTransition`（移到 `taskNormalize.ts` 以便单测）对 `handed_off` 挡掉一切活跃态 next，但放过三个合法出口。

  **附件的保留在两处执行点都要生效。** `release_plan` 说转走不删附件，但真正执行删除的是 `finalize_task_exit`，它只看「有没有放手标记」——而放手必须打这个标记（否则状态会被覆盖成 done/failed），于是表被静默绕过。根因是 `cancelled_tasks` 当初是 `HashSet<String>`，设计前提是「放手只有一种原因」。现改为 `HashMap<String, ReleaseKind>`，放手的原因从此有唯一真相，退出路径据此决定删不删。

  **未配置凭据时不杀进程。** 没有配置 UI，所以默认安装下凭据必然缺失。此前照常走流程的结果是「进程被杀 + 状态置 handed_off + CloudCLI 从未被标记」，用户的工作停在半空且不可逆。「失败不回滚」是针对「试过而失败」的取舍，不是明知不可能还去杀——现在在动进程之前先查一次 `cloudcli_config_status`，未配置就拒绝并提示去哪配。

  **本次没有配置 UI**（设置面板归 Spec A）。要启用接管，手写 `~/.lingmiao/cloudcli.json` 并 `chmod 600`：

  ```json
  { "baseUrl": "", "username": "<你的 CloudCLI 账号>", "password": "<密码>" }
  ```

  `baseUrl` 留空即走三级回退（配置 > `~/.cloudcli/local-server.json` 的 `url` > `http://127.0.0.1:3001`）。不配这个文件时「切到 WEB 会话」会报错、对账静默跳过，应用其余功能不受影响。

  **CloudCLI 端点的两处实测修正**：真实路径带 `/api/providers` 前缀，且三个接管端点全部走 `authenticateToken`（JWT Bearer，7 天过期）。漏掉前缀不会得到 404——SPA fallback 会返回 200 + 一整篇 HTML，然后在 JSON 解析处炸掉，归因成本比 404 高得多，所以前缀有测试锁着。Spec A（CloudCLI 设置面板）尚未落地，本次自带最小凭据存储：`~/.lingmiao/cloudcli.json`（权限 0600，含明文密码所以不进 `settings.json`），JWT 只在进程内缓存、401 时用凭据静默重登一次。

  **WEB 展示本次是占位而非内嵌 webview**：内嵌 webview 依赖 Spec A 的 token 获取与存储、webview 能力与服务地址配置，核查确认 Spec A 一行未落地。等它落地后把占位换成 webview 是一次独立的小改动。`cloudcli_handoff_eligibility` 对「未配置凭据 / 服务不可达 / 404 未索引 / `SESSION_NOT_FOUND`」一律返回「本轮无结论」而不报错——对账在每次窗口获焦时跑，而服务常态是不开的，每次刷一个错误会让 APP 不可用；404 尤其不能当成「会话已删除」，更常见的原因是 CloudCLI 的 watcher 还没索引到（6 秒轮询）。

- fix(markdown): 修复 markdown 预览里图片一律空白（只剩 alt 文字与边框）的问题。**根因有两层**：① 预览 HTML 直接 `dangerouslySetInnerHTML` 进主文档，`<img src="docs/images/logo.png">` 这种相对路径会按 webview origin（dev 下 `http://localhost:1420`、打包后 `tauri://localhost`）解析，自然 404——HTML 预览走 iframe + `toAssetPreviewUrl` 所以一直是好的，markdown 这条路缺了同样的转换；② `tauri.conf.json` 的 CSP `img-src 'self' data: blob:` 既不含 `asset:` 也不含 `https:`，即使改对了 URL 也会被拦，远程 badge 图（shields.io / Product Hunt）同样被这条挡住。现新增 `file-viewer/markdownAssets.ts`，在 DOMPurify 之后把本地 `<img>` 按「markdown 文件所在目录」解析成绝对路径再转 `asset://`（顺序不能反——DOMPurify 默认 URI 允许表没有 `asset:` 协议，先转会被整条剥掉），并把 `img-src` 放开到 `asset: http://asset.localhost https:`。相对路径支持 `./` / `../` 折叠、`%20` 单次解码、查询串与 fragment 剥离；绝对路径按**文件系统路径**而非 GitHub 式仓库根相对解析（本地预览没有仓库根概念）；remote / `data:` / 协议相对 / 锚点引用原样放过；一并清掉相对 `srcset`，否则它会盖掉刚修好的 `src`。

- fix(hooks): 修复 hook 目录与应用数据目录**分居**的问题。2026-06 改名漏改了 `hooks_dir()` / `events_root()`：hooks 与自有 claude-settings 落在 `~/.nezha/hooks`，而 `app_settings` 等模块走 `~/.lingmiao`。实测用户机器上 `~/.lingmiao/hooks` 里是 6 月的陈旧副本，真正生效的是旧目录。现统一复用 `storage::lingmiao_dir()`。两个目录里的文件都是瞬态的（脚本与 settings 每次启动 `atomic_write` 覆写、events 根目录启动时清空重建），故无需迁移；**旧目录保留不删**——老用户的 `~/.codex/config.toml` 里 marker 块可能仍指向旧路径，而 node 缺失时 `ensure_installed` 早退不会重写该块，此时删旧目录会让 hook 彻底失效且无任何报错。

- fix(terminal): 修复在设置里改「插入换行组合键」后，运行中的终端不生效、必须重启应用的问题。`TerminalView` 用裸字面量 `"nezha:app-settings-changed"` 注册监听，而所有 dispatch 侧发的是常量 `APP_SETTINGS_CHANGED_EVENT`（`"lingmiao:app-settings-changed"`），事件名不匹配。现统一走常量导入。

- refactor: 清理 2026-06 改名遗留的 nezha 命名——内部函数名与常量、`nezha-hook.mjs` → `lingmiao-hook.mjs`、CSS class 前缀、DnD MIME、window 自定义事件名、localStorage key、用户可见文案与文档。localStorage 的 6 个 key 带旧值回落（新 key 优先，缺失时读旧 key 并就地搬迁），其中 `rail-projects-ordered` 是一次性迁移哨兵，丢了会让 rail 排序迁移重跑、打乱用户手排顺序；`rg_rc_needs_line` 同时识别 rc 里的旧 `# added by nezha` 标记，避免每次兜底安装都追加一行 export。

  **刻意保留的 nezha 字样**（改了会破坏兼容或变成假信息，各处均有就地注释）：`tauri.conf.json` 的 `identifier`（改了等于用户数据与通知权限全部换位置）、`NEZHA_TASK_ID` / `NEZHA_EVENT_DIR` / `NEZHA_AGENT` 环境变量与 `_nezha_managed` / Codex 块标记（已注入用户全局配置的契约，改名会让应用认不出自己注入的 hook、或让存量 hook 收不到 task id）、`config.rs` 的项目级 `.nezha` legacy 迁移路径与 `storage.rs` 的 `~/.nezha` → `~/.lingmiao` 全局迁移（删了老用户配置与项目列表读不到）、`notification.rs` 的 `nezha.hanshutx.com`（真实外部服务端点）、README badge 与致谢里指向上游 `hanshuaikang/nezha` 的链接（事实陈述）。

- fix(new-task): 快捷技能标签的 slash 名补上 `aib:` 插件前缀（`/aib:superpowers-brainstorming`）。此前缺前缀的 `/superpowers-brainstorming` 匹配不到任何技能，点了没反应——slash 命令实际格式是 `/{plugin}:{name}`，与 `AUTO_ROUTE_SLASH`（`/aib:go`）同源。顺带收紧 `stripAutoRoutePrefix` 的边界判定：技能头与路由头同以 `/aib:` 开头，裸 `startsWith` 会把将来的 `/aib:go-deep` 腰斩成 `-deep`。

- feat(agent): 新建任务可按**单个任务**指定模型、思考深度与 1M 上下文，全部以 CLI 参数传入（`--model` / `--effort`），不写 `~/.claude/settings.json`，与设置面板里那套「三档模型 + 1M 开关」的全局默认互不干扰（命令行优先级更高）。候选模型为**代码内固定表**（`src/config/claudeModels.ts`，15 条：Claude opus/sonnet/haiku 四档 + grok / gpt / deepseek / glm 各线路），不走网关 `/v1/models`——该端点是 OpenAI 兼容接口，既不含 Claude 模型也漏掉 deepseek / glm。**默认即 `claude-opus-5-5`**，取消「智能体默认」这一档，未选等于显式传 opus-5-5。1M 按 Claude 的 `<model>[1m]` 后缀约定编码（非独立 flag），除 haiku 两档外全部支持；因此不新增 Task 字段、随 `task.model` 一起持久化，resume / fork 自动沿用，切到 haiku 时自动去掉后缀。Codex 的任务模型配置（手填 + 本地 RPC 一次性初始化）保持不变。

- feat(new-task): 快捷技能标签改为「点一下直接填」——不再弹二次参数框，点击后技能头与字段模板直接写入下方编辑区，光标落在首个待填字段，用户就地改。悬停标签弹出填法气泡（逐字段说明含义、必填标记、候选值），用不上的行直接删。原弹窗里的「优化提示词」独立成编辑区下方按钮，只改正文、保住 slash 头不被模型改写。移除 `QuickSkillDialog` 与仅供它使用的 `ComboBox`。

- chore(agent): 暂时隐藏 Happy agent 的全部用户入口（新任务 agent 选择器、设置对话框 Happy 面板、右栏 Happy 会话面板），一键初始化不再预装 happy-coder。代码、后端命令、i18n 文案与测试全部保留；存量 happy 任务的恢复、会话回放、「在浏览器中打开会话」照旧可用。开关为 `src/featureFlags.ts` 的 `HAPPY_ENABLED`，改回 `true` 并放回 `lingmiao_init.rs::NPM_PACKAGES` 的 `"happy"` 即完整恢复。

- feat(happy): 删除任务时同步**永久删除**对应 happy 服务端会话（`DELETE /v1/sessions/{cuid}`），web/app 同步消失、不可逆。新增 `happy_delete_session` command（对 404 幂等视为成功——会话已不存在即达成目的；仅 401 及其它非 2xx 算失败）；`deleteTasks` 对 `agent==="happy"` 且有 `happySessionId` 的任务发起删除。删除失败仅告警不阻断本地任务删除（会话可能已在别处删除）。与 archive（软隐藏、可 resume 解归档）区分：delete 后无法恢复。

- fix(happy): 修复 happy 任务恢复后与原会话「完全脱节」（每次 resume 都开全新会话）的问题。**根因**：happy CLI 主入口按 `args[0]` 精确匹配 subcommand（`resume`/`auth`/…）。此前 resume 复用了 run 的 `build_happy_cmd`，会在命令最前塞包装 flag（`--yolo` 或 `--permission-mode <x>`），拼成 `happy --yolo resume <cuid>`——`args[0]` 变成 flag、匹配不上任何 subcommand，happy 遂落入默认「包装 claude」模式起一个全新会话，`<cuid>` 被丢弃。现新增专用 `build_happy_resume_cmd`，构造纯粹的 `happy resume <cuid>`（resume 紧跟 program、无任何前置 flag）；权限模式对 resume 无意义（重连既有会话，权限沿用原会话 metadata）。验证：`happy resume <cuid>` 本就走完整重连（`buildResumeLaunch` + `buildReconnectEnv` 注入 `HAPPY_RECONNECT_*`），问题纯在 nezha 传参顺序。
- feat(happy): 「标记完成」重新映射到 happy 会话归档（等价 web/mobile 的 Archive）：先打服务端 `POST /v1/sessions/{cuid}/archive` 把会话移入「已归档」，再 `complete_task` 以 **SIGTERM** 优雅终止子进程清 running 僵尸态。归档与 resume 不冲突——`happy resume <cuid>` 走 `buildReconnectEnv`，reconnect 分支自动置 `lifecycleState=running`、清 `archivedBy`，且 `resolveLocalReconnectableSession` 只按 cuid 匹配不过滤 archived，故归档后仍可 resume 并自动解归档。archive 失败仅警告、不阻断完成。（修正上一版：上一版误判 archive 是 resume 脱节根因而将其删除，实为命令行参数问题，archive 无辜，现恢复。）
- fix(happy): 修复 happy 任务会话发现抓到「废弃 claude session」导致回放打不开的问题——happy 启动早期可能先报一个从不落盘的临时 session，约 1-2 分钟后才切到真正落盘的 session。此前 watcher 抓首个 hook 即认领，踩中换 id 场景就存了不存在的 transcript 路径。现改为采信 `Claude session ID changed` 链的最新目标、且只认 transcript 已落盘的 hook，发现窗口 30s→120s。
- fix(happy): happy 任务进入终态（done/failed/cancelled）且已发现 claude transcript 时，自动把 agent 降级为 claude——修复此前完成后仍以 happy 身份显示、被 UI 各处 claude/codex 二分判断误当 Codex（图标、标题、会话回放分支全错）的问题。未发现 claudeSessionId 的 happy 任务保持不变。存量已完成 happy 任务一并迁移。
- feat(session): 会话回放中超长文本块（如加载的技能文件、长正文/用户消息）默认折叠到约 3 行并带底部渐隐遮罩，附「展开/收起」开关——仅当内容明显很长（约 10 行以上）才触发，中短回复照常完整显示；thinking/tool_use 既有折叠不受影响。
- fix(task-name): 会话标题生成统一改用 Claude haiku 模型（不再分 agent 类型走 codex 子进程兜底），且强制输出简体中文（提示词模板新增中文约束，英文/混合输入也译为中文标题）；放开 happy 任务命名（此前报 Unsupported agent）；任务启动时若无标题，基于 prompt 静默自动生成一个（失败不打扰，用户仍可手动重生成）。无 `ANTHROPIC_API_KEY` 时手动命名直接报错提示配置（不再兜底 codex），自动命名静默跳过。清理 codex 子进程命名链路 dead code。
- feat(happy): happy 设置面板完善——修复 daemon 关闭态启动失败（spawn 补 PATH 注入，解决 nvm 安装的 happy 找不到 node）；daemon 控制补全启动/关闭/重启三态；环境变量默认值改为 nexus（server=happy-api.nexus.lingmiaoai.com、webapp=happy.nexus.lingmiaoai.com）并对未配机器主动补配（happy 子进程与 daemon 均注入 resolve 后的值）；两个 URL 输入框 placeholder 显示实际生效地址。
- feat(new-task): 新建任务界面顶部新增快捷技能标签（头脑风暴/写计划/系统调试/TDD/绘图/画技术图/深度搜索/代码评审）——点击弹窗收集结构化参数，自动拼装含技能引用的提示词填入输入框；下拉项均支持自由输入，基础分支动态探测；可选用 haiku 一键优化提示词。
- refactor: 移除「代码索引」按钮及 acemcp 后端服务整套（含 acemcp-node npm 包与专属辅助函数下线）；「记忆」功能保留不受影响。
- feat(init): 清退 UIUX Pro Max 市场与插件（已并入 AIB 体系），初始化同步时自动卸载（卸载插件 + 移除市场 + 清插件缓存，幂等）。
- feat(market): 插件市场支持按单个市场 / 单个插件「更新」(安全) 与「硬重置」(删缓存重拉)；修复旧「重新添加」无谓卸载插件的问题。
- feat(global-rules): 启动时后台自动同步全局 AI 工具规则——从 aib 插件 `aib-base-rules/SKILL.md` 读正文（剥 frontmatter），全量覆盖写 `~/.claude/CLAUDE.md`、`~/.gemini/GEMINI.md`、`~/.codex/AGENTS.md`，并删废弃目录 `~/.claude/rules/`；同时维护 `~/.claude/.gitignore`（追加 `.git-credentials`）。
- feat(gitignore): 打开/切换项目时自动维护项目根 `.gitignore`（增量追加 12 组规则 + `git rm --cached` 移出误追踪文件，幂等）；`.lingmiao/` 仅忽略 attachments 与日志，保留 config.toml 可提交。
- fix(resume): happy 任务完成后的恢复（resume/reconnect）改为以 claude 身份续接（`claude --resume`），修复此前 `happy resume` 重开新会话、完成后回放显示不出内容的问题；happy 未发现 claude 会话时恢复按钮置灰。
- feat(config-upload): 新增配置加密上传开发者工具（cargo bin config_upload + configs/upload.sh），复用 common_config 加密逻辑（随机 IV），替代 dev-helper TS 脚本。
- feat(init): 新增 ripgrep (rg) 预装初始化步骤（包管理器优先 + 官方二进制兜底，写入用户 PATH）。
- feat(happy): 新增 happy 作为第三种 agent 类型——本地任务直跑 happy（实时终端 + web/app 可见），并提供 happy 远程会话只读面板（经 daemon HTTP）。
