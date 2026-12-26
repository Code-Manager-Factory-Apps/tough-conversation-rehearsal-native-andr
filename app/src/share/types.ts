import type { AppServices, Run, Scenario } from "../contracts";

export type PeerStatus = "pending" | "verified" | "revoked" | "offline";

export interface PeerDevice {
  id: string;
  label: string;
  verificationCode: string;
  status: PeerStatus;
  pairedAt: string;
  lastSeenAt?: string;
  revokedAt?: string;
}

export type ShareKind = "scenario" | "transcript";

export interface SharePayload {
  transferId: string;
  kind: ShareKind;
  sourceId: string;
  revision: number;
  senderLabel: string;
  scenario: Scenario;
  run?: Run;
  sentAt: string;
  disclosedConstraints: string[];
}

export interface ShareInvite {
  inviteId: string;
  roomCode: string;
  qrPayload: string;
  expiresAt: string;
  frames?: string[];
}

export type TransferStage =
  | "idle"
  | "preparing"
  | "transferring"
  | "awaiting_consent"
  | "importing"
  | "completed"
  | "failed"
  | "cancelled";

export interface TransferProgress {
  transferId: string;
  peerId?: string;
  direction: "send" | "receive";
  stage: TransferStage;
  sentFrames: number;
  totalFrames: number;
  missingFrames: number[];
  percent: number;
  message: string;
  canRetry?: boolean;
  error?: string;
}

export interface ShareAnswerInput {
  qrPayload?: string;
  roomCode?: string;
  imageFile?: File;
  frames?: string[];
}

export interface ShareSelection {
  kind: ShareKind;
  scenario: Scenario;
  run?: Run;
}

export interface ShareAcceptResult {
  savedScenarioId: string;
  savedRunId?: string;
  scenario: Scenario;
  run?: Run;
}

export interface ShareService {
  invite(options?: { label?: string }): Promise<ShareInvite>;
  answer(input: ShareAnswerInput): Promise<{ peer: PeerDevice; verificationCode: string }>;
  verify(peerId: string, confirmed: boolean): Promise<PeerDevice>;
  send(peerId: string, selection: ShareSelection): Promise<TransferProgress>;
  accept(transferId: string): Promise<ShareAcceptResult>;
  cancel(transferId: string): Promise<void>;
  retry?(transferId: string): Promise<TransferProgress>;
  listPeers(): Promise<PeerDevice[]>;
  unpair(peerId: string): Promise<void>;
  onProgress(listener: (progress: TransferProgress) => void): () => void;
  onIncoming?(listener: (payload: SharePayload) => void): () => void;
  exportQrImage?(invite: ShareInvite): Promise<Blob | string>;
  decodeQrImage?(file: File): Promise<string>;
}

export interface CameraScanResult {
  payload?: string;
  denied?: boolean;
  error?: string;
}

export interface CameraScanner {
  isSupported(): boolean;
  scan(): Promise<CameraScanResult>;
  stop(): void;
}

export interface CounterpartTemplate {
  topic: string;
  counterpart: string;
  role: string;
  originalTopic: string;
  yourAssumedRole: string;
  suggestedGoal: string;
  suggestedConstraints: string[];
}

export interface SwappedRoleInput {
  myGoal: string;
  myConstraints: string[];
  counterpartLabel?: string;
}

export interface ShareViewServices extends AppServices {
  share?: ShareService;
  camera?: CameraScanner;
  scenarios?: Scenario[];
  runs?: Run[];
  onStartFriendPractice?: (scenario: Scenario) => void;
  onImportScenario?: (scenario: Scenario, run?: Run) => Promise<void> | void;
}
