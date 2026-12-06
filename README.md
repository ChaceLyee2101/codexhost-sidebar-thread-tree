<p align="center"><img src="assets/icon.png" width="88" height="88" alt=""></p>

<h1 align="center">Sidebar Thread Tree</h1>

<p align="center">
  A <a href="https://github.com/BytePioneer-AI/codex-host">codexhost</a> extension for Desktop and Web that folds delegated Threads under their parent and keeps Threads joined by a context handoff side by side, with live status at a glance.
</p>

<p align="center"><b>English</b> · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">⭐ If Sidebar Thread Tree is useful to you, please give it a star! ⭐</p>

![Delegated Threads expanded under their parent; in the open Thread's tree, the way to it is drawn darker than the rest](assets/expanded.png)

Delegate work to other agents, or hand a conversation to another agent, and the sidebar stays in order. Each delegated Thread folds under the Thread that started it, and Threads that continue one another after a context handoff stand side by side, so a busy project reads as a few tidy groups instead of one long list. A group keeps its members together even when one of them sits further down or is not shown. It works in codexhost Desktop and in codexhost Web.

- **Handoffs stay together, each at its own level.** Hand a conversation's context to another agent and the Threads stay together, each at its own level with no extra indent: the newest one on top, the earlier ones right after its own content. A line below the newest Thread, in the look of the tree's summary line, stands for the earlier ones. They start collapsed, and the line gives their count, adding what among them is running, waiting for you or unread, such as "2 handed-off sessions · 1 running". Then it adds what is waiting for you or running among the Threads below the earlier ones, at any depth, such as "1 handed-off session · children: 1 waiting · 1 running"; archived and deleted Threads, and those below them, do not count. Expanded, it reads "Collapse handed-off sessions", with the earlier Threads listed below it. Select the line, or press Enter or Space on it, to expand or collapse them. The chains you expand are remembered on this device, and opening an earlier Thread expands its chain for the current window only. When the newest Thread's own delegated children are collapsed, their summary line comes first, then the handed-off line, each acting on its own. The earlier Threads' titles take the tertiary text color and their agent icons fade to 45% opacity, unless one is running, waiting for you, unread or open, or has the pointer or keyboard focus. An earlier Thread joins its successor even when it sits far down the list or behind **Show more**.
- **Handoffs between children, and from other extensions.** A handoff between two children of one parent stays under that parent: both Threads hang on its guide at the child level, each with its own elbow, and the earlier ones fold under the same kind of line. The parent's summary still counts all its children. A handoff between a child and a top-level Thread, or between children of different parents, is not shown. An extension that starts a Thread to continue another one can report the pair through the documented `codexhost:thread-links` page event, and the two Threads stay together and fold under the same rules as codexhost's own handoffs.
- **Progress at a glance.** A collapsed parent keeps one summary line, the most urgent first, such as "1 waiting · 2 running · 1 unread · 5 total". With nothing running, waiting or unread, it gives just the count, such as "5 child sessions".
- **Expand in place.** Hover anywhere on a parent's row, or on the summary line of a collapsed one, and its agent icon turns into an arrow; at rest the icon shows, expanded or not. This works on Desktop and Web alike; on a touch screen, Web keeps its own arrow. Select the arrow, or the summary line, and nested delegations unfold level by level along rounded guides. On Desktop, hold Option (Alt on Windows) as you select them to expand or collapse the whole tree at once, and in the summary line, "waiting" and "unread" open the first such child straight away.
- **Newest delegation first.** On Desktop, a parent's children are listed by when they were delegated, the newest on top, and a child keeps its place as its status changes. This needs a codexhost released after 0.32.1; earlier versions keep the previous order.
- **See where you are.** On Desktop and Web alike, the guides of the open Thread's tree all take the color you pick: in full color along the way to that Thread, dimmer in the rest of the tree, so you can tell which branch it hangs on. Open the parent itself and the whole tree is in full color. Pick their color under **Lines of the open Thread's tree** in **Settings → Plugins → Sidebar Thread Tree**: neutral gray, the default, your theme's accent color, or purple, blue, cyan, green, amber or rose. Desktop and Web share this setting.
- **Connected across projects.** A child started in another project still hangs under its parent, and its own project shows that parent above it, so you always see where it belongs.
- **See what needs you.** Every child row shows its agent, title and live status, and the blue dot Desktop puts on a Thread with a result you have not read, so running work, Threads waiting for you and new results stand out.
- **Works like a native row.** Select any row to open it. Every row, parents and children alike, offers Desktop's own pin, rename and archive from its hover buttons and right-click menu. A child Desktop does not list in the sidebar, such as one started in a folder that is not a project, offers a **…** button and right-click that open it with Desktop's own **Chat actions** menu, so it can still be renamed, pinned, archived or deleted. On Web, a row moved next to its handoff keeps Web's own look, and its click, right-click menu and buttons act on Web's own row. On Desktop, opening a Thread expands its parents for the current window only; they are not remembered as expanded. Desktop's next and previous Thread shortcuts follow the tree, and on a row the extension draws, → expands a parent or moves to its first child, while ← collapses it or moves to its parent.
- **Native look and feel.** Rows take their size, fonts and colors from the sidebar they sit in, in light and dark themes. Motion follows Desktop's own curve and is skipped under Reduce Motion.
- **Group chats fold on Web.** From codexhost 0.33.0 on, every member of a group chat has a Thread of its own, and Recent lists the ones the sidebar shows. On Web, the extension folds a group's member Threads under the group's row in Recent, with one summary line in the look of Web's own tree, such as "7 member sessions · 2 running · 1 waiting". Hover the group's row and its avatars turn into an arrow; select the arrow, or the summary line, and the members hang one level in on rounded guides, without the group's name before their titles. Their role, title, time and state stay, and a click, right-click menu or row button acts on Web's own row. The rest of the group's row opens the group chat, as before. Groups start collapsed; the ones you expand are remembered on this device, and opening a member expands its group for the current window only. In Web's Compact tree style there is no summary line, as for Web's own trees. A member in a handoff group stays with its handoff, and a pinned member stays in **Pinned**. Turn it off with **Fold group chat members** in **Settings → Plugins → Sidebar Thread Tree**, and Web's sidebar is exactly as before. The extension reads which group a Thread belongs to from the page. From codexhost 0.35.0 on, codexhost keeps the member Threads a group chat starts out of the sidebar by default, so a new group takes a single row in Recent, and the extension folds only the members the sidebar shows: existing Threads brought into a group, members shown from the group's settings, and the members of groups made before 0.35.0. On 0.34.0, every active member shows, and all of them fold. From 0.34.0 on, codexhost counts a group and its members as one row before **Show more**, lists the members it shows under each group it shows, and gives each member's row its group's id, so groups with the same name fold too; the summary line gives the number of members Recent shows. On 0.33.0, that number comes from the group's row in **Group chats** or **Pinned**; while that row shows a status instead of the count, or neither section shows the group, the line says "Member sessions" without a number. 0.33.0 also keeps three limits: folded members still count toward the rows Recent shows before **Show more**, so fewer other Threads show there; members Web keeps behind **Show more** are not on the page, so they cannot be listed; and two groups with the same name cannot be told apart, so neither folds.

codexhost Web already folds delegated Threads in its sidebar; there the extension keeps handoffs together and folds their earlier Threads, draws the guides of the open Thread's tree in the color you pick, keeps an expanded parent's agent icon at rest, folds the members of a group chat under its row, and can hide circular Role avatars under **Hide Role avatars** (off by default; showing the agent icon beside the Role label on expandable parents, and leading directly with the Role label on standalone or child rows; group chat avatars stay as they are). The summary line of delegated Threads, the memory of expanded trees and the keys there are codexhost Web's own; the handed-off line is the extension's, and shows in Web's Compact tree style too.

![Two handoff groups at the top level, with no lines: one expanded, its earlier Thread faded at the same level under the handed-off line; the other folded into one line, "2 handed-off sessions"](assets/handoff.png)

![The open Thread's tree in purple, a color picked in the extension's settings: full purple on the way to it, a paler purple in the rest](assets/path-color.png)

![On Web, group chat members fold under the group's row in Recent: one group collapsed to its summary line, the other expanded with its member Threads one level in](assets/group-fold.png)

| Collapsed | Hover | Dark |
| --- | --- | --- |
| ![A collapsed parent's summary line, the most urgent first](assets/collapsed.png) | ![Hovering the row turns the icon into the expand arrow](assets/hover.png) | ![The tree and a folded handoff in the dark theme](assets/dark.png) |

## Install

You need codexhost 0.24.0 or later. Handoff groups, and on Web the colors of the open Thread's tree, need codexhost 0.29.0 or later, which reports handoffs and Web's open Thread to extensions. Unread marks need codexhost 0.31.0 or later, which reports Desktop's unread state to extensions. Listing children by when they were delegated needs a codexhost released after 0.32.1, which reports delegation times to extensions; earlier versions keep the previous order. Folding group chat members needs codexhost 0.33.0 or later, which brings group chats; from 0.34.0 on, its three limits are gone, and from 0.35.0 on, only the members codexhost shows in the sidebar fold. One installation serves Desktop and Web.

- **From the marketplace.** Open **Marketplace**, find **Sidebar Thread Tree**, install it and turn it on.
- **From a GitHub link.** Choose **Import plugin → GitHub link** and paste `https://github.com/sduhantao-maker/codexhost-sidebar-thread-tree`.
- **From a local .zip.** Download `sidebar-thread-tree.zip` from the [latest release](https://github.com/sduhantao-maker/codexhost-sidebar-thread-tree/releases/latest), then choose **Import plugin → Local .zip** in Desktop's **Settings → Plugins** or on Web's **Plugins** page.

It shares the sidebar badge slot with Sidebar Delegation Badges, so only one of the two can be on at a time.

## How it behaves

- **Never changes a Thread on its own.** Ownership, execution, titles, pinning, archiving and the sidebar's order stay with you and codexhost.
- **Leaves the sidebar's own rows intact.** The extension never moves or wraps the sidebar's rows. On Desktop it lays its toggle over the agent icon and adds its own rows inside the row's list item. On Web, a row shown next to its handoff is a copy of Web's row, rebuilt whenever Web changes it, while Web's row stays in place, hidden; the copies and the handed-off line sit in a container of the extension's own. Rows are hidden only through extension marks. On Web, extension marks also pick out the guides of the open Thread's tree and of the way to it, and end a parent's guide at the last child it shows; a parent's icon and arrow change places through styles alone. A group chat's members are hidden the same way and shown as copies under the group's row, and the arrow over the group's avatars is the extension's own button in a container of its own. Turn the extension off and the sidebar is exactly as before.
- **Uses the sidebar's own actions.** A row the extension draws hands pin, rename and archive to the Thread's own row, so they behave exactly as on that row. On Desktop, a Thread without a Desktop row, for example one started in a folder that is not a project or one beyond **Show more**, has no row menu to hand them to. Its **…** button and right-click open the Thread, then Desktop's own **Chat actions** menu in the header, which also offers delete. That menu opens only once the main view shows the Thread, so it never acts on another one.
- **Stays on your machine, with no process of its own.** Parent links, handoffs, agents and live status come from codexhost through its extension API (`threads.watchTree` and `harnesses.describe` on Desktop and Web, `sidebar.observeRows` and `threads.watchUnread` on Desktop), and codexhost sends a new tree when they change. On Web, codexhost also tells the extension which Thread is open (`session`). Another extension can also report handoffs between Threads it started, through the `codexhost:thread-links` page event on `document`; this extension asks for a resend with `codexhost:thread-links:request` when it starts. Every snapshot is checked strictly and only changes which Threads the sidebar keeps together. Without such an extension nothing changes. The extension runs no backend and reads none of codexhost's files. Nothing leaves this machine. The extension keeps only which trees and handoff chains you expanded yourself, in this Desktop's local storage, and on Web which group chats and handoff chains you expanded, in this browser's local storage. On Desktop and Web alike, it also reads the color picked under **Lines of the open Thread's tree** from the extension's settings (`storage`), which codexhost keeps, and on Web whether **Fold group chat members** is on. Which Thread belongs to which group chat is read from Web's page, as codexhost does not tell extensions: from codexhost 0.34.0 on by the group's id on each member's row, before that by the group's name.

## SSH delegation trees on Desktop

When codexhost exposes the Host-scoped Desktop extension API, the plugin subscribes to
each connected SSH Host shown in the sidebar. It folds delegated Threads under their native
project parent as the remote Host updates the tree. Running or waiting Threads keep their
native rows available. No manual mapping or plugin install on the remote machine is needed.

The API is being added in [codexhost #1623](https://github.com/BytePioneer-AI/codex-host/pull/1623).
Older Hosts without the capability continue to display their SSH rows as usual.

## Handoff links from other extensions

Another codexhost extension that starts a Thread to continue an earlier one at the same level, both top-level or both children of one parent, can broadcast handoff links on `document` through a `CustomEvent` named `codexhost:thread-links`, with a full v1 snapshot in `detail`:

```ts
type ThreadLinkEndpointV1 = {
  status: "running" | "waiting" | "idle" | "unknown";
  harnessId?: string;    // up to 128 UTF-16 code units
  title?: string;        // up to 160 UTF-16 code units
  updatedAtMs?: number;  // non-negative safe integer
};

type ThreadLinksV1 = {
  version: 1;
  provider: string;      // sender extension ID: /^[a-z0-9][a-z0-9-]{0,63}$/
  kind: "handoff";
  links: { target: string; source: string; createdAtMs: number }[];
  endpoints: Record<string, ThreadLinkEndpointV1>;
};
```

- **Limits and validation.** `provider` must start with a lowercase letter or digit and use only lowercase letters, digits, and hyphens (up to 64 characters). Each snapshot may hold at most 256 links and 512 endpoints. Thread IDs must be non-empty strings of at most 256 UTF-16 code units with no leading or trailing whitespace or control characters, `target` and `source` must differ, both ends must exist in `endpoints`, and `createdAtMs` / `updatedAtMs` must be non-negative safe integers. Invalid individual links are skipped; malformed envelopes, invalid `provider` IDs, over-limit snapshots, and non-empty snapshots with no surviving valid link are ignored.
- **Per-provider snapshots and clearing.** One latest snapshot is stored per `provider`, keeping at most 32 providers and evicting the least-recently-seen provider when a new one exceeds that limit. Dispatching `{ version: 1, provider, kind: "handoff", links: [], endpoints: {} }` clears only that `provider`'s links. Providers should dispatch an empty snapshot synchronously when they unload or are disabled; otherwise their last links stay until the page reloads.
- **Resend requests.** On activation, Sidebar Thread Tree attaches its listener first and then dispatches `codexhost:thread-links:request` on `document` with `detail: { version: 1 }`. A request may also name one `provider`; then only that provider should resend. Providers should resend their current snapshot immediately when `version` is 1 and `provider` is absent or equals their own ID.
- **Precedence and omission.** For the same `target`, codexhost's own handoff record wins, even when it is not shown; across providers (or duplicate targets in one snapshot), the newer `createdAtMs` wins, breaking ties by lexicographically smaller `source`, then the lexicographically smaller `provider`. A link is kept only when its `source` and `target` are at the same level in codexhost's parent map: both top-level, or both direct children of the same parent. Links between a child and a top-level Thread, links between children of different parents (at any depth), links whose `source` or `target` is explicitly marked archived by codexhost, and links that would form a cycle are omitted. Chains form separately for the top level and for the children of each parent, so two Threads never join through a Thread at another level. A chain is shown only when at least one of its Threads has a visible native row in the sidebar.

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/sduhantao-maker/codexhost-sidebar-thread-tree/issues/new). I read every one and act on it as soon as I can.

## Develop

```sh
npm ci
npm run check     # type check, tests and build
npm run package   # dist/sidebar-thread-tree.zip
```

`desktop.js` and `desktop.css` (Desktop) and `web/index.mjs` and `web/style.css` (Web) are built from `src/` with the esbuild settings of codexhost's own `tools/build-desktop-extension.mjs`, and committed so codexhost can install straight from the repository. CI checks that they match the source. Before opening a pull request, see [CONTRIBUTING.md](CONTRIBUTING.md).

To release, raise `version` in `manifest.json`, run `npm run package`, and publish a release with the package and every image the manifest names:

```sh
gh release create v0.2.0 dist/sidebar-thread-tree.zip assets/*.png
```

The marketplace installs the `.zip` of the latest release and checks each image against its own release asset.

## Credits

Designed and first built in [codex-host#947](https://github.com/BytePioneer-AI/codex-host/pull/947). The codexhost maintainers adapted it to the Desktop extension platform introduced in [codex-host#992](https://github.com/BytePioneer-AI/codex-host/pull/992). `contracts/shared-contracts.ts` is copied from codexhost.

## License

[LGPL-3.0-only](LICENSE), the same as codexhost.
