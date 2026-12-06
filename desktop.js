(() => {
  // src/unread-tracker.ts
  function createUnreadTracker(watch, changed) {
    let wanted = /* @__PURE__ */ new Set();
    let shown = /* @__PURE__ */ new Map();
    let newest = null;
    let reporting = null;
    const stop = (entry) => {
      try {
        entry?.stop();
      } catch {
      }
    };
    function publish(next) {
      if (next.size === shown.size && [...next].every(([id, v]) => shown.get(id) === v)) return;
      shown = next;
      changed(next);
    }
    function clear() {
      const a = newest, b = reporting;
      newest = null;
      reporting = null;
      wanted.clear();
      stop(a);
      if (b !== a) stop(b);
      publish(/* @__PURE__ */ new Map());
    }
    return {
      clear,
      set(ids) {
        if (!watch) return;
        const next = new Set(ids);
        if (next.size === wanted.size && [...next].every((id) => wanted.has(id))) return;
        if (!next.size) {
          clear();
          return;
        }
        wanted = next;
        const previous = newest;
        newest = null;
        if (previous !== reporting) stop(previous);
        publish(new Map([...shown].filter(([id]) => wanted.has(id))));
        const entry = { stop: () => {
        } };
        newest = entry;
        try {
          const release = watch([...next].sort(), (values) => {
            if (entry !== newest && entry !== reporting) return;
            const known = /* @__PURE__ */ new Map();
            for (const [id, value] of Object.entries(values))
              if (wanted.has(id) && typeof value === "boolean") known.set(id, value);
            if (entry !== reporting) {
              if (!known.size) return;
              const old = reporting;
              reporting = entry;
              stop(old);
            }
            publish(known);
          });
          if (entry === newest || entry === reporting) entry.stop = release;
          else release();
        } catch {
          if (newest === entry) newest = null;
          if (reporting === entry) reporting = null;
          if (!reporting) publish(/* @__PURE__ */ new Map());
        }
      }
    };
  }

  // src/delegation.ts
  var NO_DELEGATION_TIME = -1;
  function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }
  function delegationTimesOfTree(tree) {
    const times = /* @__PURE__ */ new Map();
    const delegations = tree?.delegations;
    if (!tree || !isRecord(delegations) || !isRecord(tree.parents)) return times;
    for (const [threadId, entry] of Object.entries(delegations)) {
      if (!Object.hasOwn(tree.parents, threadId) || !isRecord(entry)) continue;
      const at = entry.createdAtMs;
      if (typeof at === "number" && Number.isFinite(at) && at >= 0) times.set(threadId, at);
    }
    return times;
  }
  function delegationOrder(times, threadId) {
    return times.get(threadId) ?? NO_DELEGATION_TIME;
  }

  // src/ssh-tree.ts
  function remoteTreeFromSnapshot(hostId, tree) {
    const nodes = tree.nodes;
    const parents = /* @__PURE__ */ new Map();
    const children = /* @__PURE__ */ new Map();
    for (const [child, parent] of Object.entries(tree.parents)) {
      const node = nodes[child], owner = nodes[parent];
      if (!node || !owner || node.archived || owner.archived) continue;
      parents.set(child, parent);
      const siblings = children.get(parent);
      if (siblings) siblings.push(child);
      else children.set(parent, [child]);
    }
    return { hostId, parents, children, times: delegationTimesOfTree(tree), nodes };
  }
  var rawId = (id) => id?.replace(/^local:/u, "") ?? "";
  var prefix = "sidebar-ssh-history:";
  var remoteThreadKey = (host, id) => prefix + JSON.stringify([host, id]);
  var isRemoteThreadKey = (id) => id.startsWith(prefix);
  function matchesRemoteThreadRow(row, host, id) {
    const el = row.element;
    return row.isConnected() && !row.isLocal && row.hostId === host && rawId(row.threadId) === id && el.getAttribute("data-app-action-sidebar-thread-host-id") === host && rawId(el.getAttribute("data-app-action-sidebar-thread-id")) === id;
  }
  function projectRemoteTree(remoteTree, observed, usable) {
    const { hostId, nodes } = remoteTree;
    const lists = /* @__PURE__ */ new Map();
    const pinned = /* @__PURE__ */ new Set();
    for (const row of observed) {
      const id = rawId(row.threadId);
      if (!remoteTree.parents.has(id) && !remoteTree.children.has(id) || !matchesRemoteThreadRow(row, hostId, id))
        continue;
      const list = row.element.closest('[role="listitem"]')?.parentElement;
      if (!list) continue;
      if (row.element.getAttribute("data-app-action-sidebar-thread-pinned") === "true")
        pinned.add(id);
      let rows = lists.get(list);
      if (!rows) lists.set(list, rows = /* @__PURE__ */ new Map());
      rows.set(id, rows.has(id) || !usable(row) ? null : row);
    }
    const parents = {};
    const rawIds = /* @__PURE__ */ new Map();
    const mounted = [];
    const keys = (id) => remoteThreadKey(hostId, id);
    for (const rows of lists.values()) {
      let add = function(id) {
        const key = keys(id);
        rawIds.set(key, id);
        const row = rows.get(id);
        if (row && !added.has(id)) {
          mounted.push({ threadId: key, element: row.element });
          added.add(id);
        }
        return key;
      };
      const queue = [...rows.keys()].filter(
        (id) => rows.get(id) && !remoteTree.parents.has(id) && remoteTree.children.has(id)
      );
      const added = /* @__PURE__ */ new Set();
      for (let i = 0; i < queue.length; i++) {
        const parent = queue[i];
        for (const child of remoteTree.children.get(parent) ?? []) {
          const row = rows.get(child);
          if (row === null || pinned.has(child)) continue;
          const node = nodes[child];
          if (!node || !row && !node.title && node.status === "unknown") continue;
          const parentKey = add(parent);
          parents[add(child)] = parentKey;
          queue.push(child);
        }
      }
    }
    return { parents, mounted, rawIds };
  }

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
  function isRecord2(value) {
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
    if (!tree || !isRecord2(handoffs)) return [];
    const links = [];
    for (const target of Object.keys(handoffs).sort()) {
      const entry = handoffs[target];
      if (!nonEmpty(target, 256) || !isRecord2(entry)) continue;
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
    if (!isRecord2(parents) || !Object.hasOwn(parents, threadId)) return void 0;
    const parent = parents[threadId];
    return typeof parent === "string" && parent.trim().length > 0 ? parent : void 0;
  }
  function sameLevel(tree, left, right) {
    return parentInTree(tree, left) === parentInTree(tree, right);
  }
  function isArchivedInTree(tree, threadId) {
    const nodes = tree?.nodes;
    if (!isRecord2(nodes) || !Object.hasOwn(nodes, threadId)) return false;
    const node = nodes[threadId];
    return isRecord2(node) && node.archived === true;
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
        if (!Array.isArray(snapshot.links) || !isRecord2(endpoints)) continue;
        for (const entry of snapshot.links) {
          if (!isLinkThreadId(entry.target) || !isLinkThreadId(entry.source) || entry.target === entry.source || !isLinkTimestamp(entry.createdAtMs))
            continue;
          if (!Object.hasOwn(endpoints, entry.source) || !Object.hasOwn(endpoints, entry.target))
            continue;
          const sourceEndpoint = endpoints[entry.source];
          const targetEndpoint = endpoints[entry.target];
          if (!isRecord2(sourceEndpoint) || !isRecord2(targetEndpoint)) continue;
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
        if (isRecord2(endpoints) && Object.hasOwn(endpoints, threadId) && isRecord2(endpoints[threadId]))
          return endpoints[threadId];
      }
      return void 0;
    };
    for (const threadId of [...handoffMembers(links)].sort()) {
      const node = isRecord2(nodes) && Object.hasOwn(nodes, threadId) ? nodes[threadId] : void 0;
      const winning = winningEndpoints.get(threadId)?.endpoint;
      const fallbackEndpoint = winning ?? anySnapshotEndpoint(threadId);
      if (isRecord2(fallbackEndpoint)) corroborated.push(threadId);
      if (isRecord2(node)) {
        threadEntries.push([threadId, infoOfNode(node)]);
        const status = treeStatus(node.status);
        if (status) statusEntries.push([threadId, status]);
      } else if (isRecord2(fallbackEndpoint)) {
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

  // src/motion.ts
  var SIDEBAR_TREE_MOTION_ATTRIBUTE = "data-codexhost-sidebar-tree-motion";
  var ROW_FADE_MS = 100;
  var ROW_GLIDE_MS = 300;
  var ROW_GLIDE_EASING = "cubic-bezier(0.19, 1, 0.22, 1)";
  var SCROLL_SELECTOR = "[data-app-action-sidebar-scroll]";
  var ROW_KEY_ATTRIBUTE = "data-codexhost-sidebar-tree-key";
  var ROW_SELECTOR = `[${ROW_KEY_ATTRIBUTE}^="row:"], [${ROW_KEY_ATTRIBUTE}^="summary:"]`;
  var TOGGLE_ATTRIBUTE = "data-codexhost-sidebar-tree-toggle";
  var CHEVRON_SELECTOR = ":scope > .cxh-tree-chevron";
  var INHERITED_PROPERTIES = [
    "--cxh-icon-left",
    "--cxh-indent",
    "--cxh-row-h",
    "--cxh-row-radius",
    "--cxh-row-pad-end",
    "--cxh-title-gap",
    "--cxh-title-size",
    "--cxh-title-line",
    "--cxh-title-weight",
    "--cxh-title-color",
    "--cxh-summary-start",
    "font-family",
    "color"
  ];
  function isExpanded(toggle) {
    return toggle.getAttribute("aria-expanded") === "true";
  }
  function ownerRowKey(key) {
    return key.startsWith("summary:") ? `row:${key.slice("summary:".length)}` : null;
  }
  var movements = /* @__PURE__ */ new Map();
  var exits = /* @__PURE__ */ new Set();
  function intersects(rect, viewport) {
    return rect.height > 0 && rect.bottom > viewport.top && rect.top < viewport.bottom && rect.right > viewport.left && rect.left < viewport.right;
  }
  function collectBlocks(element, view, out) {
    if (!(element instanceof view.HTMLElement) || element.hasAttribute(SIDEBAR_TREE_MOTION_ATTRIBUTE))
      return;
    if (view.getComputedStyle(element).display === "contents") {
      for (const child of element.children) collectBlocks(child, view, out);
      return;
    }
    out.set(element, element.getBoundingClientRect());
  }
  function captureSidebarThreadTreeMotion(item, changing = /* @__PURE__ */ new Map()) {
    const view = item.ownerDocument.defaultView;
    const viewport = item.closest(SCROLL_SELECTOR);
    if (!view || !viewport || typeof item.animate !== "function" || view.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
      return null;
    const bounds = viewport.getBoundingClientRect();
    const rows = /* @__PURE__ */ new Map();
    for (const element of item.querySelectorAll(ROW_SELECTOR)) {
      const key = element.getAttribute(ROW_KEY_ATTRIBUTE);
      if (!key) continue;
      const rect = element.getBoundingClientRect();
      let clone = null;
      if (intersects(rect, bounds)) {
        clone = element.cloneNode(true);
        for (const attribute of [...clone.attributes]) {
          const name = attribute.name;
          if (name.startsWith("data-") || name.startsWith("aria-") || name === "tabindex" || name === "role")
            clone.removeAttribute(name);
        }
        clone.inert = true;
        const style = view.getComputedStyle(element);
        for (const name of INHERITED_PROPERTIES)
          clone.style.setProperty(name, style.getPropertyValue(name));
        clone.style.opacity = style.opacity;
      }
      rows.set(key, { rect, clone });
    }
    const blocks = /* @__PURE__ */ new Map();
    for (let node = item; node && node !== viewport; node = node.parentElement) {
      for (let sibling = node.nextElementSibling; sibling; sibling = sibling.nextElementSibling)
        collectBlocks(sibling, view, blocks);
    }
    const toggles = new Map(changing);
    for (const toggle of item.querySelectorAll(`[${TOGGLE_ATTRIBUTE}]`)) {
      const threadId = toggle.getAttribute(TOGGLE_ATTRIBUTE);
      if (threadId) toggles.set(threadId, isExpanded(toggle));
    }
    return { item, viewport, rows, blocks, toggles };
  }
  function move(element, keyframes, duration, easing = "ease-out") {
    const animation = element.animate(keyframes, { duration, easing });
    movements.set(element, animation);
    animation.onfinish = () => {
      if (movements.get(element) === animation) movements.delete(element);
      animation.cancel();
    };
  }
  function glide(element, from, to) {
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (dx === 0 && dy === 0) return;
    move(
      element,
      [
        { transform: `translate(${String(dx)}px, ${String(dy)}px)` },
        { transform: "translate(0, 0)" }
      ],
      ROW_GLIDE_MS,
      ROW_GLIDE_EASING
    );
  }
  function turn(chevron2, expanded) {
    move(
      chevron2,
      [{ transform: `rotate(${expanded ? "-90deg" : "90deg"})` }, { transform: "none" }],
      ROW_GLIDE_MS,
      ROW_GLIDE_EASING
    );
  }
  function clips(overflow) {
    return overflow !== "" && overflow !== "visible";
  }
  function visibleArea(item, viewport, bounds) {
    const view = item.ownerDocument.defaultView;
    let left = bounds.left + viewport.clientLeft;
    let top = bounds.top + viewport.clientTop;
    let right = left + viewport.clientWidth;
    let bottom = top + viewport.clientHeight;
    for (let node = item.parentElement; view && node && node !== viewport; node = node.parentElement) {
      const style = view.getComputedStyle(node);
      if (!clips(style.overflowX) && !clips(style.overflowY)) continue;
      const rect = node.getBoundingClientRect();
      left = Math.max(left, rect.left);
      top = Math.max(top, rect.top);
      right = Math.min(right, rect.right);
      bottom = Math.min(bottom, rect.bottom);
    }
    return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
  }
  function cancelSidebarThreadTreeMotion() {
    for (const animation of movements.values()) {
      animation.onfinish = null;
      animation.cancel();
    }
    movements.clear();
    for (const overlay of exits) overlay.remove();
    exits.clear();
  }
  function playSidebarThreadTreeMotion(motion, mountOverlay) {
    const { item, viewport, rows, blocks, toggles } = motion;
    cancelSidebarThreadTreeMotion();
    if (!viewport.isConnected) return;
    const bounds = viewport.getBoundingClientRect();
    const present = /* @__PURE__ */ new Set();
    if (item.isConnected) {
      for (const element of item.querySelectorAll(ROW_SELECTOR)) {
        const key = element.getAttribute(ROW_KEY_ATTRIBUTE);
        if (!key) continue;
        present.add(key);
        const rect = element.getBoundingClientRect();
        const before = rows.get(key);
        if (!intersects(rect, bounds) && (!before || !intersects(before.rect, bounds))) continue;
        if (before) glide(element, before.rect, rect);
        else if (!rows.has(ownerRowKey(key) ?? ""))
          move(element, [{ opacity: 0 }, { opacity: 1 }], ROW_FADE_MS);
      }
      for (const toggle of item.querySelectorAll(`[${TOGGLE_ATTRIBUTE}]`)) {
        const expanded = isExpanded(toggle);
        const was = toggles.get(toggle.getAttribute(TOGGLE_ATTRIBUTE) ?? "");
        const chevron2 = toggle.querySelector(CHEVRON_SELECTOR);
        if (chevron2 && was !== void 0 && was !== expanded) turn(chevron2, expanded);
      }
    }
    for (const [element, before] of blocks) {
      if (!element.isConnected) continue;
      const rect = element.getBoundingClientRect();
      if (intersects(rect, bounds) || intersects(before, bounds)) glide(element, before, rect);
    }
    const leaving = [...rows].filter(
      ([key, row]) => !present.has(key) && row.clone !== null && !present.has(ownerRowKey(key) ?? "")
    );
    if (leaving.length === 0) return;
    const area = visibleArea(item.isConnected ? item : viewport, viewport, bounds);
    const ownerDocument = viewport.ownerDocument;
    const overlay = ownerDocument.createElement("div");
    overlay.setAttribute(SIDEBAR_TREE_MOTION_ATTRIBUTE, "");
    overlay.setAttribute("aria-hidden", "true");
    overlay.inert = true;
    Object.assign(overlay.style, {
      position: "absolute",
      left: "0px",
      top: "0px",
      width: `${String(area.width)}px`,
      height: `${String(area.height)}px`,
      overflow: "clip",
      pointerEvents: "none",
      zIndex: "2",
      contain: "strict"
    });
    if (mountOverlay) mountOverlay(overlay, viewport);
    else viewport.append(overlay);
    const placed = overlay.getBoundingClientRect();
    const left = area.left - placed.left;
    const top = area.top - placed.top;
    overlay.style.left = `${String(left)}px`;
    overlay.style.top = `${String(top)}px`;
    const originLeft = area.left;
    const originTop = area.top;
    exits.add(overlay);
    let remaining = leaving.length;
    for (const [, row] of leaving) {
      const clone = row.clone;
      Object.assign(clone.style, {
        position: "absolute",
        margin: "0",
        transform: "none",
        boxSizing: "border-box",
        left: `${String(row.rect.left - originLeft)}px`,
        top: `${String(row.rect.top - originTop)}px`,
        width: `${String(row.rect.width)}px`,
        height: `${String(row.rect.height)}px`
      });
      overlay.append(clone);
      const animation = clone.animate([{ opacity: clone.style.opacity || "1" }, { opacity: 0 }], {
        duration: ROW_FADE_MS,
        easing: "ease-out",
        fill: "forwards"
      });
      animation.onfinish = () => {
        remaining -= 1;
        if (remaining > 0) return;
        overlay.remove();
        exits.delete(overlay);
      };
    }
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

  // src/tree.ts
  var STATUS_PRIORITY = {
    pending: 0,
    running: 1,
    unknown: 2,
    idle: 3
  };
  function mostUrgentSidebarThreadStatus(statuses) {
    let result = "idle";
    for (const status of statuses) {
      if (STATUS_PRIORITY[status] < STATUS_PRIORITY[result]) result = status;
    }
    return result;
  }
  var SIDEBAR_THREAD_TREE_MAX_INDENT_DEPTH = 3;
  var MAX_ANCESTRY = 64;
  function indexSidebarThreadTree(parents, threads) {
    const ancestry = (threadId) => {
      const seen = /* @__PURE__ */ new Set([threadId]);
      let depth = 0;
      for (let current = Object.hasOwn(parents, threadId) ? parents[threadId] : void 0; current !== void 0; current = Object.hasOwn(parents, current) ? parents[current] : void 0) {
        if (seen.has(current) || depth >= MAX_ANCESTRY) return null;
        seen.add(current);
        depth += 1;
      }
      return depth;
    };
    const depths = /* @__PURE__ */ new Map();
    const parentOf = (threadId) => {
      if (!Object.hasOwn(parents, threadId) || parents[threadId] === void 0) return void 0;
      let depth = depths.get(threadId);
      if (depth === void 0) depths.set(threadId, depth = ancestry(threadId) ?? -1);
      return depth < 0 ? void 0 : parents[threadId];
    };
    const showable = (threadId) => {
      const thread = threads.get(threadId);
      return thread !== void 0 && !thread.archived && thread.deleted !== true;
    };
    const childrenOf = /* @__PURE__ */ new Map();
    for (const childId of Object.keys(parents)) {
      const parentId = parentOf(childId);
      if (parentId === void 0 || !showable(childId)) continue;
      let siblings = childrenOf.get(parentId);
      if (!siblings) childrenOf.set(parentId, siblings = []);
      siblings.push(childId);
    }
    for (const siblings of childrenOf.values()) {
      siblings.sort(
        (left, right) => (threads.get(right)?.order ?? 0) - (threads.get(left)?.order ?? 0) || (left < right ? -1 : left > right ? 1 : 0)
      );
    }
    const scopeOf = (threadId) => {
      const parentId = parentOf(threadId);
      return parentId !== void 0 && showable(parentId) ? parentId : void 0;
    };
    return { parentOf, showable, childrenOf, scopeOf };
  }
  function sidebarThreadTreeHandoffChains(input) {
    const { showable, scopeOf } = indexSidebarThreadTree(input.parents, input.threads);
    return handoffChains(input.handoffs, showable, scopeOf);
  }
  function sidebarThreadTreeBranchesBelow(input, threadId) {
    const { childrenOf } = indexSidebarThreadTree(input.parents, input.threads);
    const branches = [];
    const visit = (parentId) => {
      for (const childId of childrenOf.get(parentId) ?? []) {
        if (!childrenOf.get(childId)?.length) continue;
        branches.push(childId);
        visit(childId);
      }
    };
    visit(threadId);
    return branches;
  }
  function sidebarThreadTreeWay(input, threadId) {
    const { parentOf, showable } = indexSidebarThreadTree(input.parents, input.threads);
    if (!showable(threadId)) return [];
    const way = [threadId];
    for (let parentId = parentOf(threadId); parentId !== void 0 && showable(parentId); ) {
      way.push(parentId);
      parentId = parentOf(parentId);
    }
    return way;
  }
  function planSidebarThreadTree(input) {
    const { threads } = input;
    const { parentOf, showable, childrenOf, scopeOf } = indexSidebarThreadTree(
      input.parents,
      threads
    );
    const unreadOf = (threadId) => {
      const thread = threads.get(threadId);
      return thread?.unread === true && thread.status !== "running" && thread.status !== "pending";
    };
    const topOf = (threadId) => {
      let current = threadId;
      for (let parentId = parentOf(current); parentId !== void 0; parentId = parentOf(current)) {
        if (!showable(current) || !showable(parentId)) break;
        current = parentId;
      }
      return current;
    };
    const foldExpanded = (chain) => input.handoffExpanded?.(handoffChainKey(chain)) === true;
    const foldOf = (chain, older) => {
      let running = 0;
      let pending = 0;
      let unread = 0;
      for (const threadId of chain.slice(1)) {
        const status = threads.get(threadId)?.status ?? "idle";
        if (status === "running") running += 1;
        else if (status === "pending") pending += 1;
        if (unreadOf(threadId)) unread += 1;
      }
      const children = { pending: 0, running: 0 };
      for (const { activity } of older) {
        children.pending += activity.pending;
        children.running += activity.running;
      }
      return {
        chainKey: handoffChainKey(chain),
        expanded: foldExpanded(chain),
        count: chain.length - 1,
        running,
        pending,
        unread,
        children
      };
    };
    const chains = handoffChains(input.handoffs ?? [], showable, scopeOf);
    const chainOfChild = /* @__PURE__ */ new Map();
    for (const chain of chains) {
      const [newest] = chain;
      if (newest === void 0 || scopeOf(newest) === void 0) continue;
      for (const threadId of chain) chainOfChild.set(threadId, chain);
    }
    const walk = (parentId, depth, emit, out) => {
      let count = 0;
      let unread = 0;
      const statuses = [];
      let firstPending;
      let firstUnread;
      const visit = (childId, show, handedOff = false) => {
        const status = threads.get(childId)?.status ?? "idle";
        const childUnread = unreadOf(childId);
        const expanded = input.expanded(childId);
        const node = {
          threadId: childId,
          depth,
          status,
          unread: childUnread,
          descendants: 0,
          expanded,
          rollup: "idle",
          activity: { running: 0, pending: 0, unread: 0 },
          ...handedOff ? { handedOff: true } : {}
        };
        if (show) out.push(node);
        const below = walk(childId, depth + 1, show && expanded, out);
        node.descendants = below.count;
        node.rollup = mostUrgentSidebarThreadStatus(below.statuses);
        node.activity = activityOf(below);
        count += 1 + below.count;
        unread += Number(childUnread) + below.unread;
        statuses.push(status, ...below.statuses);
        firstPending ??= status === "pending" ? childId : below.firstPending;
        firstUnread ??= childUnread ? childId : below.firstUnread;
        return node;
      };
      const placedChains = /* @__PURE__ */ new Set();
      for (const childId of childrenOf.get(parentId) ?? []) {
        const chain = chainOfChild.get(childId);
        if (!chain) {
          visit(childId, emit);
          continue;
        }
        if (placedChains.has(chain)) continue;
        placedChains.add(chain);
        const [newest, ...older] = chain;
        if (newest === void 0) continue;
        const head = visit(newest, emit);
        const shown = emit && foldExpanded(chain);
        head.handoffFold = foldOf(
          chain,
          older.map((threadId) => visit(threadId, shown, true))
        );
      }
      return { count, statuses, unread, firstPending, firstUnread };
    };
    const trees = /* @__PURE__ */ new Map();
    const treeOf = (rootId) => {
      let tree = trees.get(rootId);
      if (!tree) {
        const nodes = [];
        const expanded = input.expanded(rootId);
        const below = walk(rootId, 1, expanded, nodes);
        tree = {
          threadId: rootId,
          status: threads.get(rootId)?.status ?? "idle",
          unread: unreadOf(rootId),
          descendants: below.count,
          expanded,
          rollup: mostUrgentSidebarThreadStatus(below.statuses),
          activity: activityOf(below),
          nodes
        };
        trees.set(rootId, tree);
      }
      return tree;
    };
    const groups = /* @__PURE__ */ new Map();
    for (const chain of chains) {
      const [newest] = chain;
      if (newest === void 0 || scopeOf(newest) !== void 0) continue;
      const units = chain.map(treeOf);
      const group = { units, fold: foldOf(chain, units.slice(1)) };
      for (const unit of group.units) groups.set(unit.threadId, group);
    }
    const plans = /* @__PURE__ */ new Map();
    const placed = /* @__PURE__ */ new Set();
    for (const row of input.rows) {
      const rootId = topOf(row.threadId);
      const handoff = showable(rootId) ? groups.get(rootId) : void 0;
      const head = handoff?.units[0];
      if (handoff && head) {
        const group2 = `${row.list}\0${head.threadId}`;
        if (placed.has(group2)) {
          plans.set(row.key, { kind: "hidden", rootId: head.threadId });
          continue;
        }
        placed.add(group2);
        plans.set(row.key, {
          kind: row.threadId === head.threadId ? "root" : "virtual",
          tree: head,
          handoff: handoff.units.slice(1),
          handoffFold: handoff.fold
        });
        continue;
      }
      const tree = showable(rootId) ? treeOf(rootId) : null;
      if (!tree || tree.descendants === 0) {
        plans.set(row.key, { kind: "plain" });
        continue;
      }
      const group = `${row.list}\0${rootId}`;
      if (placed.has(group)) {
        plans.set(row.key, { kind: "hidden", rootId });
        continue;
      }
      placed.add(group);
      plans.set(row.key, { kind: row.threadId === rootId ? "root" : "virtual", tree });
    }
    return plans;
  }
  function activityOf(below) {
    let running = 0;
    let pending = 0;
    for (const status of below.statuses) {
      if (status === "running") running += 1;
      else if (status === "pending") pending += 1;
    }
    return {
      running,
      pending,
      unread: below.unread,
      ...below.firstPending === void 0 ? {} : { firstPending: below.firstPending },
      ...below.firstUnread === void 0 ? {} : { firstUnread: below.firstUnread }
    };
  }

  // src/dom.ts
  var SIDEBAR_TREE_TOGGLE_CLASS = "cxh-tree-toggle";
  var SIDEBAR_TREE_CHEVRON_CLASS = "cxh-tree-chevron";
  var SIDEBAR_TREE_SUMMARY_LINE_CLASS = "cxh-tree-summary-line";
  var SIDEBAR_TREE_SUMMARY_CLASS = "cxh-tree-summary";
  var SIDEBAR_TREE_SUMMARY_PART_CLASS = "cxh-tree-summary-part";
  var SIDEBAR_TREE_SUMMARY_EXPAND_CLASS = "cxh-tree-summary-expand";
  var SIDEBAR_TREE_SUMMARY_JUMP_CLASS = "cxh-tree-summary-jump";
  var SIDEBAR_TREE_CHILDREN_CLASS = "cxh-tree-children";
  var SIDEBAR_TREE_BRANCH_CLASS = "cxh-tree-branch";
  var SIDEBAR_TREE_ROW_CLASS = "cxh-tree-row";
  var SIDEBAR_TREE_IDENTITY_CLASS = "cxh-tree-identity";
  var SIDEBAR_TREE_TITLE_CLASS = "cxh-tree-title";
  var SIDEBAR_TREE_STATUS_CLASS = "cxh-tree-status";
  var SIDEBAR_TREE_VIRTUAL_CLASS = "cxh-tree-virtual";
  var SIDEBAR_TREE_ACTIONS_CLASS = "cxh-tree-actions";
  var SIDEBAR_TREE_ACTION_CLASS = "cxh-tree-action";
  var SIDEBAR_TREE_HANDOFF_CLASS = "cxh-tree-handoff";
  var SIDEBAR_TREE_HANDOFF_FOLD_CLASS = "cxh-tree-handoff-fold";
  var SIDEBAR_TREE_HANDOFF_SUMMARY_CLASS = "cxh-tree-handoff-summary";
  var SIDEBAR_TREE_INDENT_PX = 24;
  var SIDEBAR_TREE_ICON_PX = 14;
  var SIDEBAR_TREE_TOGGLE_ATTRIBUTE = "data-codexhost-sidebar-tree-toggle";
  var SIDEBAR_TREE_EXPAND_ATTRIBUTE = "data-codexhost-sidebar-tree-expand";
  var SIDEBAR_TREE_JUMP_ATTRIBUTE = "data-codexhost-sidebar-tree-jump";
  var SIDEBAR_TREE_SUMMARY_ATTRIBUTE = "data-codexhost-sidebar-tree-summary";
  var SIDEBAR_TREE_CHILDREN_ATTRIBUTE = "data-codexhost-sidebar-tree-children";
  var SIDEBAR_TREE_VIRTUAL_ATTRIBUTE = "data-codexhost-sidebar-tree-virtual";
  var SIDEBAR_TREE_NODE_ATTRIBUTE = "data-codexhost-sidebar-tree-node";
  var SIDEBAR_TREE_ACTION_ATTRIBUTE = "data-codexhost-sidebar-tree-action";
  var SIDEBAR_TREE_MENU_ATTRIBUTE = "data-codexhost-sidebar-tree-menu";
  var SIDEBAR_TREE_KEY_ATTRIBUTE = "data-codexhost-sidebar-tree-key";
  var SIDEBAR_TREE_HANDOFF_ATTRIBUTE = "data-codexhost-sidebar-tree-handoff";
  var SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE = "data-handoff-fold";
  var SIDEBAR_TREE_HANDED_OFF_ATTRIBUTE = "data-handed-off";
  var SIDEBAR_TREE_PATH_ATTRIBUTE = "data-path";
  var SIDEBAR_TREE_TONE_ATTRIBUTE = "data-tone";
  var SIDEBAR_TREE_COLORS_ATTRIBUTE = "data-codexhost-sidebar-tree-colors";
  var SIDEBAR_TREE_OWNED_SELECTOR = [
    SIDEBAR_TREE_TOGGLE_ATTRIBUTE,
    SIDEBAR_TREE_SUMMARY_ATTRIBUTE,
    SIDEBAR_TREE_CHILDREN_ATTRIBUTE,
    SIDEBAR_TREE_VIRTUAL_ATTRIBUTE,
    SIDEBAR_TREE_HANDOFF_ATTRIBUTE,
    SIDEBAR_TREE_MOTION_ATTRIBUTE,
    SIDEBAR_TREE_COLORS_ATTRIBUTE
  ].map((name) => `[${name}]`).join(", ");
  var SVG_NAMESPACE = "http://www.w3.org/2000/svg";
  var PRESENTATION_ATTRIBUTE = "data-codexhost-sidebar-tree-presentation";
  var NATIVE_ROW_SELECTOR = "[data-app-action-sidebar-thread-row]";
  var NATIVE_ROW_BUTTON_SELECTOR = "[data-interactive-row-button]";
  var NATIVE_ACTION_SELECTOR = "button[aria-label]:not([data-interactive-row-button])";
  var NATIVE_TITLE_SELECTOR = "[data-thread-title]";
  var AGENT_ICON_SELECTOR = "[data-codexhost-sidebar-agent-icon]";
  var ACTIVE_ATTRIBUTE = "data-app-action-sidebar-thread-active";
  var SELECTED_ATTRIBUTE = "data-app-action-sidebar-thread-selected";
  var CYCLE_ITEM_ATTRIBUTE = "data-sidebar-cycle-item";
  var DEFAULT_METRICS = {
    iconLeft: 32,
    titleLeft: 54,
    rowHeight: 30,
    radius: "10px",
    padEnd: 5,
    gap: 0,
    titleSize: "14px",
    titleLine: "20px",
    titleWeight: "inherit",
    titleColor: "inherit"
  };
  var metricsByList = /* @__PURE__ */ new WeakMap();
  var measuredInPass = /* @__PURE__ */ new WeakMap();
  var measuringPass = 0;
  var currentHandlers = /* @__PURE__ */ new WeakMap();
  var currentLabels = /* @__PURE__ */ new WeakMap();
  var ISOLATED_EVENTS = [
    "pointerdown",
    "mousedown",
    "dblclick",
    "auxclick",
    "contextmenu",
    "dragstart"
  ];
  function stopNative(event) {
    event.stopPropagation();
  }
  function isolate(element, signal) {
    for (const type of ISOLATED_EVENTS) element.addEventListener(type, stopNative, { signal });
  }
  function pixels(value) {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  function setVariable(element, name, value) {
    if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
  }
  function wholeTree(event) {
    return event.altKey && event.detail > 0;
  }
  function closestMatching(target, selector) {
    const view = target?.ownerDocument?.defaultView;
    return view && target instanceof view.Element ? target.closest(selector) : null;
  }
  function closestAttribute(target, attribute) {
    return closestMatching(target, `[${attribute}]`);
  }
  function ownedChild(parent, attribute) {
    for (const child of parent.children) {
      if (child.hasAttribute(attribute)) return child;
    }
    return null;
  }
  function nativeActions(native) {
    return [...native.querySelectorAll(NATIVE_ACTION_SELECTOR)].filter(
      (button) => button.querySelector("svg") !== null && !button.closest(SIDEBAR_TREE_OWNED_SELECTOR)
    );
  }
  function menuButton(ownerDocument, label) {
    const button = ownerDocument.createElement("button");
    button.type = "button";
    button.className = SIDEBAR_TREE_ACTION_CLASS;
    button.setAttribute(SIDEBAR_TREE_MENU_ATTRIBUTE, "");
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-haspopup", "menu");
    button.title = label;
    const icon = ownerDocument.createElementNS(SVG_NAMESPACE, "svg");
    icon.setAttribute("viewBox", "0 0 20 20");
    icon.setAttribute("fill", "currentColor");
    icon.setAttribute("aria-hidden", "true");
    for (const cx of [5, 10, 15]) {
      const dot = ownerDocument.createElementNS(SVG_NAMESPACE, "circle");
      dot.setAttribute("cx", String(cx));
      dot.setAttribute("cy", "10");
      dot.setAttribute("r", "1.5");
      icon.append(dot);
    }
    button.append(icon);
    return button;
  }
  function syncActions(row, native, menuLabel, allowHeaderMenu = true) {
    const actions = native ? nativeActions(native) : [];
    let box = row.querySelector(`:scope > .${SIDEBAR_TREE_ACTIONS_CLASS}`);
    if ((native || !allowHeaderMenu) && actions.length === 0) {
      box?.remove();
      return;
    }
    const labels = actions.map((action) => action.getAttribute("aria-label") ?? "");
    const signature = native ? labels.join("\0") : `menu\0${menuLabel}`;
    if (box?.dataset.signature === signature) return;
    const ownerDocument = row.ownerDocument;
    if (!box) {
      box = ownerDocument.createElement("span");
      box.className = SIDEBAR_TREE_ACTIONS_CLASS;
      row.append(box);
    }
    box.dataset.signature = signature;
    if (!native) {
      box.replaceChildren(menuButton(ownerDocument, menuLabel));
      return;
    }
    box.replaceChildren(
      ...actions.map((action, index) => {
        const label = labels[index] ?? "";
        const button = ownerDocument.createElement("button");
        button.type = "button";
        button.className = SIDEBAR_TREE_ACTION_CLASS;
        button.setAttribute(SIDEBAR_TREE_ACTION_ATTRIBUTE, label);
        button.setAttribute("aria-label", label);
        button.title = label;
        const icon = action.querySelector("svg")?.cloneNode(true);
        if (icon) {
          icon.setAttribute("aria-hidden", "true");
          button.append(icon);
        }
        return button;
      })
    );
  }
  function pressNativeAction(native, label) {
    if (!native) return;
    nativeActions(native).find((action) => action.getAttribute("aria-label") === label)?.click();
  }
  function replay(target, type, from) {
    const view = target.ownerDocument.defaultView;
    if (!view) return;
    target.dispatchEvent(
      new view.MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        detail: from.detail,
        screenX: from.screenX,
        screenY: from.screenY,
        clientX: from.clientX,
        clientY: from.clientY,
        button: from.button,
        buttons: from.buttons,
        ctrlKey: from.ctrlKey,
        shiftKey: from.shiftKey,
        altKey: from.altKey,
        metaKey: from.metaKey
      })
    );
  }
  function nativeParts(row) {
    const trigger = row.querySelector("[data-thread-title-trigger]");
    const item = row.closest('[role="listitem"]');
    return trigger && item ? { trigger, item } : null;
  }
  function markAttribute(apiId, name) {
    return `data-cx-${apiId}-${name}`;
  }
  function setMark(api, target, name, present) {
    const has = target.hasAttribute(markAttribute(api.id, name));
    if (present && !has) api.dom.mark(target, name);
    else if (!present && has) api.dom.unmark(target, name);
  }
  function canRenderSidebarThreadTree(row) {
    return nativeParts(row) !== null;
  }
  function* laidOutRows(row, list) {
    if (row.getBoundingClientRect().height > 0) yield row;
    if (!list) return;
    for (const candidate of list.querySelectorAll(NATIVE_ROW_SELECTOR)) {
      if (candidate === row || candidate.closest('[role="listitem"]')?.parentElement !== list)
        continue;
      if (candidate.getBoundingClientRect().height > 0) yield candidate;
    }
  }
  function plainRow(row) {
    return row.getAttribute(ACTIVE_ATTRIBUTE) !== "true" && row.getAttribute(SELECTED_ATTRIBUTE) !== "true";
  }
  function metricsFor(apiId, row, item) {
    const list = item.parentElement;
    if (list && measuredInPass.get(list) === measuringPass)
      return metricsByList.get(list) ?? DEFAULT_METRICS;
    const view = row.ownerDocument.defaultView;
    let measured = null;
    let textRow = null;
    if (view) {
      for (const candidate of laidOutRows(row, list)) {
        measured ??= candidate;
        if (!plainRow(candidate)) continue;
        textRow = candidate;
        break;
      }
    }
    const measuredItem = measured?.closest('[role="listitem"]');
    if (!view || !measured || !measuredItem) {
      if (list) measuredInPass.set(list, measuringPass);
      return (list && metricsByList.get(list)) ?? DEFAULT_METRICS;
    }
    const itemRect = measuredItem.getBoundingClientRect();
    const rowRect = measured.getBoundingClientRect();
    const trigger = measured.querySelector("[data-thread-title-trigger]");
    const icon = measured.querySelector(AGENT_ICON_SELECTOR);
    const title = measured.querySelector("[data-thread-title]");
    const textTitle = (textRow ?? measured).querySelector("[data-thread-title]");
    const rowStyle = view.getComputedStyle(measured);
    const iconLeft = (icon ?? trigger)?.getBoundingClientRect().left ?? itemRect.left + DEFAULT_METRICS.iconLeft;
    const titleRect = title?.getBoundingClientRect();
    const titleStyle = textTitle ? view.getComputedStyle(textTitle) : null;
    const plainItem = !measuredItem.hasAttribute(markAttribute(apiId, "root-collapsed")) && !measuredItem.hasAttribute(markAttribute(apiId, "root-expanded")) && !measuredItem.hasAttribute(markAttribute(apiId, "anchor")) && !measuredItem.querySelector(SIDEBAR_TREE_OWNED_SELECTOR);
    const metrics = {
      iconLeft: Math.round(iconLeft - itemRect.left),
      titleLeft: Math.round((titleRect?.left ?? iconLeft + SIDEBAR_TREE_ICON_PX + 8) - itemRect.left),
      rowHeight: rowRect.height,
      radius: pixels(rowStyle.borderTopLeftRadius) > 0 ? rowStyle.borderTopLeftRadius : DEFAULT_METRICS.radius,
      padEnd: pixels(rowStyle.paddingInlineEnd) || DEFAULT_METRICS.padEnd,
      gap: plainItem ? Math.max(0, Math.round(itemRect.height - rowRect.height)) : (list && metricsByList.get(list)?.gap) ?? DEFAULT_METRICS.gap,
      titleSize: titleStyle?.fontSize || DEFAULT_METRICS.titleSize,
      titleLine: titleStyle?.lineHeight || DEFAULT_METRICS.titleLine,
      titleWeight: titleStyle?.fontWeight || DEFAULT_METRICS.titleWeight,
      titleColor: titleStyle?.color || DEFAULT_METRICS.titleColor
    };
    if (list) {
      metricsByList.set(list, metrics);
      measuredInPass.set(list, measuringPass);
    }
    return metrics;
  }
  function measureSidebarThreadTreeRows(apiId, rows) {
    measuringPass += 1;
    for (const row of rows) {
      const item = row.closest('[role="listitem"]');
      if (item) metricsFor(apiId, row, item);
    }
  }
  function applyMetrics(element, metrics) {
    setVariable(element, "--cxh-icon-left", `${String(metrics.iconLeft)}px`);
    setVariable(element, "--cxh-row-h", `${String(metrics.rowHeight)}px`);
    setVariable(element, "--cxh-row-radius", metrics.radius);
    setVariable(element, "--cxh-row-pad-end", `${String(metrics.padEnd)}px`);
    setVariable(element, "--cxh-gap", `${String(metrics.gap)}px`);
    setVariable(
      element,
      "--cxh-title-gap",
      `${String(Math.max(4, metrics.titleLeft - metrics.iconLeft - SIDEBAR_TREE_ICON_PX))}px`
    );
    setVariable(element, "--cxh-title-size", metrics.titleSize);
    setVariable(element, "--cxh-title-line", metrics.titleLine);
    setVariable(element, "--cxh-title-weight", metrics.titleWeight);
    setVariable(element, "--cxh-title-color", metrics.titleColor);
    setVariable(element, "--cxh-summary-start", `${String(Math.max(0, metrics.titleLeft - 8))}px`);
  }
  function indentOf(depth) {
    return `${String(Math.min(depth, SIDEBAR_THREAD_TREE_MAX_INDENT_DEPTH) * SIDEBAR_TREE_INDENT_PX)}px`;
  }
  function createAgentIconElement(harness, size, ownerDocument) {
    const sampled = harness.sampled;
    if (sampled) {
      const tag = sampled.tagName.toLowerCase();
      if (tag === "svg") {
        const clone = sampled.cloneNode(true);
        clone.setAttribute("aria-hidden", "true");
        clone.style.width = `${String(size)}px`;
        clone.style.height = `${String(size)}px`;
        clone.style.flex = "none";
        return clone;
      }
      if (tag === "img") {
        const src = sampled.getAttribute("src");
        if (src) {
          const image = ownerDocument.createElement("img");
          image.src = src;
          image.alt = "";
          image.draggable = false;
          image.style.width = `${String(size)}px`;
          image.style.height = `${String(size)}px`;
          image.style.objectFit = "contain";
          image.style.flex = "none";
          const sampledImage = sampled;
          if (sampledImage.style.borderRadius)
            image.style.borderRadius = sampledImage.style.borderRadius;
          if (sampledImage.style.background) image.style.background = sampledImage.style.background;
          if (sampledImage.style.padding) {
            image.style.boxSizing = "border-box";
            image.style.padding = sampledImage.style.padding;
          }
          return image;
        }
      }
    }
    if (harness.iconUrl) {
      const image = ownerDocument.createElement("img");
      image.src = harness.iconUrl;
      image.alt = "";
      image.draggable = false;
      image.style.width = `${String(size)}px`;
      image.style.height = `${String(size)}px`;
      image.style.objectFit = "contain";
      image.style.flex = "none";
      return image;
    }
    const fallback = ownerDocument.createElement("span");
    fallback.setAttribute("aria-hidden", "true");
    fallback.textContent = harness.name.slice(0, 1).toUpperCase();
    fallback.style.cssText = `display:inline-flex;align-items:center;justify-content:center;width:${String(size)}px;height:${String(size)}px;flex:none;font-size:${String(Math.round(size * 0.7))}px`;
    return fallback;
  }
  function chevron(ownerDocument) {
    const element = ownerDocument.createElement("span");
    element.className = SIDEBAR_TREE_CHEVRON_CLASS;
    element.setAttribute("aria-hidden", "true");
    return element;
  }
  function spinner(ownerDocument) {
    const svg = ownerDocument.createElementNS(SVG_NAMESPACE, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.25");
    svg.setAttribute("stroke-linecap", "round");
    const track = ownerDocument.createElementNS(SVG_NAMESPACE, "circle");
    track.setAttribute("cx", "12");
    track.setAttribute("cy", "12");
    track.setAttribute("r", "8");
    track.setAttribute("opacity", "0.3");
    const arc = ownerDocument.createElementNS(SVG_NAMESPACE, "path");
    arc.setAttribute("d", "M12 4a8 8 0 1 1-8 8");
    svg.append(track, arc);
    return svg;
  }
  function statusNode(ownerDocument, status, label) {
    if (status === "idle") return null;
    const node = ownerDocument.createElement("span");
    node.className = SIDEBAR_TREE_STATUS_CLASS;
    node.dataset.status = status;
    node.setAttribute("role", "img");
    node.setAttribute("aria-label", label);
    node.title = label;
    if (status === "running") node.append(spinner(ownerDocument));
    return node;
  }
  var SUMMARY_SEPARATOR = " \xB7 ";
  function summaryParts(count, activity, labels) {
    const parts = [];
    if (activity.pending > 0)
      parts.push({ text: labels.pending(activity.pending), activity: "pending" });
    if (activity.running > 0)
      parts.push({ text: labels.running(activity.running), activity: "running" });
    if (activity.unread > 0) parts.push({ text: labels.unread(activity.unread), activity: "unread" });
    if (parts.length === 0) return [{ text: labels.children(count) }];
    parts.push({ text: labels.total(count) });
    return parts;
  }
  function summary(ownerDocument, node, labels) {
    const box = ownerDocument.createElement("div");
    box.className = SIDEBAR_TREE_SUMMARY_CLASS;
    const expand = ownerDocument.createElement("button");
    expand.type = "button";
    expand.className = SIDEBAR_TREE_SUMMARY_EXPAND_CLASS;
    expand.setAttribute(SIDEBAR_TREE_EXPAND_ATTRIBUTE, node.threadId);
    expand.setAttribute("aria-expanded", "false");
    const parts = summaryParts(node.descendants, node.activity, labels);
    expand.setAttribute(
      "aria-label",
      labels.expandSummary(node.title, parts.map((part) => part.text).join(SUMMARY_SEPARATOR))
    );
    box.append(expand);
    const shown = (text) => {
      const span = ownerDocument.createElement("span");
      span.setAttribute("aria-hidden", "true");
      span.textContent = text;
      return span;
    };
    const [only] = parts;
    if (parts.length === 1 && only && !only.activity) {
      box.append(shown(only.text));
      return box;
    }
    parts.forEach((part, index) => {
      if (index > 0) box.append(shown(SUMMARY_SEPARATOR));
      const target = part.activity === "pending" || part.activity === "unread" ? node.opens?.[part.activity] : void 0;
      let element;
      if (target && part.activity) {
        const label = labels.openFirst(part.text, target.title, node.activity[part.activity]);
        element = ownerDocument.createElement("button");
        element.setAttribute("type", "button");
        element.className = `${SIDEBAR_TREE_SUMMARY_PART_CLASS} ${SIDEBAR_TREE_SUMMARY_JUMP_CLASS}`;
        element.setAttribute(SIDEBAR_TREE_JUMP_ATTRIBUTE, target.threadId);
        element.setAttribute("aria-label", label);
        element.title = label;
        element.textContent = part.text;
      } else {
        element = shown(part.text);
        element.className = SIDEBAR_TREE_SUMMARY_PART_CLASS;
      }
      if (part.activity) element.dataset.activity = part.activity;
      box.append(element);
    });
    return box;
  }
  function summaryExpandOf(target) {
    return closestMatching(target, `.${SIDEBAR_TREE_SUMMARY_CLASS}`)?.querySelector(
      `:scope > [${SIDEBAR_TREE_EXPAND_ATTRIBUTE}]`
    ) ?? null;
  }
  function summaryLine(ownerDocument, node, labels) {
    const line = ownerDocument.createElement("div");
    line.className = SIDEBAR_TREE_SUMMARY_LINE_CLASS;
    line.setAttribute(SIDEBAR_TREE_SUMMARY_ATTRIBUTE, node.threadId);
    line.setAttribute(SIDEBAR_TREE_KEY_ATTRIBUTE, `summary:${node.threadId}`);
    line.append(summary(ownerDocument, node, labels));
    return line;
  }
  function treeRow(ownerDocument, node, labels) {
    const row = ownerDocument.createElement("div");
    row.className = SIDEBAR_TREE_ROW_CLASS;
    row.setAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE, node.threadId);
    row.setAttribute(SIDEBAR_TREE_KEY_ATTRIBUTE, `row:${node.threadId}`);
    row.setAttribute(CYCLE_ITEM_ATTRIBUTE, "");
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-level", String(node.depth + 1));
    row.tabIndex = 0;
    if (node.current) row.setAttribute("aria-current", "page");
    const identity = ownerDocument.createElement(node.descendants > 0 ? "button" : "span");
    identity.className = SIDEBAR_TREE_IDENTITY_CLASS;
    identity.append(createAgentIconElement(node.harness, SIDEBAR_TREE_ICON_PX, ownerDocument));
    if (node.descendants > 0) {
      const label = node.expanded ? labels.collapse(node.descendants) : labels.expand(node.descendants);
      identity.setAttribute("type", "button");
      identity.setAttribute(SIDEBAR_TREE_TOGGLE_ATTRIBUTE, node.threadId);
      identity.setAttribute("aria-expanded", String(node.expanded));
      identity.setAttribute("aria-label", label);
      identity.title = label;
      identity.append(chevron(ownerDocument));
      row.setAttribute("aria-expanded", String(node.expanded));
    } else {
      identity.setAttribute("aria-hidden", "true");
    }
    const title = ownerDocument.createElement("span");
    title.className = SIDEBAR_TREE_TITLE_CLASS;
    title.textContent = node.title;
    title.title = node.title;
    row.append(identity, title);
    const indicator = node.unread ? "unread" : node.status;
    const status = statusNode(ownerDocument, indicator, labels.status(indicator));
    if (status) row.append(status);
    return row;
  }
  function childrenGroup(ownerDocument, parentDepth) {
    const group = ownerDocument.createElement("div");
    group.className = SIDEBAR_TREE_CHILDREN_CLASS;
    group.setAttribute("role", "group");
    if (parentDepth < SIDEBAR_THREAD_TREE_MAX_INDENT_DEPTH) group.setAttribute("data-guide", "");
    group.style.setProperty("--cxh-guide-indent", indentOf(parentDepth));
    return group;
  }
  function handoffFoldLine(ownerDocument, fold, title, labels) {
    const line = ownerDocument.createElement("div");
    line.className = SIDEBAR_TREE_HANDOFF_FOLD_CLASS;
    const button = ownerDocument.createElement("button");
    button.type = "button";
    button.className = SIDEBAR_TREE_HANDOFF_SUMMARY_CLASS;
    button.setAttribute(SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE, fold.chainKey);
    button.setAttribute("aria-expanded", String(fold.expanded));
    button.setAttribute("aria-label", labels.handedOffLabel(title, fold));
    labels.handedOff(fold).forEach((part, index) => {
      if (index > 0) button.append(HANDED_OFF_SEPARATOR);
      if (part.lead) button.append(part.lead);
      const span = ownerDocument.createElement("span");
      span.className = SIDEBAR_TREE_SUMMARY_PART_CLASS;
      span.textContent = part.text;
      if (part.activity) span.dataset.activity = part.activity;
      button.append(span);
    });
    line.append(button);
    return line;
  }
  function branch(ownerDocument, node, labels) {
    const element = ownerDocument.createElement("div");
    element.className = SIDEBAR_TREE_BRANCH_CLASS;
    element.style.setProperty("--cxh-indent", indentOf(node.depth));
    if (node.handedOff) element.setAttribute(SIDEBAR_TREE_HANDED_OFF_ATTRIBUTE, "");
    element.append(treeRow(ownerDocument, node, labels));
    let children = null;
    if (node.descendants > 0 && !node.expanded)
      element.append(summaryLine(ownerDocument, node, labels));
    else if (node.descendants > 0) {
      children = childrenGroup(ownerDocument, node.depth);
      element.append(children);
    }
    if (node.handoffFold)
      element.append(handoffFoldLine(ownerDocument, node.handoffFold, node.title, labels));
    return { element, children };
  }
  function branchThread(branch2) {
    return branch2.querySelector(`:scope > [${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE) ?? null;
  }
  function markTree(group, target, view) {
    target.removeAttribute(SIDEBAR_TREE_TONE_ATTRIBUTE);
    target.removeAttribute(SIDEBAR_TREE_PATH_ATTRIBUTE);
    if (!view.root.way) return;
    const way = new Set(view.nodes.filter((node) => node.way).map((node) => node.threadId));
    const open = view.nodes.find((node) => node.current)?.threadId;
    const visit = (holder, marked, tone) => {
      marked.setAttribute(SIDEBAR_TREE_TONE_ATTRIBUTE, tone);
      const branches = [...holder.children].filter(
        (child) => child.classList.contains(SIDEBAR_TREE_BRANCH_CLASS)
      );
      const turn2 = tone === "dim" ? branches.findIndex((branch2) => way.has(branchThread(branch2) ?? "")) : -1;
      if (turn2 >= 0) marked.setAttribute(SIDEBAR_TREE_PATH_ATTRIBUTE, "");
      branches.forEach((branch2, index) => {
        if (index < turn2) branch2.setAttribute(SIDEBAR_TREE_PATH_ATTRIBUTE, "pass");
        else if (index === turn2) branch2.setAttribute(SIDEBAR_TREE_PATH_ATTRIBUTE, "turn");
        const children = branch2.querySelector(`:scope > .${SIDEBAR_TREE_CHILDREN_CLASS}`);
        if (!children) return;
        const below = tone === "full" || index === turn2 && branchThread(branch2) === open;
        visit(children, children, below ? "full" : "dim");
      });
    };
    visit(group, target, view.root.current ? "full" : "dim");
  }
  function fillChildren(ownerDocument, group, nodes, labels) {
    const groups = [group];
    for (const node of nodes) {
      groups.length = Math.min(groups.length, node.depth);
      const parent = groups[node.depth - 1] ?? group;
      const { element, children } = branch(ownerDocument, node, labels);
      parent.append(element);
      if (children) groups[node.depth] = children;
    }
  }
  function presentationValue(view, withRoot) {
    return [
      view.threadId,
      view.expanded,
      view.descendants,
      view.activity,
      view.opens,
      withRoot ? [
        view.root.title,
        view.root.agent,
        view.root.current,
        view.root.way,
        view.status,
        view.unread,
        view.root.harness.signature
      ] : [view.root.title, view.root.current, view.root.way],
      view.nodes.map((node) => [
        node.threadId,
        node.depth,
        node.title,
        node.agent,
        node.harness.signature,
        node.status,
        node.unread,
        node.current,
        node.way,
        node.descendants,
        node.expanded,
        node.activity,
        node.opens,
        node.handoffFold,
        node.handedOff
      ])
    ];
  }
  function presentationOf(view, withRoot, locale) {
    return JSON.stringify([locale, ...presentationValue(view, withRoot)]);
  }
  function unitsPresentation(newest, units, locale) {
    return JSON.stringify([
      locale,
      newest.handoffFold,
      newest.root.title,
      units.map((unit) => presentationValue(unit, true))
    ]);
  }
  function unitBranch(ownerDocument, unit, labels, role = {}) {
    const { element, children } = branch(
      ownerDocument,
      {
        threadId: unit.threadId,
        depth: 0,
        status: unit.status,
        unread: unit.unread,
        descendants: unit.descendants,
        expanded: unit.expanded,
        rollup: unit.rollup,
        activity: unit.activity,
        ...unit.root,
        ...unit.opens ? { opens: unit.opens } : {},
        ...role.fold ? { handoffFold: role.fold } : {},
        ...role.handedOff ? { handedOff: true } : {}
      },
      labels
    );
    if (children) {
      fillChildren(ownerDocument, children, unit.nodes, labels);
      markTree(children, children, unit);
    }
    return element;
  }
  function shownHandoff(view) {
    return !view.handoffFold || view.handoffFold.expanded ? view.handoff ?? [] : [];
  }
  function focusToggleOf(scope, threadId) {
    if (!scope?.isConnected) return;
    for (const toggle of scope.querySelectorAll(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`)) {
      if (toggle.getAttribute(SIDEBAR_TREE_TOGGLE_ATTRIBUTE) !== threadId) continue;
      toggle.focus({ preventScroll: true });
      return;
    }
  }
  function firstChildRow(row) {
    const children = row.parentElement?.querySelector(`:scope > .${SIDEBAR_TREE_CHILDREN_CLASS}`);
    return children?.querySelector(
      `:scope > .${SIDEBAR_TREE_BRANCH_CLASS} > [${SIDEBAR_TREE_NODE_ATTRIBUTE}]`
    ) ?? null;
  }
  function nativeFocusTarget(native) {
    if (native.hasAttribute("tabindex") || native.tabIndex >= 0) return native;
    return native.querySelector(NATIVE_ROW_BUTTON_SELECTOR);
  }
  function parentRow(row) {
    const group = row.parentElement?.parentElement;
    if (!group?.classList.contains(SIDEBAR_TREE_CHILDREN_CLASS)) return null;
    const holder = group.parentElement;
    if (holder?.classList.contains(SIDEBAR_TREE_BRANCH_CLASS))
      return holder.querySelector(`:scope > [${SIDEBAR_TREE_NODE_ATTRIBUTE}]`);
    if (!group.hasAttribute(SIDEBAR_TREE_CHILDREN_ATTRIBUTE)) return null;
    const native = holder?.querySelector(NATIVE_ROW_SELECTOR);
    return native ? nativeFocusTarget(native) : null;
  }
  function arrowStep(row, key) {
    const expanded = row.getAttribute("aria-expanded");
    if (key === "ArrowRight") {
      if (expanded === "false") return "toggle";
      return expanded === "true" ? firstChildRow(row) : null;
    }
    return expanded === "true" ? "toggle" : parentRow(row);
  }
  function focusedJumpOf(active) {
    const jump = closestAttribute(active, SIDEBAR_TREE_JUMP_ATTRIBUTE);
    const owner = closestAttribute(jump, SIDEBAR_TREE_SUMMARY_ATTRIBUTE)?.getAttribute(
      SIDEBAR_TREE_SUMMARY_ATTRIBUTE
    );
    const target = jump?.getAttribute(SIDEBAR_TREE_JUMP_ATTRIBUTE);
    const activity = jump?.dataset.activity;
    if (!jump || !owner || !target || !activity) return null;
    let keyboard = true;
    try {
      keyboard = jump.matches(":focus-visible");
    } catch {
    }
    return { owner, activity, target, keyboard };
  }
  function refocusJump(scope, jump) {
    const owned = (element) => closestAttribute(element, SIDEBAR_TREE_SUMMARY_ATTRIBUTE)?.getAttribute(
      SIDEBAR_TREE_SUMMARY_ATTRIBUTE
    ) === jump.owner;
    const same = [...scope.querySelectorAll(`[${SIDEBAR_TREE_JUMP_ATTRIBUTE}]`)].find(
      (segment) => segment.dataset.activity === jump.activity && owned(segment)
    );
    if (same) {
      same.focus({ preventScroll: true });
      return;
    }
    if (!jump.keyboard) return;
    const next = [...scope.querySelectorAll(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)].find(
      (row) => row.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE) === jump.target
    ) ?? [...scope.querySelectorAll(`[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}]`)].find(
      (expand) => expand.getAttribute(SIDEBAR_TREE_EXPAND_ATTRIBUTE) === jump.owner
    );
    if (next) next.focus({ preventScroll: true });
    else focusToggleOf(scope.closest('[role="listitem"]') ?? scope, jump.owner);
  }
  function wireContainer(container, signal) {
    isolate(container, signal);
    const rowOf = (target) => {
      const row = closestAttribute(target, SIDEBAR_TREE_NODE_ATTRIBUTE) ?? closestAttribute(target, SIDEBAR_TREE_SUMMARY_ATTRIBUTE);
      const threadId = row?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE) ?? row?.getAttribute(SIDEBAR_TREE_SUMMARY_ATTRIBUTE);
      return row && threadId ? { row, threadId } : null;
    };
    const offerActions = (event) => {
      const found = rowOf(event.target);
      const labels = currentLabels.get(container);
      if (!found || !labels || !found.row.hasAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE)) return;
      syncActions(
        found.row,
        currentHandlers.get(container)?.native(found.threadId, found.row) ?? null,
        labels.actions,
        currentHandlers.get(container)?.canOpenHeaderMenu?.(found.threadId)
      );
    };
    container.addEventListener("mouseover", offerActions, { signal });
    container.addEventListener("focusin", offerActions, { signal });
    container.addEventListener(
      "contextmenu",
      (event) => {
        event.preventDefault();
        const found = rowOf(event.target);
        if (!found) return;
        const handlers = currentHandlers.get(container);
        const native = handlers?.native(found.threadId, found.row);
        if (native) replay(native, "contextmenu", event);
        else handlers?.menu(found.threadId, found.row);
      },
      { signal }
    );
    container.addEventListener(
      "dblclick",
      (event) => {
        if (closestAttribute(event.target, SIDEBAR_TREE_TOGGLE_ATTRIBUTE) || closestAttribute(event.target, SIDEBAR_TREE_ACTION_ATTRIBUTE) || closestAttribute(event.target, SIDEBAR_TREE_MENU_ATTRIBUTE))
          return;
        const row = closestAttribute(event.target, SIDEBAR_TREE_NODE_ATTRIBUTE);
        const threadId = row?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE);
        if (!row || !threadId || row.getAttribute("aria-current") !== "page") return;
        const title = currentHandlers.get(container)?.native(threadId, container)?.querySelector(NATIVE_TITLE_SELECTOR);
        if (title) replay(title, "dblclick", event);
      },
      { signal }
    );
    container.addEventListener(
      "click",
      (event) => {
        const handlers = currentHandlers.get(container);
        event.stopPropagation();
        if (!handlers) return;
        const fold = closestAttribute(event.target, SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE);
        if (fold) {
          event.preventDefault();
          const chainKey = fold.getAttribute(SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE);
          if (chainKey) handlers.toggleHandoff?.(chainKey, fold);
          return;
        }
        const menu = closestAttribute(event.target, SIDEBAR_TREE_MENU_ATTRIBUTE);
        if (menu) {
          event.preventDefault();
          const threadId2 = closestAttribute(menu, SIDEBAR_TREE_NODE_ATTRIBUTE)?.getAttribute(
            SIDEBAR_TREE_NODE_ATTRIBUTE
          );
          if (threadId2) handlers.menu(threadId2, menu);
          return;
        }
        const action = closestAttribute(event.target, SIDEBAR_TREE_ACTION_ATTRIBUTE);
        if (action) {
          event.preventDefault();
          const threadId2 = closestAttribute(action, SIDEBAR_TREE_NODE_ATTRIBUTE)?.getAttribute(
            SIDEBAR_TREE_NODE_ATTRIBUTE
          );
          if (threadId2)
            pressNativeAction(
              handlers.native(threadId2, container),
              action.getAttribute(SIDEBAR_TREE_ACTION_ATTRIBUTE) ?? ""
            );
          return;
        }
        const jump = closestAttribute(event.target, SIDEBAR_TREE_JUMP_ATTRIBUTE);
        if (jump) {
          event.preventDefault();
          const threadId2 = jump.getAttribute(SIDEBAR_TREE_JUMP_ATTRIBUTE);
          if (threadId2) handlers.open(threadId2, jump);
          return;
        }
        const toggle = closestAttribute(event.target, SIDEBAR_TREE_TOGGLE_ATTRIBUTE);
        if (toggle) {
          event.preventDefault();
          handlers.toggle(
            toggle.getAttribute(SIDEBAR_TREE_TOGGLE_ATTRIBUTE) ?? "",
            toggle,
            wholeTree(event)
          );
          return;
        }
        const expand = closestAttribute(event.target, SIDEBAR_TREE_EXPAND_ATTRIBUTE) ?? summaryExpandOf(event.target);
        if (expand) {
          const threadId2 = expand.getAttribute(SIDEBAR_TREE_EXPAND_ATTRIBUTE) ?? "";
          const focused = expand.ownerDocument.activeElement === expand;
          const scope = expand.closest('[role="listitem"]');
          handlers.toggle(threadId2, expand, wholeTree(event));
          if (focused) focusToggleOf(scope, threadId2);
          return;
        }
        const row = closestAttribute(event.target, SIDEBAR_TREE_NODE_ATTRIBUTE) ?? closestAttribute(event.target, SIDEBAR_TREE_SUMMARY_ATTRIBUTE);
        const threadId = row?.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE) ?? row?.getAttribute(SIDEBAR_TREE_SUMMARY_ATTRIBUTE);
        if (row && threadId) handlers.open(threadId, row);
      },
      { signal }
    );
    container.addEventListener(
      "keydown",
      (event) => {
        const fold = closestAttribute(event.target, SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE);
        if (fold && (event.key === "Enter" || event.key === " ")) {
          if (event.repeat) return;
          event.preventDefault();
          event.stopPropagation();
          const chainKey = fold.getAttribute(SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE);
          if (chainKey) currentHandlers.get(container)?.toggleHandoff?.(chainKey, fold);
          return;
        }
        const row = closestAttribute(event.target, SIDEBAR_TREE_NODE_ATTRIBUTE);
        if (!row || event.target !== row) {
          if (event.key === "Enter" || event.key === " ") event.stopPropagation();
          return;
        }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          currentHandlers.get(container)?.open(row.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE) ?? "", row);
          return;
        }
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          const step = arrowStep(row, event.key);
          if (!step) return;
          event.preventDefault();
          event.stopPropagation();
          if (step === "toggle")
            currentHandlers.get(container)?.toggle(row.getAttribute(SIDEBAR_TREE_NODE_ATTRIBUTE) ?? "", row);
          else step.focus();
          return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const rows = [...container.querySelectorAll(`[${SIDEBAR_TREE_NODE_ATTRIBUTE}]`)];
        const next = rows[rows.indexOf(row) + (event.key === "ArrowDown" ? 1 : -1)];
        if (!next) return;
        event.preventDefault();
        event.stopPropagation();
        next.focus();
      },
      { signal }
    );
  }
  function rebuild(container, presentation, build) {
    if (container.getAttribute(PRESENTATION_ATTRIBUTE) === presentation) return;
    container.setAttribute(PRESENTATION_ATTRIBUTE, presentation);
    const ownerDocument = container.ownerDocument;
    const active = ownerDocument.activeElement;
    const focusedJump = active && container.contains(active) ? focusedJumpOf(active) : null;
    const focusedRow = active && container.contains(active) ? closestAttribute(active, SIDEBAR_TREE_KEY_ATTRIBUTE) : null;
    const focusedKey = focusedRow?.getAttribute(SIDEBAR_TREE_KEY_ATTRIBUTE) ?? null;
    const toggleFocused = focusedKey !== null && closestAttribute(active, SIDEBAR_TREE_TOGGLE_ATTRIBUTE) !== null;
    const focusedExpand = active && container.contains(active) ? closestAttribute(active, SIDEBAR_TREE_EXPAND_ATTRIBUTE)?.getAttribute(
      SIDEBAR_TREE_EXPAND_ATTRIBUTE
    ) ?? null : null;
    const focusedFold = active && container.contains(active) ? closestAttribute(active, SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE)?.getAttribute(
      SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE
    ) ?? null : null;
    container.replaceChildren(...build());
    if (focusedFold !== null) {
      for (const fold of container.querySelectorAll(
        `[${SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE}]`
      )) {
        if (fold.getAttribute(SIDEBAR_TREE_HANDOFF_FOLD_ATTRIBUTE) !== focusedFold) continue;
        fold.focus({ preventScroll: true });
        return;
      }
    }
    if (focusedJump) {
      refocusJump(container, focusedJump);
      return;
    }
    if (focusedKey === null) {
      if (focusedExpand === null) return;
      for (const expand of container.querySelectorAll(
        `[${SIDEBAR_TREE_EXPAND_ATTRIBUTE}]`
      )) {
        if (expand.getAttribute(SIDEBAR_TREE_EXPAND_ATTRIBUTE) !== focusedExpand) continue;
        expand.focus({ preventScroll: true });
        return;
      }
      return;
    }
    for (const candidate of container.querySelectorAll(
      `[${SIDEBAR_TREE_KEY_ATTRIBUTE}]`
    )) {
      if (candidate.getAttribute(SIDEBAR_TREE_KEY_ATTRIBUTE) !== focusedKey) continue;
      const control = toggleFocused ? candidate.querySelector(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`) : candidate.tabIndex >= 0 ? candidate : candidate.querySelector("button");
      (control ?? candidate).focus({ preventScroll: true });
      return;
    }
  }
  function createToggle(ownerDocument, signal) {
    const toggle = ownerDocument.createElement("button");
    toggle.type = "button";
    toggle.className = SIDEBAR_TREE_TOGGLE_CLASS;
    toggle.append(chevron(ownerDocument));
    isolate(toggle, signal);
    toggle.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter" || event.key === " ") event.stopPropagation();
      },
      { signal }
    );
    toggle.addEventListener(
      "click",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        const control = event.currentTarget;
        const threadId = control.getAttribute(SIDEBAR_TREE_TOGGLE_ATTRIBUTE);
        if (threadId) currentHandlers.get(control)?.toggle(threadId, control, wholeTree(event));
      },
      { signal }
    );
    return toggle;
  }
  function placeToggle(api, row, trigger, view, labels, handlers) {
    const ownerDocument = row.ownerDocument;
    const toggle = row.querySelector(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`) ?? createToggle(ownerDocument, api.signal);
    currentHandlers.set(toggle, handlers);
    const label = view.expanded ? labels.collapse(view.descendants) : labels.expand(view.descendants);
    if (toggle.getAttribute(SIDEBAR_TREE_TOGGLE_ATTRIBUTE) !== view.threadId)
      toggle.setAttribute(SIDEBAR_TREE_TOGGLE_ATTRIBUTE, view.threadId);
    if (toggle.getAttribute("aria-expanded") !== String(view.expanded))
      toggle.setAttribute("aria-expanded", String(view.expanded));
    if (toggle.getAttribute("aria-label") !== label) {
      toggle.setAttribute("aria-label", label);
      toggle.title = label;
    }
    const icon = trigger.querySelector(AGENT_ICON_SELECTOR) ?? row.querySelector(AGENT_ICON_SELECTOR);
    if (icon) {
      if (icon.previousElementSibling !== toggle) api.dom.mount(toggle, icon, "before");
    } else if (trigger.firstElementChild !== toggle) {
      api.dom.mount(toggle, trigger, "prepend");
    }
    const rowRect = row.getBoundingClientRect();
    if (rowRect.height === 0) return;
    const target = (icon ?? trigger).getBoundingClientRect();
    setVariable(toggle, "left", `${String(Math.round(target.left - rowRect.left))}px`);
    setVariable(toggle, "top", `${String(Math.round((rowRect.height - 20) / 2))}px`);
  }
  function renderSidebarThreadTreeRoot(api, row, view, labels, handlers, locale) {
    const parts = nativeParts(row);
    const handoff = view.handoff ?? [];
    if (!parts || view.descendants === 0 && handoff.length === 0) {
      clearSidebarThreadTreeRow(api, row);
      return false;
    }
    const { trigger, item } = parts;
    const ownerDocument = row.ownerDocument;
    clearVirtual(api, item);
    const metrics = metricsFor(api.id, row, item);
    let tree = null;
    let focusedJump = null;
    if (view.descendants === 0) {
      clearNativeRoot(api, row, item);
    } else {
      placeToggle(api, row, trigger, view, labels, handlers);
      setMark(api, item, "root-expanded", view.expanded);
      setMark(api, item, "root-collapsed", !view.expanded);
      const attribute = view.expanded ? SIDEBAR_TREE_CHILDREN_ATTRIBUTE : SIDEBAR_TREE_SUMMARY_ATTRIBUTE;
      const leaving = ownedChild(
        item,
        view.expanded ? SIDEBAR_TREE_SUMMARY_ATTRIBUTE : SIDEBAR_TREE_CHILDREN_ATTRIBUTE
      );
      const active = ownerDocument.activeElement;
      focusedJump = leaving && active && leaving.contains(active) ? focusedJumpOf(active) : null;
      leaving?.remove();
      let container = ownedChild(item, attribute);
      if (!container) {
        container = ownerDocument.createElement("div");
        if (view.expanded) {
          container.className = SIDEBAR_TREE_CHILDREN_CLASS;
          container.setAttribute("role", "group");
          container.setAttribute("data-guide", "");
          container.style.setProperty("--cxh-guide-indent", "0px");
        } else {
          container.className = SIDEBAR_TREE_SUMMARY_LINE_CLASS;
        }
        wireContainer(container, api.signal);
      }
      if (container.getAttribute(attribute) !== view.threadId)
        container.setAttribute(attribute, view.threadId);
      currentHandlers.set(container, handlers);
      currentLabels.set(container, labels);
      applyMetrics(container, metrics);
      rebuild(container, presentationOf(view, false, locale), () => {
        if (!view.expanded) {
          return [
            summary(
              ownerDocument,
              {
                threadId: view.threadId,
                title: view.root.title,
                descendants: view.descendants,
                activity: view.activity,
                opens: view.opens
              },
              labels
            )
          ];
        }
        const holder = ownerDocument.createElement("div");
        fillChildren(ownerDocument, holder, view.nodes, labels);
        markTree(holder, container, view);
        return [...holder.childNodes];
      });
      tree = container;
    }
    let group = ownedChild(item, SIDEBAR_TREE_HANDOFF_ATTRIBUTE);
    if (handoff.length === 0) {
      group?.remove();
      group = null;
    } else {
      if (!group) {
        group = ownerDocument.createElement("div");
        group.className = SIDEBAR_TREE_HANDOFF_CLASS;
        group.setAttribute("role", "group");
        wireContainer(group, api.signal);
      }
      if (group.getAttribute(SIDEBAR_TREE_HANDOFF_ATTRIBUTE) !== view.threadId)
        group.setAttribute(SIDEBAR_TREE_HANDOFF_ATTRIBUTE, view.threadId);
      currentHandlers.set(group, handlers);
      currentLabels.set(group, labels);
      applyMetrics(group, metrics);
      const fold = view.handoffFold;
      rebuild(group, unitsPresentation(view, handoff, locale), () => [
        ...fold ? [handoffFoldLine(ownerDocument, fold, view.root.title, labels)] : [],
        ...shownHandoff(view).map((unit) => unitBranch(ownerDocument, unit, labels, { handedOff: true }))
      ]);
    }
    const owned = [tree, group].filter((element) => element !== null);
    const tail = [...item.children].slice(-owned.length);
    if (owned.some((element, index) => tail[index] !== element)) {
      for (const element of owned) api.dom.mount(element, item, "append");
    }
    if (focusedJump) refocusJump(item, focusedJump);
    return true;
  }
  function renderSidebarThreadTreeVirtual(api, row, view, labels, handlers, locale) {
    const parts = nativeParts(row);
    const handoff = view.handoff ?? [];
    if (!parts || view.descendants === 0 && handoff.length === 0) {
      clearSidebarThreadTreeRow(api, row);
      return false;
    }
    const { item } = parts;
    const ownerDocument = row.ownerDocument;
    clearNativeRoot(api, row, item);
    clearHandoff(item);
    const metrics = metricsFor(api.id, row, item);
    setMark(api, item, "anchor", true);
    let container = ownedChild(item, SIDEBAR_TREE_VIRTUAL_ATTRIBUTE);
    if (!container) {
      container = ownerDocument.createElement("div");
      container.className = SIDEBAR_TREE_VIRTUAL_CLASS;
      container.setAttribute("role", "group");
      wireContainer(container, api.signal);
    }
    if (container.getAttribute(SIDEBAR_TREE_VIRTUAL_ATTRIBUTE) !== view.threadId)
      container.setAttribute(SIDEBAR_TREE_VIRTUAL_ATTRIBUTE, view.threadId);
    currentHandlers.set(container, handlers);
    currentLabels.set(container, labels);
    applyMetrics(container, metrics);
    if (item.firstElementChild !== container) api.dom.mount(container, item, "prepend");
    const presentation = handoff.length === 0 ? presentationOf(view, true, locale) : unitsPresentation(view, [view, ...handoff], locale);
    const fold = handoff.length > 0 ? view.handoffFold : void 0;
    rebuild(container, presentation, () => [
      unitBranch(ownerDocument, view, labels, { fold }),
      ...shownHandoff(view).map((unit) => unitBranch(ownerDocument, unit, labels, { handedOff: true }))
    ]);
    return true;
  }
  function clearNativeRoot(api, row, item) {
    row.querySelector(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`)?.remove();
    ownedChild(item, SIDEBAR_TREE_SUMMARY_ATTRIBUTE)?.remove();
    ownedChild(item, SIDEBAR_TREE_CHILDREN_ATTRIBUTE)?.remove();
    setMark(api, item, "root-collapsed", false);
    setMark(api, item, "root-expanded", false);
  }
  function clearHandoff(item) {
    ownedChild(item, SIDEBAR_TREE_HANDOFF_ATTRIBUTE)?.remove();
  }
  function clearVirtual(api, item) {
    ownedChild(item, SIDEBAR_TREE_VIRTUAL_ATTRIBUTE)?.remove();
    setMark(api, item, "anchor", false);
  }
  function clearSidebarThreadTreeRow(api, row) {
    const item = row.closest('[role="listitem"]');
    if (!item) {
      row.querySelector(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`)?.remove();
      return;
    }
    if (!item.hasAttribute(markAttribute(api.id, "root-collapsed")) && !item.hasAttribute(markAttribute(api.id, "root-expanded")) && !item.hasAttribute(markAttribute(api.id, "anchor")) && !ownedChild(item, SIDEBAR_TREE_SUMMARY_ATTRIBUTE) && !ownedChild(item, SIDEBAR_TREE_CHILDREN_ATTRIBUTE) && !ownedChild(item, SIDEBAR_TREE_VIRTUAL_ATTRIBUTE) && !ownedChild(item, SIDEBAR_TREE_HANDOFF_ATTRIBUTE) && !row.querySelector(`[${SIDEBAR_TREE_TOGGLE_ATTRIBUTE}]`))
      return;
    clearNativeRoot(api, row, item);
    clearHandoff(item);
    clearVirtual(api, item);
  }
  function setSidebarThreadTreeRowHidden(api, row, hidden) {
    const item = row.closest('[role="listitem"]');
    if (!item) return;
    setMark(api, item, "hidden", hidden);
  }
  var PATH_COLOR_MARKS = PATH_COLORS.filter(
    (color) => color !== "neutral"
  ).map((color) => `path-${color}`);
  function mountSidebarThreadTreePathColors(api, ownerDocument) {
    const style = ownerDocument.createElement("style");
    style.setAttribute(SIDEBAR_TREE_COLORS_ATTRIBUTE, "");
    style.textContent = pathColorStyle(
      (color) => markAttribute(api.id, `path-${color}`),
      "var(--color-accent, #0285ff)"
    );
    api.dom.mount(style, ownerDocument.head ?? ownerDocument.documentElement);
  }
  function setSidebarThreadTreePathColor(api, ownerDocument, color) {
    for (const name of PATH_COLOR_MARKS)
      setMark(api, ownerDocument.documentElement, name, name === `path-${color}`);
  }
  function clearSidebarThreadTree(api, root) {
    cancelSidebarThreadTreeMotion();
    if (!api.signal.aborted) {
      const marks = [
        "hidden",
        "root-collapsed",
        "root-expanded",
        "anchor",
        ...PATH_COLOR_MARKS
      ];
      for (const name of marks) {
        const attr = markAttribute(api.id, name);
        for (const item of root.querySelectorAll(`[${attr}]`)) {
          api.dom.unmark(item, name);
        }
      }
    }
    for (const node of root.querySelectorAll(SIDEBAR_TREE_OWNED_SELECTOR)) node.remove();
  }

  // src/sidebar-tree.ts
  var SIDEBAR_SELECTOR = "[data-app-action-sidebar-scroll]";
  var AGENT_ICON_ATTRIBUTE = "data-codexhost-sidebar-agent-icon";
  var ACTIVE_ATTRIBUTE2 = "data-app-action-sidebar-thread-active";
  var TITLE_ATTRIBUTE = "data-app-action-sidebar-thread-title";
  var COMPOSER_THREAD_ATTRIBUTE = "data-above-composer-conversation-id";
  var COMPOSER_SELECTOR = `[${COMPOSER_THREAD_ATTRIBUTE}]`;
  var VIEW_STATE_ATTRIBUTES = ["data-app-shell-active-page", "inert", "aria-hidden", "hidden"];
  var INACTIVE_VIEW_SELECTOR = '[data-app-shell-active-page="false"], [inert], [aria-hidden="true"], [hidden]';
  var WATCHED_SELECTOR = `${SIDEBAR_SELECTOR}, [${COMPOSER_THREAD_ATTRIBUTE}]`;
  var HEADER_MENU_SELECTOR = '[data-app-shell-header-toolbar] button[aria-haspopup="menu"]';
  var MENU_WAIT_MS = 5e3;
  var MENU_POLL_MS = 50;
  var MENU_SETTLE_CHECKS = 2;
  var MAX_REMEMBERED_EXPANDED = 500;
  var PLAIN = { kind: "plain" };
  var SIDEBAR_THREAD_TREE_EXPANDED_KEY = "codexhost.sidebar-thread-tree.expanded.v1";
  var SIDEBAR_THREAD_TREE_HANDOFF_FOLDS_KEY = "codexhost.sidebar-thread-tree.handoff-folds.v1";
  var SIDEBAR_THREAD_TREE_MAX_HANDOFF_FOLDS = 200;
  function sidebarThreadTreeLabels(locale) {
    const chinese = locale === "zh-CN";
    return {
      expand: (count) => chinese ? `\u5C55\u5F00 ${count} \u4E2A\u5B50\u4F1A\u8BDD` : `Expand ${count} child sessions`,
      collapse: (count) => chinese ? `\u6536\u8D77 ${count} \u4E2A\u5B50\u4F1A\u8BDD` : `Collapse ${count} child sessions`,
      status: (status) => ({
        pending: chinese ? "\u7B49\u5F85\u5904\u7406" : "Waiting for you",
        running: chinese ? "\u6B63\u5728\u8FD0\u884C" : "Running",
        // Desktop's own word for the mark on its rows.
        unread: chinese ? "\u672A\u8BFB" : "Unread",
        unknown: chinese ? "\u72B6\u6001\u672A\u77E5" : "Unknown",
        idle: ""
      })[status],
      children: (count) => chinese ? `${count} \u4E2A\u5B50\u4F1A\u8BDD` : `${count} child sessions`,
      running: (count) => chinese ? `${count} \u8FD0\u884C\u4E2D` : `${count} running`,
      // The word of a waiting row's own state: it may wait for an approval or for an answer.
      pending: (count) => chinese ? `${count} \u5F85\u5904\u7406` : `${count} waiting`,
      unread: (count) => chinese ? `${count} \u672A\u8BFB` : `${count} unread`,
      total: (count) => chinese ? `\u5171 ${count} \u4E2A` : `${count} total`,
      expandSummary: (title, summary2) => chinese ? `${title}\uFF0C${summary2}\uFF0C\u5C55\u5F00` : `${title}, ${summary2}, expand`,
      // Starts with the segment as shown, so it can be named by what it says.
      openFirst: (part, title, count) => chinese ? count === 1 ? `${part}\uFF0C\u6253\u5F00\u300C${title}\u300D` : `${part}\uFF0C\u6253\u5F00 ${count} \u4E2A\u4E2D\u7684\u7B2C\u4E00\u4E2A\u300C${title}\u300D` : count === 1 ? `${part}, open \u201C${title}\u201D` : `${part}, open the first of ${count}, \u201C${title}\u201D`,
      // Desktop's own name for the menu it opens.
      actions: chinese ? "\u804A\u5929\u64CD\u4F5C" : "Chat actions",
      // The same words as on the Web.
      handedOff: (fold) => handedOffParts(fold, chinese),
      handedOffLabel: (title, fold) => handedOffLabel(title, fold, chinese)
    };
  }
  function readIds(storage, key) {
    try {
      const value = JSON.parse(storage?.getItem(key) ?? "[]");
      if (Array.isArray(value))
        return new Set(value.filter((id) => typeof id === "string" && id.length > 0));
    } catch {
    }
    return /* @__PURE__ */ new Set();
  }
  function detectLocale(doc) {
    const lang = doc.documentElement.lang.trim() || doc.defaultView?.navigator.language || "";
    return /^zh\b/iu.test(lang) ? "zh-CN" : "en";
  }
  function isDeleted(threadId, node, rows) {
    return node.status === "unknown" && !node.title?.trim() && !rows.has(threadId);
  }
  function mapTreeStatus(status) {
    if (status === "waiting") return "pending";
    if (status === "running") return "running";
    if (status === "unknown") return "unknown";
    return "idle";
  }
  function defaultIsListVisible(list) {
    if (list.getClientRects().length > 0) return true;
    const doc = list.ownerDocument;
    return (doc.body ?? doc.documentElement).getClientRects().length === 0;
  }
  function collectSampledIcons(rows) {
    const icons = /* @__PURE__ */ new Map();
    for (const row of rows) {
      if (!row.isConnected()) continue;
      const host = row.element.querySelector(`[${AGENT_ICON_ATTRIBUTE}]`);
      if (!host) continue;
      const harnessId = host.getAttribute(AGENT_ICON_ATTRIBUTE);
      const key = JSON.stringify([row.hostId, harnessId]);
      if (!harnessId || icons.has(key)) continue;
      const graphic = host.querySelector(":scope > img, :scope > svg");
      if (graphic) icons.set(key, graphic);
    }
    return icons;
  }
  function iconSignature(sampled, iconUrl) {
    if (sampled) {
      const tag = sampled.tagName.toLowerCase();
      if (tag === "img") {
        const img = sampled;
        return `img:${img.getAttribute("src") ?? ""}:${img.style.borderRadius}:${img.style.background}:${img.style.padding}`;
      }
      if (tag === "svg") return `svg:${sampled.innerHTML}`;
    }
    if (iconUrl) return `url:${iconUrl}`;
    return "fallback";
  }
  function activate(api, options = {}) {
    const root = options.root ?? document;
    const view = root.defaultView ?? window;
    const storage = options.storage !== void 0 ? options.storage : (() => {
      try {
        return view.localStorage;
      } catch {
        return null;
      }
    })();
    let disposed = false;
    function newRemoteWatch(host) {
      const entry = {
        stop: () => {
        },
        tree: null,
        unread: /* @__PURE__ */ new Map(),
        tracker: createUnreadTracker(
          api.threads.watchUnread ? (ids, cb) => api.threads.watchUnread(ids, cb, { hostId: host }) : void 0,
          (values) => {
            if (remoteWatches.get(host) === entry && !disposed) {
              entry.unread = values;
              scheduleApply();
            }
          }
        )
      };
      return entry;
    }
    const remoteThreadIds = /* @__PURE__ */ new Map();
    const remoteWatches = /* @__PURE__ */ new Map();
    function reconcileRemoteRows(rows) {
      const watch = api.threads.watchHostTree;
      if (!api.capabilities?.hostScopedThreads || !watch) return;
      const hosts = new Set(
        rows.flatMap(
          (row) => row.hostId?.startsWith("remote-ssh") && row.isConnected() ? [row.hostId] : []
        )
      );
      for (const [host, entry] of remoteWatches)
        if (!hosts.has(host)) {
          remoteWatches.delete(host);
          entry.tracker.clear();
          entry.stop();
        }
      for (const host of hosts) {
        if (remoteWatches.has(host)) continue;
        const entry = newRemoteWatch(host);
        remoteWatches.set(host, entry);
        try {
          entry.stop = watch(host, (value) => {
            if (disposed || api.signal.aborted || remoteWatches.get(host) !== entry) return;
            entry.tree = value ? remoteTreeFromSnapshot(host, value) : null;
            if (!value) entry.tracker.clear();
            apply();
          });
        } catch {
          remoteWatches.delete(host);
          entry.tracker.clear();
        }
      }
    }
    const releaseRemoteWatches = () => {
      const entries = [...remoteWatches.values()];
      remoteWatches.clear();
      for (const entry of entries) {
        entry.tracker.clear();
        entry.stop();
      }
    };
    let observedRows = [];
    let snapshot;
    const externalLinks = /* @__PURE__ */ new Map();
    let handoffs = EMPTY_MERGED_HANDOFFS;
    const rememberedFolds = readIds(storage, SIDEBAR_THREAD_TREE_HANDOFF_FOLDS_KEY);
    const revealedFolds = /* @__PURE__ */ new Set();
    const foldsRevealedFor = /* @__PURE__ */ new Map();
    const isFoldExpanded = (chainKey) => rememberedFolds.has(chainKey) || revealedFolds.has(chainKey);
    let delegationTimes = /* @__PURE__ */ new Map();
    const remembered = readIds(storage, SIDEBAR_THREAD_TREE_EXPANDED_KEY);
    const revealed = /* @__PURE__ */ new Set();
    const isExpanded2 = (threadId) => remembered.has(threadId) || revealed.has(threadId);
    let expandedForThreadId = null;
    let displayedParents = {};
    let laidOut = /* @__PURE__ */ new Map();
    let applyScheduled = false;
    let rafId;
    const listIds = /* @__PURE__ */ new WeakMap();
    let nextListId = 0;
    let lastTouchedRows = /* @__PURE__ */ new Set();
    let unread = /* @__PURE__ */ new Map();
    let pathColor = "neutral";
    let stopSettings = null;
    let stopThreadLinks = null;
    let stopPresentation;
    const saveExpanded = () => {
      try {
        storage?.setItem(
          SIDEBAR_THREAD_TREE_EXPANDED_KEY,
          JSON.stringify([...remembered].slice(-MAX_REMEMBERED_EXPANDED))
        );
      } catch {
      }
    };
    const saveFolds = () => {
      try {
        storage?.setItem(
          SIDEBAR_THREAD_TREE_HANDOFF_FOLDS_KEY,
          JSON.stringify([...rememberedFolds].slice(-SIDEBAR_THREAD_TREE_MAX_HANDOFF_FOLDS))
        );
      } catch {
      }
    };
    const localMountedRows = () => {
      const itemCounts = /* @__PURE__ */ new Map();
      for (const row of observedRows) {
        if (!row.isConnected()) continue;
        const item = row.element.closest('[role="listitem"]');
        if (item) itemCounts.set(item, (itemCounts.get(item) ?? 0) + 1);
      }
      const sharedItems = /* @__PURE__ */ new Set();
      for (const [item, count] of itemCounts) {
        if (count !== 1) sharedItems.add(item);
      }
      const mounted = [];
      for (const row of observedRows) {
        if (!row.isLocal || !row.threadId || !row.isConnected()) continue;
        mounted.push({ element: row.element, threadId: row.threadId });
      }
      return { mounted, sharedItems };
    };
    const byThread = (rows) => {
      const map = /* @__PURE__ */ new Map();
      for (const { element, threadId } of rows) {
        const list = map.get(threadId);
        if (list) list.push(element);
        else map.set(threadId, [element]);
      }
      return map;
    };
    const listOf = (row) => {
      const list = row.closest('[role="listitem"]')?.parentElement ?? row;
      let id = listIds.get(list);
      if (id === void 0) listIds.set(list, id = String(nextListId += 1));
      return id;
    };
    const navigate = (threadId) => {
      if (isRemoteThreadKey(threadId)) {
        const ref = remoteThreadIds.get(threadId);
        if (ref)
          void api.navigate.openThread(ref.id, { hostId: ref.host }).catch((err) => {
            if (!api.signal.aborted) console.warn("Unable to open remote Thread", err);
          });
        return;
      }
      void api.navigate.openThread(threadId).catch((error) => {
        if (!api.signal.aborted) console.warn("codexhost could not open the delegated Thread", error);
      });
    };
    const composerThreadIds = () => {
      const shown = /* @__PURE__ */ new Set();
      const all = /* @__PURE__ */ new Set();
      for (const portal of root.querySelectorAll(COMPOSER_SELECTOR)) {
        if (portal.closest(INACTIVE_VIEW_SELECTOR)) continue;
        const threadId = portal.getAttribute(COMPOSER_THREAD_ATTRIBUTE);
        if (!threadId) continue;
        all.add(threadId);
        if (portal.getClientRects().length > 0 || (portal.parentElement?.getClientRects().length ?? 0) > 0)
          shown.add(threadId);
      }
      return shown.size > 0 ? shown : all;
    };
    const openThreadId = () => {
      const active = /* @__PURE__ */ new Set();
      for (const row of observedRows) {
        if (!row.threadId || !row.isConnected() || row.element.getAttribute(ACTIVE_ATTRIBUTE2) !== "true")
          continue;
        const raw = row.threadId.replace(/^local:/u, "");
        if (row.isLocal) active.add(raw);
        else if (row.hostId && matchesRemoteThreadRow(row, row.hostId, raw))
          active.add(remoteThreadKey(row.hostId, raw));
      }
      const composers = composerThreadIds();
      if (composers.size === 1) {
        const raw = [...composers][0].replace(/^local:/u, "");
        const matches = [...active].filter(
          (id) => id === raw || [...remoteWatches.keys()].some((host2) => remoteThreadKey(host2, raw) === id)
        );
        if (matches.length === 1) return matches[0];
        if (matches.length > 1) return null;
        const hosts = [...remoteWatches].filter(
          ([, entry]) => entry.tree && Object.hasOwn(entry.tree.nodes, raw)
        );
        const sameId = observedRows.filter(
          (row) => row.isConnected() && row.threadId?.replace(/^local:/u, "") === raw
        );
        if (!hosts.length) return sameId.some((row) => !row.isLocal) ? null : raw;
        const host = hosts[0]?.[0];
        if (hosts.length !== 1 || !host || snapshot && Object.hasOwn(snapshot.nodes, raw) || Object.hasOwn(handoffs.threads, raw) || sameId.some((row) => row.isLocal || row.hostId !== host))
          return null;
        return remoteThreadKey(host, raw);
      }
      if (active.size === 1) return [...active][0];
      return null;
    };
    const cancelScheduledApply = () => {
      if (!applyScheduled) return;
      applyScheduled = false;
      if (rafId !== void 0 && typeof view.cancelAnimationFrame === "function") {
        view.cancelAnimationFrame(rafId);
        rafId = void 0;
      }
    };
    const toggle = (threadId, source, wholeTree2 = false) => {
      if (disposed || api.signal.aborted) return;
      const changed = [threadId];
      if (wholeTree2) {
        const shown = { parents: displayedParents, threads: laidOut };
        changed.push(...sidebarThreadTreeBranchesBelow(shown, threadId));
      }
      const item = source.closest('[role="listitem"]');
      const motion = item ? captureSidebarThreadTreeMotion(item, new Map(changed.map((id) => [id, isExpanded2(id)]))) : null;
      const expand = !isExpanded2(threadId);
      for (const id of changed) {
        if (expand) {
          remembered.add(id);
        } else {
          remembered.delete(id);
          revealed.delete(id);
        }
      }
      saveExpanded();
      apply();
      if (motion) {
        playSidebarThreadTreeMotion(
          motion,
          (overlay, viewport) => api.dom.mount(overlay, viewport, "append")
        );
      }
    };
    let nativeRows = /* @__PURE__ */ new Map();
    const nativeRow = (threadId, source) => {
      if (isRemoteThreadKey(threadId)) {
        const ref = remoteThreadIds.get(threadId);
        if (!ref) return null;
        const { host, id } = ref;
        const matches = observedRows.filter((row) => matchesRemoteThreadRow(row, host, id));
        const list = source?.closest('[role="listitem"]')?.parentElement;
        return list && matches.find((row) => row.element.closest('[role="listitem"]')?.parentElement === list)?.element || matches[0]?.element || null;
      }
      return nativeRows.get(threadId)?.find((element) => element.isConnected) ?? null;
    };
    const headerMenuOf = (threadId) => {
      const composers = composerThreadIds();
      if (composers.size !== 1 || !composers.has(threadId)) return null;
      const triggers = [...root.querySelectorAll(HEADER_MENU_SELECTOR)].filter(
        (trigger2) => !trigger2.closest(INACTIVE_VIEW_SELECTOR)
      );
      const shown = triggers.filter((trigger2) => trigger2.getClientRects().length > 0);
      const candidates = shown.length > 0 ? shown : triggers;
      const trigger = candidates.length === 1 ? candidates[0] : void 0;
      if (!trigger || trigger.matches(":disabled") || trigger.getAttribute("aria-disabled") === "true")
        return null;
      return trigger;
    };
    let menuRequest = 0;
    const openMenu = (threadId) => {
      if (disposed || api.signal.aborted || isRemoteThreadKey(threadId)) return;
      const request = menuRequest += 1;
      const current = () => !disposed && !api.signal.aborted && request === menuRequest;
      void (async () => {
        const composers = composerThreadIds();
        if (composers.size !== 1 || !composers.has(threadId)) await api.navigate.openThread(threadId);
        const deadline = Date.now() + MENU_WAIT_MS;
        let trigger = null;
        let settled = 0;
        while (current() && settled < MENU_SETTLE_CHECKS && Date.now() < deadline) {
          await new Promise((resolve) => view.setTimeout(resolve, MENU_POLL_MS));
          const found = headerMenuOf(threadId);
          settled = found !== null && found === trigger ? settled + 1 : found ? 1 : 0;
          trigger = found;
        }
        if (!current() || !trigger || settled < MENU_SETTLE_CHECKS || !trigger.isConnected) return;
        if (trigger.getAttribute("aria-expanded") === "true") return;
        trigger.focus({ preventScroll: true });
        trigger.dispatchEvent(
          new view.KeyboardEvent("keydown", {
            key: "ArrowDown",
            code: "ArrowDown",
            bubbles: true,
            cancelable: true
          })
        );
      })().catch((error) => {
        if (!api.signal.aborted) console.warn("codexhost could not open the Thread's menu", error);
      });
    };
    const toggleHandoff = (chainKey, source) => {
      if (disposed || api.signal.aborted) return;
      const item = source.closest('[role="listitem"]');
      const motion = item ? captureSidebarThreadTreeMotion(item) : null;
      if (isFoldExpanded(chainKey)) {
        rememberedFolds.delete(chainKey);
        revealedFolds.delete(chainKey);
      } else {
        rememberedFolds.add(chainKey);
      }
      saveFolds();
      apply();
      if (motion) {
        playSidebarThreadTreeMotion(
          motion,
          (overlay, viewport) => api.dom.mount(overlay, viewport, "append")
        );
      }
    };
    const handlers = {
      toggle,
      open: navigate,
      native: nativeRow,
      menu: openMenu,
      canOpenHeaderMenu: (id) => !isRemoteThreadKey(id),
      toggleHandoff
    };
    const localUnread = createUnreadTracker(
      api.threads.watchUnread ? (ids, cb) => api.threads.watchUnread(ids, cb) : void 0,
      (values) => {
        unread = values;
        if (!disposed && !api.signal.aborted) scheduleApply();
      }
    );
    const watchUnread = localUnread.set;
    const apply = () => {
      cancelScheduledApply();
      if (disposed || api.signal.aborted) return;
      let parents = snapshot?.parents ?? {};
      const nodes = { ...snapshot?.nodes };
      const { mounted, sharedItems } = localMountedRows();
      const visibilityByList = /* @__PURE__ */ new Map();
      const isRowListVisible = (row) => {
        if (options.isRowListVisible) return options.isRowListVisible(row);
        const list = row.closest('[role="listitem"]')?.parentElement;
        if (!list) return false;
        let visible = visibilityByList.get(list);
        if (visible === void 0) {
          visible = defaultIsListVisible(list);
          visibilityByList.set(list, visible);
        }
        return visible;
      };
      const sources = [...remoteWatches.values()].flatMap(
        (entry) => entry.tree ? [entry.tree] : []
      );
      const remoteOrder = /* @__PURE__ */ new Map();
      remoteThreadIds.clear();
      for (const remoteTree of sources) {
        const remote = projectRemoteTree(remoteTree, observedRows, (row) => {
          const item = row.element.closest('[role="listitem"]');
          return !!item && item !== row.element && !sharedItems.has(item) && isRowListVisible(row.element) && canRenderSidebarThreadTree(row.element);
        });
        const entry = remoteWatches.get(remoteTree.hostId);
        if (entry) entry.tracker.set([...remote.rawIds.values()]);
        mounted.push(...remote.mounted);
        parents = { ...parents, ...remote.parents };
        for (const [key, id] of remote.rawIds) {
          remoteThreadIds.set(key, { host: remoteTree.hostId, id });
          const order = remoteTree.times.get(id);
          if (order !== void 0) remoteOrder.set(key, order);
          const node = remoteTree.nodes[id];
          if (node) nodes[key] = node;
        }
      }
      const rows = byThread(mounted);
      nativeRows = rows;
      const sampledIcons = collectSampledIcons(observedRows);
      const unreadOf = (id) => {
        const ref = remoteThreadIds.get(id);
        return ref ? remoteWatches.get(ref.host)?.unread.get(ref.id) === true : unread.get(id) === true;
      };
      const current = openThreadId();
      if (current === null || !Object.hasOwn(parents, current)) expandedForThreadId = null;
      else if (current !== expandedForThreadId) {
        expandedForThreadId = current;
        const seen = /* @__PURE__ */ new Set([current]);
        for (let parentId = parents[current]; parentId !== void 0 && !seen.has(parentId); parentId = Object.hasOwn(parents, parentId) ? parents[parentId] : void 0) {
          seen.add(parentId);
          if (!isExpanded2(parentId)) revealed.add(parentId);
        }
      }
      const planned = [];
      for (const row of mounted) {
        if (!isRowListVisible(row.element)) continue;
        const item = row.element.closest('[role="listitem"]');
        const renderable = item !== null && item !== row.element && item.parentElement !== null && !sharedItems.has(item) && canRenderSidebarThreadTree(row.element);
        planned.push({
          ...row,
          key: String(planned.length),
          list: listOf(row.element),
          renderable
        });
      }
      const corroborated = new Set(handoffs.corroborated);
      const threads = /* @__PURE__ */ new Map();
      for (const [threadId, node] of Object.entries(nodes)) {
        threads.set(threadId, {
          status: mapTreeStatus(node.status),
          archived: node.archived,
          deleted: corroborated.has(threadId) ? false : isDeleted(threadId, node, rows),
          // The newest delegation first; Threads without a delegation time keep their id order.
          order: remoteThreadIds.has(threadId) ? remoteOrder.get(threadId) ?? -1 : delegationOrder(delegationTimes, threadId),
          unread: unreadOf(threadId)
        });
      }
      for (const [threadId, status] of Object.entries(handoffs.statuses)) {
        if (threads.has(threadId)) continue;
        threads.set(threadId, {
          status: mapTreeStatus(status),
          archived: false,
          deleted: false,
          order: delegationOrder(delegationTimes, threadId),
          unread: unreadOf(threadId)
        });
      }
      displayedParents = parents;
      laidOut = threads;
      const way = new Set(
        current === null ? [] : sidebarThreadTreeWay({ parents, threads }, current)
      );
      for (const chain of sidebarThreadTreeHandoffChains({
        parents,
        threads,
        handoffs: handoffs.links
      })) {
        const chainKey = handoffChainKey(chain);
        if (current === null || !chain.slice(1).some((threadId) => way.has(threadId))) {
          foldsRevealedFor.delete(chainKey);
          continue;
        }
        if (foldsRevealedFor.get(chainKey) === current) continue;
        foldsRevealedFor.set(chainKey, current);
        if (!isFoldExpanded(chainKey)) revealedFolds.add(chainKey);
      }
      const plans = planSidebarThreadTree({
        parents,
        threads,
        rows: planned,
        expanded: isExpanded2,
        handoffs: handoffs.links,
        handoffExpanded: isFoldExpanded
      });
      const broken = /* @__PURE__ */ new Set();
      for (const row of planned) {
        const plan = plans.get(row.key);
        if (!row.renderable && (plan?.kind === "root" || plan?.kind === "virtual"))
          broken.add(`${row.list}\0${plan.tree.threadId}`);
      }
      const harnessInfo = (harnessId, hostId) => {
        const described = hostId === "local" ? api.harnesses.describe(harnessId) : api.harnesses.describe(harnessId, { hostId });
        const name = described?.name ?? (harnessId === "codex" ? "Codex" : harnessId);
        const sampled = sampledIcons.get(JSON.stringify([hostId, harnessId]));
        const iconUrl = described?.icon;
        return {
          name,
          ...iconUrl ? { iconUrl } : {},
          ...sampled ? { sampled } : {},
          signature: `${harnessId}|${name}|${iconSignature(sampled, iconUrl)}`
        };
      };
      const nativeTitle = (threadId) => rows.get(threadId)?.[0]?.getAttribute(TITLE_ATTRIBUTE)?.trim() || void 0;
      const nativeAgent = (threadId) => rows.get(threadId)?.[0]?.querySelector(`[${AGENT_ICON_ATTRIBUTE}]`)?.getAttribute(AGENT_ICON_ATTRIBUTE)?.trim() || void 0;
      const display = (threadId) => {
        const node = Object.hasOwn(nodes, threadId) ? nodes[threadId] : void 0;
        const fallback = !node && Object.hasOwn(handoffs.threads, threadId) ? handoffs.threads[threadId] : void 0;
        const harnessId = node?.harnessId ?? fallback?.agent ?? nativeAgent(threadId) ?? "codex";
        const harness = harnessInfo(harnessId, remoteThreadIds.get(threadId)?.host ?? "local");
        const describedTitle = node ? node.title?.trim() || void 0 : fallback?.title?.trim() || void 0;
        return {
          title: nativeTitle(threadId) ?? describedTitle ?? harness.name,
          agent: harnessId,
          harness,
          current: threadId === current,
          way: way.has(threadId)
        };
      };
      const opensOf = (activity) => {
        const { firstPending, firstUnread } = activity;
        return {
          ...firstPending === void 0 ? {} : { pending: { threadId: firstPending, title: display(firstPending).title } },
          ...firstUnread === void 0 ? {} : { unread: { threadId: firstUnread, title: display(firstUnread).title } }
        };
      };
      const viewOf = (tree, handoff = [], handoffFold) => ({
        ...tree,
        nodes: tree.nodes.map((node) => ({
          ...node,
          ...display(node.threadId),
          opens: opensOf(node.activity)
        })),
        root: display(tree.threadId),
        opens: opensOf(tree.activity),
        ...handoff.length > 0 ? { handoff: handoff.map((unit) => viewOf(unit)) } : {},
        ...handoff.length > 0 && handoffFold ? { handoffFold } : {}
      });
      const locale = detectLocale(root);
      const labels = sidebarThreadTreeLabels(locale);
      const resolved = planned.map((row) => {
        const plan = plans.get(row.key) ?? PLAIN;
        const keepNative = plan.kind === "hidden" && isRemoteThreadKey(row.threadId) && (nodes[row.threadId]?.status !== "idle" || row.element.contains(root.activeElement) || row.element.matches(
          '[aria-busy="true"],[data-app-action-sidebar-thread-active="true"],[data-app-action-sidebar-thread-selected="true"]'
        ) || !!row.element.querySelector('[aria-busy="true"],[role="progressbar"]'));
        return !row.renderable || keepNative || plan.kind === "hidden" && broken.has(`${row.list}\0${plan.rootId}`) ? { row, plan: PLAIN } : { row, plan };
      });
      measureSidebarThreadTreeRows(
        api.id,
        resolved.filter(({ plan }) => plan.kind === "root" || plan.kind === "virtual").map(({ row }) => row.element)
      );
      const touched = /* @__PURE__ */ new Set();
      for (const { row, plan } of resolved) {
        touched.add(row.element);
        if (plan.kind === "root" || plan.kind === "virtual") {
          setSidebarThreadTreeRowHidden(api, row.element, false);
          const render = plan.kind === "root" ? renderSidebarThreadTreeRoot : renderSidebarThreadTreeVirtual;
          render(
            api,
            row.element,
            viewOf(plan.tree, plan.handoff, plan.handoffFold),
            labels,
            handlers,
            locale
          );
          continue;
        }
        clearSidebarThreadTreeRow(api, row.element);
        setSidebarThreadTreeRowHidden(api, row.element, plan.kind === "hidden");
      }
      for (const { element } of mounted) {
        if (touched.has(element)) continue;
        clearSidebarThreadTreeRow(api, element);
        setSidebarThreadTreeRowHidden(api, element, false);
      }
      for (const previous of lastTouchedRows) {
        if (touched.has(previous) || !previous.isConnected) continue;
        clearSidebarThreadTreeRow(api, previous);
        setSidebarThreadTreeRowHidden(api, previous, false);
      }
      lastTouchedRows = touched;
      syncObserverScope();
    };
    const scheduleApply = () => {
      if (disposed || api.signal.aborted || applyScheduled) return;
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
    const REMOTE_ROW_ATTRIBUTES = [
      "aria-busy",
      "data-app-action-sidebar-thread-host-id",
      "data-app-action-sidebar-thread-id",
      "data-app-action-sidebar-thread-selected",
      "data-app-action-sidebar-thread-pinned"
    ];
    const SIDEBAR_ATTRIBUTE_FILTER = [
      ACTIVE_ATTRIBUTE2,
      TITLE_ATTRIBUTE,
      AGENT_ICON_ATTRIBUTE,
      "data-app-action-sidebar-project-collapsed",
      "data-app-action-sidebar-section-collapsed"
    ];
    const FALLBACK_ATTRIBUTE_FILTER = [...SIDEBAR_ATTRIBUTE_FILTER, COMPOSER_THREAD_ATTRIBUTE];
    const isSidebarMutationRelevant = (mutation, attached) => {
      const target = mutation.target instanceof view.Element ? mutation.target : mutation.target.parentElement;
      if (!target) return false;
      if (target.closest(SIDEBAR_TREE_OWNED_SELECTOR)) return false;
      if (mutation.attributeName && REMOTE_ROW_ATTRIBUTES.includes(mutation.attributeName)) {
        const row = target.closest("[data-app-action-sidebar-thread-row]");
        if (!row) return false;
        const host = row.getAttribute("data-app-action-sidebar-thread-host-id");
        return host !== null && remoteWatches.has(host) || observedRows.some(
          (entry) => entry.element === row && entry.hostId && remoteWatches.has(entry.hostId)
        );
      }
      if (!attached) {
        if (mutation.attributeName === COMPOSER_THREAD_ATTRIBUTE) return true;
        const touchesSidebar = target.closest(SIDEBAR_SELECTOR) !== null || target.closest('[role="listitem"]') !== null || [...mutation.addedNodes, ...mutation.removedNodes].some(
          (node) => node instanceof view.Element && !node.matches(SIDEBAR_TREE_OWNED_SELECTOR) && (node.matches(WATCHED_SELECTOR) || node.querySelector(WATCHED_SELECTOR) !== null)
        );
        if (!touchesSidebar) return false;
      }
      if (mutation.type === "childList" && [...mutation.addedNodes, ...mutation.removedNodes].every(
        (node) => node instanceof view.Element && node.matches(SIDEBAR_TREE_OWNED_SELECTOR)
      ))
        return false;
      return true;
    };
    const ObserverCtor = view.MutationObserver ?? globalThis.MutationObserver;
    let observedSidebar = null;
    let observedSidebarParent = null;
    let observingRemoteRows = false;
    let trackedComposers = [];
    let composerAncestors = /* @__PURE__ */ new Set();
    const collectAncestors = (element, into) => {
      for (let parent = element.parentElement; parent; parent = parent.parentElement)
        into.add(parent);
    };
    const sidebarObserver = ObserverCtor ? new ObserverCtor((mutations) => {
      if (disposed || api.signal.aborted) return;
      if (observedSidebar === null) {
        if (root.querySelector(SIDEBAR_SELECTOR)) {
          bindObservers();
          scheduleApply();
          return;
        }
        if (mutations.some((m) => isSidebarMutationRelevant(m, false))) scheduleApply();
        return;
      }
      if (mutations.some((m) => isSidebarMutationRelevant(m, true))) scheduleApply();
    }) : null;
    const composerAttrObserver = ObserverCtor ? new ObserverCtor(() => {
      if (disposed || api.signal.aborted) return;
      if (observedSidebar) bindLifecycle();
      scheduleApply();
    }) : null;
    const lifecycleObserver = ObserverCtor ? new ObserverCtor((mutations) => {
      if (disposed || api.signal.aborted) return;
      if (!observedSidebar || !observedSidebar.isConnected || !observedSidebar.matches(SIDEBAR_SELECTOR) || observedSidebar.parentElement !== observedSidebarParent) {
        bindObservers();
        scheduleApply();
        return;
      }
      if (mutations.some(
        ({ attributeName }) => attributeName && VIEW_STATE_ATTRIBUTES.includes(attributeName)
      ))
        scheduleApply();
      const composerDisconnected = trackedComposers.some(
        (portal) => !portal.isConnected || !portal.hasAttribute(COMPOSER_THREAD_ATTRIBUTE)
      );
      const composerAddedOrViewChanged = mutations.some((mutation) => {
        if (mutation.type !== "childList") return false;
        for (const node of mutation.addedNodes) {
          if (node instanceof view.Element && node.hasAttribute(COMPOSER_THREAD_ATTRIBUTE))
            return true;
        }
        return mutation.target instanceof view.Element && mutation.target !== root.body && mutation.target !== root.documentElement && composerAncestors.has(mutation.target);
      });
      if (composerDisconnected || composerAddedOrViewChanged) {
        bindLifecycle();
        scheduleApply();
      }
    }) : null;
    const bindLifecycle = () => {
      lifecycleObserver?.disconnect();
      trackedComposers = [];
      composerAncestors = /* @__PURE__ */ new Set();
      if (!lifecycleObserver || !observedSidebar) return;
      const watched = /* @__PURE__ */ new Set();
      collectAncestors(observedSidebar, watched);
      trackedComposers = [...root.querySelectorAll(`[${COMPOSER_THREAD_ATTRIBUTE}]`)];
      for (const portal of trackedComposers) {
        collectAncestors(portal, composerAncestors);
        for (const ancestor of composerAncestors) watched.add(ancestor);
      }
      lifecycleObserver.observe(observedSidebar, {
        attributes: true,
        attributeFilter: ["data-app-action-sidebar-scroll"],
        subtree: false
      });
      for (const ancestor of watched) {
        const isComposerContainer = composerAncestors.has(ancestor) && ancestor !== root.body && ancestor !== root.documentElement;
        lifecycleObserver.observe(ancestor, {
          childList: true,
          subtree: false,
          ...isComposerContainer ? { attributeFilter: VIEW_STATE_ATTRIBUTES } : {}
        });
      }
      for (const portal of trackedComposers)
        lifecycleObserver.observe(portal, { attributeFilter: VIEW_STATE_ATTRIBUTES });
    };
    const bindObservers = () => {
      sidebarObserver?.disconnect();
      composerAttrObserver?.disconnect();
      lifecycleObserver?.disconnect();
      trackedComposers = [];
      composerAncestors = /* @__PURE__ */ new Set();
      if (!sidebarObserver) return;
      const sidebar = root.querySelector(SIDEBAR_SELECTOR);
      if (sidebar) {
        observedSidebar = sidebar;
        observedSidebarParent = sidebar.parentElement;
        observingRemoteRows = remoteWatches.size > 0;
        sidebarObserver.observe(sidebar, {
          attributes: true,
          attributeFilter: observingRemoteRows ? [...SIDEBAR_ATTRIBUTE_FILTER, ...REMOTE_ROW_ATTRIBUTES] : SIDEBAR_ATTRIBUTE_FILTER,
          childList: true,
          subtree: true
        });
        composerAttrObserver?.observe(root.documentElement, {
          attributes: true,
          attributeFilter: [COMPOSER_THREAD_ATTRIBUTE],
          subtree: true
        });
        bindLifecycle();
      } else {
        observedSidebar = null;
        observedSidebarParent = null;
        sidebarObserver.observe(root.documentElement, {
          attributes: true,
          attributeFilter: FALLBACK_ATTRIBUTE_FILTER,
          childList: true,
          subtree: true
        });
      }
    };
    const syncObserverScope = () => {
      if (disposed || api.signal.aborted || !sidebarObserver) return;
      if (observedSidebar === null) {
        if (root.querySelector(SIDEBAR_SELECTOR)) bindObservers();
        return;
      }
      if (!observedSidebar.isConnected || !observedSidebar.matches(SIDEBAR_SELECTOR) || observedSidebar.parentElement !== observedSidebarParent || observingRemoteRows !== remoteWatches.size > 0) {
        bindObservers();
        return;
      }
      const portals = [...root.querySelectorAll(`[${COMPOSER_THREAD_ATTRIBUTE}]`)];
      if (portals.length !== trackedComposers.length || portals.some((portal, index) => portal !== trackedComposers[index])) {
        bindLifecycle();
      }
    };
    const disconnectObservers = () => {
      sidebarObserver?.disconnect();
      composerAttrObserver?.disconnect();
      lifecycleObserver?.disconnect();
      observedSidebar = null;
      observedSidebarParent = null;
      trackedComposers = [];
      composerAncestors = /* @__PURE__ */ new Set();
    };
    bindObservers();
    const stopUnreadWatches = localUnread.clear;
    const showPathColor = (color) => {
      if (disposed || api.signal.aborted || color === pathColor) return;
      pathColor = color;
      setSidebarThreadTreePathColor(api, root, color);
    };
    const watchSettings = () => {
      const storage2 = api.storage;
      if (typeof storage2?.get !== "function" || typeof storage2.onChange !== "function") return;
      let saved = false;
      try {
        stopSettings = storage2.onChange((values) => {
          saved = true;
          showPathColor(pathColorOf(values));
        });
      } catch (error) {
        if (!api.signal.aborted) console.warn("codexhost could not watch the extension's settings", error);
      }
      let reading;
      try {
        reading = storage2.get();
      } catch (error) {
        reading = Promise.reject(error);
      }
      reading.then(
        (values) => {
          if (!saved) showPathColor(pathColorOf(values));
        },
        (error) => {
          if (!api.signal.aborted) console.warn("codexhost could not read the extension's settings", error);
        }
      );
    };
    const stopSettingsWatch = () => {
      try {
        stopSettings?.();
      } catch {
      }
      stopSettings = null;
    };
    const stopThreadLinksWatch = () => {
      try {
        stopThreadLinks?.();
      } catch {
      }
      stopThreadLinks = null;
    };
    api.track(releaseRemoteWatches);
    const stopPresentationWatch = () => {
      const stop = stopPresentation;
      stopPresentation = void 0;
      try {
        stop?.();
      } catch {
      }
    };
    const cleanup = () => {
      if (disposed) return;
      disposed = true;
      stopPresentationWatch();
      releaseRemoteWatches();
      cancelScheduledApply();
      stopUnreadWatches();
      stopSettingsWatch();
      stopThreadLinksWatch();
      disconnectObservers();
      clearSidebarThreadTree(api, root);
      lastTouchedRows.clear();
    };
    api.track(() => {
      stopPresentationWatch();
      releaseRemoteWatches();
      cancelScheduledApply();
      stopUnreadWatches();
      stopSettingsWatch();
      stopThreadLinksWatch();
      disconnectObservers();
      cancelSidebarThreadTreeMotion();
    });
    const onFocusChange = (event) => {
      if (remoteWatches.size === 0 || !(event.target instanceof view.Element)) return;
      const row = event.target.closest("[data-app-action-sidebar-thread-row]");
      const host = row?.getAttribute("data-app-action-sidebar-thread-host-id");
      if (host && remoteWatches.has(host)) scheduleApply();
    };
    root.addEventListener("focusin", onFocusChange);
    root.addEventListener("focusout", onFocusChange);
    api.track(() => {
      root.removeEventListener("focusin", onFocusChange);
      root.removeEventListener("focusout", onFocusChange);
    });
    mountSidebarThreadTreePathColors(api, root);
    stopPresentation = api.harnesses.onChange?.((host) => {
      if (host === "local" || remoteWatches.has(host)) scheduleApply();
    });
    watchSettings();
    if (!disposed && !api.signal.aborted) {
      stopThreadLinks = subscribeThreadLinks(root, (next) => {
        if (disposed || api.signal.aborted) return;
        if (!applyThreadLinksSnapshot(externalLinks, next)) return;
        const nextHandoffs = mergeHandoffs(snapshot, externalLinks.values());
        if (sameHandoffs(nextHandoffs, handoffs)) return;
        handoffs = nextHandoffs;
        if (!snapshot) return;
        watchUnread([...Object.keys(snapshot.nodes), ...Object.keys(handoffs.threads)]);
        scheduleApply();
      });
    }
    api.sidebar.observeRows((current) => {
      observedRows = current;
      reconcileRemoteRows(current);
      apply();
    });
    api.threads.watchTree((current) => {
      snapshot = current;
      handoffs = mergeHandoffs(current, externalLinks.values());
      delegationTimes = delegationTimesOfTree(current);
      watchUnread([...Object.keys(current.nodes), ...Object.keys(handoffs.threads)]);
      apply();
    });
    return cleanup;
  }

  // src/index.ts
  define({ activate });
})();
