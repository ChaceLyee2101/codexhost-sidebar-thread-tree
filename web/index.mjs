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
var MAX_VISIBLE_MIDDLE_HANDOFFS = 2;
var MAX_HANDOFF_PILL_DOTS = 8;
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
function isChildInTree(tree, threadId) {
  const parents = tree?.parents;
  if (!isRecord(parents) || !Object.hasOwn(parents, threadId)) return false;
  const parent = parents[threadId];
  return typeof parent === "string" && parent.trim().length > 0;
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
  const hostLinks = hostLinksOfTree(tree);
  const hostTargets = /* @__PURE__ */ new Set();
  const sourceOf = /* @__PURE__ */ new Map();
  for (const link of hostLinks) {
    hostTargets.add(link.target);
    sourceOf.set(link.target, link.source);
  }
  const links = [...hostLinks];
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
      if (isChildInTree(tree, target) || isChildInTree(tree, source)) continue;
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
function handoffChains(links, include) {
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
var RAIL_ELBOW_PX = 10.5;
var RAIL_GAP_PX = 6;
var RAIL_MIN_GAP_PX = 3;
var RAIL_MIN_ELBOW_PX = 4;
function handoffRail(iconLeft, minX = 1) {
  let gap = RAIL_GAP_PX;
  let x = iconLeft - gap - RAIL_ELBOW_PX;
  if (x < minX) {
    gap = Math.max(RAIL_MIN_GAP_PX, iconLeft - minX - RAIL_ELBOW_PX);
    x = Math.max(minX, iconLeft - gap - RAIL_ELBOW_PX);
  }
  const width = Math.max(RAIL_MIN_ELBOW_PX, iconLeft - gap - x);
  return { x: Math.round(x * 2) / 2, width: Math.round(width * 2) / 2 };
}
function handoffChainKey(chain) {
  return chain[chain.length - 1] ?? "";
}
function isHandoffChainFoldable(length) {
  return length > MAX_VISIBLE_MIDDLE_HANDOFFS + 2;
}
function handoffPillDots(states) {
  if (states.length <= MAX_HANDOFF_PILL_DOTS) {
    return { dots: [...states], overflow: 0 };
  }
  const picked = /* @__PURE__ */ new Set();
  for (const target of ["waiting", "running", "idle"]) {
    for (let index = 0; index < states.length && picked.size < MAX_HANDOFF_PILL_DOTS; index += 1) {
      if (states[index] === target) picked.add(index);
    }
  }
  const dots = [...picked].sort((left, right) => left - right).map((index) => states[index] ?? "idle");
  return { dots, overflow: states.length - MAX_HANDOFF_PILL_DOTS };
}
function handoffFoldTooltip(items) {
  return items.map(({ title, agent }) => {
    const cleanTitle = title.trim();
    const cleanAgent = agent.trim();
    if (cleanTitle && cleanAgent && cleanTitle !== cleanAgent)
      return `${cleanTitle} \xB7 ${cleanAgent}`;
    return cleanTitle || cleanAgent;
  }).filter(Boolean).join("\n");
}
function handoffFoldLabel(count, chinese) {
  return chinese ? `+${String(count)} \u4E2A\u4F1A\u8BDD` : `+${String(count)} Threads`;
}
function handoffCollapseLabel(chinese) {
  return chinese ? "\u6536\u8D77" : "Collapse";
}
function handoffCollapseTooltip(count, chinese) {
  return chinese ? `\u6536\u8D77 ${String(count)} \u4E2A\u4F1A\u8BDD` : `Collapse ${String(count)} Threads`;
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

// src/web/handoff-web.ts
var BRANCH_SELECTOR = "[data-thread-branch]";
var ROW_SELECTOR = "[data-row-key]";
var ICON_SELECTOR = "[data-harness-id]";
var TITLE_SELECTOR = "[data-session-title]";
var SUMMARY_SELECTOR = "[data-thread-summary]";
var LEADING_SLOT_SELECTOR = '[data-slot="sidebar.session.row.leading"]';
var MOUNT_ATTRIBUTE = "data-cx-web-ext-mount";
var MOUNT_SELECTOR = `[${MOUNT_ATTRIBUTE}]`;
var SIDEBAR_REGION_SELECTOR2 = '[data-cx-region="sidebar"]';
var MIRROR_KEY_ATTRIBUTE = "data-cxh-row-key";
var GROUP_CLASS = "cxh-handoff";
var UNIT_CLASS = "cxh-handoff-unit";
var FOLD_CLASS = "cxh-handoff-fold";
var FOLD_ATTRIBUTE = "data-cxh-handoff-fold";
var RAIL_ATTRIBUTE = "data-handoff";
var DRAWN_STATE_ATTRIBUTE = "data-cxh-thread-status";
var ROW_GAP_PX = 2;
var ICON_PX = 14;
var MAX_ANCESTRY = 64;
function closestElement(target, selector) {
  const node = target;
  const element = node?.nodeType === 1 ? node : node?.parentElement ?? null;
  return element?.closest(selector) ?? null;
}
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
function topAncestorOf(parents, threadId) {
  if (!threadId || !parents || !isRecord2(parents)) return threadId;
  const seen = /* @__PURE__ */ new Set([threadId]);
  let current = threadId;
  for (let steps = 0; steps < MAX_ANCESTRY; steps += 1) {
    if (!Object.hasOwn(parents, current)) break;
    const parent = parents[current];
    if (typeof parent !== "string" || !parent.trim() || seen.has(parent)) break;
    seen.add(parent);
    current = parent;
  }
  return current;
}
function setAttribute(element, name, value) {
  if (value === null) element.removeAttribute(name);
  else if (element.getAttribute(name) !== value) element.setAttribute(name, value);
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
  const mirrors = /* @__PURE__ */ new Map();
  const marks = /* @__PURE__ */ new Map();
  const resizeObserver = typeof view.ResizeObserver === "function" ? new view.ResizeObserver(() => {
    scheduleApply();
  }) : null;
  const observedHosts = /* @__PURE__ */ new Set();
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
  const externalLinks = /* @__PURE__ */ new Map();
  let handoffs = EMPTY_MERGED_HANDOFFS;
  let busy = /* @__PURE__ */ new Map();
  let activeThreadId = null;
  const expandedChains = /* @__PURE__ */ new Set();
  const autoExpandedChains = /* @__PURE__ */ new Map();
  const openThread = (threadId) => {
    void api.navigate?.openThread(threadId).catch((error) => {
      if (!api.signal.aborted) console.warn("codexhost could not open the Thread", error);
    });
  };
  let nextMirrorId = 0;
  const mirrorSignature = (native) => {
    let mirror = mirrors.get(native);
    if (!mirror) {
      const state = {
        id: nextMirrorId += 1,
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
            state.version += 1;
            scheduleApply();
            return;
          }
        })
      };
      state.observer.observe(native, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true
      });
      mirrors.set(native, state);
      mirror = state;
    }
    return `${String(mirror.id)}.${String(mirror.version)}`;
  };
  const nativeBranches = () => {
    const scope = root.querySelector(SIDEBAR_REGION_SELECTOR2) ?? root;
    const lists = /* @__PURE__ */ new Map();
    for (const branch of scope.querySelectorAll(BRANCH_SELECTOR)) {
      if (branch.closest(MOUNT_SELECTOR)) continue;
      const list = branch.parentElement;
      if (!list || list.closest(BRANCH_SELECTOR)) continue;
      const row = branch.querySelector(ROW_SELECTOR);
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
      `${ROW_SELECTOR}[data-thread-depth="0"]`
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
  const counterpart = (wrapper, native, target) => {
    const copy = wrapper.firstElementChild;
    if (!copy) return null;
    const path = pathFrom(copy, target);
    return path ? follow(native, path) : null;
  };
  const unitOf = (group, wrapper) => group.units.find((unit) => group.wrappers.get(unit.threadId) === wrapper);
  const groupOf = (container) => {
    for (const group of groups.values()) if (group.mount.container === container) return group;
    return void 0;
  };
  const menuAt = (row, x, y) => {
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
  };
  const toggleHandoff = (chainKey, container) => {
    if (disposed || api.signal.aborted) return;
    const focused = root.activeElement !== null && container.contains(root.activeElement) && closestElement(root.activeElement, `[${FOLD_ATTRIBUTE}]`) !== null;
    if (expandedChains.has(chainKey)) expandedChains.delete(chainKey);
    else expandedChains.add(chainKey);
    apply();
    if (focused) {
      const button = container.querySelector(`[${FOLD_ATTRIBUTE}]`);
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
        const target = event.target;
        const menu = closestElement(target, '[aria-haspopup="menu"]');
        if (menu && wrapper.contains(menu)) {
          const row = counterpart(wrapper, unit.native, menu)?.closest(ROW_SELECTOR);
          const rect = menu.getBoundingClientRect();
          if (row) menuAt(row, rect.left, rect.bottom);
          return;
        }
        const native = counterpart(wrapper, unit.native, target);
        if (native instanceof view.HTMLElement) native.click();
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
        const row = counterpart(wrapper, unit.native, event.target)?.closest(
          ROW_SELECTOR
        );
        if (row) menuAt(row, event.clientX, event.clientY);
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
  const measure = (group) => {
    const container = group.mount.container;
    if (container.offsetHeight === 0) return;
    const firstWrapper = container.querySelector(`.${UNIT_CLASS}`);
    const sampleRow = group.mode === "root" ? group.host.querySelector(ROW_SELECTOR) : firstWrapper?.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
    const icon = sampleRow?.querySelector(ICON_SELECTOR) ?? [
      ...sampleRow?.querySelectorAll(
        "[data-thread-icon-toggle], [data-role-avatar], [data-group-prefix], [data-role-badge]"
      ) ?? []
    ].find(
      (candidate) => candidate.offsetWidth > 0 && candidate.offsetHeight > 0 && view.getComputedStyle(candidate).visibility !== "hidden"
    ) ?? sampleRow;
    if (!sampleRow || !icon) return;
    const box = layoutOffset(container);
    const rowTop = layoutOffset(sampleRow).y;
    const iconBox = layoutOffset(icon);
    let clip = Number.NEGATIVE_INFINITY;
    for (let node = container.parentElement; node; node = node.parentElement) {
      const style = view.getComputedStyle(node);
      if (style.overflowX === "visible" && style.overflow === "visible") continue;
      clip = layoutOffset(node).x + node.clientLeft;
      break;
    }
    const iconLeft = iconBox.x - box.x;
    const minX = Number.isFinite(clip) ? clip - box.x + 1 : iconLeft - 30;
    const rail = handoffRail(iconLeft, minX);
    const iconCenter = iconBox.y + icon.offsetHeight / 2;
    const set = (element, name, value) => {
      if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
    };
    const px = (value) => `${String(Math.round(value * 2) / 2)}px`;
    set(container, "--cxh-rail-x", `${String(rail.x)}px`);
    set(container, "--cxh-rail-w", `${String(rail.width)}px`);
    set(container, "--cxh-icon-left", px(Math.max(0, iconLeft)));
    set(container, "--cxh-icon-cy", px(iconCenter - rowTop));
    if (group.mode === "root") set(container, "--cxh-rail-head", px(Math.max(0, box.y - iconCenter)));
    for (const wrapper of group.wrappers.values()) {
      const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
      const own = row?.querySelector(ICON_SELECTOR) ?? row;
      if (own)
        set(
          wrapper,
          "--cxh-icon-cy",
          px(layoutOffset(own).y + own.offsetHeight / 2 - layoutOffset(wrapper).y)
        );
    }
  };
  const listIds = /* @__PURE__ */ new WeakMap();
  let nextListId = 0;
  const listKey = (list) => {
    let id = listIds.get(list);
    if (id === void 0) listIds.set(list, id = String(nextListId += 1));
    return id;
  };
  const renderFold = (group) => {
    const fold = group.fold;
    if (!fold) {
      group.foldWrapper = null;
      return null;
    }
    const chinese = chineseLocale();
    const signature = JSON.stringify([fold.chainKey, fold.expanded, chinese, fold.items]);
    let wrapper = group.foldWrapper;
    if (!wrapper) {
      wrapper = root.createElement("div");
      wrapper.className = FOLD_CLASS;
      const button = root.createElement("button");
      button.type = "button";
      button.className = "cxh-handoff-pill";
      wrapper.append(button);
      group.foldWrapper = wrapper;
    }
    if (wrapper.dataset.signature !== signature) {
      wrapper.setAttribute("data-expanded", String(fold.expanded));
      const button = wrapper.firstElementChild;
      button.setAttribute(FOLD_ATTRIBUTE, fold.chainKey);
      button.setAttribute("aria-expanded", String(fold.expanded));
      if (fold.expanded) {
        button.title = handoffCollapseTooltip(fold.items.length, chinese);
        const label = root.createElement("span");
        label.className = "cxh-handoff-pill-label";
        label.textContent = handoffCollapseLabel(chinese);
        const arrow = root.createElement("span");
        arrow.className = "cxh-handoff-pill-chevron";
        arrow.setAttribute("aria-hidden", "true");
        button.replaceChildren(label, arrow);
      } else {
        button.title = handoffFoldTooltip(fold.items);
        const { dots, overflow } = handoffPillDots(fold.items.map((item) => item.dot));
        const dotsEl = root.createElement("span");
        dotsEl.className = "cxh-handoff-dots";
        dotsEl.setAttribute("aria-hidden", "true");
        let runningIndex = 0;
        for (const state of dots) {
          const dot = root.createElement("span");
          dot.className = "cxh-handoff-dot";
          dot.setAttribute("data-dot-state", state);
          if (state === "running") {
            dot.style.setProperty("--cxh-dot-i", String(runningIndex));
            runningIndex += 1;
          }
          dotsEl.append(dot);
        }
        if (overflow > 0) {
          const more = root.createElement("span");
          more.className = "cxh-handoff-dots-more";
          more.setAttribute("data-overflow", String(overflow));
          more.textContent = `+${String(overflow)}`;
          dotsEl.append(more);
        }
        const label = root.createElement("span");
        label.className = "cxh-handoff-pill-label";
        label.textContent = handoffFoldLabel(fold.items.length, chinese);
        const arrow = root.createElement("span");
        arrow.className = "cxh-handoff-pill-chevron";
        arrow.setAttribute("aria-hidden", "true");
        button.replaceChildren(dotsEl, label, arrow);
      }
      wrapper.dataset.signature = signature;
    }
    return wrapper;
  };
  const renderUnits = (group, info, mirrored) => {
    const container = group.mount.container;
    const count = group.units.length;
    const wrappers = [];
    const next = /* @__PURE__ */ new Map();
    group.units.forEach((unit, index) => {
      let wrapper = group.wrappers.get(unit.threadId);
      if (!wrapper) {
        wrapper = root.createElement("div");
        wrapper.className = UNIT_CLASS;
      }
      const place = index === 0 && group.mode === "virtual" ? "first" : index === count - 1 ? "last" : "middle";
      if (wrapper.getAttribute(RAIL_ATTRIBUTE) !== place)
        wrapper.setAttribute(RAIL_ATTRIBUTE, place);
      let signature;
      if (unit.native) {
        mirrored.add(unit.native);
        signature = `mirror:${mirrorSignature(unit.native)}`;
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
        const row = wrapper.querySelector(`[${MIRROR_KEY_ATTRIBUTE}]`);
        if (row) {
          const open = unit.threadId === activeThreadId;
          setAttribute(row, "aria-selected", String(open));
          setAttribute(row, "aria-current", open ? "page" : null);
          setAttribute(row, DRAWN_STATE_ATTRIBUTE, busy.get(unit.threadId) ?? null);
        }
      }
      wrapper.dataset.signature = signature;
      wrappers.push(wrapper);
      next.set(unit.threadId, wrapper);
    });
    group.wrappers = next;
    const foldEl = renderFold(group);
    const children = foldEl ? group.mode === "root" ? [foldEl, ...wrappers] : wrappers.length > 0 ? [wrappers[0], foldEl, ...wrappers.slice(1)] : [foldEl] : wrappers;
    const current = [...container.children];
    if (current.length !== children.length || children.some((child, index) => current[index] !== child))
      container.replaceChildren(...children);
    const gap = `${String(ROW_GAP_PX)}px`;
    if (container.style.getPropertyValue("--cxh-gap") !== gap)
      container.style.setProperty("--cxh-gap", gap);
  };
  const dotStateOf = (threadId, native) => {
    const state = busy.get(threadId);
    if (state === "running" || state === "waiting") return state;
    if (native) {
      if (native.querySelector('[data-session-status="warning"]')) return "waiting";
      if (native.querySelector('[data-session-status="ongoing"]')) return "running";
    }
    return "idle";
  };
  const foldItemOf = (threadId, native, info) => {
    const described = info(threadId);
    const agentId = native?.querySelector(ICON_SELECTOR)?.getAttribute("data-harness-id")?.trim() || described?.agent || "codex";
    const agent = api.harnesses?.describe(agentId)?.name ?? (agentId === "codex" ? "Codex" : agentId);
    const title = native?.querySelector(TITLE_SELECTOR)?.textContent?.trim() || described?.title?.trim() || agent;
    return { threadId, title, agent, dot: dotStateOf(threadId, native) };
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
    const activeRootId = topAncestorOf(latestTree?.parents, activeThreadId);
    const chains = handoffChains(handoffs.links, () => true);
    const nextMarks = /* @__PURE__ */ new Map();
    const liveGroups = /* @__PURE__ */ new Set();
    const mirrored = /* @__PURE__ */ new Set();
    const hosts = /* @__PURE__ */ new Set();
    const seenFoldKeys = /* @__PURE__ */ new Set();
    for (const [list, entries] of lists) {
      const position = /* @__PURE__ */ new Map();
      const branchOf = /* @__PURE__ */ new Map();
      entries.forEach(({ branch, threadId }, index) => {
        if (branchOf.has(threadId)) return;
        branchOf.set(threadId, branch);
        position.set(threadId, index);
      });
      for (const chain of chains) {
        const present = chain.filter((threadId) => branchOf.has(threadId));
        if (present.length === 0) continue;
        const drawable = chain.filter((threadId) => {
          if (branchOf.has(threadId)) return true;
          const described = info(threadId);
          return described?.archived !== true && (Boolean(described?.title) || corroborated.has(threadId));
        });
        if (drawable.length < 2) continue;
        const topmost = present.reduce(
          (best, threadId) => (position.get(threadId) ?? 0) < (position.get(best) ?? 0) ? threadId : best
        );
        const head = drawable[0] ?? topmost;
        const mode = topmost === head ? "root" : "virtual";
        const host = branchOf.get(topmost);
        if (!host) continue;
        const key = `${listKey(list)}\0${head}`;
        liveGroups.add(key);
        hosts.add(host);
        let visibleIds = drawable;
        let fold = null;
        if (isHandoffChainFoldable(drawable.length)) {
          const chainKey = handoffChainKey(drawable);
          const middle = drawable.slice(1, -1);
          if (!seenFoldKeys.has(chainKey)) {
            seenFoldKeys.add(chainKey);
            const openInMiddle = (activeThreadId !== null && middle.includes(activeThreadId) ? activeThreadId : null) ?? (activeRootId !== null && middle.includes(activeRootId) ? activeRootId : null) ?? middle.find(
              (threadId) => Boolean(branchOf.get(threadId)?.querySelector('[aria-current="page"]'))
            ) ?? null;
            if (openInMiddle !== null) {
              if (autoExpandedChains.get(chainKey) !== openInMiddle) {
                autoExpandedChains.set(chainKey, openInMiddle);
                expandedChains.add(chainKey);
              }
            } else {
              autoExpandedChains.delete(chainKey);
            }
          }
          const expanded = expandedChains.has(chainKey);
          fold = {
            chainKey,
            expanded,
            items: middle.map((threadId) => foldItemOf(threadId, branchOf.get(threadId) ?? null, info))
          };
          if (!expanded) {
            const first = drawable[0];
            const last = drawable[drawable.length - 1];
            visibleIds = first && last ? [first, last] : drawable;
          }
        }
        const units = (mode === "root" ? visibleIds.slice(1) : visibleIds).map(
          (threadId) => ({
            threadId,
            native: branchOf.get(threadId) ?? null
          })
        );
        for (const threadId of present) {
          const branch = branchOf.get(threadId);
          if (!branch) continue;
          if (branch === host) {
            if (mode === "virtual") nextMarks.set(branch, "anchor");
          } else {
            nextMarks.set(branch, "hidden");
          }
        }
        let group = groups.get(key);
        if (group && (group.host !== host || group.mode !== mode || !group.mount.container.isConnected)) {
          disposeGroup(key);
          group = void 0;
        }
        if (!group) {
          const mount = api.dom.mount(host, "append");
          if (!mount) continue;
          mount.container.classList.add(GROUP_CLASS);
          mount.container.setAttribute("role", "group");
          mount.container.setAttribute("data-mode", mode);
          wire(mount.container);
          group = {
            key,
            host,
            mode,
            mount,
            wrappers: /* @__PURE__ */ new Map(),
            units,
            foldWrapper: null,
            fold
          };
          groups.set(key, group);
        }
        group.units = units;
        group.fold = fold;
        renderUnits(group, info, mirrored);
        if (host.lastElementChild !== group.mount.container) host.append(group.mount.container);
      }
    }
    for (const key of [...groups.keys()]) if (!liveGroups.has(key)) disposeGroup(key);
    for (const [element, mark] of nextMarks) setMark(element, mark);
    for (const element of [...marks.keys()]) if (!nextMarks.has(element)) setMark(element, null);
    for (const [native, mirror] of mirrors) {
      if (mirrored.has(native)) continue;
      mirror.observer.disconnect();
      mirrors.delete(native);
    }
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
  const touchesSidebarFallback = (mutation, target) => target.closest(SIDEBAR_REGION_SELECTOR2) !== null || [...mutation.addedNodes, ...mutation.removedNodes].some(
    (node) => node.nodeType === 1 && (node.matches(SIDEBAR_REGION_SELECTOR2) || node.querySelector(`${SIDEBAR_REGION_SELECTOR2}, ${BRANCH_SELECTOR}`) !== null)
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
  const syncHandoffs = () => {
    if (disposed) return;
    const next = mergeHandoffs(latestTree, externalLinks.values());
    const nextBusy = busyThreads(next);
    if (sameHandoffs(
      { links: next.links, threads: next.threads },
      { links: handoffs.links, threads: handoffs.threads }
    ) && JSON.stringify(next.corroborated) === JSON.stringify(handoffs.corroborated) && JSON.stringify([...nextBusy]) === JSON.stringify([...busy]))
      return;
    handoffs = next;
    busy = nextBusy;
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
    for (const mirror of mirrors.values()) mirror.observer.disconnect();
    mirrors.clear();
    for (const key of [...groups.keys()]) disposeGroup(key);
    if (!api.signal.aborted) for (const element of [...marks.keys()]) setMark(element, null);
    marks.clear();
  };
  api.track(dispose);
  return dispose;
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

// src/web/path-web.ts
var BRANCH_ATTRIBUTE = "data-thread-branch";
var GUIDE_ATTRIBUTE = "data-thread-guide";
var GUIDE_GROUP_SELECTOR = `[role="group"][${GUIDE_ATTRIBUTE}]`;
var MOUNT_ATTRIBUTE2 = "data-cx-web-ext-mount";
var MOUNT_SELECTOR2 = `[${MOUNT_ATTRIBUTE2}]`;
var SIDEBAR_REGION_SELECTOR3 = '[data-cx-region="sidebar"]';
var MIRROR_PLACE_ATTRIBUTE = "data-cxh-path";
var MIRROR_TONE_ATTRIBUTE = "data-cxh-tone";
var WEB_ACCENT = "var(--dsw-alias-state-business-primary, #0285ff)";
var MAX_ANCESTRY2 = 64;
var PLACE_MARKS = { group: "path", pass: "path-pass", turn: "path-turn" };
var TONE_MARKS = { dim: "tone-dim", full: "tone-full" };
function parentBranch(branch) {
  const group = branch.parentElement;
  const parent = group?.parentElement;
  if (!group || !parent || group.getAttribute("role") !== "group") return null;
  return parent.hasAttribute(BRANCH_ATTRIBUTE) ? parent : null;
}
function wayFrom(branch) {
  const way = /* @__PURE__ */ new Map();
  for (let current = branch, parent = parentBranch(current); parent; ) {
    const group = current.parentElement;
    if (group?.hasAttribute(GUIDE_ATTRIBUTE)) {
      way.set(group, "group");
      for (let above = current.previousElementSibling; above; above = above.previousElementSibling)
        if (above.hasAttribute(BRANCH_ATTRIBUTE)) way.set(above, "pass");
      way.set(current, "turn");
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
    for (let parent = parentOf(threadId); parent !== void 0 && !way.includes(parent) && way.length <= MAX_ANCESTRY2; parent = parentOf(parent))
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
    return [...top.querySelectorAll(GUIDE_GROUP_SELECTOR)].filter(
      (group) => group.closest(MOUNT_SELECTOR2) === mount
    );
  };
  const apply = () => {
    scheduled = false;
    rafId = void 0;
    if (disposed || api.signal.aborted) return;
    const way = /* @__PURE__ */ new Map();
    const toned = /* @__PURE__ */ new Map();
    if (openThreadId !== null && palette) {
      const scope = root.querySelector(SIDEBAR_REGION_SELECTOR3) ?? root;
      const branches = [...scope.querySelectorAll(`[${BRANCH_ATTRIBUTE}]`)].filter((branch) => {
        const mount = branch.closest(MOUNT_SELECTOR2);
        return !mount || mount.getAttribute(MOUNT_ATTRIBUTE2) === api.id;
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
    if (elementOf(mutation.target)?.closest(SIDEBAR_REGION_SELECTOR3)) return true;
    return [...mutation.addedNodes, ...mutation.removedNodes].some(
      (node) => node.nodeType === 1 && (node.matches(`[${BRANCH_ATTRIBUTE}], ${SIDEBAR_REGION_SELECTOR3}`) || node.querySelector(`[${BRANCH_ATTRIBUTE}]`) !== null)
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
  const stops = [activateWebHandoffs(api), activateWebPath(api), activateWebRoleRows(api)];
  return () => {
    for (const stop of stops) stop();
  };
}
export {
  activate
};
