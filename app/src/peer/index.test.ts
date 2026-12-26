import { describe, expect, it } from "vitest";
import type { PortableBundle, Scenario, StorageAdapter, StoredRecord } from "../contracts";
import { QrFrameCollector, ScopedTier2Storage, splitQrFrames } from "./index";

describe("QR transfer frames", () => {
  it("reassembles out of order and duplicate frames exactly once", async () => {
    const original = JSON.stringify({ message: "A selected practice record 🫶".repeat(80) });
    const frames = await splitQrFrames(original, 180);
    const collector = new QrFrameCollector();
    let completed: string | undefined;
    for (const frame of [frames[1]!, frames[1]!, ...frames.slice(2), frames[0]!]) {
      const result = await collector.add(frame);
      if (result.payload) completed = result.payload;
    }
    expect(completed).toBe(original);
  });

  it("rejects malformed, oversized, and conflicting duplicate frames", async () => {
    const collector = new QrFrameCollector();
    await expect(collector.add("not-a-frame")).rejects.toThrow("Malformed QR frame");
    await expect(collector.add("x".repeat(2_000))).rejects.toThrow("oversized");
    const [frame] = await splitQrFrames("approved record ".repeat(40), 128);
    const fields = frame!.split(":");
    await collector.add(frame!);
    fields[5] = fields[5]!.replace(/^./u, (character) => character === "A" ? "B" : "A");
    await expect(collector.add(fields.join(":"))).rejects.toThrow("Conflicting duplicate");
  });

  it("rejects tampered payload bytes after all frames arrive", async () => {
    const frames = await splitQrFrames("signed bytes", 128);
    const fields = frames[0]!.split(":");
    fields[5] = fields[5]!.replace(/^./u, (character) => character === "A" ? "B" : "A");
    const collector = new QrFrameCollector();
    await expect(collector.add(fields.join(":"))).rejects.toThrow("checksum");
  });
});

describe("selected record storage scope", () => {
  it("keeps unrelated records out and rejects an unselected import", async () => {
    const inner = new MemoryAdapter();
    await inner.upsert("private", scenario("private", "Keep local"));
    const scoped = new ScopedTier2Storage(inner, new Set(["chosen"]));
    expect(await scoped.list()).toEqual([]);
    await expect(scoped.import({
      kind: "scenario", sourceId: "private", revision: 1, transferId: "t1",
      record: { id: "private", updatedAt: new Date().toISOString(), data: scenario("private", "Keep local") },
    })).rejects.toThrow("outside the approved sharing scope");
    expect((await inner.get("private"))?.data.goal).toBe("Keep local");
  });

  it("preserves a conflicting received version as a separate copy", async () => {
    const inner = new MemoryAdapter();
    await inner.upsert("chosen", scenario("chosen", "Local wording"));
    const scoped = new ScopedTier2Storage(inner, new Set(["chosen"]));
    const imported = await scoped.import({
      kind: "scenario", sourceId: "chosen", revision: 2, transferId: "unique", record: {
        id: "chosen", updatedAt: new Date().toISOString(), data: scenario("chosen", "Peer wording"),
      },
    });
    expect(imported.id).toBe("chosen~peer-unique");
    expect((await inner.get("chosen"))?.data.goal).toBe("Local wording");
  });
});

class MemoryAdapter implements StorageAdapter<Scenario> {
  readonly tier = 1 as const;
  private readonly rows = new Map<string, StoredRecord<Scenario>>();
  async list() { return [...this.rows.values()]; }
  async get(id: string) { return this.rows.get(id) ?? null; }
  async upsert(id: string, data: Scenario) {
    const row = { id, updatedAt: new Date().toISOString(), data }; this.rows.set(id, row); return row;
  }
  async remove(id: string) { return this.rows.delete(id); }
  subscribe() { return () => undefined; }
  async exportBundle(): Promise<PortableBundle<Scenario>> {
    return { schemaVersion: 1, appId: "test", exportedAt: new Date().toISOString(), records: await this.list() };
  }
  async importBundle() { return 0; }
}

function scenario(id: string, goal: string): Scenario {
  const timestamp = new Date().toISOString();
  return {
    id, revision: 1, topic: "Practice a request", counterpart: "Mina", role: "Team lead", goal,
    constraints: [], persona: { preset: "neutral", tone: 50, stubbornness: 45, compromise: 50, chattiness: 50 },
    createdAt: timestamp, updatedAt: timestamp,
  };
}
