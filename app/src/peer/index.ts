/** Serverless, pairwise sharing primitives. No discovery, relay, or signaling service is used. */
import type { PortableBundle, Run, Scenario, StorageAdapter, StoredRecord } from "../contracts";

const VERSION = 1;
const APP_ID = "tough-conversation-rehearsal";
const INVITE_TTL_MS = 5 * 60_000;
const MAX_FRAME = 1_600;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export type ShareableKind = "scenario" | "transcript";
export interface DeviceIdentity { id: string; publicKey: JsonWebKey; }
export interface Invitation { version: 1; id: string; expiresAt: number; identity: DeviceIdentity; offer?: RTCSessionDescriptionInit; nonce: string; }
export interface Answer { version: 1; invitationId: string; identity: DeviceIdentity; answer?: RTCSessionDescriptionInit; nonce: string; }
export interface Peer { id: string; identity: DeviceIdentity; pairedAt: number; }
export interface TransferProgress { transferId: string; direction: "send" | "receive"; state: "started" | "progress" | "complete" | "failed" | "cancelled"; completedFrames: number; totalFrames: number; detail?: string; }
export interface SharePayload { kind: ShareableKind; sourceId: string; revision: number; transferId: string; record: StoredRecord<Scenario | Run>; }
export interface PeerOptions { storage: StorageAdapter; appId?: string; onProgress?: (progress: TransferProgress) => void; onIncoming?: (peer: Peer, payload: SharePayload) => Promise<void>; }

const b64 = (bytes: Uint8Array) => {
  let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
};
const unb64 = (value: string) => {
  const base = value.replaceAll("-", "+").replaceAll("_", "/");
  const raw = atob(base + "=".repeat((4 - base.length % 4) % 4));
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
};
const randomId = () => b64(crypto.getRandomValues(new Uint8Array(18)));
const digest = async (value: BufferSource) => new Uint8Array(await crypto.subtle.digest("SHA-256", value));
const encode = (value: unknown) => encoder.encode(JSON.stringify(value));
const parse = <T>(bytes: Uint8Array): T => JSON.parse(decoder.decode(bytes)) as T;

/** Local IndexedDB key store; the private ECDH key is non-exportable and never leaves this device. */
export class DeviceIdentityStore {
  private readonly dbName: string;
  constructor(appId = APP_ID) { this.dbName = `${appId}:peer-identity:v1`; }
  async loadOrCreate(): Promise<{ identity: DeviceIdentity; privateKey: CryptoKey }> {
    const db = await this.open();
    const existing = await this.read(db);
    if (existing) return existing;
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const identity: DeviceIdentity = { id: randomId(), publicKey: await crypto.subtle.exportKey("jwk", pair.publicKey) };
    const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    const privateKey = await crypto.subtle.importKey("jwk", privateJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("identity", "readwrite");
      tx.objectStore("identity").put({ identity, privateKey }, "self");
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
    });
    return { identity, privateKey };
  }
  async listPeers(): Promise<Peer[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const request = db.transaction("peers").objectStore("peers").getAll();
      request.onsuccess = () => resolve(request.result as Peer[]); request.onerror = () => reject(request.error);
    });
  }
  async savePeer(peer: Peer): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("peers", "readwrite"); tx.objectStore("peers").put(peer, peer.id);
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
    });
  }
  async removePeer(id: string): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("peers", "readwrite"); tx.objectStore("peers").delete(id);
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
    });
  }
  async hasReceived(peerId: string, transferId: string): Promise<boolean> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const request = db.transaction("receipts").objectStore("receipts").get(`${peerId}:${transferId}`);
      request.onsuccess = () => resolve(request.result === true); request.onerror = () => reject(request.error);
    });
  }
  async markReceived(peerId: string, transferId: string): Promise<void> {
    const db = await this.open();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("receipts", "readwrite"); tx.objectStore("receipts").put(true, `${peerId}:${transferId}`);
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
    });
  }
  private open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, 3);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains("identity")) request.result.createObjectStore("identity");
        if (!request.result.objectStoreNames.contains("peers")) request.result.createObjectStore("peers");
        if (!request.result.objectStoreNames.contains("receipts")) request.result.createObjectStore("receipts");
      };
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
  }
  private read(db: IDBDatabase): Promise<{ identity: DeviceIdentity; privateKey: CryptoKey } | null> {
    return new Promise((resolve, reject) => {
      const request = db.transaction("identity").objectStore("identity").get("self");
      request.onsuccess = () => resolve((request.result as { identity: DeviceIdentity; privateKey: CryptoKey } | undefined) ?? null);
      request.onerror = () => reject(request.error);
    });
  }
}

/** Turns a text QR payload into ordered, checksummed frames; duplicate frames are idempotent. */
export async function splitQrFrames(payload: string, frameBytes = MAX_FRAME): Promise<string[]> {
  if (!Number.isInteger(frameBytes) || frameBytes < 128 || frameBytes > MAX_FRAME) throw new Error("Invalid QR frame size");
  const bytes = encoder.encode(payload); const transferId = randomId(); const hash = b64(await digest(bytes));
  const data = b64(bytes); const chunks: string[] = [];
  for (let i = 0; i < data.length; i += frameBytes) chunks.push(data.slice(i, i + frameBytes));
  return chunks.map((chunk, index) => `TCR1:${transferId}:${index + 1}:${chunks.length}:${hash}:${chunk}`);
}

export class QrFrameCollector {
  private readonly frames = new Map<string, { total: number; hash: string; parts: Map<number, string> }>();
  async add(frame: string): Promise<{ transferId: string; received: number; total: number; payload?: string }> {
    if (typeof frame !== "string" || frame.length > MAX_FRAME + 200) throw new Error("Invalid or oversized QR frame");
    const [tag, id, indexText, totalText, hash, chunk, extra] = frame.split(":");
    const index = Number(indexText), total = Number(totalText);
    if (tag !== "TCR1" || !id || !hash || !chunk || extra !== undefined || !Number.isInteger(index) || !Number.isInteger(total) || total < 1 || total > 20_000 || index < 1 || index > total) throw new Error("Malformed QR frame");
    let entry = this.frames.get(id);
    if (!entry) { entry = { total, hash, parts: new Map() }; this.frames.set(id, entry); }
    if (entry.total !== total || entry.hash !== hash) throw new Error("Conflicting QR frame metadata");
    const prior = entry.parts.get(index);
    if (prior !== undefined && prior !== chunk) throw new Error("Conflicting duplicate QR frame");
    entry.parts.set(index, chunk);
    if (entry.parts.size !== total) return { transferId: id, received: entry.parts.size, total };
    let data = ""; for (let n = 1; n <= total; n += 1) { const part = entry.parts.get(n); if (!part) throw new Error("Missing QR frame"); data += part; }
    const bytes = unb64(data); if (b64(await digest(bytes)) !== hash) { this.frames.delete(id); throw new Error("QR transfer checksum failed"); }
    this.frames.delete(id); return { transferId: id, received: total, total, payload: decoder.decode(bytes) };
  }
  discard(transferId: string): void { this.frames.delete(transferId); }
}

/** Allows a peer session to read and write only the caller-approved collection. */
export class ScopedTier2Storage<T extends Scenario | Run> {
  readonly tier = 2 as const;
  constructor(private readonly local: StorageAdapter<T>, private readonly allowedIds: ReadonlySet<string>) {}
  async list() { return (await this.local.list()).filter((r) => this.allowedIds.has(r.id)); }
  async get(id: string) { return this.allowedIds.has(id) ? this.local.get(id) : null; }
  async upsert(id: string, data: T) { if (!this.allowedIds.has(id)) throw new Error("Record was not explicitly selected for sharing"); return this.local.upsert(id, data); }
  async remove(id: string) { return this.allowedIds.has(id) ? this.local.remove(id) : false; }
  subscribe(listener: (records: StoredRecord<T>[]) => void) {
    return this.local.subscribe((records) => listener(records.filter((record) => this.allowedIds.has(record.id))));
  }
  async exportBundle() {
    const bundle = await this.local.exportBundle();
    return { ...bundle, records: bundle.records.filter((record) => this.allowedIds.has(record.id)) };
  }
  async importBundle(bundle: PortableBundle<T>, mode: "merge" | "replace" = "merge") {
    if (!bundle || bundle.schemaVersion !== 1 || !Array.isArray(bundle.records)) throw new Error("Invalid scoped bundle");
    let imported = 0;
    for (const record of bundle.records) {
      if (!this.allowedIds.has(record.id) || !record.data || typeof record.data !== "object") continue;
      await this.local.upsert(record.id, record.data);
      imported += 1;
    }
    if (mode === "replace") {
      for (const existing of await this.list()) if (!bundle.records.some((record) => record.id === existing.id)) await this.local.remove(existing.id);
    }
    return imported;
  }
  async import(payload: SharePayload): Promise<StoredRecord<T>> {
    validatePayload(payload);
    if (!this.allowedIds.has(payload.sourceId)) throw new Error("Transfer is outside the approved sharing scope");
    const existing = await this.local.get(payload.sourceId);
    if (existing && JSON.stringify(existing.data) !== JSON.stringify(payload.record.data)) {
      const copyId = `${payload.sourceId}~peer-${payload.transferId}`;
      return this.local.upsert(copyId, payload.record.data as T);
    }
    return this.local.upsert(payload.sourceId, payload.record.data as T);
  }
}

type Session = { peer: Peer; connection?: RTCPeerConnection; channel?: RTCDataChannel; key: CryptoKey; verification: string; verified: boolean; sendSeq: number; receiveSeq: number; pending: Map<string, { resolve: (value: number) => void; reject: (error: Error) => void }> };
export class PeerService {
  private readonly peers = new Map<string, Peer>();
  private readonly sessions = new Map<string, Session>();
  private readonly invites = new Map<string, number>();
  private readonly inviteSessions = new Map<string, RTCPeerConnection>();
  private readonly inviteChannels = new Map<string, RTCDataChannel>();
  private readonly usedInvites = new Set<string>();
  private readonly identityStore: DeviceIdentityStore;
  private own?: { identity: DeviceIdentity; privateKey: CryptoKey };
  private readonly appId: string;
  constructor(private readonly options: PeerOptions) { this.appId = options.appId ?? APP_ID; this.identityStore = new DeviceIdentityStore(this.appId); }
  async identity() { this.own ??= await this.identityStore.loadOrCreate(); return this.own.identity; }
  async invite(): Promise<Invitation> {
    const own = await this.identityStore.loadOrCreate(); this.own = own;
    const id = randomId(), expiresAt = Date.now() + INVITE_TTL_MS;
    let offer: RTCSessionDescriptionInit | undefined;
    if (typeof RTCPeerConnection !== "undefined") {
      const pc = this.connection(); const channel = pc.createDataChannel("tcr-peer", { ordered: true });
      const description = await pc.createOffer(); await pc.setLocalDescription(description); await waitIce(pc);
      offer = pc.localDescription!; this.inviteSessions.set(id, pc); this.inviteChannels.set(id, channel);
    }
    const invitation: Invitation = { version: VERSION, id, expiresAt, identity: own.identity, offer, nonce: randomId() };
    this.invites.set(id, expiresAt); return invitation;
  }
  async answer(invitation: Invitation): Promise<{ answer: Answer; verification: string }> {
    validateInvitation(invitation);
    if (invitation.expiresAt <= Date.now() || this.usedInvites.has(invitation.id)) throw new Error("Invitation expired or already used");
    this.usedInvites.add(invitation.id);
    const own = await this.identityStore.loadOrCreate(); this.own = own;
    const remoteKey = await importPublic(invitation.identity.publicKey); const derived = await derive(own.privateKey, remoteKey, invitation.nonce);
    let answerDescription: RTCSessionDescriptionInit | undefined;
    let session: Session;
    if (invitation.offer && typeof RTCPeerConnection !== "undefined") {
      const pc = this.connection(); session = this.newSession(invitation.identity, pc, derived.key, derived.verification); this.sessions.set(invitation.identity.id, session);
      await pc.setRemoteDescription(invitation.offer); const answer = await pc.createAnswer(); await pc.setLocalDescription(answer); await waitIce(pc);
      pc.ondatachannel = (event) => { session.channel = event.channel; this.bindChannel(session); };
      answerDescription = pc.localDescription!;
    } else {
      session = this.newSession(invitation.identity, undefined, derived.key, derived.verification); this.sessions.set(invitation.identity.id, session);
    }
    const result: Answer = { version: VERSION, invitationId: invitation.id, identity: own.identity, answer: answerDescription, nonce: invitation.nonce };
    return { answer: result, verification: derived.verification };
  }
  async verify(invitation: Invitation, answer: Answer): Promise<string> {
    validateInvitation(invitation); validateAnswer(answer);
    if (invitation.id !== answer.invitationId || answer.nonce !== invitation.nonce || invitation.expiresAt <= Date.now() || this.invites.get(invitation.id) !== invitation.expiresAt) throw new Error("Answer does not match an active invitation");
    const own = await this.identityStore.loadOrCreate(); this.own = own;
    const remoteKey = await importPublic(answer.identity.publicKey); const derived = await derive(own.privateKey, remoteKey, invitation.nonce);
    const pc = this.inviteSessions.get(invitation.id);
    const session = this.newSession(answer.identity, pc, derived.key, derived.verification);
    if (pc && answer.answer) {
      session.channel = this.inviteChannels.get(invitation.id); await pc.setRemoteDescription(answer.answer); this.bindChannel(session);
    }
    this.sessions.set(answer.identity.id, session);
    this.invites.delete(invitation.id); this.inviteSessions.delete(invitation.id); this.inviteChannels.delete(invitation.id);
    return derived.verification;
  }
  async trust(peerId: string, displayedCode: string, expectedCode: string): Promise<void> {
    const session = this.requireSession(peerId);
    if (displayedCode.replaceAll(" ", "").toUpperCase() !== expectedCode.replaceAll(" ", "").toUpperCase()) throw new Error("Peer verification value does not match");
    session.verified = true; this.peers.set(peerId, session.peer); await this.identityStore.savePeer(session.peer);
  }
  async listPeers(): Promise<Peer[]> {
    for (const peer of await this.identityStore.listPeers()) this.peers.set(peer.id, peer);
    return [...this.peers.values()];
  }
  async send(peerId: string, payload: SharePayload): Promise<void> {
    const session = this.requireSession(peerId); if (!session.verified) throw new Error("Verify the peer before sending");
    validatePayload(payload); const transferId = payload.transferId; const plaintext = encode({ appId: this.appId, payload });
    const iv = crypto.getRandomValues(new Uint8Array(12)); const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, session.key, plaintext));
    const packet = encode({ type: "transfer", seq: ++session.sendSeq, transferId, iv: b64(iv), ciphertext: b64(ciphertext) });
    const frames = await encodeFrames(decoder.decode(packet)); this.progress({ transferId, direction: "send", state: "started", completedFrames: 0, totalFrames: frames.length });
    const receipt = new Promise<number>((resolve, reject) => {
      session.pending.set(transferId, { resolve, reject });
      setTimeout(() => { if (session.pending.has(transferId)) { session.pending.delete(transferId); reject(new Error("Transfer receipt timed out; reconnect and retry")); } }, 30_000);
    });
    try { for (let i = 0; i < frames.length; i += 1) { session.channel!.send(frames[i]!); this.progress({ transferId, direction: "send", state: "progress", completedFrames: i + 1, totalFrames: frames.length }); } await receipt; this.progress({ transferId, direction: "send", state: "complete", completedFrames: frames.length, totalFrames: frames.length }); }
    catch (error) { session.pending.delete(transferId); this.progress({ transferId, direction: "send", state: "failed", completedFrames: 0, totalFrames: frames.length, detail: String(error) }); throw error; }
  }
  cancel(transferId: string): void { for (const session of this.sessions.values()) { const pending = session.pending.get(transferId); if (pending) { pending.reject(new Error("Transfer cancelled")); session.pending.delete(transferId); this.progress({ transferId, direction: "send", state: "cancelled", completedFrames: 0, totalFrames: 0 }); } } }
  async accept(peerId: string, payload: SharePayload, scopedStorage: ScopedTier2Storage<Scenario | Run>): Promise<StoredRecord<Scenario | Run>> {
    const session = this.requireSession(peerId); if (!session.verified) throw new Error("Verify the peer before accepting");
    validatePayload(payload); return scopedStorage.import(payload);
  }
  async createOfflineQr(peerId: string, payload: SharePayload): Promise<string[]> {
    const session = this.requireSession(peerId); if (!session.verified) throw new Error("Verify the peer before sharing");
    validatePayload(payload); const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, session.key, encode({ appId: this.appId, payload })));
    return splitQrFrames(JSON.stringify({ type: "offline-transfer", peerId: (await this.identity()).id, transferId: payload.transferId, iv: b64(iv), ciphertext: b64(encrypted) }));
  }
  async acceptOfflineQr(peerId: string, payload: string, scopedStorage: ScopedTier2Storage<Scenario | Run>) {
    const session = this.requireSession(peerId); if (!session.verified) throw new Error("Verify the peer before accepting");
    const packet = parse<{ type: string; peerId: string; transferId: string; iv: string; ciphertext: string }>(encoder.encode(payload));
    if (packet.type !== "offline-transfer" || packet.peerId !== session.peer.id || !packet.transferId) throw new Error("QR transfer is from the wrong peer");
    if (await this.identityStore.hasReceived(peerId, packet.transferId)) throw new Error("QR transfer was already accepted");
    const clear = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(packet.iv) }, session.key, unb64(packet.ciphertext)));
    const body = parse<{ appId: string; payload: SharePayload }>(clear); if (body.appId !== this.appId) throw new Error("Transfer belongs to another app");
    if (body.payload.transferId !== packet.transferId) throw new Error("QR transfer identifier mismatch");
    const imported = await scopedStorage.import(body.payload); await this.identityStore.markReceived(peerId, packet.transferId); return imported;
  }
  async unpair(peerId: string): Promise<void> { const session = this.sessions.get(peerId); session?.connection?.close(); session?.pending.forEach((p) => p.reject(new Error("Peer unpaired"))); this.sessions.delete(peerId); this.peers.delete(peerId); qrCollectors.delete(peerId); await this.identityStore.removePeer(peerId); }
  private connection() { if (typeof RTCPeerConnection === "undefined") throw new Error("WebRTC is unavailable"); return new RTCPeerConnection({ iceServers: [] }); }
  private newSession(peerIdentity: DeviceIdentity, connection: RTCPeerConnection | undefined, key: CryptoKey, verification: string): Session { return { peer: { id: peerIdentity.id, identity: peerIdentity, pairedAt: Date.now() }, connection, key, verification, verified: false, sendSeq: 0, receiveSeq: 0, pending: new Map() }; }
  private requireSession(id: string) { const session = this.sessions.get(id); if (!session || session.connection?.connectionState === "closed") throw new Error("Peer session is unavailable"); return session; }
  private bindChannel(session: Session) {
    if (!session.channel) return; session.channel.onmessage = (event) => { void this.receive(session, event.data).catch((error: unknown) => this.progress({ transferId: "unknown", direction: "receive", state: "failed", completedFrames: 0, totalFrames: 0, detail: String(error) })); };
    session.channel.onclose = () => session.pending.forEach((p) => p.reject(new Error("Connection interrupted; reconnect and retry")));
  }
  private async receive(session: Session, frame: string) {
    let collector = qrCollectors.get(session.peer.id); if (!collector) { collector = new QrFrameCollector(); qrCollectors.set(session.peer.id, collector); }
    const decoded = await collector.add(frame); this.progress({ transferId: decoded.transferId, direction: "receive", state: "progress", completedFrames: decoded.received, totalFrames: decoded.total });
    if (!decoded.payload) return;
    const packet = parse<{ type: string; seq: number; transferId: string; iv: string; ciphertext: string }>(unb64(decoded.payload));
    if (packet.type === "receipt") { const pending = session.pending.get(packet.transferId); if (pending && packet.seq === session.sendSeq) { pending.resolve(packet.seq); session.pending.delete(packet.transferId); } return; }
    if (!session.verified || packet.type !== "transfer" || !Number.isSafeInteger(packet.seq) || packet.seq <= session.receiveSeq) throw new Error("Duplicate, unverified, or invalid transfer packet");
    const plaintext = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(packet.iv) }, session.key, unb64(packet.ciphertext)));
    const body = parse<{ appId: string; payload: SharePayload }>(plaintext); if (body.appId !== this.appId || body.payload.transferId !== packet.transferId) throw new Error("Transfer identity mismatch"); validatePayload(body.payload);
    session.receiveSeq = packet.seq;
    if (!this.options.onIncoming) throw new Error("No approved import handler is configured");
    if (await this.identityStore.hasReceived(session.peer.id, packet.transferId)) throw new Error("Transfer was already accepted");
    await this.options.onIncoming(session.peer, body.payload); await this.identityStore.markReceived(session.peer.id, packet.transferId);
    for (const receiptFrame of await encodeFrames(decoder.decode(encode({ type: "receipt", seq: packet.seq, transferId: packet.transferId })))) session.channel!.send(receiptFrame);
    this.progress({ transferId: packet.transferId, direction: "receive", state: "complete", completedFrames: decoded.total, totalFrames: decoded.total, detail: body.payload.kind });
  }
  private progress(progress: TransferProgress) { this.options.onProgress?.(progress); }
}

const qrCollectors = new Map<string, QrFrameCollector>();
async function encodeFrames(payload: string): Promise<string[]> {
  const bytes = encoder.encode(payload), hash = b64(await digest(bytes)), data = b64(bytes), transfer = randomId(), chunks: string[] = [];
  for (let i = 0; i < data.length; i += MAX_FRAME) chunks.push(data.slice(i, i + MAX_FRAME));
  return chunks.map((chunk, i) => `TCR1:${transfer}:${i + 1}:${chunks.length}:${hash}:${chunk}`);
}
async function importPublic(jwk: JsonWebKey) { return crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, []); }
async function derive(privateKey: CryptoKey, publicKey: CryptoKey, nonce: string) {
  const material = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  const salt = await digest(encoder.encode(nonce)); const base = await crypto.subtle.importKey("raw", material, "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: encoder.encode("tcr-peer-transfer-v1") }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const hex = [...await digest(new Uint8Array(material))].slice(0, 5).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return { key, verification: `${hex.slice(0, 5)} ${hex.slice(5)}` };
}
function waitIce(pc: RTCPeerConnection): Promise<void> { return pc.iceGatheringState === "complete" ? Promise.resolve() : new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error("ICE gathering timed out; export the QR invitation again")), 12_000); pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === "complete") { clearTimeout(timer); resolve(); } }; }); }
function validateInvitation(value: Invitation) { if (!value || value.version !== VERSION || !value.id || !value.identity?.id || (value.offer !== undefined && !value.offer.sdp) || !value.nonce || !Number.isFinite(value.expiresAt)) throw new Error("Invalid invitation"); }
function validateAnswer(value: Answer) { if (!value || value.version !== VERSION || !value.invitationId || !value.identity?.id || (value.answer !== undefined && !value.answer.sdp) || !value.nonce) throw new Error("Invalid answer"); }
function validatePayload(value: SharePayload) {
  if (!value || (value.kind !== "scenario" && value.kind !== "transcript") || !value.sourceId || !value.transferId || !Number.isInteger(value.revision) || value.revision < 0 || !value.record || typeof value.record.id !== "string" || !value.record.data || typeof value.record.data !== "object") throw new Error("Invalid selected record payload");
  if (value.kind === "scenario" && !("goal" in value.record.data)) throw new Error("Scenario payload is malformed");
  if (value.kind === "transcript" && !("exchanges" in value.record.data)) throw new Error("Transcript payload is malformed");
}
