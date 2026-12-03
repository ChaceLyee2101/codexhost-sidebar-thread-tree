<p align="center"><img src="assets/icon.png" width="88" height="88" alt=""></p>

<h1 align="center">Sidebar Thread Tree</h1>

<p align="center">
  A <a href="https://github.com/BytePioneer-AI/codex-host">codexhost</a> extension for Desktop and Web that folds delegated Threads under their parent and keeps Threads joined by a context handoff side by side, with live status at a glance.
</p>

<p align="center"><b>English</b> · <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">⭐ If Sidebar Thread Tree is useful to you, please give it a star! ⭐</p>

![Delegated Threads expanded under their parent; in the open Thread's tree, the way to it is drawn darker than the rest](assets/expanded.png)

Delegate work to other agents, or hand a conversation to another agent, and the sidebar stays in order. Each delegated Thread folds under the Thread that started it, and Threads that continue one another after a context handoff stand side by side, so a busy project reads as a few tidy groups instead of one long list. A group keeps its members together even when one of them sits further down or is not shown. It works in codexhost Desktop and in codexhost Web.

- **Handoffs stay connected.** Hand a conversation's context to another agent and both Threads stay together, each at its own level: the one that received the context on top, the one it came from right below. On Desktop and Web alike, each handoff is a rounded line of its own on their left, with an arrow from the Thread that handed off to the one that took over; in a longer chain the line breaks at each Thread in between, so every step reads on its own. The titles of the earlier Threads take the secondary text color, unless one is open, running, waiting for you or unread. The earlier Thread joins its successor even when it sits far down the list or behind **Show more**.
- **Handoffs from other extensions, and long chains folded.** An extension that starts a Thread to continue another one can report the pair through the documented `codexhost:thread-links` page event, and the two Threads are joined on the same handoff rail as codexhost's own handoffs. Whenever a handoff chain has more than two Threads between the newest one and the one it started from, those middle Threads fold into a one-line pill on the rail: up to 8 status dots (gray while idle, the running color with a slight pulse while running, the waiting color while it waits for you; no pulse under Reduce Motion) and a count such as "+3 Threads". Hover the pill to see their titles and agents; select it, or press Enter or Space, to expand or collapse them. Opening one of them expands the chain.
- **Progress at a glance.** A collapsed parent keeps one summary line, the most urgent first, such as "1 waiting · 2 running · 1 unread · 5 total". With nothing running, waiting or unread, it gives just the count, such as "5 child sessions".
- **Expand in place.** Hover anywhere on a parent's row, or on the summary line of a collapsed one, and its agent icon turns into an arrow; at rest the icon shows, expanded or not. This works on Desktop and Web alike; on a touch screen, Web keeps its own arrow. Select the arrow, or the summary line, and nested delegations unfold level by level along rounded guides. On Desktop, hold Option (Alt on Windows) as you select them to expand or collapse the whole tree at once, and in the summary line, "waiting" and "unread" open the first such child straight away.
- **Newest delegation first.** On Desktop, a parent's children are listed by when they were delegated, the newest on top, and a child keeps its place as its status changes. This needs a codexhost released after 0.32.1; earlier versions keep the previous order.
- **See where you are.** On Desktop and Web alike, the guides of the open Thread's tree all take the color you pick: in full color along the way to that Thread, dimmer in the rest of the tree, so you can tell which branch it hangs on. Open the parent itself and the whole tree is in full color. Pick their color under **Lines of the open Thread's tree** in **Settings → Plugins → Sidebar Thread Tree**: neutral gray, the default, your theme's accent color, or purple, blue, cyan, green, amber or rose. Desktop and Web share this setting.
- **Connected across projects.** A child started in another project still hangs under its parent, and its own project shows that parent above it, so you always see where it belongs.
- **See what needs you.** Every child row shows its agent, title and live status, and the blue dot Desktop puts on a Thread with a result you have not read, so running work, Threads waiting for you and new results stand out.
- **Works like a native row.** Select any row to open it. Every row, parents and children alike, offers Desktop's own pin, rename and archive from its hover buttons and right-click menu. A child Desktop does not list in the sidebar, such as one started in a folder that is not a project, offers a **…** button and right-click that open it with Desktop's own **Chat actions** menu, so it can still be renamed, pinned, archived or deleted. On Web, a row moved next to its handoff keeps Web's own look, and its click, right-click menu and buttons act on Web's own row. On Desktop, opening a Thread expands its parents for the current window only; they are not remembered as expanded. Desktop's next and previous Thread shortcuts follow the tree, and on a row the extension draws, → expands a parent or moves to its first child, while ← collapses it or moves to its parent.
- **Native look and feel.** Rows take their size, fonts and colors from the sidebar they sit in, in light and dark themes. Motion follows Desktop's own curve and is skipped under Reduce Motion.

codexhost Web already folds delegated Threads in its sidebar; there the extension adds the handoff links, draws the guides of the open Thread's tree in the color you pick, and keeps an expanded parent's agent icon at rest. The summary line, the memory of expanded trees and the keys there are codexhost Web's own.

![A single handoff and a chain of two, each drawn as an arrow from the Thread that handed off to the one that took over](assets/handoff.png)

![The open Thread's tree in purple, a color picked in the extension's settings: full purple on the way to it, a paler purple in the rest](assets/path-color.png)

| Collapsed | Hover | Dark |
| --- | --- | --- |
| ![A collapsed parent's summary line, the most urgent first](assets/collapsed.png) | ![Hovering the row turns the icon into the expand arrow](assets/hover.png) | ![The tree and handoffs in the dark theme](assets/dark.png) |

## Install

You need codexhost 0.24.0 or later. Handoff links, and on Web the colors of the open Thread's tree, need codexhost 0.29.0 or later, which reports handoffs and Web's open Thread to extensions. Unread marks need codexhost 0.31.0 or later, which reports Desktop's unread state to extensions. Listing children by when they were delegated needs a codexhost released after 0.32.1, which reports delegation times to extensions; earlier versions keep the previous order. One installation serves Desktop and Web.

- **From the marketplace.** Open **Marketplace**, find **Sidebar Thread Tree**, install it and turn it on.
- **From a GitHub link.** Choose **Import plugin → GitHub link** and paste `https://github.com/sduhantao-maker/codexhost-sidebar-thread-tree`.
- **From a local .zip.** Download `sidebar-thread-tree.zip` from the [latest release](https://github.com/sduhantao-maker/codexhost-sidebar-thread-tree/releases/latest), then choose **Import plugin → Local .zip** in Desktop's **Settings → Plugins** or on Web's **Plugins** page.

It shares the sidebar badge slot with Sidebar Delegation Badges, so only one of the two can be on at a time.

## How it behaves

- **Never changes a Thread on its own.** Ownership, execution, titles, pinning, archiving and the sidebar's order stay with you and codexhost, and SSH history grouping is opt-in.
- **Leaves the sidebar's own rows intact.** The extension never moves or wraps the sidebar's rows. On Desktop it lays its toggle over the agent icon and adds its own rows inside the row's list item. On Web, a row shown next to its handoff is a copy of Web's row, rebuilt whenever Web changes it, while Web's row stays in place, hidden. Rows are hidden only through extension marks. On Web, extension marks also pick out the guides of the open Thread's tree and of the way to it, and a parent's icon and arrow change places through styles alone. Turn the extension off and the sidebar is exactly as before.
- **Uses the sidebar's own actions.** A row the extension draws hands pin, rename and archive to the Thread's own row, so they behave exactly as on that row. On Desktop, a Thread without a Desktop row, for example one started in a folder that is not a project or one beyond **Show more**, has no row menu to hand them to. Its **…** button and right-click open the Thread, then Desktop's own **Chat actions** menu in the header, which also offers delete. That menu opens only once the main view shows the Thread, so it never acts on another one.
- **Stays on your machine, with no process of its own.** Parent links, handoffs, agents and live status come from codexhost through its extension API (`threads.watchTree` and `harnesses.describe` on Desktop and Web, `sidebar.observeRows` and `threads.watchUnread` on Desktop), and codexhost sends a new tree when they change. On Web, codexhost also tells the extension which Thread is open (`session`). Another extension can also report handoffs between Threads it started, through the `codexhost:thread-links` page event on `document`; this extension asks for a resend with `codexhost:thread-links:request` when it starts. Every snapshot is checked strictly and only changes which Threads the sidebar draws joined. Without such an extension nothing changes. The extension runs no backend and reads none of codexhost's files. Nothing leaves this machine. The extension keeps only which trees you expanded yourself, in this Desktop's local storage. On Desktop and Web alike, it also reads the color picked under **Lines of the open Thread's tree** from the extension's settings (`storage`), which codexhost keeps.

### Historical SSH delegations on Desktop

Use compatible CodexHost builds on both Desktop and the SSH server so the listener includes delegations from its shared Host. On Desktop hosts that expose `threads.watchHostTree`, visible SSH rows subscribe to their own host. The original parent row folds existing and newly delegated children as updates arrive. Running and waiting children keep their native rows. Disconnecting clears the previous projection, and reconnecting supplies a fresh tree. No manual ID list is required.

On older hosts, a manual snapshot is available. In the extension settings, paste a snapshot into **Historical SSH delegations (JSON)**. Use the connected host’s exact `hostId` and confirmed child-to-parent UUIDs. Include only historical children you want folded. A saved mapping describes ancestry and does not track whether a task has resumed. Clear the field to remove the grouping.

```json
{
  "hostId": "remote-ssh-discovered:example",
  "parents": {
    "00000000-0000-4000-8000-000000000002": "00000000-0000-4000-8000-000000000001"
  },
  "titles": {
    "00000000-0000-4000-8000-000000000002": "Review results"
  }
}
```

The fold attaches to the original parent row. Opening a mounted child uses its native row on that SSH host. An optional title lets an unmounted child appear as read-only text. Without its parent row, a child stays in the regular list. The extension opens no SSH connection and creates no extra section.

![Original SSH parent and child in an isolated Desktop fixture](assets/ssh-history.png)


## Handoff links from other extensions

Another codexhost extension that starts a top-level Thread to continue an earlier one can broadcast handoff links on `document` through a `CustomEvent` named `codexhost:thread-links`, with a full v1 snapshot in `detail`:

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
- **Precedence and omission.** For the same `target`, codexhost's own handoff record wins; across providers (or duplicate targets in one snapshot), the newer `createdAtMs` wins, breaking ties by lexicographically smaller `source`, then the lexicographically smaller `provider`. Links whose `source` or `target` is a delegated child in codexhost's parent map, is explicitly marked archived by codexhost, or would form a cycle are omitted. A chain is drawn only when at least one of its Threads has a visible native row in the sidebar.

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
