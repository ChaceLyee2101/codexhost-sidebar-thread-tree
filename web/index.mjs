// src/thread-links.ts
var THREAD_LINKS_EVENT = "codexhost:thread-links";
var THREAD_LINKS_REQUEST_EVENT = "codexhost:thread-links:request";
var THREAD_LINKS_VERSION = 1;
var THREAD_LINKS_KIND = "handoff";
var MAX_THREAD_LINKS = 256;
var MAX_THREAD_LINK_ENDPOINTS = 512;
var MAX_THREAD_LINKS_PROVIDERS = 32;
var MAX_LINK_THREAD_ID_CODE_UNITS = 256;
var MAX_LINK_HARNESS_ID_CODE_UNITS = 128;
var MAX_LINK_TITLE_CODE_UNITS = 160;
var PROVIDER_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
function createEmptyThreadLinks(provider) {
  return {
    version: THREAD_LINKS_VERSION,
    provider,
    kind: THREAD_LINKS_KIND,
    links: [],
    endpoints: {}
  };
}
function isPlainRecord(value) {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function compareIds(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function isThreadLinksProvider(value) {
  return typeof value === "string" && PROVIDER_PATTERN.test(value);
}
function isLinkThreadId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_LINK_THREAD_ID_CODE_UNITS && value === value.trim() && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}
function isLinkTimestamp(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function preferThreadLink(candidate, current) {
  return candidate.createdAtMs > current.createdAtMs || candidate.createdAtMs === current.createdAtMs && candidate.source < current.source;
}
function compareThreadLinkPriority(left, right) {
  return right.createdAtMs - left.createdAtMs || compareIds(left.target, right.target);
}
function parseEndpoint(value) {
  if (!isPlainRecord(value)) return void 0;
  const { status, harnessId, title, updatedAtMs } = value;
  if (status !== "running" && status !== "waiting" && status !== "idle" && status !== "unknown")
    return void 0;
  if (harnessId !== void 0 && (typeof harnessId !== "string" || harnessId.length > MAX_LINK_HARNESS_ID_CODE_UNITS))
    return void 0;
  if (title !== void 0 && (typeof title !== "string" || title.length > MAX_LINK_TITLE_CODE_UNITS))
    return void 0;
  if (updatedAtMs !== void 0 && !isLinkTimestamp(updatedAtMs)) return void 0;
  const endpoint = { status };
  if (harnessId !== void 0) endpoint.harnessId = harnessId;
  if (title !== void 0) endpoint.title = title;
  if (updatedAtMs !== void 0) endpoint.updatedAtMs = updatedAtMs;
  return endpoint;
}
function validateThreadLinks(value) {
  if (!isPlainRecord(value) || value.version !== THREAD_LINKS_VERSION || !isThreadLinksProvider(value.provider) || value.kind !== THREAD_LINKS_KIND)
    return void 0;
  const { provider, links, endpoints } = value;
  if (!Array.isArray(links) || links.length > MAX_THREAD_LINKS || !isPlainRecord(endpoints))
    return void 0;
  const endpointCount = Object.keys(endpoints).length;
  if (endpointCount > MAX_THREAD_LINK_ENDPOINTS) return void 0;
  if (links.length === 0) return endpointCount === 0 ? createEmptyThreadLinks(provider) : void 0;
  const linksByTarget = /* @__PURE__ */ new Map();
  const validEndpoints = /* @__PURE__ */ new Map();
  for (const entry of links) {
    if (!isPlainRecord(entry)) continue;
    const { target, source, createdAtMs } = entry;
    if (!isLinkThreadId(target) || !isLinkThreadId(source) || target === source || !isLinkTimestamp(createdAtMs))
      continue;
    if (!Object.hasOwn(endpoints, source) || !Object.hasOwn(endpoints, target)) continue;
    const sourceEndpoint = parseEndpoint(endpoints[source]);
    const targetEndpoint = parseEndpoint(endpoints[target]);
    if (!sourceEndpoint || !targetEndpoint) continue;
    const link = { target, source, createdAtMs };
    const current = linksByTarget.get(target);
    if (current && !preferThreadLink(link, current)) continue;
    linksByTarget.set(target, link);
    validEndpoints.set(source, sourceEndpoint);
    validEndpoints.set(target, targetEndpoint);
  }
  if (linksByTarget.size === 0) return void 0;
  const snapshot = createEmptyThreadLinks(provider);
  snapshot.links = Array.from(linksByTarget.values()).sort(compareThreadLinkPriority);
  const endpointIds = new Set(snapshot.links.flatMap(({ source, target }) => [source, target]));
  snapshot.endpoints = Object.fromEntries(
    Array.from(validEndpoints).filter(([id]) => endpointIds.has(id)).sort(([left], [right]) => compareIds(left, right))
  );
  return snapshot;
}
function applyThreadLinksSnapshot(byProvider, snapshot) {
  if (snapshot.links.length === 0) return byProvider.delete(snapshot.provider);
  const previous = byProvider.get(snapshot.provider);
  if (previous !== void 0) {
    const unchanged = JSON.stringify(previous) === JSON.stringify(snapshot);
    byProvider.delete(snapshot.provider);
    byProvider.set(snapshot.provider, unchanged ? previous : snapshot);
    return !unchanged;
  }
  while (byProvider.size >= MAX_THREAD_LINKS_PROVIDERS) {
    const oldest = byProvider.keys().next().value;
    if (oldest === void 0) break;
    byProvider.delete(oldest);
  }
  byProvider.set(snapshot.provider, snapshot);
  return true;
}
function subscribeThreadLinks(doc, onSnapshot) {
  let active = true;
  const onEvent = (event) => {
    if (!active) return;
    const detail = "detail" in event ? event.detail : void 0;
    const snapshot = validateThreadLinks(detail);
    if (!snapshot) return;
    onSnapshot(snapshot);
  };
  doc.addEventListener(THREAD_LINKS_EVENT, onEvent);
  const CustomEventCtor = doc.defaultView?.CustomEvent ?? globalThis.CustomEvent;
  if (typeof CustomEventCtor === "function") {
    const request = { version: THREAD_LINKS_VERSION };
    doc.dispatchEvent(new CustomEventCtor(THREAD_LINKS_REQUEST_EVENT, { detail: request }));
  }
  return () => {
    if (!active) return;
    active = false;
    doc.removeEventListener(THREAD_LINKS_EVENT, onEvent);
  };
}

// src/handoff.ts
var EMPTY_MERGED_HANDOFFS = {
  links: [],
  threads: {},
  statuses: {},
  corroborated: []
};
var MAX_HANDOFF_CHAIN = 16;
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function nonEmpty(value, max = 512) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max ? value : void 0;
}
function treeStatus(value) {
  return value === "running" || value === "waiting" || value === "idle" || value === "unknown" ? value : void 0;
}
function compareIds2(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
function hostLinksOfTree(tree) {
  const handoffs = tree?.handoffs;
  if (!tree || !isRecord(handoffs)) return [];
  const links = [];
  for (const target of Object.keys(handoffs).sort()) {
    const entry = handoffs[target];
    if (!nonEmpty(target, 256) || !isRecord(entry)) continue;
    const source = nonEmpty(entry.sourceThreadId, 256);
    if (!source || source === target) continue;
    const at = entry.createdAtMs;
    links.push({ target, source, at: typeof at === "number" && Number.isFinite(at) ? at : 0 });
  }
  return links;
}
function infoOfNode(node) {
  const info = {};
  const title = nonEmpty(node.title, 4096);
  const agent = nonEmpty(node.harnessId, 128);
  if (title) info.title = title;
  if (agent) info.agent = agent;
  if (typeof node.updatedAtMs === "number" && Number.isFinite(node.updatedAtMs))
    info.updatedAt = node.updatedAtMs;
  if (node.archived === true) info.archived = true;
  return info;
}
function infoOfEndpoint(endpoint) {
  const info = {};
  const title = nonEmpty(endpoint.title, 4096);
  const agent = nonEmpty(endpoint.harnessId, 128);
  if (title) info.title = title;
  if (agent) info.agent = agent;
  if (typeof endpoint.updatedAtMs === "number" && Number.isFinite(endpoint.updatedAtMs))
    info.updatedAt = endpoint.updatedAtMs;
  return info;
}
function parentInTree(tree, threadId) {
  const parents = tree?.parents;
  if (!isRecord(parents) || !Object.hasOwn(parents, threadId)) return void 0;
  const parent = parents[threadId];
  return typeof parent === "string" && parent.trim().length > 0 ? parent : void 0;
}
function sameLevel(tree, left, right) {
  return parentInTree(tree, left) === parentInTree(tree, right);
}
function isArchivedInTree(tree, threadId) {
  const nodes = tree?.nodes;
  if (!isRecord(nodes) || !Object.hasOwn(nodes, threadId)) return false;
  const node = nodes[threadId];
  return isRecord(node) && node.archived === true;
}
function reaches(sourceOf, start, goal) {
  const seen = /* @__PURE__ */ new Set();
  for (let current = start; current !== void 0; current = sourceOf.get(current)) {
    if (current === goal) return true;
    if (seen.has(current)) return false;
    seen.add(current);
  }
  return false;
}
function externalSnapshotsOf(external) {
  if (!external) return [];
  const list = Symbol.iterator in external ? Array.from(external) : [external];
  return list.filter((snapshot) => isThreadLinksProvider(snapshot.provider)).sort((left, right) => compareIds2(left.provider, right.provider));
}
function preferEndpoint(candidate, current) {
  const candidateUpdated = typeof candidate.endpoint.updatedAtMs === "number" && Number.isFinite(candidate.endpoint.updatedAtMs) ? candidate.endpoint.updatedAtMs : -1;
  const currentUpdated = typeof current.endpoint.updatedAtMs === "number" && Number.isFinite(current.endpoint.updatedAtMs) ? current.endpoint.updatedAtMs : -1;
  if (candidateUpdated !== currentUpdated) return candidateUpdated > currentUpdated;
  if (candidate.linkAt !== current.linkAt) return candidate.linkAt > current.linkAt;
  return candidate.provider < current.provider;
}
function mergeHandoffs(tree, external) {
  const hostTargets = /* @__PURE__ */ new Set();
  const sourceOf = /* @__PURE__ */ new Map();
  const links = [];
  for (const link of hostLinksOfTree(tree)) {
    hostTargets.add(link.target);
    if (!sameLevel(tree, link.target, link.source)) continue;
    sourceOf.set(link.target, link.source);
    links.push(link);
  }
  const snapshots = externalSnapshotsOf(external);
  const winningEndpoints = /* @__PURE__ */ new Map();
  const recordEndpoint = (threadId, endpoint, linkAt, provider) => {
    const candidate = { endpoint, linkAt, provider };
    const current = winningEndpoints.get(threadId);
    if (!current || preferEndpoint(candidate, current)) winningEndpoints.set(threadId, candidate);
  };
  if (snapshots.length > 0) {
    const deduped = /* @__PURE__ */ new Map();
    for (const snapshot of snapshots) {
      const endpoints = snapshot.endpoints;
      if (!Array.isArray(snapshot.links) || !isRecord(endpoints)) continue;
      for (const entry of snapshot.links) {
        if (!isLinkThreadId(entry.target) || !isLinkThreadId(entry.source) || entry.target === entry.source || !isLinkTimestamp(entry.createdAtMs))
          continue;
        if (!Object.hasOwn(endpoints, entry.source) || !Object.hasOwn(endpoints, entry.target))
          continue;
        const sourceEndpoint = endpoints[entry.source];
        const targetEndpoint = endpoints[entry.target];
        if (!isRecord(sourceEndpoint) || !isRecord(targetEndpoint)) continue;
        const link = {
          target: entry.target,
          source: entry.source,
          createdAtMs: entry.createdAtMs
        };
        const current = deduped.get(link.target);
        if (current && !preferThreadLink(link, current.link)) continue;
        deduped.set(link.target, {
          link,
          provider: snapshot.provider,
          sourceEndpoint,
          targetEndpoint
        });
      }
    }
    const ordered = Array.from(deduped.values()).sort(
      (left, right) => compareThreadLinkPriority(left.link, right.link) || compareIds2(left.provider, right.provider)
    );
    for (const { link, provider, sourceEndpoint, targetEndpoint } of ordered) {
      const { target, source, createdAtMs } = link;
      if (hostTargets.has(target)) continue;
      if (!sameLevel(tree, target, source)) continue;
      if (isArchivedInTree(tree, target) || isArchivedInTree(tree, source)) continue;
      if (reaches(sourceOf, source, target)) continue;
      sourceOf.set(target, source);
      links.push({ target, source, at: createdAtMs });
      recordEndpoint(source, sourceEndpoint, createdAtMs, provider);
      recordEndpoint(target, targetEndpoint, createdAtMs, provider);
    }
  }
  if (links.length === 0) return EMPTY_MERGED_HANDOFFS;
  links.sort((left, right) => compareIds2(left.target, right.target));
  const threadEntries = [];
  const statusEntries = [];
  const corroborated = [];
  const nodes = tree?.nodes;
  const anySnapshotEndpoint = (threadId) => {
    for (const snapshot of snapshots) {
      const endpoints = snapshot.endpoints;
      if (isRecord(endpoints) && Object.hasOwn(endpoints, threadId) && isRecord(endpoints[threadId]))
        return endpoints[threadId];
    }
    return void 0;
  };
  for (const threadId of [...handoffMembers(links)].sort()) {
    const node = isRecord(nodes) && Object.hasOwn(nodes, threadId) ? nodes[threadId] : void 0;
    const winning = winningEndpoints.get(threadId)?.endpoint;
    const fallbackEndpoint = winning ?? anySnapshotEndpoint(threadId);
    if (isRecord(fallbackEndpoint)) corroborated.push(threadId);
    if (isRecord(node)) {
      threadEntries.push([threadId, infoOfNode(node)]);
      const status = treeStatus(node.status);
      if (status) statusEntries.push([threadId, status]);
    } else if (isRecord(fallbackEndpoint)) {
      threadEntries.push([threadId, infoOfEndpoint(fallbackEndpoint)]);
      const status = treeStatus(fallbackEndpoint.status);
      if (status) statusEntries.push([threadId, status]);
    }
  }
  return {
    links,
    threads: Object.fromEntries(threadEntries),
    statuses: Object.fromEntries(statusEntries),
    corroborated
  };
}
function sameHandoffs(left, right) {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}
function handoffMembers(links) {
  const members = /* @__PURE__ */ new Set();
  for (const { target, source } of links) members.add(target).add(source);
  return members;
}
function handoffChains(links, include, scopeOf) {
  const parent = /* @__PURE__ */ new Map();
  const find = (id) => {
    let root = id;
    for (let next = parent.get(root); next !== void 0 && next !== root; next = parent.get(root))
      root = next;
    for (let node = id; node !== root; ) {
      const next = parent.get(node) ?? root;
      parent.set(node, root);
      node = next;
    }
    return root;
  };
  const arrival = /* @__PURE__ */ new Map();
  for (const { target, source, at } of links) {
    if (scopeOf && scopeOf(target) !== scopeOf(source)) continue;
    if (!parent.has(target)) parent.set(target, target);
    if (!parent.has(source)) parent.set(source, source);
    const a = find(target);
    const b = find(source);
    if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
    arrival.set(target, Math.max(arrival.get(target) ?? Number.NEGATIVE_INFINITY, at));
  }
  const groups = /* @__PURE__ */ new Map();
  for (const id of parent.keys()) {
    if (!include(id)) continue;
    const root = find(id);
    let members = groups.get(root);
    if (!members) groups.set(root, members = []);
    members.push(id);
  }
  const chains = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    members.sort(
      (left, right) => (arrival.get(right) ?? Number.NEGATIVE_INFINITY) - (arrival.get(left) ?? Number.NEGATIVE_INFINITY) || (left < right ? -1 : left > right ? 1 : 0)
    );
    chains.push(members.slice(0, MAX_HANDOFF_CHAIN));
  }
  return chains;
}
function handoffChainKey(chain) {
  return chain[chain.length - 1] ?? "";
}
var HANDED_OFF_SEPARATOR = " \xB7 ";
function handedOffCount(count, chinese) {
  return chinese ? `${String(count)} \u4E2A\u5DF2\u8F6C\u63A5\u4F1A\u8BDD` : `${String(count)} handed-off session${count === 1 ? "" : "s"}`;
}
function handedOffParts(fold, chinese) {
  if (fold.expanded) return [{ text: chinese ? "\u6536\u8D77\u5DF2\u8F6C\u63A5\u4F1A\u8BDD" : "Collapse handed-off sessions" }];
  const parts = [{ text: handedOffCount(fold.count, chinese) }];
  if (fold.running > 0)
    parts.push({
      text: chinese ? `${String(fold.running)} \u8FD0\u884C\u4E2D` : `${String(fold.running)} running`,
      activity: "running"
    });
  if (fold.pending > 0)
    parts.push({
      text: chinese ? `${String(fold.pending)} \u5F85\u5904\u7406` : `${String(fold.pending)} waiting`,
      activity: "pending"
    });
  if (fold.unread > 0)
    parts.push({
      text: chinese ? `${String(fold.unread)} \u672A\u8BFB` : `${String(fold.unread)} unread`,
      activity: "unread"
    });
  const below = [];
  const { pending, running } = fold.children;
  if (pending > 0)
    below.push({
      text: chinese ? `${String(pending)} \u5F85\u5904\u7406` : `${String(pending)} waiting`,
      activity: "pending"
    });
  if (running > 0)
    below.push({
      text: chinese ? `${String(running)} \u8FD0\u884C\u4E2D` : `${String(running)} running`,
      activity: "running"
    });
  const [first, ...rest] = below;
  if (first) parts.push({ lead: chinese ? "\u5B50\u4F1A\u8BDD " : "children: ", ...first }, ...rest);
  return parts;
}
function handedOffLabel(title, fold, chinese) {
  const said = fold.expanded ? handedOffCount(fold.count, chinese) : handedOffParts(fold, chinese).map((part) => `${part.lead ?? ""}${part.text}`).join(HANDED_OFF_SEPARATOR);
  return chinese ? `${title}\uFF0C${said}\uFF0C${fold.expanded ? "\u6536\u8D77" : "\u5C55\u5F00"}` : `${title}, ${said}, ${fold.expanded ? "collapse" : "expand"}`;
}

// src/web/mirror.ts
var MOUNT_ATTRIBUTE = "data-cx-web-ext-mount";
var MOUNT_SELECTOR = `[${MOUNT_ATTRIBUTE}]`;
var MIRROR_KEY_ATTRIBUTE = "data-cxh-row-key";
var ROW_SELECTOR = "[data-row-key]";
function closestElement(target, selector) {
  const node = target;
  const element = node?.nodeType === 1 ? node : node?.parentElement ?? null;
  return element?.closest(selector) ?? null;
}
function mirrorOf(native) {
  const copy = native.cloneNode(true);
  for (const mount of copy.querySelectorAll(MOUNT_SELECTOR)) mount.remove();
  for (const element of [copy, ...copy.querySelectorAll("*")]) {
    for (const name of [...element.getAttributeNames()]) {
      if (name.startsWith("data-cx-ext-")) element.removeAttribute(name);
    }
    element.removeAttribute("id");
    element.removeAttribute("aria-controls");
    element.removeAttribute("draggable");
    if (element.hasAttribute("tabindex")) element.setAttribute("tabindex", "-1");
    const key = element.getAttribute("data-row-key");
    if (key !== null) {
      element.removeAttribute("data-row-key");
      element.setAttribute(MIRROR_KEY_ATTRIBUTE, key);
    }
  }
  return copy;
}
function pathFrom(ancestor, node) {
  const path = [];
  for (let current = node; current !== ancestor; current = current.parentElement) {
    if (!current?.parentElement) return null;
    path.unshift([...current.parentElement.children].indexOf(current));
  }
  return path;
}
function follow(root, path) {
  let current = root;
  for (const index of path) {
    current = current?.children[index];
    if (!current) return null;
  }
  return current ?? null;
}
function counterpart(copy, native, target) {
  if (!copy) return null;
  const path = pathFrom(copy, target);
  return path ? follow(native, path) : null;
}
function openMenuAt(view, row, x, y) {
  row.dispatchEvent(
    new view.MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      button: 2
    })
  );
}
function forwardPress(view, scope, copy, native, target) {
  const menu = closestElement(target, '[aria-haspopup="menu"]');
  if (menu && scope.contains(menu)) {
    const row = counterpart(copy, native, menu)?.closest(ROW_SELECTOR);
    const rect = menu.getBoundingClientRect();
    if (row) openMenuAt(view, row, rect.left, rect.bottom);
    return;
  }
  const element = counterpart(copy, native, target);
  if (element instanceof view.HTMLElement) element.click();
}
function forwardMenu(view, copy, native, target, x, y) {
  const row = counterpart(copy, native, target)?.closest(ROW_SELECTOR);
  if (row) openMenuAt(view, row, x, y);
}
function watchMirrors(view, onChange) {
  let nextId = 0;
  const watched = /* @__PURE__ */ new Map();
  return {
    signature(native) {
      let state = watched.get(native);
      if (!state) {
        const created = {
          // Unique per element of Web's: Web may replace a branch with a new element.
          id: nextId += 1,
          version: 0,
          observer: new view.MutationObserver((mutations) => {
            for (const mutation of mutations) {
              if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
                continue;
              const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
              if (target?.closest(MOUNT_SELECTOR)) continue;
              if (mutation.type === "childList" && [...mutation.addedNodes, ...mutation.removedNodes].every(
                (node) => node.nodeType === 1 && node.matches(MOUNT_SELECTOR)
              ))
                continue;
              created.version += 1;
              onChange();
              return;
            }
          })
        };
        created.observer.observe(native, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true
        });
        watched.set(native, created);
        state = created;
      }
      return `${String(state.id)}.${String(state.version)}`;
    },
    release(keep) {
      for (const [native, state] of watched) {
        if (keep.has(native)) continue;
        state.observer.disconnect();
        watched.delete(native);
      }
    },
    dispose() {
      for (const state of watched.values()) state.observer.disconnect();
      watched.clear();
    }
  };
}

// src/path-color.ts
var PATH_COLOR_SETTING = "pathColor";
var PATH_COLORS = [
  "neutral",
  "accent",
  "purple",
  "blue",
  "cyan",
  "green",
  "amber",
  "rose"
];
var PATH_COLOR_VALUES = {
  purple: ["#751ed9", "#b377f8"],
  blue: ["#2563eb", "#60a5fa"],
  cyan: ["#0e7490", "#22d3ee"],
  green: ["#15803d", "#4ade80"],
  amber: ["#b45309", "#fbbf24"],
  rose: ["#e11d48", "#fb7185"]
};
var PATH_DIM_SHARE = 35;
function pathColorOf(values) {
  const value = typeof values === "object" && values !== null ? values[PATH_COLOR_SETTING] : void 0;
  return PATH_COLORS.find((color) => color === value) ?? "neutral";
}
function pathColorStyle(attribute, accent) {
  return [
    `:root {
  --cxh-path-dim-share: ${String(PATH_DIM_SHARE)}%;
}
`,
    ...PATH_COLORS.flatMap((color) => {
      if (color === "neutral") return [];
      const value = color === "accent" ? accent : `light-dark(${PATH_COLOR_VALUES[color][0]}, ${PATH_COLOR_VALUES[color][1]})`;
      return [`[${attribute(color)}] {
  --cxh-path-color: ${value};
}
`];
    })
  ].join("\n");
}

// src/web/sidebar-observer.ts
var SIDEBAR_REGION_SELECTOR = '[data-cx-region="sidebar"]';
var SIDEBAR_REGION_ATTRIBUTE = "data-cx-region";
function createSidebarObserver(root, view, options) {
  const ObserverCtor = view.MutationObserver ?? globalThis.MutationObserver;
  const contentFilter = options.attributeFilter ? [...options.attributeFilter] : void 0;
  const waitingFilter = contentFilter ? [.../* @__PURE__ */ new Set([...contentFilter, SIDEBAR_REGION_ATTRIBUTE])] : [SIDEBAR_REGION_ATTRIBUTE];
  const sidebarObserveOptions = contentFilter ? { subtree: true, childList: true, attributes: true, attributeFilter: contentFilter } : { subtree: true, childList: true };
  const waitingObserveOptions = {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: waitingFilter
  };
  let running = false;
  let sidebar = null;
  let observedParent = null;
  const contentObserver = ObserverCtor ? new ObserverCtor((mutations) => {
    if (!running) return;
    if (sidebar === null) {
      const found = root.querySelector(SIDEBAR_REGION_SELECTOR);
      if (found) {
        attach(found);
        options.onSidebarChange?.(found);
        return;
      }
      options.onMutations(mutations, false);
      return;
    }
    options.onMutations(mutations, true);
  }) : null;
  const lifecycleObserver = ObserverCtor ? new ObserverCtor(() => {
    if (!running) return;
    if (sidebar && sidebar.isConnected && sidebar.matches(SIDEBAR_REGION_SELECTOR)) {
      if (sidebar.parentElement !== observedParent) attach(sidebar);
      return;
    }
    const next = root.querySelector(SIDEBAR_REGION_SELECTOR);
    if (next) {
      attach(next);
      options.onSidebarChange?.(next);
    } else {
      enterWaiting();
      options.onSidebarChange?.(null);
    }
  }) : null;
  const attach = (element) => {
    contentObserver?.disconnect();
    lifecycleObserver?.disconnect();
    sidebar = element;
    observedParent = element.parentElement;
    contentObserver?.observe(element, sidebarObserveOptions);
    if (lifecycleObserver) {
      lifecycleObserver.observe(element, {
        attributes: true,
        attributeFilter: [SIDEBAR_REGION_ATTRIBUTE],
        subtree: false
      });
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        lifecycleObserver.observe(parent, { childList: true, subtree: false });
      }
    }
  };
  const enterWaiting = () => {
    contentObserver?.disconnect();
    lifecycleObserver?.disconnect();
    sidebar = null;
    observedParent = null;
    if (root.documentElement) contentObserver?.observe(root.documentElement, waitingObserveOptions);
  };
  const start = () => {
    if (running) return;
    running = true;
    const found = root.querySelector(SIDEBAR_REGION_SELECTOR);
    if (found) attach(found);
    else enterWaiting();
  };
  const stop = () => {
    if (!running) return;
    running = false;
    sidebar = null;
    observedParent = null;
    contentObserver?.disconnect();
    lifecycleObserver?.disconnect();
  };
  const current = () => sidebar && sidebar.isConnected && sidebar.matches(SIDEBAR_REGION_SELECTOR) ? sidebar : null;
  if (options.active !== false) start();
  return { start, stop, current };
}

// src/web/path-web.ts
var BRANCH_ATTRIBUTE = "data-thread-branch";
var GUIDE_ATTRIBUTE = "data-thread-guide";
var GUIDE_GROUP_SELECTOR = `[role="group"][${GUIDE_ATTRIBUTE}]`;
var MOUNT_ATTRIBUTE2 = "data-cx-web-ext-mount";
var MOUNT_SELECTOR2 = `[${MOUNT_ATTRIBUTE2}]`;
var SIDEBAR_REGION_SELECTOR2 = '[data-cx-region="sidebar"]';
var SIBLINGS_SELECTOR = '[data-cxh-level="child"]';
var SIBLING_ATTRIBUTE = "data-cxh-sibling";
var MIRROR_PLACE_ATTRIBUTE = "data-cxh-path";
var MIRROR_TONE_ATTRIBUTE = "data-cxh-tone";
var WEB_ACCENT = "var(--dsw-alias-state-business-primary, #0285ff)";
var MAX_ANCESTRY = 64;
var PLACE_MARKS = { group: "path", pass: "path-pass", turn: "path-turn" };
var TONE_MARKS = { dim: "tone-dim", full: "tone-full" };
function siblingUnitOf(branch) {
  const unit = branch.parentElement;
  return unit?.hasAttribute(SIBLING_ATTRIBUTE) && unit.parentElement?.matches(SIBLINGS_SELECTOR) ? unit : null;
}
function parentBranch(branch) {
  const host = siblingUnitOf(branch)?.parentElement?.parentElement;
  if (host) return parentBranch(host);
  const group = branch.parentElement;
  const parent = group?.parentElement;
  if (!group || !parent || group.getAttribute("role") !== "group") return null;
  return parent.hasAttribute(BRANCH_ATTRIBUTE) ? parent : null;
}
function pass(way, branch) {
  way.set(branch, "pass");
  const siblings = branch.querySelector(`:scope > ${SIBLINGS_SELECTOR}`);
  if (!siblings) return;
  way.set(siblings, "pass");
  for (const unit of siblings.children)
    if (unit.getAttribute(SIBLING_ATTRIBUTE) === "older") way.set(unit, "pass");
}
function wayFrom(branch) {
  const way = /* @__PURE__ */ new Map();
  for (let current = branch, parent = parentBranch(current); parent; ) {
    const unit = siblingUnitOf(current);
    const siblings = unit?.parentElement ?? null;
    const host = siblings?.parentElement ?? null;
    const anchor = unit && host ? host : current;
    const group = anchor.parentElement;
    if (group?.hasAttribute(GUIDE_ATTRIBUTE)) {
      way.set(group, "group");
      for (let above = anchor.previousElementSibling; above; above = above.previousElementSibling)
        if (above.hasAttribute(BRANCH_ATTRIBUTE)) pass(way, above);
      if (!unit || !siblings || unit.getAttribute(SIBLING_ATTRIBUTE) !== "older") {
        way.set(anchor, "turn");
      } else {
        way.set(anchor, "pass");
        way.set(siblings, "pass");
        for (let before = unit.previousElementSibling; before; before = before.previousElementSibling)
          if (before.getAttribute(SIBLING_ATTRIBUTE) === "older") way.set(before, "pass");
        way.set(unit, "turn");
      }
    }
    current = parent;
    parent = parentBranch(current);
  }
  return way;
}
function repaintsGuide(branch, view) {
  const guide = view.getComputedStyle(branch, "::before");
  const read = (name) => (guide.getPropertyValue(name) || guide.getPropertyValue(`-webkit-${name}`)).trim();
  const content = guide.getPropertyValue("content").trim();
  const mask = read("mask-image");
  return content !== "" && content !== "none" && content !== "normal" && /^linear-gradient\(/u.test(mask) && /\burl\(/u.test(mask) && /^1px\b/u.test(read("mask-size")) && view.getComputedStyle(branch).getPropertyValue("--dsh-thread-icon-center-y").trim() !== "";
}
var elementOf = (node) => node?.nodeType === 1 ? node : node?.parentElement ?? null;
function marking(api, names, mirrorAttribute) {
  const marked = /* @__PURE__ */ new Map();
  const tagged = /* @__PURE__ */ new Map();
  const mark = (element, value) => {
    const current = marked.get(element);
    if (current === value) return;
    if (current) api.dom.unmark(element, names[current]);
    if (value) {
      api.dom.mark(element, names[value]);
      marked.set(element, value);
    } else {
      marked.delete(element);
    }
  };
  const tag = (element, value) => {
    if (value) {
      if (element.getAttribute(mirrorAttribute) !== value)
        element.setAttribute(mirrorAttribute, value);
      tagged.set(element, value);
    } else {
      element.removeAttribute(mirrorAttribute);
      tagged.delete(element);
    }
  };
  return {
    /** Gives every element of `next` its value, and takes it away from every other one. */
    show(next) {
      for (const element of [...marked.keys()]) if (!next.has(element)) mark(element, null);
      for (const element of [...tagged.keys()]) if (!next.has(element)) tag(element, null);
      for (const [element, value] of next) {
        if (element.closest(MOUNT_SELECTOR2)) tag(element, value);
        else mark(element, value);
      }
    },
    /** Takes every mark away; after an abort, the host has taken its own away itself. */
    clear(aborted) {
      if (!aborted) for (const element of [...marked.keys()]) mark(element, null);
      marked.clear();
      for (const element of [...tagged.keys()]) tag(element, null);
    }
  };
}
function activateWebPath(api, options = {}) {
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  const { session, storage } = api;
  let disposed = false;
  let openThreadId = null;
  let parents = {};
  let color = "neutral";
  let scheduled = false;
  let rafId;
  let palette;
  const places = marking(api, PLACE_MARKS, MIRROR_PLACE_ATTRIBUTE);
  const tones = marking(api, TONE_MARKS, MIRROR_TONE_ATTRIBUTE);
  const stops = [];
  const warn = (message, error) => {
    if (!disposed && !api.signal.aborted) console.warn(message, error);
  };
  const lineage = (branch) => {
    const ids = [];
    for (let current = branch; current; current = parentBranch(current))
      ids.push(current.getAttribute(BRANCH_ATTRIBUTE) ?? "");
    return ids;
  };
  const parentOf = (threadId) => {
    const parent = Object.hasOwn(parents, threadId) ? parents[threadId] : void 0;
    return typeof parent === "string" ? parent : void 0;
  };
  const reportedWay = (threadId) => {
    const way = [threadId];
    for (let parent = parentOf(threadId); parent !== void 0 && !way.includes(parent) && way.length <= MAX_ANCESTRY; parent = parentOf(parent))
      way.push(parent);
    return way;
  };
  const endsAt = (branch, way) => {
    const threadId = branch.getAttribute(BRANCH_ATTRIBUTE);
    if (threadId === openThreadId) return true;
    const at = threadId === null ? -1 : way.indexOf(threadId);
    if (at <= 0 || branch.querySelector(`:scope > [role="group"] > [${BRANCH_ATTRIBUTE}]`))
      return false;
    return lineage(branch).every((id, index) => way[at + index] === id);
  };
  const guidesOf = (top) => {
    const mount = top.closest(MOUNT_SELECTOR2);
    return [...top.querySelectorAll(GUIDE_GROUP_SELECTOR)].filter((group) => {
      const own = group.closest(MOUNT_SELECTOR2);
      return own === mount || own !== null && own.matches(SIBLINGS_SELECTOR) && top !== own;
    });
  };
  const apply = () => {
    scheduled = false;
    rafId = void 0;
    if (disposed || api.signal.aborted) return;
    const way = /* @__PURE__ */ new Map();
    const toned = /* @__PURE__ */ new Map();
    if (openThreadId !== null && palette) {
      const scope = root.querySelector(SIDEBAR_REGION_SELECTOR2) ?? root;
      const hidden = `[data-cx-ext-${api.id}-hidden]`;
      const branches = [...scope.querySelectorAll(`[${BRANCH_ATTRIBUTE}]`)].filter((branch) => {
        const mount = branch.closest(MOUNT_SELECTOR2);
        if (mount && mount.getAttribute(MOUNT_ATTRIBUTE2) !== api.id) return false;
        const hiddenBranch = branch.closest(hidden);
        return !hiddenBranch || parentBranch(hiddenBranch) === null;
      });
      const shown = branches.filter((branch) => branch.getAttribute(BRANCH_ATTRIBUTE) === openThreadId).map(lineage).reduce((deepest, ids) => ids.length > deepest.length ? ids : deepest, []);
      const up = shown.length > 0 ? shown : reportedWay(openThreadId);
      for (const branch of branches) {
        if (!endsAt(branch, up)) continue;
        for (const [element, place] of wayFrom(branch)) way.set(element, place);
        let top = branch;
        for (let parent = parentBranch(top); parent; parent = parentBranch(top)) top = parent;
        const open = branch.getAttribute(BRANCH_ATTRIBUTE) === openThreadId;
        for (const group of guidesOf(top))
          toned.set(group, open && branch.contains(group) ? "full" : "dim");
      }
      const sample = [...toned.keys()].map((group) => group.querySelector(`:scope > [${BRANCH_ATTRIBUTE}]`)).find((branch) => branch !== null);
      if (sample && !repaintsGuide(sample, view)) {
        way.clear();
        toned.clear();
      }
    }
    places.show(way);
    tones.show(toned);
  };
  const schedule = () => {
    if (disposed || scheduled) return;
    scheduled = true;
    if (typeof view.requestAnimationFrame === "function")
      rafId = view.requestAnimationFrame(apply);
    else queueMicrotask(apply);
  };
  const touchesTreeFallback = (mutation) => {
    if (mutation.type === "attributes") return mutation.attributeName !== "data-cx-region";
    if (elementOf(mutation.target)?.closest(SIDEBAR_REGION_SELECTOR2)) return true;
    return [...mutation.addedNodes, ...mutation.removedNodes].some(
      (node) => node.nodeType === 1 && (node.matches(`[${BRANCH_ATTRIBUTE}], ${SIDEBAR_REGION_SELECTOR2}`) || node.querySelector(`[${BRANCH_ATTRIBUTE}]`) !== null)
    );
  };
  const sidebarObserver = createSidebarObserver(root, view, {
    attributeFilter: [BRANCH_ATTRIBUTE, GUIDE_ATTRIBUTE],
    onMutations(mutations, attached) {
      if (disposed) return;
      if (attached ? mutations.length > 0 : mutations.some(touchesTreeFallback)) schedule();
    },
    onSidebarChange() {
      if (!disposed) schedule();
    }
  });
  const showThread = (threadId) => {
    if (threadId === openThreadId) return;
    openThreadId = threadId;
    schedule();
  };
  const showColor = (next) => {
    if (disposed || api.signal.aborted || next === color) return;
    const previous = color;
    color = next;
    if (previous !== "neutral") api.dom.unmark(root.documentElement, `path-${previous}`);
    if (next !== "neutral") api.dom.mark(root.documentElement, `path-${next}`);
  };
  const mountPalette = () => {
    try {
      palette = api.dom.mount(root.head ?? root.documentElement);
    } catch (error) {
      warn("codexhost could not add the extension's path colors", error);
    }
    if (!palette) return;
    const style = root.createElement("style");
    style.textContent = pathColorStyle(
      (picked) => `data-cx-ext-${api.id}-path-${picked}`,
      WEB_ACCENT
    );
    palette.container.append(style);
  };
  mountPalette();
  if (typeof session?.getActive === "function" && typeof session.onChange === "function") {
    try {
      stops.push(session.onChange((active) => showThread(active?.id ?? null)));
      showThread(session.getActive()?.id ?? null);
    } catch (error) {
      warn("codexhost could not report the open Thread", error);
    }
  }
  if (typeof api.threads?.watchTree === "function") {
    try {
      stops.push(
        api.threads.watchTree((tree) => {
          const reported = tree?.parents;
          parents = typeof reported === "object" && reported !== null ? reported : {};
          schedule();
        })
      );
    } catch (error) {
      warn("codexhost could not report the Thread tree", error);
    }
  }
  if (typeof storage?.get === "function" && typeof storage.onChange === "function") {
    let saved = false;
    try {
      stops.push(
        storage.onChange((values) => {
          saved = true;
          showColor(pathColorOf(values));
        })
      );
    } catch (error) {
      warn("codexhost could not watch the extension's settings", error);
    }
    const read = storage.get;
    new Promise((resolve) => resolve(read.call(storage))).then(
      (values) => {
        if (!saved) showColor(pathColorOf(values));
      },
      (error) => warn("codexhost could not read the extension's settings", error)
    );
  }
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    sidebarObserver.stop();
    if (rafId !== void 0) view.cancelAnimationFrame?.(rafId);
    for (const stop of stops.splice(0)) {
      try {
        stop();
      } catch {
      }
    }
    places.clear(api.signal.aborted);
    tones.clear(api.signal.aborted);
    if (!api.signal.aborted && color !== "neutral")
      api.dom.unmark(root.documentElement, `path-${color}`);
    color = "neutral";
    palette?.dispose();
  };
  api.track(dispose);
  return dispose;
}

// src/web/handoff-web.ts
var BRANCH_SELECTOR = "[data-thread-branch]";
var ROW_SELECTOR2 = "[data-row-key]";
var ICON_SELECTOR = "[data-harness-id]";
var ICON_STAND_INS = [
  "[data-thread-icon-toggle]",
  "[data-role-avatar]",
  "[data-group-prefix]",
  "[data-role-badge]"
];
var ICON_MARK_ATTRIBUTE = "data-cxh-icon";
var TITLE_PREFIXES = ["[data-group-prefix]", "[data-role-badge]"];
var TITLE_SELECTOR = "[data-session-title]";
var SUMMARY_SELECTOR = "[data-thread-summary]";
var LEADING_SLOT_SELECTOR = '[data-slot="sidebar.session.row.leading"]';
var SIDEBAR_REGION_SELECTOR3 = '[data-cx-region="sidebar"]';
var GROUP_CLASS = "cxh-handoff";
var UNIT_CLASS = "cxh-handoff-unit";
var FOLD_CLASS = "cxh-handoff-fold";
var SUMMARY_CLASS = "cxh-handoff-summary";
var FOLD_ATTRIBUTE = "data-handoff-fold";
var HANDED_OFF_ATTRIBUTE = "data-cxh-handed-off";
var LEVEL_ATTRIBUTE = "data-cxh-level";
var SIBLING_ATTRIBUTE2 = "data-cxh-sibling";
var GUIDES_ATTRIBUTE = "data-cxh-guides";
var LEAD_ATTRIBUTE = "data-cxh-lead";
var GUIDE_END_ATTRIBUTE = "data-cxh-guide";
var GUIDE_SELECTOR = '[role="group"][data-thread-guide]';
var ELBOW_LEAVES_PX = 5;
var DRAWN_STATE_ATTRIBUTE = "data-cxh-thread-status";
var ROW_GAP_PX = 2;
var ICON_PX = 14;
var MAX_ANCESTRY2 = 64;
var WEB_HANDOFF_FOLDS_KEY = "codexhost.sidebar-thread-tree.web-handoff-folds.v1";
var MAX_REMEMBERED_FOLDS = 200;
function threadIdOfRowKey(key) {
  if (!key) return null;
  const colon = key.indexOf(":");
  if (colon <= 0) return null;
  const kind = key.slice(0, colon);
  if (kind === "workspace" || kind === "section" || kind === "host") return null;
  const id = key.slice(colon + 1);
  return id.trim() ? id : null;
}
function webTimeLabel(at, now, chinese) {
  const MIN = 6e4;
  const HOUR = 36e5;
  const DAY = 864e5;
  const diff = Math.max(0, now - at);
  const unit = (n, zh, en) => chinese ? `${String(n)}${zh}` : `${String(n)}${en}`;
  if (diff < MIN) return chinese ? "\u521A\u521A" : "now";
  if (diff < HOUR) return unit(Math.floor(diff / MIN), "\u5206\u949F", "min");
  if (diff < DAY) return unit(Math.floor(diff / HOUR), "\u5C0F\u65F6", "h");
  if (diff < 30 * DAY) return unit(Math.floor(diff / DAY), "\u5929", "d");
  if (diff < 365 * DAY) return unit(Math.floor(diff / (30 * DAY)), "\u4E2A\u6708", "mo");
  return unit(Math.floor(diff / (365 * DAY)), "\u5E74", "y");
}
function layoutOffset(element) {
  let x = 0;
  let y = 0;
  for (let node = element; node; node = node.offsetParent) {
    x += node.offsetLeft;
    y += node.offsetTop;
  }
  return { x, y };
}
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function busyThreads(handoffs) {
  const busy = /* @__PURE__ */ new Map();
  for (const [threadId, status] of Object.entries(handoffs.statuses)) {
    if (status === "running" || status === "waiting") busy.set(threadId, status);
  }
  return busy;
}
function setAttribute(element, name, value) {
  if (value === null) element.removeAttribute(name);
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}
function activateWebHandoffs(api, options = {}) {
  const threads = api.threads;
  if (!threads) return () => void 0;
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  const now = options.now ?? Date.now;
  let disposed = false;
  let applyScheduled = false;
  let rafId;
  const groups = /* @__PURE__ */ new Map();
  const mirrors = watchMirrors(view, () => {
    scheduleApply();
  });
  const marks = /* @__PURE__ */ new Map();
  const resizeObserver = typeof view.ResizeObserver === "function" ? new view.ResizeObserver(() => {
    scheduleApply();
  }) : null;
  const observedHosts = /* @__PURE__ */ new Set();
  const guideEnds = /* @__PURE__ */ new Set();
  const setGuideEnds = (next) => {
    for (const element of [...guideEnds]) {
      if (next.has(element)) continue;
      api.dom.unmark(element, "guide-end");
      guideEnds.delete(element);
    }
    for (const element of next) {
      if (guideEnds.has(element)) continue;
      api.dom.mark(element, "guide-end");
      guideEnds.add(element);
    }
  };
  const setMark = (element, mark) => {
    const current = marks.get(element);
    if (current === mark) return;
    if (current) api.dom.unmark(element, current);
    if (mark) {
      api.dom.mark(element, mark);
      marks.set(element, mark);
    } else {
      marks.delete(element);
    }
  };
  let latestTree;
  const parentOf = (threadId) => {
    const parents = latestTree?.parents;
    if (!isRecord2(parents) || !Object.hasOwn(parents, threadId)) return void 0;
    const parent = parents[threadId];
    return typeof parent === "string" && parent.trim() ? parent : void 0;
  };
  let treeChildren;
  const treeChildrenOf = (threadId) => {
    let index = treeChildren;
    if (!index || index.tree !== latestTree) {
      const of = /* @__PURE__ */ new Map();
      const nodes = latestTree?.nodes;
      const parents = latestTree?.parents;
      if (isRecord2(nodes) && isRecord2(parents))
        for (const [childId, parentId] of Object.entries(parents)) {
          const node = Object.hasOwn(nodes, childId) ? nodes[childId] : void 0;
          if (typeof parentId !== "string" || !isRecord2(node) || node.archived === true) continue;
          let siblings = of.get(parentId);
          if (!siblings) of.set(parentId, siblings = []);
          siblings.push(childId);
        }
      index = treeChildren = { tree: latestTree, of };
    }
    return index.of.get(threadId) ?? [];
  };
  const busyBelow = (threadIds) => {
    const counts = { pending: 0, running: 0 };
    const nodes = latestTree?.nodes;
    if (!isRecord2(nodes)) return counts;
    const seen = new Set(threadIds);
    const queue = threadIds.flatMap(treeChildrenOf);
    for (let next = queue.shift(); next !== void 0; next = queue.shift()) {
      if (seen.has(next)) continue;
      seen.add(next);
      const node = nodes[next];
      const status = isRecord2(node) ? node.status : void 0;
      if (status === "waiting") counts.pending += 1;
      else if (status === "running") counts.running += 1;
      queue.push(...treeChildrenOf(next));
    }
    return counts;
  };
  const externalLinks = /* @__PURE__ */ new Map();
  let handoffs = EMPTY_MERGED_HANDOFFS;
  let busy = /* @__PURE__ */ new Map();
  let activeThreadId = null;
  const local = (() => {
    try {
      return view.localStorage;
    } catch {
      return null;
    }
  })();
  const rememberedFolds = (() => {
    try {
      const saved = JSON.parse(local?.getItem(WEB_HANDOFF_FOLDS_KEY) ?? "[]");
      if (Array.isArray(saved))
        return new Set(saved.filter((id) => typeof id === "string" && id !== ""));
    } catch {
    }
    return /* @__PURE__ */ new Set();
  })();
  const revealedFolds = /* @__PURE__ */ new Set();
  const foldsRevealedFor = /* @__PURE__ */ new Map();
  const isFoldExpanded = (chainKey) => rememberedFolds.has(chainKey) || revealedFolds.has(chainKey);
  const saveFolds = () => {
    try {
      local?.setItem(
        WEB_HANDOFF_FOLDS_KEY,
        JSON.stringify([...rememberedFolds].slice(-MAX_REMEMBERED_FOLDS))
      );
    } catch {
    }
  };
  let claimed = /* @__PURE__ */ new Set();
  const tellClaims = (next) => {
    if (next.size === claimed.size && [...next].every((threadId) => claimed.has(threadId))) return;
    claimed = next;
    options.onClaims?.(new Set(next));
  };
  const openThread = (threadId) => {
    void api.navigate?.openThread(threadId).catch((error) => {
      if (!api.signal.aborted) console.warn("codexhost could not open the Thread", error);
    });
  };
  const threadOfBranch = (branch) => threadIdOfRowKey(branch.querySelector(ROW_SELECTOR2)?.getAttribute("data-row-key") ?? null) ?? (branch.getAttribute("data-thread-branch") || null);
  const nativeBranches = () => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR3) ?? root;
    const lists = /* @__PURE__ */ new Map();
    for (const branch of scope.querySelectorAll(BRANCH_SELECTOR)) {
      if (branch.closest(MOUNT_SELECTOR)) continue;
      const list = branch.parentElement;
      if (!list || list.closest(BRANCH_SELECTOR)) continue;
      const row = branch.querySelector(ROW_SELECTOR2);
      const threadId = threadIdOfRowKey(row?.getAttribute("data-row-key") ?? null);
      if (!row || !threadId) continue;
      let entries = lists.get(list);
      if (!entries) lists.set(list, entries = []);
      entries.push({ branch, threadId });
    }
    return lists;
  };
  const chineseLocale = () => /^zh\b/iu.test(root.documentElement.lang || view.navigator.language || "");
  const sampledIcon = (agent) => {
    if (!agent) return null;
    for (const icon of root.querySelectorAll(ICON_SELECTOR)) {
      if (icon.getAttribute("data-harness-id") === agent && !icon.closest(MOUNT_SELECTOR))
        return icon;
    }
    return null;
  };
  const templateRow = () => {
    let fallback = null;
    for (const row of root.querySelectorAll(
      `${ROW_SELECTOR2}[data-thread-depth="0"]`
    )) {
      if (row.closest(MOUNT_SELECTOR) || !row.closest(BRANCH_SELECTOR)) continue;
      fallback ??= row;
      if (row.getAttribute("aria-selected") !== "true" && !row.hasAttribute("aria-expanded"))
        return row;
    }
    return fallback;
  };
  const drawnBranch = (threadId, info) => {
    const template = templateRow();
    const templateBranch = template?.closest(BRANCH_SELECTOR);
    if (!template || !templateBranch) return null;
    const branch = templateBranch.cloneNode(false);
    let holder = branch;
    const chain = [];
    for (let node = template.parentElement; node && node !== templateBranch; node = node.parentElement)
      chain.unshift(node);
    for (const wrapper of chain) {
      const copy = wrapper.cloneNode(false);
      holder.append(copy);
      holder = copy;
    }
    holder.append(template.cloneNode(true));
    const mirror = mirrorOf(branch);
    const row = mirror.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
    if (!row) return null;
    row.setAttribute(MIRROR_KEY_ATTRIBUTE, `handoff:${threadId}`);
    row.setAttribute("aria-selected", "false");
    row.removeAttribute("aria-current");
    row.removeAttribute("aria-expanded");
    for (const element of row.querySelectorAll(SUMMARY_SELECTOR)) element.remove();
    for (const element of row.querySelectorAll(LEADING_SLOT_SELECTOR)) element.replaceChildren();
    const icon = row.querySelector(ICON_SELECTOR);
    const sample = sampledIcon(info.agent);
    const agent = info.agent ?? "codex";
    let describedHarness;
    const describeAgent = () => describedHarness ??= api.harnesses?.describe(agent);
    if (icon) {
      if (sample) icon.replaceWith(sample.cloneNode(true));
      else {
        const described = describeAgent();
        const name = described?.name ?? agent;
        icon.setAttribute("data-harness-id", agent);
        icon.setAttribute("aria-label", name);
        icon.setAttribute("title", name);
        const image = root.createElement("img");
        image.src = described?.icon ?? new URL(`harness-icons/${encodeURIComponent(agent)}`, root.baseURI).href;
        image.width = ICON_PX;
        image.height = ICON_PX;
        image.alt = "";
        image.draggable = false;
        icon.replaceChildren(image);
      }
    }
    const title = row.querySelector(TITLE_SELECTOR);
    const titleText = title?.firstElementChild ?? title;
    if (titleText) {
      const fallbackTitle = info.title ?? describeAgent()?.name ?? (agent === "codex" ? "Codex" : agent);
      titleText.textContent = fallbackTitle;
    }
    const trailing = title?.nextElementSibling;
    const time = trailing?.firstElementChild;
    if (trailing && time) {
      for (const sibling of [...trailing.children]) if (sibling !== time) sibling.remove();
      time.removeAttribute("data-session-status");
      time.textContent = info.updatedAt === void 0 ? "" : webTimeLabel(info.updatedAt, now(), chineseLocale());
    }
    return mirror;
  };
  const unitOf = (group, wrapper) => group.units.find((unit) => group.wrappers.get(unit.threadId) === wrapper);
  const groupOf = (container) => {
    for (const group of groups.values()) if (group.mount.container === container) return group;
    return void 0;
  };
  const toggleHandoff = (chainKey, container) => {
    if (disposed || api.signal.aborted) return;
    const focused = root.activeElement !== null && container.contains(root.activeElement) && closestElement(root.activeElement, `[${FOLD_ATTRIBUTE}]`) !== null;
    if (isFoldExpanded(chainKey)) {
      rememberedFolds.delete(chainKey);
      revealedFolds.delete(chainKey);
    } else {
      rememberedFolds.add(chainKey);
    }
    saveFolds();
    apply();
    if (focused) {
      const button = container.querySelector(`[${FOLD_ATTRIBUTE}="${chainKey}"]`);
      button?.focus({ preventScroll: true });
    }
  };
  const wire = (container) => {
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"]) {
      container.addEventListener(type, (event) => event.stopPropagation(), { signal });
    }
    container.addEventListener(
      "click",
      (event) => {
        const fold = closestElement(event.target, `[${FOLD_ATTRIBUTE}]`);
        if (fold && container.contains(fold)) {
          event.preventDefault();
          event.stopPropagation();
          const chainKey = fold.getAttribute(FOLD_ATTRIBUTE);
          if (chainKey) toggleHandoff(chainKey, container);
          return;
        }
        const wrapper = closestElement(event.target, `.${UNIT_CLASS}`);
        const group = groupOf(container);
        const unit = wrapper && group ? unitOf(group, wrapper) : void 0;
        if (!wrapper || !unit) return;
        event.preventDefault();
        event.stopPropagation();
        if (!unit.native) {
          openThread(unit.threadId);
          return;
        }
        forwardPress(
          view,
          wrapper,
          wrapper.firstElementChild,
          unit.native,
          event.target
        );
      },
      { signal }
    );
    container.addEventListener(
      "keydown",
      (event) => {
        const fold = closestElement(event.target, `[${FOLD_ATTRIBUTE}]`);
        if (!fold || !container.contains(fold)) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        if (event.repeat) return;
        event.preventDefault();
        event.stopPropagation();
        const chainKey = fold.getAttribute(FOLD_ATTRIBUTE);
        if (chainKey) toggleHandoff(chainKey, container);
      },
      { signal }
    );
    container.addEventListener(
      "contextmenu",
      (event) => {
        const wrapper = closestElement(event.target, `.${UNIT_CLASS}`);
        const group = groupOf(container);
        const unit = wrapper && group ? unitOf(group, wrapper) : void 0;
        if (!wrapper || !unit) return;
        event.preventDefault();
        event.stopPropagation();
        if (!unit.native) return;
        forwardMenu(
          view,
          wrapper.firstElementChild,
          unit.native,
          event.target,
          event.clientX,
          event.clientY
        );
      },
      { signal }
    );
  };
  const disposeGroup = (key) => {
    const group = groups.get(key);
    if (!group) return;
    groups.delete(key);
    group.mount.dispose();
  };
  const shows = (element) => element.offsetWidth > 0 && element.offsetHeight > 0 && view.getComputedStyle(element).visibility !== "hidden";
  const agentIconOf = (row) => {
    const icon = row.querySelector(ICON_SELECTOR);
    if (icon) return icon;
    for (const selector of ICON_STAND_INS)
      for (const candidate of row.querySelectorAll(selector))
        if (shows(candidate)) return candidate;
    return null;
  };
  const summaryStartOf = (row) => {
    const summary = row.querySelector(SUMMARY_SELECTOR);
    if (summary && shows(summary)) {
      const padding = Number.parseFloat(view.getComputedStyle(summary).paddingLeft);
      return layoutOffset(summary).x + (Number.isFinite(padding) ? padding : 0);
    }
    for (const selector of TITLE_PREFIXES)
      for (const prefix of row.querySelectorAll(selector))
        if (shows(prefix)) return layoutOffset(prefix).x;
    const title = row.querySelector(TITLE_SELECTOR);
    return title ? layoutOffset(title).x : null;
  };
  const markStandIns = (group) => {
    for (const wrapper of group.wrappers.values()) {
      const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (!row) continue;
      const standIn = row.hasAttribute(HANDED_OFF_ATTRIBUTE) && !row.querySelector(ICON_SELECTOR) ? agentIconOf(row) : null;
      for (const marked of row.querySelectorAll(`[${ICON_MARK_ATTRIBUTE}]`))
        if (marked !== standIn) marked.removeAttribute(ICON_MARK_ATTRIBUTE);
      if (standIn && !standIn.hasAttribute(ICON_MARK_ATTRIBUTE))
        standIn.setAttribute(ICON_MARK_ATTRIBUTE, "");
    }
  };
  const measure = (group) => {
    const container = group.mount.container;
    if (container.offsetHeight === 0) return;
    markStandIns(group);
    const iconOrRow = (row) => agentIconOf(row) ?? row;
    const px = (value) => `${String(Math.round(value * 2) / 2)}px`;
    const set = (element, name, value) => {
      if (value === null) element.style.removeProperty(name);
      else if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
    };
    const box = layoutOffset(container);
    const headRow = group.mode === "root" ? group.host.querySelector(ROW_SELECTOR2) : container.querySelector(`.${UNIT_CLASS} [${MIRROR_KEY_ATTRIBUTE}]`);
    const start = headRow ? summaryStartOf(headRow) : null;
    if (start !== null) set(container, "--cxh-title-x", px(start - box.x));
    setAttribute(container, GUIDES_ATTRIBUTE, group.level === "child" && group.guides ? "" : null);
    const headIcon = headRow ? iconOrRow(headRow) : null;
    if (group.level !== "child" || !group.guides || !headRow || !headIcon) {
      setAttribute(container, LEAD_ATTRIBUTE, null);
      return;
    }
    const iconMiddle = (icon) => layoutOffset(icon).y + (icon.offsetHeight || ICON_PX) / 2;
    const drawn = view.getComputedStyle(group.host, "::before");
    let guideX = Number.parseFloat(drawn.getPropertyValue("left"));
    let elbow = Number.parseFloat(drawn.getPropertyValue("width"));
    if (Number.isFinite(guideX)) guideX += layoutOffset(group.host).x - box.x;
    if (!Number.isFinite(guideX) || !Number.isFinite(elbow) || elbow <= 0) {
      const parentRow = group.host.parentElement?.parentElement?.querySelector(ROW_SELECTOR2);
      const parentIcon = parentRow ? agentIconOf(parentRow) : null;
      const ownIcon = agentIconOf(headRow);
      if (!parentIcon || !ownIcon) return;
      guideX = layoutOffset(parentIcon).x + (parentIcon.offsetWidth || ICON_PX) / 2 + 0.5 - box.x;
      elbow = layoutOffset(ownIcon).x - box.x - guideX - 6;
    }
    set(container, "--cxh-guide-x", px(guideX));
    set(container, "--cxh-elbow-w", px(Math.max(4, elbow)));
    const leadTop = iconMiddle(headIcon) - box.y - ELBOW_LEAVES_PX;
    const olderUnits = [...container.children].filter(
      (child) => child instanceof view.HTMLElement && child.getAttribute(SIBLING_ATTRIBUTE2) === "older"
    );
    const first = olderUnits[0];
    const leadEnd = first ? layoutOffset(first).y - box.y : group.followed ? container.offsetHeight + ROW_GAP_PX : null;
    setAttribute(container, LEAD_ATTRIBUTE, leadEnd === null ? null : "");
    set(container, "--cxh-lead-top", leadEnd === null ? null : px(leadTop));
    set(container, "--cxh-lead-h", leadEnd === null ? null : px(leadEnd - leadTop));
    olderUnits.forEach((unit, index) => {
      const row = unit.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (row) set(unit, "--cxh-icon-cy", px(iconMiddle(iconOrRow(row)) - layoutOffset(unit).y));
      const last = index === olderUnits.length - 1 && !group.followed;
      setAttribute(unit, GUIDE_END_ATTRIBUTE, last ? "end" : null);
    });
  };
  const listIds = /* @__PURE__ */ new WeakMap();
  let nextListId = 0;
  const listKey = (list) => {
    let id = listIds.get(list);
    if (id === void 0) listIds.set(list, id = String(nextListId += 1));
    return id;
  };
  const renderFold = (group) => {
    const { fold } = group;
    const chinese = chineseLocale();
    let line = group.foldLine;
    if (!line) {
      line = root.createElement("div");
      line.className = FOLD_CLASS;
      const button2 = root.createElement("button");
      button2.type = "button";
      button2.className = SUMMARY_CLASS;
      line.append(button2);
      group.foldLine = line;
    }
    const signature = JSON.stringify([chinese, fold]);
    const button = line.firstElementChild;
    if (line.dataset.signature !== signature && button) {
      button.setAttribute(FOLD_ATTRIBUTE, fold.chainKey);
      button.setAttribute("aria-expanded", String(fold.expanded));
      button.setAttribute("aria-label", handedOffLabel(fold.title, fold, chinese));
      button.replaceChildren(
        ...handedOffParts(fold, chinese).flatMap((part, index) => {
          const before = `${index > 0 ? HANDED_OFF_SEPARATOR : ""}${part.lead ?? ""}`;
          if (!part.activity) return [root.createTextNode(`${before}${part.text}`)];
          const span = root.createElement("span");
          span.setAttribute("data-cxh-activity", part.activity);
          span.textContent = part.lead ? part.text : `${before}${part.text}`;
          return part.lead ? [root.createTextNode(before), span] : [span];
        })
      );
      line.dataset.signature = signature;
    }
    return line;
  };
  const renderUnits = (group, info, mirrored) => {
    const container = group.mount.container;
    const wrappers = [];
    const next = /* @__PURE__ */ new Map();
    group.units.forEach((unit) => {
      let wrapper = group.wrappers.get(unit.threadId);
      if (!wrapper) {
        wrapper = root.createElement("div");
        wrapper.className = UNIT_CLASS;
      }
      let signature;
      if (unit.native) {
        mirrored.add(unit.native);
        signature = `mirror:${mirrors.signature(unit.native)}`;
        if (wrapper.dataset.signature !== signature || wrapper.dataset.native !== "1") {
          wrapper.replaceChildren(mirrorOf(unit.native));
          wrapper.dataset.native = "1";
        }
      } else {
        const described = info(unit.threadId) ?? {};
        signature = `drawn:${JSON.stringify(described)}:${chineseLocale() ? "zh" : "en"}:${String(
          Math.floor(now() / 6e4)
        )}`;
        if (wrapper.dataset.signature !== signature || wrapper.dataset.native !== "0") {
          const drawn = drawnBranch(unit.threadId, described);
          wrapper.replaceChildren(...drawn ? [drawn] : []);
          wrapper.dataset.native = "0";
        }
        const row2 = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
        if (row2) {
          const open = unit.threadId === activeThreadId;
          setAttribute(row2, "aria-selected", String(open));
          setAttribute(row2, "aria-current", open ? "page" : null);
          setAttribute(row2, DRAWN_STATE_ATTRIBUTE, busy.get(unit.threadId) ?? null);
        }
      }
      wrapper.dataset.signature = signature;
      const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      if (row) setAttribute(row, HANDED_OFF_ATTRIBUTE, unit.older ? "" : null);
      setAttribute(
        wrapper,
        SIBLING_ATTRIBUTE2,
        group.level === "child" ? unit.older ? "older" : "head" : null
      );
      wrappers.push(wrapper);
      next.set(unit.threadId, wrapper);
    });
    group.wrappers = next;
    const line = renderFold(group);
    const [head, ...rest] = wrappers;
    const children = group.mode === "virtual" && head ? [head, line, ...rest] : [line, ...wrappers];
    const current = [...container.children];
    if (current.length !== children.length || children.some((child, index) => current[index] !== child))
      container.replaceChildren(...children);
    const gap = `${String(ROW_GAP_PX)}px`;
    if (container.style.getPropertyValue("--cxh-gap") !== gap)
      container.style.setProperty("--cxh-gap", gap);
  };
  const stateOf = (threadId, native) => {
    const state = busy.get(threadId);
    if (state === "running") return "running";
    if (state === "waiting") return "pending";
    const status = native?.querySelector(ROW_SELECTOR2)?.querySelector("[data-session-status]")?.getAttribute("data-session-status");
    if (status === "ongoing") return "running";
    if (status === "warning") return "pending";
    return status === "done" ? "unread" : null;
  };
  const titleOf = (threadId, native, info) => {
    const described = info(threadId);
    const agentId = native?.querySelector(ICON_SELECTOR)?.getAttribute("data-harness-id")?.trim() || described?.agent || "codex";
    return native?.querySelector(ROW_SELECTOR2)?.querySelector(TITLE_SELECTOR)?.textContent?.trim() || described?.title?.trim() || api.harnesses?.describe(agentId)?.name || (agentId === "codex" ? "Codex" : agentId);
  };
  const wayUpFrom = (threadId) => {
    const way = /* @__PURE__ */ new Set();
    for (let current = threadId ?? void 0; current !== void 0 && !way.has(current) && way.size <= MAX_ANCESTRY2; current = parentOf(current))
      way.add(current);
    return way;
  };
  const openOnPage = () => {
    for (const row of root.querySelectorAll('[data-row-key][aria-current="page"]'))
      if (!row.closest(MOUNT_SELECTOR)) return threadIdOfRowKey(row.getAttribute("data-row-key"));
    return null;
  };
  const apply = () => {
    applyScheduled = false;
    if (rafId !== void 0) {
      view.cancelAnimationFrame?.(rafId);
      rafId = void 0;
    }
    if (disposed || api.signal.aborted) return;
    const lists = nativeBranches();
    const info = (threadId) => Object.hasOwn(handoffs.threads, threadId) ? handoffs.threads[threadId] : void 0;
    const corroborated = new Set(handoffs.corroborated);
    const opened = activeThreadId ?? openOnPage();
    const openWay = wayUpFrom(opened);
    const reveal = (chainKey, older) => {
      if (opened === null || !older.some((threadId) => openWay.has(threadId))) {
        foldsRevealedFor.delete(chainKey);
        return;
      }
      if (foldsRevealedFor.get(chainKey) === opened) return;
      foldsRevealedFor.set(chainKey, opened);
      if (!isFoldExpanded(chainKey)) revealedFolds.add(chainKey);
    };
    const allChains = handoffChains(handoffs.links, () => true, parentOf);
    const chains = allChains.filter(([newest]) => newest !== void 0 && parentOf(newest) === void 0);
    const childChains = allChains.filter(
      ([newest]) => newest !== void 0 && parentOf(newest) !== void 0
    );
    const nextMarks = /* @__PURE__ */ new Map();
    const liveGroups = /* @__PURE__ */ new Set();
    const mirrored = /* @__PURE__ */ new Set();
    const hosts = /* @__PURE__ */ new Set();
    const holding = /* @__PURE__ */ new Set();
    const placeChain = (key, level, drawable, branchOf, position) => {
      const present = drawable.filter((threadId) => branchOf.has(threadId));
      const [head] = drawable;
      if (present.length === 0 || drawable.length < 2 || head === void 0) return void 0;
      const topmost = present.reduce(
        (best, threadId) => (position.get(threadId) ?? 0) < (position.get(best) ?? 0) ? threadId : best
      );
      const mode = topmost === head ? "root" : "virtual";
      const host = branchOf.get(topmost);
      if (!host) return void 0;
      const groupKey = `${key}\0${head}`;
      liveGroups.add(groupKey);
      hosts.add(host);
      const chainKey = handoffChainKey(drawable);
      const older = drawable.slice(1);
      reveal(chainKey, older);
      const counts = { running: 0, pending: 0, unread: 0 };
      for (const threadId of older) {
        const state = stateOf(threadId, branchOf.get(threadId) ?? null);
        if (state) counts[state] += 1;
      }
      const fold = {
        chainKey,
        expanded: isFoldExpanded(chainKey),
        count: older.length,
        ...counts,
        children: busyBelow(older),
        title: titleOf(head, branchOf.get(head) ?? null, info)
      };
      const units = [
        ...mode === "virtual" ? [head] : [],
        ...fold.expanded ? older : []
      ].map((threadId) => ({
        threadId,
        native: branchOf.get(threadId) ?? null,
        older: threadId !== head
      }));
      for (const threadId of present) {
        const branch = branchOf.get(threadId);
        if (!branch) continue;
        if (branch === host) {
          if (mode === "virtual") nextMarks.set(branch, "anchor");
        } else {
          nextMarks.set(branch, "hidden");
        }
      }
      let group = groups.get(groupKey);
      if (group && (group.host !== host || group.mode !== mode || !group.mount.container.isConnected)) {
        disposeGroup(groupKey);
        group = void 0;
      }
      if (!group) {
        const mount = api.dom.mount(host, "append");
        if (!mount) return void 0;
        mount.container.classList.add(GROUP_CLASS);
        mount.container.setAttribute("role", "group");
        mount.container.setAttribute("data-mode", mode);
        if (level === "child") mount.container.setAttribute(LEVEL_ATTRIBUTE, "child");
        wire(mount.container);
        group = {
          key: groupKey,
          host,
          mode,
          level,
          guides: false,
          followed: false,
          mount,
          wrappers: /* @__PURE__ */ new Map(),
          units,
          foldLine: null,
          fold
        };
        groups.set(groupKey, group);
      }
      group.units = units;
      group.fold = fold;
      for (const threadId of drawable) holding.add(threadId);
      renderUnits(group, info, mirrored);
      if (host.lastElementChild !== group.mount.container) host.append(group.mount.container);
      return group;
    };
    for (const [list, entries] of lists) {
      const position = /* @__PURE__ */ new Map();
      const branchOf = /* @__PURE__ */ new Map();
      entries.forEach(({ branch, threadId }, index) => {
        if (branchOf.has(threadId)) return;
        branchOf.set(threadId, branch);
        position.set(threadId, index);
      });
      for (const chain of chains) {
        if (!chain.some((threadId) => branchOf.has(threadId))) continue;
        const drawable = chain.filter((threadId) => {
          if (branchOf.has(threadId)) return true;
          const described = info(threadId);
          return described?.archived !== true && (Boolean(described?.title) || corroborated.has(threadId));
        });
        placeChain(listKey(list), "top", drawable, branchOf, position);
      }
    }
    const nextGuideEnds = /* @__PURE__ */ new Set();
    const branchesOf = /* @__PURE__ */ new Map();
    for (const branch of (root.querySelector(SIDEBAR_REGION_SELECTOR3) ?? root).querySelectorAll(
      BRANCH_SELECTOR
    )) {
      if (branch.closest(MOUNT_SELECTOR)) continue;
      const threadId = threadOfBranch(branch);
      if (threadId === null) continue;
      let list = branchesOf.get(threadId);
      if (!list) branchesOf.set(threadId, list = []);
      list.push(branch);
    }
    const childGroups = /* @__PURE__ */ new Map();
    for (const chain of childChains) {
      const parentId = parentOf(chain[0] ?? "");
      if (parentId === void 0) continue;
      for (const parentBranch2 of branchesOf.get(parentId) ?? []) {
        const children = parentBranch2.querySelector(':scope > [role="group"]');
        if (!children) continue;
        const position = /* @__PURE__ */ new Map();
        const branchOf = /* @__PURE__ */ new Map();
        [...children.children].forEach((child, index) => {
          if (!(child instanceof view.HTMLElement) || !child.hasAttribute("data-thread-branch")) return;
          const threadId = threadOfBranch(child);
          if (threadId === null || branchOf.has(threadId)) return;
          branchOf.set(threadId, child);
          position.set(threadId, index);
        });
        const drawable = chain.filter((threadId) => branchOf.has(threadId));
        const group = placeChain(`child\0${listKey(children)}`, "child", drawable, branchOf, position);
        if (!group) continue;
        let placed = childGroups.get(children);
        if (!placed) childGroups.set(children, placed = []);
        placed.push(group);
      }
    }
    for (const [children, placed] of childGroups) {
      const shown = [...children.children].filter(
        (child) => child instanceof view.HTMLElement && child.hasAttribute("data-thread-branch") && nextMarks.get(child) !== "hidden"
      );
      const sample = shown[0];
      const guides = children.matches(GUIDE_SELECTOR) && sample !== void 0 && repaintsGuide(sample, view);
      const last = shown.at(-1);
      if (guides && last && last !== children.lastElementChild) nextGuideEnds.add(last);
      for (const group of placed) {
        group.guides = guides;
        group.followed = shown.indexOf(group.host) < shown.length - 1;
        if (guides) nextGuideEnds.add(group.host);
      }
    }
    for (const key of [...groups.keys()]) if (!liveGroups.has(key)) disposeGroup(key);
    for (const [element, mark] of nextMarks) setMark(element, mark);
    for (const element of [...marks.keys()]) if (!nextMarks.has(element)) setMark(element, null);
    setGuideEnds(nextGuideEnds);
    mirrors.release(mirrored);
    for (const host of observedHosts) {
      if (hosts.has(host)) continue;
      resizeObserver?.unobserve(host);
      observedHosts.delete(host);
    }
    for (const host of hosts) {
      if (observedHosts.has(host)) continue;
      resizeObserver?.observe(host);
      observedHosts.add(host);
    }
    for (const group of groups.values()) measure(group);
    tellClaims(holding);
  };
  const scheduleApply = () => {
    if (disposed || applyScheduled) return;
    applyScheduled = true;
    if (typeof view.requestAnimationFrame === "function") {
      rafId = view.requestAnimationFrame(() => {
        rafId = void 0;
        apply();
      });
    } else {
      queueMicrotask(apply);
    }
  };
  const touchesSidebarFallback = (mutation, target) => target.closest(SIDEBAR_REGION_SELECTOR3) !== null || [...mutation.addedNodes, ...mutation.removedNodes].some(
    (node) => node.nodeType === 1 && (node.matches(SIDEBAR_REGION_SELECTOR3) || node.querySelector(`${SIDEBAR_REGION_SELECTOR3}, ${BRANCH_SELECTOR}`) !== null)
  );
  const sidebarObserver = createSidebarObserver(root, view, {
    attributeFilter: [
      "data-row-key",
      "data-thread-branch",
      "data-session-status",
      "aria-selected",
      "aria-current"
    ],
    onMutations(mutations, attached) {
      if (disposed) return;
      for (const mutation of mutations) {
        const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
        if (!target || target.closest(MOUNT_SELECTOR)) continue;
        if (!attached && !touchesSidebarFallback(mutation, target)) continue;
        if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
          continue;
        if (mutation.type === "childList" && [...mutation.addedNodes, ...mutation.removedNodes].every(
          (node) => node.nodeType === 1 && node.matches(MOUNT_SELECTOR)
        ))
          continue;
        scheduleApply();
        return;
      }
    },
    onSidebarChange() {
      if (!disposed) scheduleApply();
    }
  });
  const langObserver = new view.MutationObserver(() => {
    if (!disposed) scheduleApply();
  });
  langObserver.observe(root.documentElement, {
    attributes: true,
    attributeFilter: ["lang"],
    subtree: false
  });
  let below = "[]";
  const syncHandoffs = () => {
    if (disposed) return;
    const next = mergeHandoffs(latestTree, externalLinks.values());
    const nextBusy = busyThreads(next);
    const nextBelow = JSON.stringify(
      [...new Set(next.links.flatMap(({ target, source }) => [target, source]))].map(
        (threadId) => busyBelow([threadId])
      )
    );
    if (sameHandoffs(
      { links: next.links, threads: next.threads },
      { links: handoffs.links, threads: handoffs.threads }
    ) && JSON.stringify(next.corroborated) === JSON.stringify(handoffs.corroborated) && JSON.stringify([...nextBusy]) === JSON.stringify([...busy]) && nextBelow === below)
      return;
    handoffs = next;
    busy = nextBusy;
    below = nextBelow;
    scheduleApply();
  };
  const stopWatching = threads.watchTree((tree) => {
    if (disposed) return;
    latestTree = tree;
    syncHandoffs();
  });
  const stopThreadLinks = api.signal.aborted ? () => void 0 : subscribeThreadLinks(root, (next) => {
    if (disposed) return;
    if (!applyThreadLinksSnapshot(externalLinks, next)) return;
    syncHandoffs();
  });
  let stopSession;
  const session = api.session;
  if (typeof session?.getActive === "function" && typeof session.onChange === "function") {
    try {
      activeThreadId = session.getActive()?.id ?? null;
      stopSession = session.onChange((active) => {
        const threadId = active?.id ?? null;
        if (disposed || threadId === activeThreadId) return;
        activeThreadId = threadId;
        scheduleApply();
      });
    } catch (error) {
      if (!api.signal.aborted) console.warn("codexhost did not tell the open Thread", error);
    }
  }
  const timer = view.setInterval(scheduleApply, 6e4);
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopWatching();
    stopThreadLinks();
    stopSession?.();
    view.clearInterval(timer);
    if (rafId !== void 0) view.cancelAnimationFrame?.(rafId);
    sidebarObserver.stop();
    langObserver.disconnect();
    resizeObserver?.disconnect();
    mirrors.dispose();
    for (const key of [...groups.keys()]) disposeGroup(key);
    if (!api.signal.aborted) {
      for (const element of [...marks.keys()]) setMark(element, null);
      setGuideEnds(/* @__PURE__ */ new Set());
    }
    marks.clear();
    guideEnds.clear();
    tellClaims(/* @__PURE__ */ new Set());
  };
  api.track(dispose);
  return dispose;
}

// src/web/group-web.ts
var ROOM_ATTRIBUTE = "data-group-room-id";
var ROW_KEY_ATTRIBUTE = "data-row-key";
var ROW_SELECTOR3 = `[${ROW_KEY_ATTRIBUTE}]`;
var RECENT_KEY = "recent-group:";
var COUNT_KEYS = ["group:", "pinned-group:"];
var PREFIX_ATTRIBUTE = "data-group-prefix";
var PREFIX_SELECTOR = `[${PREFIX_ATTRIBUTE}]`;
var MIRROR_PREFIX_ATTRIBUTE = "data-cxh-group-prefix";
var BRANCH_SELECTOR2 = "[data-thread-branch]";
var STATUS_ATTRIBUTE = "data-session-status";
var ICON_SELECTOR2 = "[data-harness-id], [data-role-avatar]";
var INDENT_PROPERTY = "--dsh-workspace-indent";
var LEVEL_PX = 24;
var GUIDE_GAP_PX = 10;
var SUMMARY_SELECTOR2 = "[data-thread-summary]";
var RING_SELECTOR = "[data-thread-ring]";
var WEB_PREFERENCES_KEY = "codexhost.web.preferences.v1:ui-workspace";
var FOLD_GROUP_MEMBERS_SETTING = "foldGroupMembers";
function foldGroupMembersOf(values) {
  return !(typeof values === "object" && values !== null && values[FOLD_GROUP_MEMBERS_SETTING] === false);
}
var GROUP_FOLDS_KEY = "codexhost.sidebar-thread-tree.web-group-folds.v1";
var MAX_REMEMBERED = 200;
var COUNT_PATTERN = /^(\d{1,4})(?:\s*(?:人|members?))?$/u;
function createThreadClaims() {
  let held = /* @__PURE__ */ new Set();
  const listeners = /* @__PURE__ */ new Set();
  return {
    current: () => held,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(threadIds) {
      held = new Set(threadIds);
      for (const listener of [...listeners]) listener();
    }
  };
}
function groupFoldLabels(chinese) {
  return {
    members: (total) => total === null ? chinese ? "\u6210\u5458\u4F1A\u8BDD" : "Member sessions" : chinese ? `${String(total)} \u4E2A\u6210\u5458\u4F1A\u8BDD` : `${String(total)} member session${total === 1 ? "" : "s"}`,
    running: (count) => chinese ? `${String(count)} \u8FD0\u884C\u4E2D` : `${String(count)} running`,
    waiting: (count) => chinese ? `${String(count)} \u5F85\u5904\u7406` : `${String(count)} waiting`,
    expandSummary: (name, summary) => chinese ? `${name}\uFF0C${summary}\uFF0C\u5C55\u5F00` : `${name}, ${summary}, expand`,
    expand: (total) => chinese ? `\u5C55\u5F00${total === null ? "" : ` ${String(total)} \u4E2A`}\u6210\u5458\u4F1A\u8BDD` : `Expand ${total === null ? "member sessions" : groupFoldLabels(false).members(total)}`,
    collapse: (total) => chinese ? `\u6536\u8D77${total === null ? "" : ` ${String(total)} \u4E2A`}\u6210\u5458\u4F1A\u8BDD` : `Collapse ${total === null ? "member sessions" : groupFoldLabels(false).members(total)}`
  };
}
function setAttribute2(element, name, value) {
  if (value === null) element.removeAttribute(name);
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}
function itemOf(list, node) {
  let current = node;
  while (current && current.parentElement !== list) current = current.parentElement;
  return current;
}
function groupName(row) {
  const span = row.querySelector(":scope > span[title]");
  const text = span?.textContent?.trim();
  const title = span?.getAttribute("title")?.trim();
  if (!text || !title) return null;
  return title === text || title.startsWith(`${text} \xB7 `) ? text : null;
}
function avatarsOf(row) {
  const slot = row.querySelector(":scope > span[title]")?.previousElementSibling;
  return slot?.querySelector('[aria-hidden="true"]') ? slot : null;
}
function shownNumbers(row) {
  const numbers = [];
  for (const element of row.querySelectorAll("*")) {
    if (element.childElementCount > 0) continue;
    const titled = element.closest("button, [title]");
    if (titled && row.contains(titled)) continue;
    const match = COUNT_PATTERN.exec(element.textContent?.trim() ?? "");
    if (match) numbers.push(Number(match[1]));
  }
  return numbers;
}
function activateWebGroups(api, options = {}) {
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  let disposed = false;
  let scheduled = false;
  let rafId;
  const folds = /* @__PURE__ */ new Map();
  const marks = /* @__PURE__ */ new Map();
  const { storage: settings } = api;
  const readsSettings = typeof settings?.get === "function" && typeof settings.onChange === "function";
  let enabled = readsSettings ? null : true;
  const warn = (message, error) => {
    if (!disposed && !api.signal.aborted) console.warn(message, error);
  };
  const local = (() => {
    try {
      return view.localStorage;
    } catch {
      return null;
    }
  })();
  const remembered = (() => {
    try {
      const saved = JSON.parse(local?.getItem(GROUP_FOLDS_KEY) ?? "[]");
      if (Array.isArray(saved))
        return new Set(saved.filter((id) => typeof id === "string" && id !== ""));
    } catch {
    }
    return /* @__PURE__ */ new Set();
  })();
  const revealed = /* @__PURE__ */ new Set();
  let revealedFor = null;
  const isExpanded = (roomId) => remembered.has(roomId) || revealed.has(roomId);
  const save = () => {
    try {
      local?.setItem(GROUP_FOLDS_KEY, JSON.stringify([...remembered].slice(-MAX_REMEMBERED)));
    } catch {
    }
  };
  const mirrors = watchMirrors(view, () => {
    schedule();
  });
  const resizeObserver = typeof view.ResizeObserver === "function" ? new view.ResizeObserver(() => {
    schedule();
  }) : null;
  const resized = /* @__PURE__ */ new Set();
  const setMark = (element, mark) => {
    const current = marks.get(element);
    if (current === mark) return;
    if (current) api.dom.unmark(element, current);
    if (mark) {
      api.dom.mark(element, mark);
      marks.set(element, mark);
    } else {
      marks.delete(element);
    }
  };
  const chineseLocale = () => /^zh\b/iu.test(root.documentElement.lang || view.navigator.language || "");
  const collapseStyle = (scope) => {
    const shown = (selector) => [...scope.querySelectorAll(selector)].some((element) => !element.closest(MOUNT_SELECTOR));
    const ring = shown(RING_SELECTOR);
    const summary = shown(SUMMARY_SELECTOR2);
    if (ring !== summary) return ring ? "ring" : "summary";
    try {
      const saved = JSON.parse(view.localStorage.getItem(WEB_PREFERENCES_KEY) ?? "null");
      const style = saved?.user?.threadTreeCollapseStyle;
      if (style === "ring") return "ring";
    } catch {
    }
    return "summary";
  };
  const membersOf = (list) => {
    const members = [];
    for (const prefix of list.querySelectorAll(PREFIX_SELECTOR)) {
      if (prefix.closest(MOUNT_SELECTOR)) continue;
      const name = prefix.getAttribute("title")?.trim() ?? "";
      const roomId = prefix.getAttribute(ROOM_ATTRIBUTE)?.trim() || null;
      const row = prefix.closest(ROW_SELECTOR3);
      const branch = row?.closest(BRANCH_SELECTOR2);
      const threadId = threadIdOfRowKey(row?.getAttribute(ROW_KEY_ATTRIBUTE) ?? null);
      if (!name && !roomId || !row || row.getAttribute("role") !== "treeitem") return null;
      if (!branch || !threadId || !list.contains(branch)) return null;
      if (branch.parentElement !== list || branch.querySelector(ROW_SELECTOR3) !== row) continue;
      const status = row.querySelector(`[${STATUS_ATTRIBUTE}]`)?.getAttribute(STATUS_ATTRIBUTE);
      members.push({ threadId, branch, row, status: status ?? null, roomId, name });
    }
    return members;
  };
  const totalOf = (rows, shown) => {
    const counts = /* @__PURE__ */ new Set();
    for (const row of rows) {
      const key = row.getAttribute(ROW_KEY_ATTRIBUTE) ?? "";
      if (!COUNT_KEYS.some((prefix) => key.startsWith(prefix))) continue;
      const numbers = shownNumbers(row);
      if (numbers.length > 1) return null;
      if (numbers[0] !== void 0) counts.add(numbers[0]);
    }
    const [total] = counts;
    return counts.size === 1 && total !== void 0 && total >= shown ? total : null;
  };
  const plan = () => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR);
    if (!scope) return [];
    const groupRows = [
      ...scope.querySelectorAll(`[${ROOM_ATTRIBUTE}]:not(${PREFIX_SELECTOR})`)
    ].filter((row) => !row.closest(MOUNT_SELECTOR));
    const rowsOfRoom = /* @__PURE__ */ new Map();
    const roomsNamed = /* @__PURE__ */ new Map();
    for (const row of groupRows) {
      const roomId = row.getAttribute(ROOM_ATTRIBUTE)?.trim() ?? "";
      const name = groupName(row);
      if (!roomId || name === null || row.getAttribute("role") !== "treeitem") return null;
      if (!row.getAttribute(ROW_KEY_ATTRIBUTE)) return null;
      let rows = rowsOfRoom.get(roomId);
      if (!rows) rowsOfRoom.set(roomId, rows = []);
      rows.push(row);
      let named = roomsNamed.get(name);
      if (!named) roomsNamed.set(name, named = /* @__PURE__ */ new Set());
      named.add(roomId);
    }
    const members = /* @__PURE__ */ new Map();
    const claimed = options.claims?.current() ?? /* @__PURE__ */ new Set();
    const rooms = [];
    for (const row of groupRows) {
      if (!row.getAttribute(ROW_KEY_ATTRIBUTE)?.startsWith(RECENT_KEY)) continue;
      const roomId = row.getAttribute(ROOM_ATTRIBUTE)?.trim() ?? "";
      const name = groupName(row) ?? "";
      const list = row.parentElement?.closest('[role="group"]');
      const item = list ? itemOf(list, row) : null;
      const avatars = avatarsOf(row);
      if (!list || !item || !avatars) return null;
      let listed = members.get(list);
      if (!listed) {
        const found = membersOf(list);
        if (!found) return null;
        members.set(list, listed = found);
      }
      const named = (roomsNamed.get(name)?.size ?? 0) === 1;
      const own = listed.filter(
        (member) => member.roomId !== null ? member.roomId === roomId : named && member.name === name
      );
      const folding = own.filter((member) => !claimed.has(member.threadId));
      if (folding.length === 0) continue;
      const byId = own.some((member) => member.roomId !== null);
      rooms.push({
        roomId,
        name,
        list,
        item,
        row,
        avatars,
        members: folding,
        open: folding.find((member) => member.row.getAttribute("aria-current") === "page")?.threadId ?? null,
        total: byId ? own.length : totalOf(rowsOfRoom.get(roomId) ?? [], own.length),
        running: own.filter((member) => member.status === "ongoing").length,
        waiting: own.filter((member) => member.status === "warning").length
      });
    }
    return rooms;
  };
  const renderMembers = (fold, room, mirrored) => {
    const container = fold.mount.container;
    let list = container.querySelector(":scope > .cxh-group-members");
    if (!list) {
      list = root.createElement("div");
      list.className = "cxh-group-members";
      list.setAttribute("role", "group");
    }
    setAttribute2(list, "aria-label", room.name);
    const base = room.list.style.getPropertyValue(INDENT_PROPERTY).trim();
    const indent = base ? `calc(${base} + ${String(LEVEL_PX)}px)` : null;
    const wrappers = /* @__PURE__ */ new Map();
    fold.natives = /* @__PURE__ */ new Map();
    for (const member of room.members) {
      mirrored.add(member.branch);
      fold.natives.set(member.threadId, member.branch);
      let wrapper = fold.wrappers.get(member.threadId);
      if (!wrapper) {
        wrapper = root.createElement("div");
        wrapper.className = "cxh-group-member";
        wrapper.dataset.thread = member.threadId;
      }
      const signature = `${mirrors.signature(member.branch)}:${indent ?? "pad"}`;
      if (wrapper.dataset.signature !== signature) {
        const copy = mirrorOf(member.branch);
        const row = copy.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
        for (const prefix of row?.querySelectorAll(PREFIX_SELECTOR) ?? []) {
          prefix.removeAttribute(PREFIX_ATTRIBUTE);
          prefix.setAttribute(MIRROR_PREFIX_ATTRIBUTE, "");
        }
        if (indent) copy.style.setProperty(INDENT_PROPERTY, indent);
        setAttribute2(wrapper, "data-indent", indent ? null : "pad");
        wrapper.replaceChildren(copy);
        wrapper.dataset.signature = signature;
      }
      wrappers.set(member.threadId, wrapper);
    }
    fold.wrappers = wrappers;
    const children = [...wrappers.values()];
    const current = [...list.children];
    if (current.length !== children.length || children.some((child, index) => current[index] !== child))
      list.replaceChildren(...children);
    if (container.firstElementChild !== list || container.childElementCount !== 1)
      container.replaceChildren(list);
  };
  const renderSummary = (fold, room, style) => {
    const container = fold.mount.container;
    fold.wrappers.clear();
    fold.natives.clear();
    if (style !== "summary") {
      if (container.childElementCount > 0) container.replaceChildren();
      return;
    }
    const chinese = chineseLocale();
    const labels = groupFoldLabels(chinese);
    const signature = JSON.stringify([chinese, room.name, room.total, room.running, room.waiting]);
    let summary = container.querySelector(":scope > .cxh-group-summary");
    if (!summary) {
      summary = root.createElement("button");
      summary.type = "button";
      summary.className = "cxh-group-summary";
      summary.setAttribute("aria-expanded", "false");
    }
    if (summary.dataset.signature !== signature) {
      const parts = [root.createTextNode(labels.members(room.total))];
      for (const [state, count, label] of [
        ["running", room.running, labels.running],
        ["waiting", room.waiting, labels.waiting]
      ]) {
        if (count === 0) continue;
        const span = root.createElement("span");
        span.setAttribute("data-cxh-activity", state);
        span.textContent = ` \xB7 ${label(count)}`;
        parts.push(span);
      }
      summary.replaceChildren(...parts);
      summary.setAttribute("aria-label", labels.expandSummary(room.name, summary.textContent ?? ""));
      summary.dataset.signature = signature;
    }
    if (container.firstElementChild !== summary || container.childElementCount !== 1)
      container.replaceChildren(summary);
  };
  const measure = (fold, room) => {
    const container = fold.mount.container;
    const name = room.row.querySelector(":scope > span[title]");
    if (!name || container.offsetParent === null) return;
    const box = layoutOffset(container);
    const px = (value) => `${String(Math.round(value * 2) / 2)}px`;
    const set = (element, property, value) => {
      if (element.style.getPropertyValue(property) !== value)
        element.style.setProperty(property, value);
    };
    set(container, "--cxh-group-title-x", px(layoutOffset(name).x - box.x));
    const stack = room.avatars.querySelector(':scope > [aria-hidden="true"]');
    const first = stack?.firstElementChild;
    const avatar = first instanceof view.HTMLElement ? first : stack ?? room.avatars;
    const avatarBox = layoutOffset(avatar);
    const slot = fold.arrowMount.container;
    set(slot, "--cxh-chevron-x", px(avatarBox.x - layoutOffset(room.avatars).x));
    set(slot, "--cxh-chevron-w", px(avatar.offsetWidth));
    if (fold.wrappers.size === 0) return;
    const axis = avatarBox.x - box.x + avatar.offsetWidth / 2 + 0.5;
    const avatarBottom = avatarBox.y - box.y + avatar.offsetHeight;
    set(container, "--cxh-group-axis", px(axis));
    let index = 0;
    for (const wrapper of fold.wrappers.values()) {
      const top = layoutOffset(wrapper).y - box.y;
      const icon = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`)?.querySelector(ICON_SELECTOR2);
      if (icon) {
        const iconBox = layoutOffset(icon);
        set(wrapper, "--cxh-icon-cy", px(iconBox.y - box.y - top + icon.offsetHeight / 2));
        set(wrapper, "--cxh-elbow-w", px(Math.max(4, iconBox.x - box.x - axis - 3)));
      }
      set(
        wrapper,
        "--cxh-stem-start",
        px(index === 0 ? Math.max(0, avatarBottom + GUIDE_GAP_PX - top) : 0)
      );
      index += 1;
    }
  };
  const toggle = (roomId, source) => {
    if (disposed || api.signal.aborted) return;
    const focused = root.activeElement !== null && source.contains(root.activeElement);
    if (isExpanded(roomId)) {
      remembered.delete(roomId);
      revealed.delete(roomId);
    } else {
      remembered.add(roomId);
    }
    save();
    apply();
    if (focused && !source.isConnected) folds.get(roomId)?.arrow.focus({ preventScroll: true });
  };
  const wireArrow = (fold) => {
    const arrow = fold.arrow;
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick"])
      arrow.addEventListener(type, (event) => event.stopPropagation(), { signal });
    arrow.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        toggle(fold.roomId, arrow);
      },
      { signal }
    );
    arrow.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle(fold.roomId, arrow);
      },
      { signal }
    );
  };
  const wire = (fold) => {
    const container = fold.mount.container;
    const signal = api.signal;
    for (const type of ["pointerdown", "mousedown", "dblclick", "dragstart"])
      container.addEventListener(type, (event) => event.stopPropagation(), { signal });
    const memberAt = (target) => {
      const wrapper = closestElement(target, ".cxh-group-member");
      const native = wrapper ? fold.natives.get(wrapper.dataset.thread ?? "") : void 0;
      return wrapper && native && container.contains(wrapper) ? { wrapper, native } : null;
    };
    container.addEventListener(
      "click",
      (event) => {
        const summary = closestElement(event.target, ".cxh-group-summary");
        if (summary && container.contains(summary)) {
          event.preventDefault();
          event.stopPropagation();
          toggle(fold.roomId, summary);
          return;
        }
        const member = memberAt(event.target);
        if (!member) return;
        event.preventDefault();
        event.stopPropagation();
        forwardPress(
          view,
          member.wrapper,
          member.wrapper.firstElementChild,
          member.native,
          event.target
        );
      },
      { signal }
    );
    container.addEventListener(
      "keydown",
      (event) => {
        const summary = closestElement(event.target, ".cxh-group-summary");
        if (!summary || !container.contains(summary)) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) toggle(fold.roomId, summary);
      },
      { signal }
    );
    container.addEventListener(
      "contextmenu",
      (event) => {
        const member = memberAt(event.target);
        if (!member) return;
        event.preventDefault();
        event.stopPropagation();
        forwardMenu(
          view,
          member.wrapper.firstElementChild,
          member.native,
          event.target,
          event.clientX,
          event.clientY
        );
      },
      { signal }
    );
  };
  const disposeFold = (fold) => {
    folds.delete(fold.roomId);
    fold.mount.dispose();
    fold.arrowMount.dispose();
  };
  const createFold = (room) => {
    const mount = api.dom.mount(room.item, "append");
    const arrowMount = mount ? api.dom.mount(room.avatars, "append") : void 0;
    if (!mount || !arrowMount) {
      mount?.dispose();
      return null;
    }
    mount.container.classList.add("cxh-group-fold");
    arrowMount.container.classList.add("cxh-group-toggle-mount");
    const arrow = root.createElement("button");
    arrow.type = "button";
    arrow.className = "cxh-group-toggle";
    const chevron = root.createElement("span");
    chevron.className = "cxh-group-chevron";
    chevron.setAttribute("aria-hidden", "true");
    arrow.append(chevron);
    arrowMount.container.append(arrow);
    const fold = {
      roomId: room.roomId,
      item: room.item,
      mount,
      avatars: room.avatars,
      arrowMount,
      arrow,
      wrappers: /* @__PURE__ */ new Map(),
      natives: /* @__PURE__ */ new Map()
    };
    wire(fold);
    wireArrow(fold);
    return fold;
  };
  const render = (rooms) => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR);
    const style = scope ? collapseStyle(scope) : "summary";
    const nextMarks = /* @__PURE__ */ new Map();
    const live = /* @__PURE__ */ new Set();
    const mirrored = /* @__PURE__ */ new Set();
    const open = rooms.find((room) => room.open !== null);
    if (!open) revealedFor = null;
    else if (open.open !== revealedFor) {
      revealedFor = open.open;
      if (!isExpanded(open.roomId)) revealed.add(open.roomId);
    }
    for (const room of rooms) {
      let fold = folds.get(room.roomId);
      if (fold && (fold.item !== room.item || fold.avatars !== room.avatars || !fold.mount.container.isConnected || !fold.arrowMount.container.isConnected)) {
        disposeFold(fold);
        fold = void 0;
      }
      if (!fold) {
        const created = createFold(room);
        if (!created) continue;
        folds.set(room.roomId, fold = created);
      }
      live.add(room.roomId);
      nextMarks.set(room.item, "group");
      nextMarks.set(room.avatars, "group-avatars");
      for (const member of room.members) nextMarks.set(member.branch, "grouped");
      const shown = isExpanded(room.roomId);
      setAttribute2(fold.mount.container, "data-expanded", String(shown));
      const labels = groupFoldLabels(chineseLocale());
      const label = shown ? labels.collapse(room.total) : labels.expand(room.total);
      setAttribute2(fold.arrow, "aria-expanded", String(shown));
      setAttribute2(fold.arrow, "aria-label", label);
      setAttribute2(fold.arrow, "title", label);
      if (shown) renderMembers(fold, room, mirrored);
      else renderSummary(fold, room, style);
      if (room.item.lastElementChild !== fold.mount.container)
        room.item.append(fold.mount.container);
      if (room.avatars.lastElementChild !== fold.arrowMount.container)
        room.avatars.append(fold.arrowMount.container);
      measure(fold, room);
    }
    for (const fold of [...folds.values()]) if (!live.has(fold.roomId)) disposeFold(fold);
    const watched = /* @__PURE__ */ new Set();
    for (const room of rooms) {
      const fold = folds.get(room.roomId);
      if (fold) watched.add(room.row).add(fold.mount.container);
    }
    for (const element of resized) {
      if (watched.has(element)) continue;
      resizeObserver?.unobserve(element);
      resized.delete(element);
    }
    for (const element of watched) {
      if (resized.has(element)) continue;
      resizeObserver?.observe(element);
      resized.add(element);
    }
    for (const element of [...marks.keys()]) if (!nextMarks.has(element)) setMark(element, null);
    for (const [element, mark] of nextMarks) setMark(element, mark);
    mirrors.release(mirrored);
  };
  const apply = () => {
    scheduled = false;
    rafId = void 0;
    if (disposed || api.signal.aborted) return;
    render(enabled === true ? plan() ?? [] : []);
  };
  const schedule = () => {
    if (disposed || scheduled) return;
    scheduled = true;
    if (typeof view.requestAnimationFrame === "function")
      rafId = view.requestAnimationFrame(apply);
    else queueMicrotask(apply);
  };
  const concerns = (mutation) => {
    const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
    if (!target || target.closest(MOUNT_SELECTOR)) return false;
    if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
      return false;
    const nodes = [...mutation.addedNodes, ...mutation.removedNodes];
    return !(mutation.type === "childList" && nodes.every((node) => node.nodeType === 1 && node.matches(MOUNT_SELECTOR)));
  };
  const sidebarObserver = createSidebarObserver(root, view, {
    attributeFilter: [
      ROW_KEY_ATTRIBUTE,
      ROOM_ATTRIBUTE,
      "data-group-prefix",
      "data-thread-branch",
      STATUS_ATTRIBUTE,
      "title",
      "role",
      "aria-current"
    ],
    onMutations(mutations, attached) {
      if (!disposed && attached && mutations.some(concerns)) schedule();
    },
    onSidebarChange() {
      if (!disposed) schedule();
    }
  });
  const langObserver = new view.MutationObserver(() => {
    if (!disposed) schedule();
  });
  langObserver.observe(root.documentElement, {
    attributes: true,
    attributeFilter: ["lang"],
    subtree: false
  });
  const stopClaims = options.claims?.subscribe(schedule);
  const setEnabled = (next) => {
    if (disposed || next === enabled) return;
    enabled = next;
    schedule();
  };
  let stopSettings;
  if (readsSettings && settings.get && settings.onChange) {
    let saved = false;
    try {
      stopSettings = settings.onChange((values) => {
        saved = true;
        setEnabled(foldGroupMembersOf(values));
      });
    } catch (error) {
      warn("codexhost could not watch the extension's settings", error);
    }
    const read = settings.get;
    new Promise((resolve) => resolve(read.call(settings))).then(
      (values) => {
        if (!saved) setEnabled(foldGroupMembersOf(values));
      },
      (error) => {
        warn("codexhost could not read the extension's settings", error);
        if (enabled === null) setEnabled(true);
      }
    );
  }
  schedule();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopClaims?.();
    try {
      stopSettings?.();
    } catch {
    }
    sidebarObserver.stop();
    langObserver.disconnect();
    resizeObserver?.disconnect();
    resized.clear();
    if (rafId !== void 0) view.cancelAnimationFrame?.(rafId);
    mirrors.dispose();
    for (const fold of [...folds.values()]) disposeFold(fold);
    if (!api.signal.aborted) for (const element of [...marks.keys()]) setMark(element, null);
    marks.clear();
  };
  api.track(dispose);
  return dispose;
}

// src/web/role-web.ts
var HIDE_ROLE_AVATARS_SETTING = "hideRoleAvatars";
var HIDE_ROLE_AVATARS_MARK = "hide-role-avatars";
var MOUNT_ATTRIBUTE3 = "data-cx-web-ext-mount";
var MOUNT_SELECTOR3 = `[${MOUNT_ATTRIBUTE3}]`;
var ROLE_AGENT_ATTRIBUTE = "data-cxh-role-agent";
var ICON_PX2 = 14;
function hideRoleAvatarsOf(values) {
  return typeof values === "object" && values !== null && values[HIDE_ROLE_AVATARS_SETTING] === true;
}
function tooltipHarnessName(avatar) {
  const raw = avatar.getAttribute("title") ?? avatar.getAttribute("aria-label") ?? "";
  const sep = raw.lastIndexOf(" \xB7 ");
  if (sep < 0) return null;
  const suffix = raw.slice(sep + 3).trim();
  return suffix ? suffix.toLowerCase() : null;
}
function activateWebRoleRows(api, options = {}) {
  const root = options.root ?? document;
  const view = root.defaultView ?? window;
  const { storage } = api;
  let disposed = false;
  let marked = false;
  let scheduled = false;
  let rafId;
  const harnessByThread = /* @__PURE__ */ new Map();
  const mounted = /* @__PURE__ */ new Map();
  const stops = [];
  const warn = (message, error) => {
    if (!disposed && !api.signal.aborted) console.warn(message, error);
  };
  const disposeEntry = (toggle, entry) => {
    mounted.delete(toggle);
    if (entry.mount) {
      try {
        entry.mount.dispose();
      } catch {
      }
    } else {
      entry.container.remove();
    }
  };
  const clearMounts = () => {
    for (const [toggle, entry] of [...mounted]) disposeEntry(toggle, entry);
  };
  const collectSamples = (scope) => {
    const byId = /* @__PURE__ */ new Map();
    const byName = /* @__PURE__ */ new Map();
    for (const icon of scope.querySelectorAll("[data-harness-id]")) {
      if (icon.closest(MOUNT_SELECTOR3)) continue;
      const id = icon.getAttribute("data-harness-id")?.trim();
      if (!id) continue;
      if (!byId.has(id)) byId.set(id, icon);
      const label = (icon.getAttribute("title") ?? icon.getAttribute("aria-label") ?? "").trim().toLowerCase();
      if (label && !byName.has(label)) byName.set(label, { id, element: icon });
    }
    return { byId, byName };
  };
  const threadIdOfRow = (row) => {
    const branchId = row.closest("[data-thread-branch]")?.getAttribute("data-thread-branch")?.trim();
    if (branchId) return branchId;
    return threadIdOfRowKey(
      row.getAttribute("data-row-key") ?? row.getAttribute("data-cxh-row-key")
    );
  };
  const fillIcon = (container, harnessId, sample) => {
    container.setAttribute(ROLE_AGENT_ATTRIBUTE, harnessId);
    if (sample) {
      const clone = sample.cloneNode(true);
      clone.removeAttribute("data-harness-id");
      clone.removeAttribute("role");
      clone.removeAttribute("aria-label");
      clone.removeAttribute("title");
      clone.setAttribute("aria-hidden", "true");
      container.replaceChildren(clone);
      return;
    }
    const described = api.harnesses?.describe(harnessId);
    const span = root.createElement("span");
    span.setAttribute("aria-hidden", "true");
    span.style.display = "inline-flex";
    span.style.width = `${String(ICON_PX2)}px`;
    span.style.height = `${String(ICON_PX2)}px`;
    span.style.flexShrink = "0";
    span.style.color = "inherit";
    const image = root.createElement("img");
    image.src = described?.icon ?? new URL(`harness-icons/${encodeURIComponent(harnessId)}`, root.baseURI).href;
    image.width = ICON_PX2;
    image.height = ICON_PX2;
    image.alt = "";
    image.draggable = false;
    span.append(image);
    container.replaceChildren(span);
  };
  const syncIcons = () => {
    scheduled = false;
    rafId = void 0;
    if (disposed || api.signal.aborted) return;
    if (!marked) {
      clearMounts();
      return;
    }
    const scope = sidebarObserver.current() ?? root.querySelector(SIDEBAR_REGION_SELECTOR) ?? root;
    const { byId, byName } = collectSamples(scope);
    const active = /* @__PURE__ */ new Set();
    for (const toggle of scope.querySelectorAll("[data-thread-icon-toggle]")) {
      const outerMount = toggle.closest(MOUNT_SELECTOR3);
      if (outerMount && outerMount.getAttribute(MOUNT_ATTRIBUTE3) !== api.id) continue;
      const row = toggle.closest(
        '[role="treeitem"]:is([data-row-key], [data-cxh-row-key]):not([data-group-room-id])'
      );
      if (!row || !row.querySelector("[data-role-badge]")) continue;
      const avatar = toggle.querySelector("[data-role-avatar]");
      if (!avatar) continue;
      const threadId = threadIdOfRow(row);
      let harnessId = threadId ? harnessByThread.get(threadId) : void 0;
      if (!harnessId) {
        const name = tooltipHarnessName(avatar);
        if (name) harnessId = byName.get(name)?.id;
      }
      if (!harnessId) continue;
      const sample = byId.get(harnessId);
      const isSampled = sample !== void 0;
      const existing = mounted.get(toggle);
      if (existing && existing.container.parentElement === toggle) {
        active.add(toggle);
        if (existing.harnessId !== harnessId || !existing.sampled && isSampled) {
          fillIcon(existing.container, harnessId, sample);
          existing.harnessId = harnessId;
          existing.sampled = isSampled;
        }
        continue;
      }
      if (existing) disposeEntry(toggle, existing);
      let mount = null;
      let container;
      if (outerMount) {
        container = root.createElement("span");
        toggle.append(container);
      } else {
        try {
          mount = api.dom.mount(toggle, "append") ?? null;
        } catch (error) {
          warn("codexhost could not mount the Role parent agent icon", error);
        }
        container = mount?.container;
      }
      if (!container) continue;
      fillIcon(container, harnessId, sample);
      mounted.set(toggle, { mount, container, harnessId, sampled: isSampled });
      active.add(toggle);
    }
    for (const [toggle, entry] of [...mounted]) {
      if (!active.has(toggle) || !toggle.isConnected) disposeEntry(toggle, entry);
    }
  };
  const schedule = () => {
    if (disposed || scheduled) return;
    scheduled = true;
    if (typeof view.requestAnimationFrame === "function")
      rafId = view.requestAnimationFrame(syncIcons);
    else queueMicrotask(syncIcons);
  };
  const cancelScheduled = () => {
    if (!scheduled) return;
    scheduled = false;
    if (rafId !== void 0) {
      view.cancelAnimationFrame?.(rafId);
      rafId = void 0;
    }
  };
  const apply = (hide) => {
    if (disposed || api.signal.aborted) return;
    if (hide !== marked) {
      marked = hide;
      if (hide) api.dom.mark(root.documentElement, HIDE_ROLE_AVATARS_MARK);
      else api.dom.unmark(root.documentElement, HIDE_ROLE_AVATARS_MARK);
    }
    if (!hide) {
      sidebarObserver.stop();
      cancelScheduled();
      clearMounts();
    } else {
      sidebarObserver.start();
      schedule();
    }
  };
  const isOwnMutation = (mutation) => {
    if (mutation.type === "attributes" && mutation.attributeName?.startsWith("data-cx-"))
      return true;
    const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
    if (target?.closest(`[${ROLE_AGENT_ATTRIBUTE}]`)) return true;
    if (mutation.type === "childList" && [...mutation.addedNodes, ...mutation.removedNodes].every(
      (node) => node.nodeType === 1 && (node.matches(MOUNT_SELECTOR3) || node.hasAttribute(ROLE_AGENT_ATTRIBUTE))
    )) {
      return true;
    }
    return false;
  };
  const touchesRoleFallback = (mutation) => {
    const target = mutation.target.nodeType === 1 ? mutation.target : mutation.target.parentElement;
    if (target?.closest("[data-thread-branch], [data-thread-icon-toggle], [data-harness-id]"))
      return true;
    if (mutation.type === "attributes")
      return mutation.attributeName !== "title" && mutation.attributeName !== "data-cx-region";
    return [...mutation.addedNodes, ...mutation.removedNodes].some(
      (node) => node.nodeType === 1 && (node.matches(
        "[data-thread-branch], [data-thread-icon-toggle], [data-harness-id], [data-role-avatar], [data-role-badge]"
      ) || node.querySelector(
        "[data-thread-icon-toggle], [data-harness-id], [data-role-avatar]"
      ) !== null)
    );
  };
  const sidebarObserver = createSidebarObserver(root, view, {
    active: false,
    attributeFilter: ["data-role-avatar", "data-role-badge", "data-harness-id", "title"],
    onMutations(mutations, attached) {
      if (disposed || !marked) return;
      if (mutations.some((m) => !isOwnMutation(m) && (attached || touchesRoleFallback(m))))
        schedule();
    },
    onSidebarChange() {
      if (!disposed && marked) schedule();
    }
  });
  if (typeof api.threads?.watchTree === "function") {
    try {
      stops.push(
        api.threads.watchTree((tree) => {
          harnessByThread.clear();
          const nodes = tree?.nodes;
          if (nodes && typeof nodes === "object") {
            for (const [id, info] of Object.entries(nodes)) {
              if (typeof info?.harnessId === "string" && info.harnessId.trim())
                harnessByThread.set(id, info.harnessId.trim());
            }
          }
          if (marked) schedule();
        })
      );
    } catch (error) {
      warn("codexhost could not report the Thread tree for Role icons", error);
    }
  }
  if (typeof storage?.get === "function" && typeof storage.onChange === "function") {
    let saved = false;
    try {
      stops.push(
        storage.onChange((values) => {
          saved = true;
          apply(hideRoleAvatarsOf(values));
        })
      );
    } catch (error) {
      warn("codexhost could not watch the extension's settings", error);
    }
    const read = storage.get;
    new Promise((resolve) => resolve(read.call(storage))).then(
      (values) => {
        if (!saved) apply(hideRoleAvatarsOf(values));
      },
      (error) => {
        warn("codexhost could not read the extension's settings", error);
        if (!saved) apply(false);
      }
    );
  } else {
    apply(false);
  }
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    sidebarObserver.stop();
    cancelScheduled();
    for (const stop of stops.splice(0)) {
      try {
        stop();
      } catch {
      }
    }
    clearMounts();
    if (!api.signal.aborted && marked) api.dom.unmark(root.documentElement, HIDE_ROLE_AVATARS_MARK);
    marked = false;
  };
  api.track(dispose);
  return dispose;
}

// src/web/index.ts
function activate(api) {
  const claims = createThreadClaims();
  const stops = [
    activateWebHandoffs(api, { onClaims: claims.publish }),
    activateWebGroups(api, { claims }),
    activateWebPath(api),
    activateWebRoleRows(api)
  ];
  return () => {
    for (const stop of stops) stop();
  };
}
export {
  activate
};
