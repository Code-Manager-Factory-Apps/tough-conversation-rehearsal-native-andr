import type { Run, Scenario, ViewCleanup, ViewContext, ViewMount } from "../contracts";
import { createFallbackShareService } from "./fallback-service";
import { createQrSvgElement, serializeQrSvg } from "./qr-svg";
import { buildCounterpartTemplate, createSwappedScenario } from "./role-swap";
import "./share.css";
import type {
  CameraScanner,
  PeerDevice,
  PeerStatus,
  ShareInvite,
  SharePayload,
  ShareService,
  ShareViewServices,
  TransferProgress,
} from "./types";

export * from "./types";
export { buildCounterpartTemplate, createSwappedScenario } from "./role-swap";
export { createFallbackShareService } from "./fallback-service";
export { createQrSvgElement, serializeQrSvg } from "./qr-svg";

const SCENARIOS_KEY = "talk-it-through.scenarios.v1";
const ACTIVE_SCENARIO_KEY = "talk-it-through.active-scenario.v1";
const SIMULATION_DISCLOSURE =
  "You’re practising with a built-in simulation. It uses your scenario and persona settings. It isn’t a real person or live AI and can’t predict how someone will react.";

const PEER_STATUS_LABELS: Record<PeerStatus, string> = {
  verified: "Verified",
  pending: "Pending verification",
  revoked: "Revoked",
  offline: "Offline",
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function readLocalScenarios(): Scenario[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SCENARIOS_KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as Scenario[]) : [];
  } catch {
    return [];
  }
}

function createBrowserCameraScanner(): CameraScanner {
  let activeStream: MediaStream | null = null;
  return {
    isSupported(): boolean {
      return typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);
    },
    async scan() {
      if (!this.isSupported()) {
        return { error: "Camera scanning is not available on this device. Use a room code or import a QR image." };
      }
      try {
        activeStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        this.stop();
        return { error: "Camera opened, but automatic QR decoding requires an image or room code in this browser." };
      } catch (err) {
        const name = err instanceof Error ? err.name : "";
        if (name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError") {
          return { denied: true };
        }
        return { error: "Could not access the camera. Enter a room code or import a QR image instead." };
      }
    },
    stop(): void {
      if (activeStream) {
        for (const track of activeStream.getTracks()) {
          track.stop();
        }
        activeStream = null;
      }
    },
  };
}

export function mountShareView(
  context: ViewContext & { services: ShareViewServices },
): ViewCleanup {
  const { root, services, navigation } = context;
  const share: ShareService =
    services.share ??
    createFallbackShareService({
      storage: services.storage,
      onImportScenario: services.onImportScenario,
    });
  const camera: CameraScanner = services.camera ?? createBrowserCameraScanner();

  let peers: PeerDevice[] = [];
  let scenarios: Scenario[] = [];
  const runs: Run[] = services.runs ? [...services.runs] : [];
  let currentInvite: ShareInvite | null = null;
  let pendingVerifyPeer: PeerDevice | null = null;
  let activeTransfer: TransferProgress | null = null;
  let incomingPayload: SharePayload | null = null;
  let acceptedScenario: Scenario | null = null;
  let acceptedSenderLabel = "";
  let showRoleSwapForm = false;
  let selectedPeerId = "";

  const page = el("section", "page-card share-view");
  page.setAttribute("aria-labelledby", "page-title");

  const top = el("div", "page-topline");
  const backBtn = el("button", "back-button");
  backBtn.type = "button";
  backBtn.textContent = "← Back";
  backBtn.addEventListener("click", () => navigation.back());
  top.append(backBtn);

  const heading = el("h1");
  heading.id = "page-title";
  heading.textContent = "Share & friend practice";

  const intro = el("p", "page-intro");
  intro.textContent =
    "Pair directly with a friend (2–30 people) using a QR code or room code—no server or account. Share a scenario or transcript so they can practise from the other side.";

  const disclosure = el("p", "share-disclosure");
  disclosure.setAttribute("role", "note");
  disclosure.textContent =
    "Only the scenario or transcript you choose is shared—never your unrelated history, credentials, or device list. Existing copies on other devices remain even if you unpair.";

  const statusBanner = el("div", "share-status-banner");
  statusBanner.setAttribute("role", "status");
  statusBanner.setAttribute("aria-live", "polite");
  statusBanner.setAttribute("aria-atomic", "true");
  statusBanner.dataset["tone"] = "info";
  statusBanner.textContent = "Ready to pair or share a scenario.";

  const setStatus = (message: string, tone: "info" | "success" | "warning" | "error" = "info"): void => {
    statusBanner.dataset["tone"] = tone;
    statusBanner.textContent = message;
  };

  const grid = el("div", "share-grid");

  // --- Panel 1: Pair a device (Invite / Scan / Image Import / Verify) ---
  const pairPanel = el("section", "share-panel");
  pairPanel.setAttribute("aria-labelledby", "pair-heading");
  const pairHeading = el("h2");
  pairHeading.id = "pair-heading";
  pairHeading.textContent = "Pair a device";

  const pairActions = el("div", "share-actions");
  const createInviteBtn = el("button", "share-btn share-btn-primary");
  createInviteBtn.type = "button";
  createInviteBtn.textContent = "Create invite (QR & code)";

  const scanCameraBtn = el("button", "share-btn");
  scanCameraBtn.type = "button";
  scanCameraBtn.textContent = "Scan QR with camera";

  const imageImportLabel = el("label", "share-btn");
  imageImportLabel.textContent = "Import QR image";
  const imageImportInput = el("input", "sr-only");
  imageImportInput.type = "file";
  imageImportInput.accept = "image/*,.json,.txt";
  imageImportInput.setAttribute("aria-label", "Import QR image");
  imageImportLabel.append(imageImportInput);

  pairActions.append(createInviteBtn, scanCameraBtn, imageImportLabel);

  const inviteContainer = el("div", "share-invite-box");
  inviteContainer.hidden = true;

  const joinForm = el("form", "share-field");
  const joinLabel = el("label", "share-field");
  const joinCaption = el("span", "share-label");
  joinCaption.textContent = "Or enter a room code / invite text";
  const roomCodeInput = el("input", "share-input");
  roomCodeInput.type = "text";
  roomCodeInput.name = "roomCode";
  roomCodeInput.placeholder = "e.g. ABCD-1234";
  roomCodeInput.autocomplete = "off";
  const joinSubmit = el("button", "share-btn");
  joinSubmit.type = "submit";
  joinSubmit.textContent = "Pair with code";
  joinLabel.append(joinCaption, roomCodeInput);
  joinForm.append(joinLabel, joinSubmit);

  const verifyContainer = el("div", "share-verify-box");
  verifyContainer.hidden = true;

  pairPanel.append(pairHeading, pairActions, inviteContainer, joinForm, verifyContainer);

  // --- Panel 2: Paired devices (up to 30) ---
  const peersPanel = el("section", "share-panel");
  peersPanel.setAttribute("aria-labelledby", "peers-heading");
  const peersHeading = el("h2");
  peersHeading.id = "peers-heading";
  peersHeading.textContent = "Paired devices (0 / 30)";
  const peersNote = el("p", "share-panel-note");
  peersNote.textContent =
    "Unpairing removes trust on this device and cancels pending transfers. Copies already saved on the other device remain there.";
  const peerList = el("ul", "share-peer-list");
  peerList.setAttribute("aria-label", "Paired devices");
  peersPanel.append(peersHeading, peersNote, peerList);

  // --- Panel 3: Selection preview & Send ---
  const sendPanel = el("section", "share-panel");
  sendPanel.setAttribute("aria-labelledby", "send-heading");
  const sendHeading = el("h2");
  sendHeading.id = "send-heading";
  sendHeading.textContent = "Share a scenario or transcript";

  const scenarioField = el("label", "share-field");
  const scenarioLabel = el("span", "share-label");
  scenarioLabel.textContent = "Choose what to share";
  const scenarioSelect = el("select", "share-select");
  scenarioSelect.name = "shareItem";
  scenarioField.append(scenarioLabel, scenarioSelect);

  const targetField = el("label", "share-field");
  const targetLabel = el("span", "share-label");
  targetLabel.textContent = "Send to verified device";
  const targetSelect = el("select", "share-select");
  targetSelect.name = "targetPeer";
  targetField.append(targetLabel, targetSelect);

  const previewBox = el("div", "share-preview-box");
  const sendBtn = el("button", "share-btn share-btn-primary");
  sendBtn.type = "button";
  sendBtn.textContent = "Send copy";

  const progressWrap = el("div", "share-progress-wrap");
  progressWrap.hidden = true;

  sendPanel.append(sendHeading, scenarioField, targetField, previewBox, sendBtn, progressWrap);

  // --- Panel 4: Receive consent & Friend practice (swapped roles) ---
  const receivePanel = el("section", "share-panel");
  receivePanel.setAttribute("aria-labelledby", "receive-heading");
  const receiveHeading = el("h2");
  receiveHeading.id = "receive-heading";
  receiveHeading.textContent = "Incoming share & friend practice";

  const consentBox = el("div", "share-consent-box");
  const swapBox = el("div", "share-swap-box");
  swapBox.hidden = true;
  receivePanel.append(receiveHeading, consentBox, swapBox);

  grid.append(pairPanel, peersPanel, sendPanel, receivePanel);
  page.append(top, heading, intro, disclosure, statusBanner, grid);
  root.replaceChildren(page);

  // --- Render helpers ---
  const renderInvite = (): void => {
    inviteContainer.replaceChildren();
    if (!currentInvite) {
      inviteContainer.hidden = true;
      return;
    }
    inviteContainer.hidden = false;
    const title = el("strong");
    title.textContent = "Share this room code or QR with your friend";
    const code = el("div", "share-room-code");
    code.textContent = currentInvite.roomCode;
    const qrSvg = createQrSvgElement(currentInvite.qrPayload, `QR invite for room ${currentInvite.roomCode}`);
    const expiry = el("p", "share-panel-note");
    expiry.textContent = `Expires at ${new Date(currentInvite.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`;

    const exportBtn = el("button", "share-btn");
    exportBtn.type = "button";
    exportBtn.textContent = "Export QR image";
    exportBtn.addEventListener("click", () => {
      void (async () => {
        try {
          if (share.exportQrImage) {
            await share.exportQrImage(currentInvite!);
          } else if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
            const svgText = serializeQrSvg(currentInvite!.qrPayload, `QR invite ${currentInvite!.roomCode}`);
            const blob = new Blob([svgText], { type: "image/svg+xml" });
            const url = URL.createObjectURL(blob);
            URL.revokeObjectURL(url);
          }
          setStatus(`QR image ready for room ${currentInvite!.roomCode}.`, "success");
        } catch {
          setStatus("Could not export QR image.", "error");
        }
      })();
    });

    inviteContainer.append(title, code, qrSvg, expiry, exportBtn);
  };

  const renderVerify = (): void => {
    verifyContainer.replaceChildren();
    if (!pendingVerifyPeer) {
      verifyContainer.hidden = true;
      return;
    }
    verifyContainer.hidden = false;
    const peer = pendingVerifyPeer;
    const title = el("strong");
    title.textContent = `Confirm verification code with ${peer.label}`;
    const code = el("div", "share-verify-code");
    code.textContent = peer.verificationCode;
    const hint = el("p", "share-panel-note");
    hint.textContent = "Check that both devices show this exact code before trusting.";

    const actions = el("div", "share-actions");
    const confirmBtn = el("button", "share-btn share-btn-primary");
    confirmBtn.type = "button";
    confirmBtn.textContent = "Codes match — trust device";
    confirmBtn.addEventListener("click", () => {
      void (async () => {
        try {
          const verified = await share.verify(peer.id, true);
          pendingVerifyPeer = null;
          selectedPeerId = verified.id;
          renderVerify();
          await refreshPeers();
          setStatus(`${verified.label} is verified and ready to receive copies.`, "success");
        } catch (err) {
          setStatus(err instanceof Error ? err.message : "Verification failed.", "error");
        }
      })();
    });

    const rejectBtn = el("button", "share-btn share-btn-danger");
    rejectBtn.type = "button";
    rejectBtn.textContent = "Codes do not match — cancel";
    rejectBtn.addEventListener("click", () => {
      void (async () => {
        try {
          await share.verify(peer.id, false);
        } finally {
          pendingVerifyPeer = null;
          renderVerify();
          await refreshPeers();
          setStatus("Pairing cancelled because verification was declined.", "warning");
        }
      })();
    });

    actions.append(confirmBtn, rejectBtn);
    verifyContainer.append(title, code, hint, actions);
  };

  const renderPeers = (): void => {
    peersHeading.textContent = `Paired devices (${peers.length} / 30)`;
    peerList.replaceChildren();
    targetSelect.replaceChildren();

    const verifiedPeers = peers.filter((p) => p.status === "verified");
    if (verifiedPeers.length === 0) {
      const opt = el("option");
      opt.value = "";
      opt.textContent = "No verified devices yet";
      targetSelect.append(opt);
    } else {
      for (const peer of verifiedPeers) {
        const opt = el("option");
        opt.value = peer.id;
        opt.textContent = `${peer.label} (${peer.verificationCode})`;
        if (peer.id === selectedPeerId) opt.selected = true;
        targetSelect.append(opt);
      }
      if (!selectedPeerId || !verifiedPeers.some((p) => p.id === selectedPeerId)) {
        selectedPeerId = verifiedPeers[0]!.id;
      }
    }

    if (peers.length === 0) {
      const empty = el("li", "share-panel-note");
      empty.textContent = "No paired devices yet. Create an invite or enter a friend's room code.";
      peerList.append(empty);
      renderSendPreview();
      return;
    }

    for (const peer of peers) {
      const row = el("li", "share-peer-row");
      const head = el("div", "share-peer-head");
      const name = el("strong");
      name.textContent = peer.label;
      const badge = el("span", "share-badge");
      badge.dataset["status"] = peer.status;
      badge.textContent = PEER_STATUS_LABELS[peer.status];
      head.append(name, badge);

      const meta = el("span", "share-panel-note");
      meta.textContent =
        peer.status === "revoked"
          ? `Code ${peer.verificationCode} · Revoked — re-pair to share again.`
          : `Code ${peer.verificationCode}`;

      const rowActions = el("div", "share-actions");
      if (peer.status === "pending") {
        const verifyBtn = el("button", "share-btn share-btn-primary");
        verifyBtn.type = "button";
        verifyBtn.textContent = `Verify ${peer.label}`;
        verifyBtn.addEventListener("click", () => {
          pendingVerifyPeer = peer;
          renderVerify();
          setStatus(`Compare verification code ${peer.verificationCode} with ${peer.label}.`, "info");
        });
        rowActions.append(verifyBtn);
      } else if (peer.status === "verified") {
        const selectBtn = el("button", "share-btn");
        selectBtn.type = "button";
        selectBtn.textContent = "Select to send";
        selectBtn.addEventListener("click", () => {
          selectedPeerId = peer.id;
          targetSelect.value = peer.id;
          renderSendPreview();
          setStatus(`Selected ${peer.label} as recipient.`, "info");
        });
        rowActions.append(selectBtn);
      }

      const unpairBtn = el("button", "share-btn share-btn-danger");
      unpairBtn.type = "button";
      unpairBtn.textContent = `Unpair ${peer.label}`;
      unpairBtn.addEventListener("click", () => {
        void (async () => {
          try {
            await share.unpair(peer.id);
            if (pendingVerifyPeer?.id === peer.id) {
              pendingVerifyPeer = null;
              renderVerify();
            }
            if (selectedPeerId === peer.id) selectedPeerId = "";
            await refreshPeers();
            setStatus(
              `Unpaired ${peer.label}. Trust was removed on this device; any existing copies on ${peer.label} remain there.`,
              "warning",
            );
          } catch (err) {
            setStatus(err instanceof Error ? err.message : "Could not unpair device.", "error");
          }
        })();
      });
      rowActions.append(unpairBtn);

      row.append(head, meta, rowActions);
      peerList.append(row);
    }

    renderSendPreview();
  };

  const getSelectedShareItem = (): { kind: "scenario" | "transcript"; scenario: Scenario; run?: Run } | null => {
    const value = scenarioSelect.value;
    if (!value) return null;
    if (value.startsWith("run:")) {
      const runId = value.slice(4);
      const run = runs.find((r) => r.id === runId);
      return run ? { kind: "transcript", scenario: run.scenario, run } : null;
    }
    const scenario = scenarios.find((s) => s.id === value);
    return scenario ? { kind: "scenario", scenario } : null;
  };

  const renderScenarioOptions = (): void => {
    scenarioSelect.replaceChildren();
    if (scenarios.length === 0 && runs.length === 0) {
      const opt = el("option");
      opt.value = "";
      opt.textContent = "No scenarios saved yet";
      scenarioSelect.append(opt);
      renderSendPreview();
      return;
    }
    for (const s of scenarios) {
      const opt = el("option");
      opt.value = s.id;
      opt.textContent = `Scenario: ${s.topic}`;
      scenarioSelect.append(opt);
    }
    for (const r of runs) {
      const opt = el("option");
      opt.value = `run:${r.id}`;
      opt.textContent = `Transcript: ${r.scenario.topic} (${r.exchanges.length} turns)`;
      scenarioSelect.append(opt);
    }
    renderSendPreview();
  };

  const renderSendPreview = (): void => {
    previewBox.replaceChildren();
    const item = getSelectedShareItem();
    const targetPeer = peers.find((p) => p.id === (targetSelect.value || selectedPeerId));
    const canSend = Boolean(item && targetPeer && targetPeer.status === "verified");
    sendBtn.disabled = !canSend;

    if (!item) {
      const empty = el("p", "share-panel-note");
      empty.textContent = "Create or save a scenario first to preview what will be shared.";
      previewBox.append(empty);
      return;
    }

    const title = el("strong");
    title.textContent = `Preview (${item.kind === "transcript" ? "Transcript + scenario" : "Scenario"}): ${item.scenario.topic}`;
    const details = el("p", "share-panel-note");
    details.textContent = `Counterpart: ${item.scenario.counterpart} (${item.scenario.role}) · Goal: ${item.scenario.goal}`;

    const constraintHeading = el("span", "share-label");
    constraintHeading.textContent = "Disclosed constraints included in this copy:";
    const constraintList = el("ul", "share-constraint-list");
    if (item.scenario.constraints.length === 0) {
      const li = el("li");
      li.textContent = "None listed";
      constraintList.append(li);
    } else {
      for (const c of item.scenario.constraints) {
        const li = el("li");
        li.textContent = c;
        constraintList.append(li);
      }
    }

    const scopeNote = el("p", "share-panel-note");
    scopeNote.textContent = "Excluded: unrelated history, credentials, and your device list.";
    previewBox.append(title, details, constraintHeading, constraintList, scopeNote);
  };

  const renderProgress = (): void => {
    progressWrap.replaceChildren();
    if (!activeTransfer || activeTransfer.stage === "idle") {
      progressWrap.hidden = true;
      return;
    }
    progressWrap.hidden = false;
    const tx = activeTransfer;

    const label = el("strong");
    label.textContent = `${tx.direction === "send" ? "Sending" : "Receiving"} · ${tx.stage}`;

    const bar = el("progress", "share-progress-bar");
    bar.max = 100;
    bar.value = tx.percent;
    bar.setAttribute("aria-valuetext", `${tx.percent}% — ${tx.message}`);

    const meta = el("p", "share-panel-note");
    const missingText =
      tx.missingFrames.length > 0 ? ` · Missing frames: ${tx.missingFrames.join(", ")}` : "";
    meta.textContent = `Frame ${tx.sentFrames} of ${tx.totalFrames}${missingText} — ${tx.message}`;

    const actions = el("div", "share-actions");
    if (tx.stage !== "completed" && tx.stage !== "cancelled") {
      const cancelBtn = el("button", "share-btn share-btn-danger");
      cancelBtn.type = "button";
      cancelBtn.textContent = "Cancel transfer";
      cancelBtn.addEventListener("click", () => {
        void (async () => {
          await share.cancel(tx.transferId);
          setStatus("Transfer cancelled. Nothing was saved.", "warning");
        })();
      });
      actions.append(cancelBtn);
    }

    if ((tx.stage === "failed" || tx.canRetry) && share.retry) {
      const retryBtn = el("button", "share-btn share-btn-primary");
      retryBtn.type = "button";
      retryBtn.textContent = "Retry transfer";
      retryBtn.addEventListener("click", () => {
        void (async () => {
          try {
            await share.retry!(tx.transferId);
          } catch (err) {
            setStatus(err instanceof Error ? err.message : "Retry failed.", "error");
          }
        })();
      });
      actions.append(retryBtn);
    }

    progressWrap.append(label, bar, meta, actions);
  };

  const renderRoleSwapForm = (): void => {
    swapBox.replaceChildren();
    if (!showRoleSwapForm || !acceptedScenario) {
      swapBox.hidden = true;
      return;
    }
    swapBox.hidden = false;

    const source = acceptedScenario;
    const template = buildCounterpartTemplate(source, acceptedSenderLabel);

    const headingSwap = el("h3");
    headingSwap.textContent = "Practise as the other person";

    const contextNote = el("p", "share-panel-note");
    contextNote.textContent = `You are stepping into ${template.yourAssumedRole} for "${template.originalTopic}". The simulation will play ${template.counterpart}.`;

    const simNote = el("p", "share-disclosure");
    simNote.textContent = SIMULATION_DISCLOSURE;

    const form = el("form", "share-field");

    const goalField = el("label", "share-field");
    const goalLabel = el("span", "share-label");
    goalLabel.textContent = "Confirm your own goal in this conversation";
    const goalInput = el("textarea", "share-textarea");
    goalInput.name = "myGoal";
    goalInput.required = true;
    goalInput.placeholder = "What outcome do you want from the other side?";
    goalField.append(goalLabel, goalInput);

    const limitsField = el("label", "share-field");
    const limitsLabel = el("span", "share-label");
    limitsLabel.textContent = "Confirm your own boundaries or limits (one per line)";
    const limitsInput = el("textarea", "share-textarea");
    limitsInput.name = "myConstraints";
    limitsInput.required = true;
    limitsInput.placeholder = "e.g. Cannot approve an immediate increase without a Q2 review";
    limitsField.append(limitsLabel, limitsInput);

    const confirmRow = el("label", "share-checkbox-row");
    const confirmCheck = el("input");
    confirmCheck.type = "checkbox";
    confirmCheck.name = "confirmSwap";
    confirmCheck.required = true;
    const confirmText = el("span");
    confirmText.textContent = "I confirm my own goal and limits for practising from the counterpart's perspective.";
    confirmRow.append(confirmCheck, confirmText);

    const actions = el("div", "share-actions");
    const startSwapBtn = el("button", "share-btn share-btn-primary");
    startSwapBtn.type = "submit";
    startSwapBtn.textContent = "Start practice with swapped roles";

    const closeSwapBtn = el("button", "share-btn");
    closeSwapBtn.type = "button";
    closeSwapBtn.textContent = "Back";
    closeSwapBtn.addEventListener("click", () => {
      showRoleSwapForm = false;
      renderRoleSwapForm();
    });

    actions.append(startSwapBtn, closeSwapBtn);
    form.append(goalField, limitsField, confirmRow, actions);

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!confirmCheck.checked) {
        setStatus("Please confirm your goal and limits before starting.", "warning");
        return;
      }
      try {
        const swapped = createSwappedScenario(
          source,
          {
            myGoal: goalInput.value,
            myConstraints: limitsInput.value.split("\n"),
          },
          acceptedSenderLabel,
        );
        if (typeof sessionStorage !== "undefined") {
          sessionStorage.setItem(ACTIVE_SCENARIO_KEY, JSON.stringify(swapped));
        }
        services.onStartFriendPractice?.(swapped);
        setStatus("Starting role-swapped practice...", "success");
        navigation.go("practice");
      } catch (err) {
        setStatus(err instanceof Error ? err.message : "Could not start swapped practice.", "error");
      }
    });

    swapBox.append(headingSwap, contextNote, simNote, form);
  };

  const renderConsent = (): void => {
    consentBox.replaceChildren();

    if (incomingPayload) {
      const payload = incomingPayload;
      const title = el("strong");
      title.textContent = `${payload.senderLabel} wants to share a ${payload.kind === "transcript" ? "transcript and scenario" : "scenario"}`;

      const summary = el("p", "share-panel-note");
      summary.textContent = `Topic: ${payload.scenario.topic} · Counterpart: ${payload.scenario.counterpart} (${payload.scenario.role}) · Goal: ${payload.scenario.goal}`;

      const constraintsLabel = el("span", "share-label");
      constraintsLabel.textContent = "Included constraints:";
      const constraintsList = el("ul", "share-constraint-list");
      const items = payload.disclosedConstraints.length ? payload.disclosedConstraints : payload.scenario.constraints;
      if (items.length === 0) {
        const li = el("li");
        li.textContent = "None listed";
        constraintsList.append(li);
      } else {
        for (const c of items) {
          const li = el("li");
          li.textContent = c;
          constraintsList.append(li);
        }
      }

      const actions = el("div", "share-actions");
      const acceptBtn = el("button", "share-btn share-btn-primary");
      acceptBtn.type = "button";
      acceptBtn.textContent = "Accept into library";
      acceptBtn.addEventListener("click", () => {
        void (async () => {
          try {
            const saved = await share.accept(payload.transferId);
            acceptedScenario = saved.scenario;
            acceptedSenderLabel = payload.senderLabel;
            incomingPayload = null;
            showRoleSwapForm = false;
            await refreshScenarios();
            renderConsent();
            renderRoleSwapForm();
            setStatus(`Saved "${saved.scenario.topic}" to your library.`, "success");
          } catch (err) {
            setStatus(err instanceof Error ? err.message : "Could not accept shared copy.", "error");
          }
        })();
      });

      const declineBtn = el("button", "share-btn share-btn-danger");
      declineBtn.type = "button";
      declineBtn.textContent = "Decline & discard";
      declineBtn.addEventListener("click", () => {
        void (async () => {
          await share.cancel(payload.transferId);
          incomingPayload = null;
          renderConsent();
          setStatus("Declined incoming share. Nothing was written to your library.", "warning");
        })();
      });

      actions.append(acceptBtn, declineBtn);
      consentBox.append(title, summary, constraintsLabel, constraintsList, actions);
      return;
    }

    if (acceptedScenario) {
      const title = el("strong");
      title.textContent = `Saved copy: ${acceptedScenario.topic}`;
      const note = el("p", "share-panel-note");
      note.textContent = "You can reopen this copy from your library or practise from the other person's perspective.";
      const swapBtn = el("button", "share-btn share-btn-primary");
      swapBtn.type = "button";
      swapBtn.textContent = "Practise as the other person (swap roles)";
      swapBtn.addEventListener("click", () => {
        showRoleSwapForm = true;
        renderRoleSwapForm();
      });
      consentBox.append(title, note, swapBtn);
      return;
    }

    const empty = el("p", "share-panel-note");
    empty.textContent =
      "When a paired friend sends a scenario or transcript, you can preview its details and constraints here before accepting a copy.";
    consentBox.append(empty);
  };

  // --- Data refreshers ---
  const refreshPeers = async (): Promise<void> => {
    peers = await share.listPeers();
    renderPeers();
  };

  const refreshScenarios = async (): Promise<void> => {
    if (services.scenarios) {
      scenarios = [...services.scenarios];
    } else if (services.storage) {
      try {
        const records = await services.storage.list();
        scenarios = records.map((r) => r.data as unknown as Scenario);
      } catch {
        scenarios = readLocalScenarios();
      }
    } else {
      scenarios = readLocalScenarios();
    }
    renderScenarioOptions();
  };

  // --- Event wiring ---
  createInviteBtn.addEventListener("click", () => {
    void (async () => {
      try {
        currentInvite = await share.invite();
        renderInvite();
        setStatus(`Invite created. Room code: ${currentInvite.roomCode}`, "success");
      } catch (err) {
        setStatus(err instanceof Error ? err.message : "Could not create invite.", "error");
      }
    })();
  });

  scanCameraBtn.addEventListener("click", () => {
    void (async () => {
      const result = await camera.scan();
      if (result.denied) {
        setStatus(
          "Camera access was denied. You can still pair by entering a room code or importing a QR image.",
          "warning",
        );
        roomCodeInput.focus();
        return;
      }
      if (result.error) {
        setStatus(result.error, "warning");
        roomCodeInput.focus();
        return;
      }
      if (result.payload) {
        try {
          const answered = await share.answer({ qrPayload: result.payload });
          pendingVerifyPeer = answered.peer;
          renderVerify();
          await refreshPeers();
          setStatus(`Scanned ${answered.peer.label}. Compare verification code ${answered.verificationCode}.`, "info");
        } catch (err) {
          setStatus(err instanceof Error ? err.message : "Could not pair from scanned QR.", "error");
        }
      }
    })();
  });

  imageImportInput.addEventListener("change", () => {
    const file = imageImportInput.files?.[0];
    if (!file) return;
    void (async () => {
      try {
        const answered = share.decodeQrImage
          ? await share.answer({ qrPayload: await share.decodeQrImage(file) })
          : await share.answer({ imageFile: file });
        pendingVerifyPeer = answered.peer;
        renderVerify();
        await refreshPeers();
        setStatus(`Imported invite for ${answered.peer.label}. Compare code ${answered.verificationCode}.`, "info");
      } catch (err) {
        setStatus(err instanceof Error ? err.message : "Could not read QR image.", "error");
      } finally {
        imageImportInput.value = "";
      }
    })();
  });

  joinForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const raw = roomCodeInput.value.trim();
    if (!raw) {
      setStatus("Enter a room code or invite text first.", "warning");
      return;
    }
    void (async () => {
      try {
        const answered = await share.answer(raw.startsWith("{") ? { qrPayload: raw } : { roomCode: raw });
        roomCodeInput.value = "";
        pendingVerifyPeer = answered.peer;
        renderVerify();
        await refreshPeers();
        setStatus(`Found ${answered.peer.label}. Confirm verification code ${answered.verificationCode}.`, "info");
      } catch (err) {
        setStatus(err instanceof Error ? err.message : "Could not pair with that code.", "error");
      }
    })();
  });

  scenarioSelect.addEventListener("change", () => renderSendPreview());
  targetSelect.addEventListener("change", () => {
    selectedPeerId = targetSelect.value;
    renderSendPreview();
  });

  sendBtn.addEventListener("click", () => {
    const item = getSelectedShareItem();
    const peerId = targetSelect.value || selectedPeerId;
    if (!item || !peerId) return;
    void (async () => {
      try {
        const progress = await share.send(peerId, item);
        activeTransfer = progress;
        renderProgress();
        setStatus(progress.message, progress.stage === "failed" ? "error" : "success");
      } catch (err) {
        setStatus(err instanceof Error ? err.message : "Could not send copy.", "error");
      }
    })();
  });

  const unsubProgress = share.onProgress((progress) => {
    activeTransfer = progress;
    renderProgress();
    if (progress.stage === "failed") {
      setStatus(progress.error ?? progress.message, "error");
    } else if (progress.stage === "completed") {
      setStatus(progress.message, "success");
    }
  });

  const unsubIncoming = share.onIncoming?.((payload) => {
    incomingPayload = payload;
    acceptedScenario = null;
    showRoleSwapForm = false;
    renderConsent();
    renderRoleSwapForm();
    setStatus(`Incoming ${payload.kind} from ${payload.senderLabel}. Review before accepting.`, "info");
  });

  renderConsent();
  renderRoleSwapForm();
  void refreshPeers();
  void refreshScenarios();

  return () => {
    unsubProgress();
    unsubIncoming?.();
    camera.stop();
    root.replaceChildren();
  };
}

export const shareView: ViewMount = (context) => mountShareView(context);
