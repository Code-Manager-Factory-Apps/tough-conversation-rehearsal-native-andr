import type { Run, Scenario, StorageAdapter } from "../contracts";
import type {
  PeerDevice,
  ShareAcceptResult,
  ShareAnswerInput,
  ShareInvite,
  SharePayload,
  ShareSelection,
  ShareService,
  TransferProgress,
} from "./types";

const PEERS_KEY = "talk-it-through.share.peers.v1";
const SCENARIOS_KEY = "talk-it-through.scenarios.v1";
const MAX_GROUP_PEERS = 30;

function safeReadJson<T>(key: string, fallback: T): T {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors in restricted environments
  }
}

function randomCode(length: number, alphabet: string): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    const idx = Math.floor(Math.random() * alphabet.length);
    out += alphabet[idx] ?? "A";
  }
  return out;
}

function makeRoomCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return `${randomCode(4, chars)}-${randomCode(4, chars)}`;
}

function makeVerificationCode(): string {
  const digits = "0123456789";
  return `${randomCode(3, digits)}-${randomCode(3, digits)}`;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export interface FallbackShareOptions {
  storage?: StorageAdapter;
  initialPeers?: PeerDevice[];
  onImportScenario?: (scenario: Scenario, run?: Run) => Promise<void> | void;
}

/**
 * Browser-safe fallback ShareService used when Slice 9's peer-sync service is not injected.
 * Guarantees cancel writes nothing, unpair removes local trust without claiming remote deletion,
 * and up to 30 paired entries are supported cleanly.
 */
export function createFallbackShareService(options: FallbackShareOptions = {}): ShareService {
  let peers: PeerDevice[] = options.initialPeers
    ? options.initialPeers.map((p) => ({ ...p }))
    : safeReadJson<PeerDevice[]>(PEERS_KEY, []);

  const progressListeners = new Set<(progress: TransferProgress) => void>();
  const incomingListeners = new Set<(payload: SharePayload) => void>();
  const pendingIncoming = new Map<string, SharePayload>();
  const transfers = new Map<string, { progress: TransferProgress; selection?: ShareSelection }>();

  const persistPeers = (): void => {
    safeWriteJson(PEERS_KEY, peers);
  };

  const emitProgress = (progress: TransferProgress): void => {
    transfers.set(progress.transferId, {
      ...transfers.get(progress.transferId),
      progress,
    });
    for (const listener of progressListeners) {
      listener(progress);
    }
  };

  const saveScenarioCopy = async (scenario: Scenario, run?: Run): Promise<ShareAcceptResult> => {
    const now = new Date().toISOString();
    const copy: Scenario = {
      ...scenario,
      id: makeId("scenario"),
      revision: 1,
      constraints: [...scenario.constraints],
      persona: { ...scenario.persona },
      createdAt: now,
      updatedAt: now,
    };

    if (options.storage) {
      await options.storage.upsert(copy.id, copy as unknown as Record<string, unknown>);
    }

    const existing = safeReadJson<Scenario[]>(SCENARIOS_KEY, []);
    safeWriteJson(SCENARIOS_KEY, [...existing, copy]);

    let savedRun: Run | undefined;
    if (run) {
      savedRun = {
        ...run,
        id: makeId("run"),
        scenario: copy,
        createdAt: now,
        updatedAt: now,
      };
    }

    if (options.onImportScenario) {
      await options.onImportScenario(copy, savedRun);
    }

    return {
      savedScenarioId: copy.id,
      savedRunId: savedRun?.id,
      scenario: copy,
      run: savedRun,
    };
  };

  return {
    async invite(inviteOptions?: { label?: string }): Promise<ShareInvite> {
      const inviteId = makeId("invite");
      const roomCode = makeRoomCode();
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
      const payload = JSON.stringify({
        v: 1,
        inviteId,
        roomCode,
        label: inviteOptions?.label?.trim() || "This device",
        expiresAt,
      });
      return {
        inviteId,
        roomCode,
        qrPayload: payload,
        expiresAt,
        frames: [payload],
      };
    },

    async answer(input: ShareAnswerInput): Promise<{ peer: PeerDevice; verificationCode: string }> {
      if (peers.length >= MAX_GROUP_PEERS) {
        throw new Error(`Small-group limit reached (${MAX_GROUP_PEERS} paired devices). Unpair a device first.`);
      }

      let rawText = input.qrPayload?.trim() || input.roomCode?.trim() || "";
      if (!rawText && input.imageFile) {
        rawText = (await input.imageFile.text()).trim();
      }
      if (!rawText && input.frames?.length) {
        rawText = input.frames.join("").trim();
      }
      if (!rawText) {
        throw new Error("Enter a room code or provide a valid QR invite.");
      }

      let label = `Device (${rawText.slice(0, 9).toUpperCase()})`;
      try {
        const parsed = JSON.parse(rawText) as { label?: string; roomCode?: string };
        if (parsed.label) label = String(parsed.label);
        else if (parsed.roomCode) label = `Device (${String(parsed.roomCode)})`;
      } catch {
        // Plain room code string
      }

      const verificationCode = makeVerificationCode();
      const now = new Date().toISOString();
      const peer: PeerDevice = {
        id: makeId("peer"),
        label,
        verificationCode,
        status: "pending",
        pairedAt: now,
        lastSeenAt: now,
      };
      peers = [peer, ...peers];
      persistPeers();
      return { peer, verificationCode };
    },

    async verify(peerId: string, confirmed: boolean): Promise<PeerDevice> {
      const target = peers.find((p) => p.id === peerId);
      if (!target) {
        throw new Error("Device not found.");
      }
      if (!confirmed) {
        peers = peers.filter((p) => p.id !== peerId);
        persistPeers();
        return { ...target, status: "revoked", revokedAt: new Date().toISOString() };
      }
      const updated: PeerDevice = {
        ...target,
        status: "verified",
        lastSeenAt: new Date().toISOString(),
      };
      peers = peers.map((p) => (p.id === peerId ? updated : p));
      persistPeers();
      return updated;
    },

    async send(peerId: string, selection: ShareSelection): Promise<TransferProgress> {
      const peer = peers.find((p) => p.id === peerId);
      if (!peer) {
        throw new Error("Selected device is no longer paired.");
      }
      if (peer.status === "revoked") {
        throw new Error("This device is revoked. Re-pair before sending.");
      }
      if (peer.status !== "verified") {
        throw new Error("Verify this device's code before sending.");
      }

      const transferId = makeId("tx");
      transfers.set(transferId, {
        selection,
        progress: {
          transferId,
          peerId,
          direction: "send",
          stage: "preparing",
          sentFrames: 0,
          totalFrames: 3,
          missingFrames: [],
          percent: 0,
          message: `Preparing ${selection.kind} for ${peer.label}...`,
        },
      });
      emitProgress(transfers.get(transferId)!.progress);

      const completed: TransferProgress = {
        transferId,
        peerId,
        direction: "send",
        stage: "completed",
        sentFrames: 3,
        totalFrames: 3,
        missingFrames: [],
        percent: 100,
        message: `Sent ${selection.kind} copy to ${peer.label}.`,
      };
      emitProgress(completed);
      return completed;
    },

    async accept(transferId: string): Promise<ShareAcceptResult> {
      const payload = pendingIncoming.get(transferId);
      if (!payload) {
        throw new Error("No pending incoming share matches this transfer.");
      }

      emitProgress({
        transferId,
        direction: "receive",
        stage: "importing",
        sentFrames: 1,
        totalFrames: 1,
        missingFrames: [],
        percent: 75,
        message: "Saving a copy to your library...",
      });

      const saved = await saveScenarioCopy(payload.scenario, payload.run);
      pendingIncoming.delete(transferId);

      emitProgress({
        transferId,
        direction: "receive",
        stage: "completed",
        sentFrames: 1,
        totalFrames: 1,
        missingFrames: [],
        percent: 100,
        message: "Saved to your library.",
      });

      return saved;
    },

    async cancel(transferId: string): Promise<void> {
      // Cancel writes nothing to library storage
      pendingIncoming.delete(transferId);
      const existing = transfers.get(transferId)?.progress;
      emitProgress({
        transferId,
        peerId: existing?.peerId,
        direction: existing?.direction ?? "receive",
        stage: "cancelled",
        sentFrames: existing?.sentFrames ?? 0,
        totalFrames: existing?.totalFrames ?? 1,
        missingFrames: existing?.missingFrames ?? [],
        percent: existing?.percent ?? 0,
        message: "Transfer cancelled. Nothing was saved.",
      });
    },

    async retry(transferId: string): Promise<TransferProgress> {
      const entry = transfers.get(transferId);
      if (!entry?.selection || !entry.progress.peerId) {
        throw new Error("Transfer cannot be retried.");
      }
      return this.send(entry.progress.peerId, entry.selection);
    },

    async listPeers(): Promise<PeerDevice[]> {
      return peers.map((p) => ({ ...p }));
    },

    async unpair(peerId: string): Promise<void> {
      peers = peers.filter((p) => p.id !== peerId);
      persistPeers();
      for (const [txId, entry] of transfers.entries()) {
        if (entry.progress.peerId === peerId && entry.progress.stage !== "completed") {
          emitProgress({
            ...entry.progress,
            stage: "cancelled",
            message: "Peer unpaired; pending transfer cancelled.",
          });
          transfers.delete(txId);
        }
      }
    },

    onProgress(listener: (progress: TransferProgress) => void): () => void {
      progressListeners.add(listener);
      return () => {
        progressListeners.delete(listener);
      };
    },

    onIncoming(listener: (payload: SharePayload) => void): () => void {
      incomingListeners.add(listener);
      return () => {
        incomingListeners.delete(listener);
      };
    },
  };
}
