import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Navigation, RouteId, Scenario, StorageAdapter, StoredRecord } from "../contracts";
import {
  buildCounterpartTemplate,
  createFallbackShareService,
  createSwappedScenario,
  mountShareView,
  type CameraScanner,
  type PeerDevice,
  type SharePayload,
  type ShareService,
  type TransferProgress,
} from "./index";

// --- Minimal DOM shim for Node Vitest environment ---
class MockClassList {
  private set = new Set<string>();
  add(...names: string[]): void {
    for (const n of names) {
      for (const part of n.split(/\s+/).filter(Boolean)) this.set.add(part);
    }
  }
  contains(name: string): boolean {
    return this.set.has(name);
  }
  toString(): string {
    return [...this.set].join(" ");
  }
}

class MockElement {
  tagName: string;
  children: MockElement[] = [];
  parentNode: MockElement | null = null;
  attributes = new Map<string, string>();
  dataset: Record<string, string> = {};
  classList = new MockClassList();
  listeners = new Map<string, Array<(event: { type: string; preventDefault: () => void; target: MockElement }) => void>>();
  id = "";
  type = "";
  name = "";
  value = "";
  placeholder = "";
  autocomplete = "";
  accept = "";
  checked = false;
  required = false;
  disabled = false;
  hidden = false;
  selected = false;
  max = 100;
  files: File[] | null = null;
  focused = false;
  private _textContent = "";

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  set className(val: string) {
    this.classList = new MockClassList();
    this.classList.add(val);
  }
  get className(): string {
    return this.classList.toString();
  }

  set textContent(val: string) {
    this._textContent = val;
    this.children = [];
  }
  get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join("");
  }

  append(...nodes: (MockElement | string)[]): void {
    for (const node of nodes) {
      if (typeof node === "string") {
        this._textContent += node;
      } else {
        node.parentNode = this;
        this.children.push(node);
      }
    }
  }

  replaceChildren(...nodes: (MockElement | string)[]): void {
    this.children = [];
    this._textContent = "";
    this.append(...nodes);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "id") this.id = value;
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, fn: (event: { type: string; preventDefault: () => void; target: MockElement }) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatchEvent(event: { type: string; preventDefault?: () => void }): void {
    const ev = { type: event.type, preventDefault: event.preventDefault ?? (() => undefined), target: this };
    for (const fn of this.listeners.get(event.type) ?? []) {
      fn(ev);
    }
  }

  click(): void {
    if (this.disabled) return;
    if (this.tagName === "INPUT" && this.type === "checkbox") {
      this.checked = !this.checked;
    }
    this.dispatchEvent({ type: "click" });
  }

  focus(): void {
    this.focused = true;
  }
}

function findAll(root: MockElement, predicate: (el: MockElement) => boolean): MockElement[] {
  const out: MockElement[] = [];
  const visit = (node: MockElement): void => {
    if (predicate(node)) out.push(node);
    for (const child of node.children) visit(child);
  };
  visit(root);
  return out;
}

function findByText(root: MockElement, tag: string, textIncludes: string): MockElement | undefined {
  return findAll(
    root,
    (el) => el.tagName === tag.toUpperCase() && el.textContent.includes(textIncludes),
  )[0];
}

function installMockDom(): { root: MockElement; cleanup: () => void } {
  const prevDoc = globalThis.document;
  const prevSession = globalThis.sessionStorage;
  const prevLocal = globalThis.localStorage;

  const sessionMap = new Map<string, string>();
  const localMap = new Map<string, string>();

  const makeStorage = (map: Map<string, string>) => ({
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  });

  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new MockElement(tag),
    createElementNS: (_ns: string, tag: string) => new MockElement(tag),
  };
  (globalThis as unknown as { sessionStorage: unknown }).sessionStorage = makeStorage(sessionMap);
  (globalThis as unknown as { localStorage: unknown }).localStorage = makeStorage(localMap);

  const root = new MockElement("div");
  return {
    root,
    cleanup: () => {
      (globalThis as unknown as { document: unknown }).document = prevDoc;
      (globalThis as unknown as { sessionStorage: unknown }).sessionStorage = prevSession;
      (globalThis as unknown as { localStorage: unknown }).localStorage = prevLocal;
    },
  };
}

function makeScenario(overrides: Partial<Scenario> = {}): Scenario {
  return {
    id: "scen-raise-1",
    revision: 1,
    topic: "Ask for a raise",
    counterpart: "Morgan",
    role: "Engineering Manager",
    goal: "Agree on a 10% raise or a written Q2 review date",
    constraints: ["Keep the tone collaborative", "Need a clear timeline"],
    persona: { preset: "skeptical", tone: 65, stubbornness: 70, compromise: 35, chattiness: 45 },
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
    ...overrides,
  };
}

function makeNav(): { nav: Navigation; routes: RouteId[] } {
  const routes: RouteId[] = ["sharing"];
  const nav: Navigation = {
    current: () => routes[routes.length - 1] ?? "sharing",
    go: (route) => {
      routes.push(route);
    },
    back: () => {
      if (routes.length > 1) routes.pop();
    },
    subscribe: () => () => undefined,
  };
  return { nav, routes };
}

function makeMemoryStorage(): { adapter: StorageAdapter; records: Map<string, StoredRecord> } {
  const records = new Map<string, StoredRecord>();
  const adapter: StorageAdapter = {
    tier: 1,
    list: async () => [...records.values()],
    get: async (id) => records.get(id) ?? null,
    upsert: async (id, data) => {
      const rec = { id, updatedAt: new Date().toISOString(), data };
      records.set(id, rec);
      return rec;
    },
    remove: async (id) => records.delete(id),
    subscribe: () => () => undefined,
    exportBundle: async () => ({
      schemaVersion: 1,
      appId: "talk-it-through",
      exportedAt: new Date().toISOString(),
      records: [...records.values()],
    }),
    importBundle: async () => 0,
  };
  return { adapter, records };
}

async function flushAsync(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

describe("Slice 10: role-swap helpers", () => {
  it("builds a counterpart template without pre-confirming the recipient's goal or limits", () => {
    const source = makeScenario();
    const tpl = buildCounterpartTemplate(source, "Alex");
    expect(tpl.yourAssumedRole).toContain("Morgan");
    expect(tpl.yourAssumedRole).toContain("Engineering Manager");
    expect(tpl.counterpart).toBe("Alex");
    expect(tpl.suggestedGoal).toBe("");
    expect(tpl.suggestedConstraints).toEqual([]);
  });

  it("requires goal and limits before creating a swapped scenario", () => {
    const source = makeScenario();
    expect(() => createSwappedScenario(source, { myGoal: "", myConstraints: ["Limit 1"] })).toThrow();
    expect(() => createSwappedScenario(source, { myGoal: "Keep budget flat", myConstraints: [] })).toThrow();

    const swapped = createSwappedScenario(
      source,
      { myGoal: "Align on Q2 criteria", myConstraints: ["Cannot approve off-cycle raise"] },
      "Alex",
    );
    expect(swapped.id).not.toBe(source.id);
    expect(swapped.goal).toBe("Align on Q2 criteria");
    expect(swapped.constraints).toEqual(["Cannot approve off-cycle raise"]);
    expect(swapped.counterpart).toBe("Alex");
  });
});

describe("Slice 10: Sharing and friend practice view", () => {
  let dom: ReturnType<typeof installMockDom>;

  beforeEach(() => {
    dom = installMockDom();
  });

  afterEach(() => {
    dom.cleanup();
  });

  it("handles 30 paired entries, revoked peers, and clear disclosure on unpair", async () => {
    const peers: PeerDevice[] = Array.from({ length: 30 }, (_, i) => ({
      id: `peer-${i + 1}`,
      label: `Friend Device ${i + 1}`,
      verificationCode: `${100 + i}-999`,
      status: i === 0 ? "revoked" : "verified",
      pairedAt: "2026-12-27T00:00:00.000Z",
    }));

    const share = createFallbackShareService({ initialPeers: peers });
    const { nav } = makeNav();

    const cleanup = mountShareView({
      root: dom.root as unknown as HTMLElement,
      services: { share, scenarios: [makeScenario()] },
      navigation: nav,
      route: "sharing",
    });

    await flushAsync();

    const rootEl = dom.root;
    const peersHeading = findByText(rootEl, "h2", "Paired devices (30 / 30)");
    expect(peersHeading).toBeDefined();

    const rows = findAll(rootEl, (el) => el.classList.contains("share-peer-row"));
    expect(rows).toHaveLength(30);

    // Revoked peer conveys status via text badge, never color alone
    const revokedBadge = findByText(rootEl, "span", "Revoked");
    expect(revokedBadge).toBeDefined();
    expect(findByText(rootEl, "span", "Revoked — re-pair to share again.")).toBeDefined();

    // Small-group limit (30) enforced when adding a 31st peer
    await expect(share.answer({ roomCode: "WXYZ-1234" })).rejects.toThrow(/30/);

    // Unpairing removes local trust and discloses that existing copies remain
    const unpairBtn = findByText(rootEl, "button", "Unpair Friend Device 2");
    expect(unpairBtn).toBeDefined();
    unpairBtn!.click();
    await flushAsync();

    const status = findAll(rootEl, (el) => el.getAttribute("role") === "status")[0];
    expect(status?.textContent).toContain("existing copies on Friend Device 2 remain there");
    expect(findByText(rootEl, "h2", "Paired devices (29 / 30)")).toBeDefined();

    cleanup();
  });

  it("handles camera denial gracefully with accessible status and fallback options", async () => {
    const camera: CameraScanner = {
      isSupported: () => true,
      scan: async () => ({ denied: true }),
      stop: vi.fn(),
    };
    const { nav } = makeNav();

    const cleanup = mountShareView({
      root: dom.root as unknown as HTMLElement,
      services: { camera },
      navigation: nav,
      route: "sharing",
    });
    await flushAsync();

    const scanBtn = findByText(dom.root, "button", "Scan QR with camera");
    expect(scanBtn).toBeDefined();
    scanBtn!.click();
    await flushAsync();

    const status = findAll(dom.root, (el) => el.getAttribute("role") === "status")[0];
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.textContent).toContain("Camera access was denied");

    const roomInput = findAll(dom.root, (el) => el.name === "roomCode")[0];
    expect(roomInput?.focused).toBe(true);

    cleanup();
  });

  it("lets a recipient preview, decline (cancel writes nothing), accept, and start swapped-role practice", async () => {
    const { adapter, records } = makeMemoryStorage();
    let incomingListener: ((payload: SharePayload) => void) | undefined;

    const incomingScenario = makeScenario({ id: "remote-scen-1", topic: "Discuss the rent" });
    const payload: SharePayload = {
      transferId: "tx-incoming-1",
      kind: "scenario",
      sourceId: incomingScenario.id,
      revision: 1,
      senderLabel: "Sam",
      scenario: incomingScenario,
      sentAt: "2026-12-27T01:00:00.000Z",
      disclosedConstraints: incomingScenario.constraints,
    };

    const acceptSpy = vi.fn(async () => {
      const savedCopy = { ...incomingScenario, id: "local-copy-1" };
      await adapter.upsert(savedCopy.id, savedCopy as unknown as Record<string, unknown>);
      return { savedScenarioId: savedCopy.id, scenario: savedCopy };
    });
    const cancelSpy = vi.fn(async () => undefined);

    const share: ShareService = {
      invite: async () => ({
        inviteId: "inv-1",
        roomCode: "ABCD-2345",
        qrPayload: '{"roomCode":"ABCD-2345"}',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
      answer: async () => ({
        peer: {
          id: "peer-sam",
          label: "Sam",
          verificationCode: "123-456",
          status: "pending",
          pairedAt: new Date().toISOString(),
        },
        verificationCode: "123-456",
      }),
      verify: async (peerId) => ({
        id: peerId,
        label: "Sam",
        verificationCode: "123-456",
        status: "verified",
        pairedAt: new Date().toISOString(),
      }),
      send: async () => ({
        transferId: "tx-send-1",
        direction: "send",
        stage: "completed",
        sentFrames: 1,
        totalFrames: 1,
        missingFrames: [],
        percent: 100,
        message: "Sent",
      }),
      accept: acceptSpy,
      cancel: cancelSpy,
      listPeers: async () => [],
      unpair: async () => undefined,
      onProgress: () => () => undefined,
      onIncoming: (listener) => {
        incomingListener = listener;
        return () => {
          incomingListener = undefined;
        };
      },
    };

    const { nav, routes } = makeNav();
    const onStartFriendPractice = vi.fn();

    const cleanup = mountShareView({
      root: dom.root as unknown as HTMLElement,
      services: { share, storage: adapter, onStartFriendPractice },
      navigation: nav,
      route: "sharing",
    });
    await flushAsync();

    // 1. Emit incoming share and decline -> Cancel writes nothing
    incomingListener?.(payload);
    expect(findByText(dom.root, "strong", "Sam wants to share a scenario")).toBeDefined();

    const declineBtn = findByText(dom.root, "button", "Decline & discard");
    declineBtn!.click();
    await flushAsync();

    expect(cancelSpy).toHaveBeenCalledWith("tx-incoming-1");
    expect(acceptSpy).not.toHaveBeenCalled();
    expect(records.size).toBe(0);

    // 2. Emit incoming share again and accept into library
    incomingListener?.(payload);
    const acceptBtn = findByText(dom.root, "button", "Accept into library");
    acceptBtn!.click();
    await flushAsync();

    expect(acceptSpy).toHaveBeenCalledWith("tx-incoming-1");
    expect(records.size).toBe(1);

    // 3. Open swapped-role practice and require goal, limits, and confirmation
    const swapBtn = findByText(dom.root, "button", "Practise as the other person (swap roles)");
    expect(swapBtn).toBeDefined();
    swapBtn!.click();

    const form = findAll(dom.root, (el) => el.classList.contains("share-swap-box"))[0]?.children.find(
      (c) => c.tagName === "FORM",
    );
    expect(form).toBeDefined();

    // Submit without confirmation -> blocked
    form!.dispatchEvent({ type: "submit" });
    expect(routes[routes.length - 1]).toBe("sharing");
    expect(onStartFriendPractice).not.toHaveBeenCalled();

    // Fill own goal, limits, and check confirmation
    const goalInput = findAll(dom.root, (el) => el.name === "myGoal")[0]!;
    const limitsInput = findAll(dom.root, (el) => el.name === "myConstraints")[0]!;
    const confirmCheck = findAll(dom.root, (el) => el.name === "confirmSwap")[0]!;

    goalInput.value = "Cover rising maintenance costs fairly";
    limitsInput.value = "Cannot drop below 3% increase\nNeed 12-month renewal";
    confirmCheck.checked = true;

    form!.dispatchEvent({ type: "submit" });

    expect(onStartFriendPractice).toHaveBeenCalledTimes(1);
    const started = onStartFriendPractice.mock.calls[0]![0] as Scenario;
    expect(started.goal).toBe("Cover rising maintenance costs fairly");
    expect(started.constraints).toEqual(["Cannot drop below 3% increase", "Need 12-month renewal"]);
    expect(started.counterpart).toBe("Sam");
    expect(routes[routes.length - 1]).toBe("practice");

    cleanup();
  });

  it("displays transfer progress, missing frames, and supports retry", async () => {
    let progressListener: ((p: TransferProgress) => void) | undefined;
    const retrySpy = vi.fn(async () => ({
      transferId: "tx-retry-1",
      direction: "send" as const,
      stage: "completed" as const,
      sentFrames: 4,
      totalFrames: 4,
      missingFrames: [],
      percent: 100,
      message: "Transfer completed after retry.",
    }));

    const share: ShareService = {
      invite: async () => ({
        inviteId: "inv-1",
        roomCode: "ABCD-2345",
        qrPayload: "payload",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
      answer: async () => ({
        peer: {
          id: "p1",
          label: "Friend",
          verificationCode: "111-222",
          status: "verified",
          pairedAt: new Date().toISOString(),
        },
        verificationCode: "111-222",
      }),
      verify: async (id) => ({
        id,
        label: "Friend",
        verificationCode: "111-222",
        status: "verified",
        pairedAt: new Date().toISOString(),
      }),
      send: async () => ({
        transferId: "tx-retry-1",
        direction: "send",
        stage: "failed",
        sentFrames: 2,
        totalFrames: 4,
        missingFrames: [3, 4],
        percent: 50,
        message: "Connection dropped.",
        canRetry: true,
        error: "Connection dropped.",
      }),
      accept: async () => ({ savedScenarioId: "s1", scenario: makeScenario() }),
      cancel: async () => undefined,
      retry: retrySpy,
      listPeers: async () => [
        {
          id: "p1",
          label: "Friend",
          verificationCode: "111-222",
          status: "verified",
          pairedAt: new Date().toISOString(),
        },
      ],
      unpair: async () => undefined,
      onProgress: (l) => {
        progressListener = l;
        return () => undefined;
      },
    };

    const { nav } = makeNav();
    const cleanup = mountShareView({
      root: dom.root as unknown as HTMLElement,
      services: { share, scenarios: [makeScenario()] },
      navigation: nav,
      route: "sharing",
    });
    await flushAsync();

    progressListener?.({
      transferId: "tx-retry-1",
      peerId: "p1",
      direction: "send",
      stage: "failed",
      sentFrames: 2,
      totalFrames: 4,
      missingFrames: [3, 4],
      percent: 50,
      message: "Connection dropped.",
      canRetry: true,
      error: "Connection dropped.",
    });

    expect(findByText(dom.root, "p", "Missing frames: 3, 4")).toBeDefined();
    const retryBtn = findByText(dom.root, "button", "Retry transfer");
    expect(retryBtn).toBeDefined();
    retryBtn!.click();
    await flushAsync();

    expect(retrySpy).toHaveBeenCalledWith("tx-retry-1");

    cleanup();
  });
});
