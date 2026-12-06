// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { remoteTreeFromSnapshot, projectRemoteTree, remoteThreadKey } from "../src/ssh-tree.js";
import { threadTreeSnapshotSchema } from "@codexhost/shared-contracts";
const host = "remote-ssh:test";
function row(list: HTMLElement, id: string) {
  const item = document.createElement("div"),
    el = document.createElement("div");
  item.setAttribute("role", "listitem");
  el.dataset.appActionSidebarThreadId = "local:" + id;
  el.dataset.appActionSidebarThreadHostId = host;
  list.append(item);
  item.append(el);
  return {
    hostId: host,
    isLocal: false,
    threadId: id,
    draftId: null,
    element: el,
    isConnected: () => true,
  };
}
function remoteTree(parents: Record<string, string>, untitled?: string) {
  const ids = [...new Set([...Object.keys(parents), ...Object.values(parents)])];
  return remoteTreeFromSnapshot(
    host,
    threadTreeSnapshotSchema.parse({
      revision: 1,
      parents,
      truncated: false,
      nodes: Object.fromEntries(
        ids.map((id) => [
          id,
          {
            harnessId: "codex",
            status: id === untitled ? "waiting" : "idle",
            archived: false,
            ...(id === untitled ? {} : { title: id }),
          },
        ]),
      ),
    }),
  );
}
it("keeps a virtualized middle generation and counts an untitled waiting grandchild", () => {
  const g = row(document.createElement("div"), "g");
  const projected = projectRemoteTree(remoteTree({ p: "g", c: "p" }, "c"), [g], () => true);
  expect(projected.parents).toEqual({
    [remoteThreadKey(host, "p")]: remoteThreadKey(host, "g"),
    [remoteThreadKey(host, "c")]: remoteThreadKey(host, "p"),
  });
});
it("folds a duplicate child only in lists with the real root and checks each mounted row once", () => {
  const project = document.createElement("div"),
    recent = document.createElement("div");
  const p = row(project, "p"),
    c = row(project, "c"),
    other = row(recent, "c");
  const parents = Object.fromEntries(Array.from({ length: 2400 }, (_, i) => ["child" + i, "p"]));
  parents.c = "p";
  const usable = vi.fn(() => true);
  const o = projectRemoteTree(remoteTree(parents), [other, c, p], usable);
  expect(o.mounted.map((r) => r.element)).toEqual([p.element, c.element]);
  expect(Object.keys(o.parents)).toHaveLength(2401);
  expect(usable.mock.calls.length).toBeLessThanOrEqual(3);
});
