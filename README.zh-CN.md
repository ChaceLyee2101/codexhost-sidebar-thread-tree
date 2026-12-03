<p align="center"><img src="assets/icon.png" width="88" height="88" alt=""></p>

<h1 align="center">侧栏委派树</h1>

<p align="center">
  <a href="https://github.com/BytePioneer-AI/codex-host">codexhost</a> 的插件，桌面端和网页端都能用。把委派出去的子会话收进父会话下方，上下文交接前后的会话并排相连，进度和待处理一眼可见。
</p>

<p align="center"><a href="README.md">English</a> · <b>简体中文</b></p>

<p align="center">⭐ 如果这个项目对你有帮助，请给它一个 Star！⭐</p>

![展开后的委派树，当前会话所在的树里，通向它的那段连线比其余的深](assets/expanded.png)

把工作委派给其他 Agent，或者把对话交给另一个 Agent 接着做，侧栏依旧井然有序。每个子会话都收在发起它的父会话下方，上下文交接前后的会话也并排相连，项目再忙，侧栏也只是几组层次分明的会话。即使其中一个会话排得靠后或没有显示出来，这一组也会聚在一起，不会散落。codexhost 桌面端和网页端都能用。

- **交接前后连在一起。** 把对话的上下文交给另一个 Agent 之后，两个会话会排在一起，各自保持原来的层级。接手的新会话在上，原来的会话紧跟在下。桌面端和网页端一样，每次交接在左侧画成独立的一段圆角连线，箭头从交出的会话指向接手的会话；连续多次交接时一段接一段，连线在中间的会话处断开，每一步都看得清。原来的会话标题退到次要文字色，当前打开、正在运行、等待处理或有未读的除外。原会话即使排得很靠后，或者收在「展开显示」里，也会跟到新会话下方。
- **其他插件的交接也连在一起，长链自动折叠。** 其他插件新开会话来接续某个会话时，可以通过有文档的页面事件 `codexhost:thread-links` 告诉本插件，这两个会话会和 codexhost 自己的交接一样，用同一套交接线连起来。一条交接链里，最新的会话和起点之间超过 2 个会话时，中间这几个会话折成一行胶囊挂在连线上：最多 8 个状态圆点（空闲是灰色，运行中用运行中的颜色并轻微呼吸，等待处理用待处理的颜色；开启“减少动态效果”时不呼吸），后面写「+N 个会话」。鼠标停在胶囊上可以看到它们的标题和 Agent；点击胶囊，或按回车、空格，可以展开或收起；打开其中一个会话时，这条链会自动展开。
- **不点开也能看进度。** 父会话收起时保留一行小结，最急的排在前面，例如“1 待处理 · 2 运行中 · 1 未读 · 共 5 个”。没有运行中、待处理或未读的子会话时，小结只写个数，例如“5 个子会话”。
- **原地展开。** 鼠标停在父会话这一行的任何位置，或收起时停在它的小结行上，Agent 图标就会变成箭头；静止时不论展开与否，都显示 Agent 图标。桌面端和网页端都是这样；在触屏上，网页端保持自己的箭头。点击箭头或小结行，多层委派沿圆角连线逐级展开。在桌面端，按住 Option（Windows 上是 Alt）点击，整棵树一次展开或收起；点小结里的“待处理”或“未读”，会直接打开第一个这样的子会话。
- **最新委派的在最上面。** 在桌面端，同一个父会话下的子会话按委派先后排列，最新委派的在最上面，状态变化时位置不变。这需要 0.32.1 之后发布的 codexhost；更早的版本保持原来的顺序。
- **当前路径一眼看清。** 桌面端和网页端一样，当前打开的会话所在的那棵树，连线全部用你选的颜色：通向这个会话的那段保持原色，树里其余的连线调暗，看得出它挂在哪一支上。打开的是父会话时，整棵树都是原色。颜色可以在「设置 → 插件 → 侧栏委派树」的「当前树连线颜色」里选：默认是中性灰，也可以跟随主题强调色，或选紫、蓝、青、绿、琥珀、玫红。桌面端和网页端共用这项设置。
- **跨项目也连在一起。** 子会话即使属于另一个项目，也挂在父会话下方；在子会话自己的项目里，也会在它上方显示所属的父会话，隶属关系始终清楚。
- **需要你处理的，一眼就能找到。** 每个子会话都显示 Agent 图标、标题和实时状态；有结果还没看时，还会带上 Desktop 原生的未读蓝点。正在运行、等待处理还是有新结果，一目了然。
- **和原生行一样操作。** 点击任意一行即可打开。父会话和子会话都能通过悬停按钮和右键菜单，使用 Desktop 自己的置顶、重命名和归档。Desktop 侧栏里没有列出的子会话（比如在非项目文件夹里启动的），悬停时显示 **…** 按钮，点它或右键会打开这个会话，并弹出 Desktop 自己的「聊天操作」菜单，同样可以重命名、置顶、归档和删除。在网页端，挪到交接会话旁边的行保持网页侧栏原本的样子，点击、右键菜单和行上的按钮都交给网页自己的那一行处理。在桌面端，打开某个会话时，它的上级会自动展开，但只在当前窗口有效，不会被记住；切换上一个、下一个会话的快捷键也按树的顺序走。在插件画的行上，按 → 展开父会话或移到它的第一个子会话，按 ← 收起父会话或回到上一级。
- **与原生侧栏浑然一体。** 行高、字体和颜色都取自所在的侧栏，浅色深色主题都合适。展开收起的动效沿用 Desktop 自己的曲线，开启“减少动态效果”时不播放。

网页端的侧栏本身已经会把委派的子会话收成树，插件在网页端负责加上交接连线，按你选的颜色画出当前会话所在那棵树的连线，并让展开的父会话静止时保留 Agent 图标。网页端的小结、展开记忆和按键都是 codexhost 网页树自己的行为。

![一次交接和两次连续交接，每次交接一段箭头，从交出的会话指向接手的会话](assets/handoff.png)

![当前会话所在的树用紫色画出，通向它的那段是原色，其余是浅一些的紫，颜色在插件设置里选](assets/path-color.png)

| 收起 | 悬停 | 深色 |
| --- | --- | --- |
| ![父会话收起时的一行小结，最急的在前](assets/collapsed.png) | ![悬停这一行，图标原地变成展开箭头](assets/hover.png) | ![深色主题下的委派树和交接](assets/dark.png) |

## 安装

需要 codexhost 0.24.0 或更高版本。交接连线，以及网页端当前树的连线颜色，需要 codexhost 0.29.0 或更高版本，这一版开始向插件提供交接关系和网页端当前打开的会话。未读蓝点需要 codexhost 0.31.0 或更高版本，这一版开始向插件提供 Desktop 的未读状态。子会话按委派先后排列，需要 0.32.1 之后发布的 codexhost，它开始向插件提供委派的时间；更早的版本保持原来的顺序。安装一次，桌面端和网页端都生效。

- **从插件市场安装。** 打开「市场」，找到「侧栏委派树」，安装后开启。
- **用 GitHub 链接导入。** 点「导入插件 → GitHub 链接」，粘贴 `https://github.com/sduhantao-maker/codexhost-sidebar-thread-tree`。
- **用本地 .zip 包导入。** 从[最新 Release](https://github.com/sduhantao-maker/codexhost-sidebar-thread-tree/releases/latest) 下载 `sidebar-thread-tree.zip`，再在桌面端的「设置 → 插件」或网页端的「插件」页面点「导入插件 → 本地 .zip 包」。

本插件与「侧栏委派角标」共用侧栏角标槽位，两者同一时间只能启用一个。

## 它怎样工作

- **不会自行改动会话。** 会话的归属、执行、标题、置顶、归档和侧栏的排序都由你和 codexhost 决定。
- **不动侧栏的原生行。** 插件从不移动或包裹侧栏自己的行。在桌面端，展开按钮叠在 Agent 图标上，插件画的行放在该行自己的列表项里。在网页端，挪到交接会话旁边的是网页那一行的副本，网页每次改动那一行，副本都会跟着重建，原来的行留在原处并被隐藏。隐藏行只通过插件标记完成。在网页端，当前会话所在那棵树的连线，以及通向它的那段，也用插件标记标出，父会话的图标和箭头之间的切换只靠样式。关闭插件后，侧栏立即恢复原样。
- **使用侧栏自己的操作。** 插件画出的行会把置顶、重命名和归档交给该会话自己的原生行执行，效果与在原生行上操作完全一样。在桌面端，没有原生行的会话（比如在非项目文件夹里启动的，或在「展开显示」之后的），没有行菜单可交。这时它的 **…** 按钮和右键会先打开这个会话，再弹出标题栏里 Desktop 自己的「聊天操作」菜单，其中还有删除。菜单只在主界面已经显示这个会话后才弹出，不会误操作别的会话。
- **数据留在本机，也不占后台进程。** 父子关系、交接关系、Agent 信息和实时状态都由 codexhost 通过插件接口提供（桌面端和网页端都用 `threads.watchTree` 和 `harnesses.describe`，桌面端另用 `sidebar.observeRows` 和 `threads.watchUnread`），有变化时 codexhost 会主动推送新的会话树。在网页端，codexhost 还会通过 `session` 告诉插件当前打开的是哪个会话。其他插件也可以通过 `document` 上的页面事件 `codexhost:thread-links`，报告它新开的会话之间的交接；本插件启动时会用 `codexhost:thread-links:request` 请对方重发一次。每份快照都经过严格校验，只影响侧栏把哪些会话连在一起。没有这样的插件时，一切照旧。插件没有后台，也不读取 codexhost 的任何文件。任何数据都不会离开本机。插件自己只在本机 Desktop 的本地存储里记住你自己展开了哪些树。桌面端和网页端还都会通过 `storage` 读取插件设置里「当前树连线颜色」选的颜色，这项设置由 codexhost 保存。

### 在 Desktop 折叠历史 SSH 子会话

本机 Desktop 和 SSH 服务端均需使用配套版本，远端监听器才能返回共享 Host 保存的委派关系。支持 `threads.watchHostTree` 的 Desktop 会按可见侧栏行订阅对应 SSH 主机。已有委派和新增子会话都从远程快照读取，任务运行或等待输入时保留独立行，空闲后自动归入已加载的原父行。断线时撤掉旧投影，重连后按新快照重新绘制。此模式无需填写 ID。

旧版宿主保留本机委派树。打开 SSH 子会话会定位到对应的远端主机，即使原生子行尚未加载。

![隔离测试中的 SSH 原生父行和子会话](assets/ssh-history.png)


## 其他插件提供的交接连线

其他 codexhost 插件新开顶层会话来接续已有对话时，可以在 `document` 上派发 `CustomEvent("codexhost:thread-links")`，在 `detail` 里提供整份 v1 快照：

```ts
type ThreadLinkEndpointV1 = {
  status: "running" | "waiting" | "idle" | "unknown";
  harnessId?: string;    // 最多 128 个 UTF-16 码元
  title?: string;        // 最多 160 个 UTF-16 码元
  updatedAtMs?: number;  // 非负安全整数
};

type ThreadLinksV1 = {
  version: 1;
  provider: string;      // 发送方插件自己的 id：/^[a-z0-9][a-z0-9-]{0,63}$/
  kind: "handoff";
  links: { target: string; source: string; createdAtMs: number }[];
  endpoints: Record<string, ThreadLinkEndpointV1>;
};
```

- **上限与校验。** `provider` 须以小写字母或数字开头，仅含小写字母、数字和连字符，最多 64 个字符。每份快照最多 256 条连线、512 个端点。会话编号须为非空字符串、最多 256 个 UTF-16 码元、不含首尾空白或控制字符，`target` 与 `source` 不同，两端都能在 `endpoints` 中找到，`createdAtMs` 和 `updatedAtMs` 须为非负安全整数。不合格的单条连线跳过；信封非法、`provider` 不合规、超限，或非空但没有任何合格连线的整份快照忽略。
- **按提供方保存与清线。** 每个 `provider` 各自保留一份最新快照，最多保留 32 个提供方的快照，超出时丢掉最久没有收到快照的那个提供方。派发 `{ version: 1, provider, kind: "handoff", links: [], endpoints: {} }` 只清掉这个 `provider` 自己的连线。提供方卸载或停用时，请同步派发一份空快照；不发的话，它最后那份连线会一直留到页面刷新。
- **补发请求。** 本插件启动时会先注册快照监听，再在 `document` 上派发 `codexhost:thread-links:request`，`detail` 为 `{ version: 1 }`。请求也可以带 `provider`，表示只请这一个提供方重发；提供方在 `version` 为 1、且 `provider` 缺省或等于自己的编号时，请立刻重发手里的快照。
- **优先级与略去规则。** 同一个 `target` 以 codexhost 自己的交接记录为准；多个提供方（或同一份快照内）给出同一个 `target` 时，取 `createdAtMs` 较晚的一条，时间相同取 `source` 字典序较小的一条，再相同取 `provider` 字典序较小的一条。任一端在 codexhost 的父子关系里是子会话、宿主明确报告已归档，或加入后会形成环的连线略去不画；画线时链上至少要有一个可见的原生行作锚点。

## 反馈

发现问题或有改进想法，欢迎[提交 issue](https://github.com/sduhantao-maker/codexhost-sidebar-thread-tree/issues/new)。每一条我都会认真看，并尽快参考修改。

## 开发

```sh
npm ci
npm run check     # 类型检查、测试和构建
npm run package   # 生成 dist/sidebar-thread-tree.zip
```

桌面端的 `desktop.js`、`desktop.css` 和网页端的 `web/index.mjs`、`web/style.css` 都由 `src/` 构建，esbuild 设置与 codexhost 自己的 `tools/build-desktop-extension.mjs` 相同。构建结果提交在仓库里，codexhost 可以直接从仓库安装；CI 会检查它们与源码一致。提交 PR 前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md#参与贡献)。

发布新版本时，先提高 `manifest.json` 里的 `version`，运行 `npm run package`，再把安装包和 manifest 里列出的每张图片一起发布到 Release：

```sh
gh release create v0.2.0 dist/sidebar-thread-tree.zip assets/*.png
```

插件市场安装最新 Release 里的 `.zip`，并把每张图片与 Release 里同名的附件逐一核对。

## 致谢

本插件的设计和最初实现来自 [codex-host#947](https://github.com/BytePioneer-AI/codex-host/pull/947)，codexhost 维护者把它适配到了 [codex-host#992](https://github.com/BytePioneer-AI/codex-host/pull/992) 引入的 Desktop 插件平台。`contracts/shared-contracts.ts` 摘自 codexhost。

## 许可证

[LGPL-3.0-only](LICENSE)，与 codexhost 相同。
