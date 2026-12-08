// StayBeam Hub companion core: connects Home Assistant (local) to StayBeam
// (outbound HTTPS only). Enrolls with a one-time code, keeps the device
// inventory and states in sync, and executes signed StayBeam commands
// through Home Assistant's service calls — only those on its allowlist.
//
// The Home Assistant side is an adapter (HomeAssistantClient, or the
// simulator in sim-ha.mjs), so the same code runs against a real Home
// Assistant and in StayBeam's automated tests.
import { randomBytes } from "node:crypto";
import {
  CRITICAL_DOMAINS,
  HUB_HEADER,
  HUB_KEY_PATTERN,
  NONCE_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  isSimulatedIntegration,
  serviceFor,
  signRequest,
  verifyCommand,
  verifyResponse,
} from "./protocol-core.mjs";
import { buildInventory, domainOf, inventoryHash, stateUpdate } from "./inventory.mjs";
import { HubSetup } from "./hub-setup.mjs";
import { HubHealth } from "./hub-health.mjs";

export const COMPANION_VERSION = "0.3.4";
/** At most this often, the hub asks Home Assistant for this app's missing update entity. */
const APP_ENTITY_REFRESH_MS = 6 * 3600_000;
/** Home Assistant's name for this app (its update entity carries it as "title"). */
export const APP_TITLE = "StayBeam Hub";

/**
 * This app's update entity in Home Assistant (made by the Supervisor
 * integration for apps installed from a repository), or null.
 */
export function findAppUpdate(snapshot) {
  const hassio = new Set((snapshot?.entities ?? []).filter((entry) => entry?.platform === "hassio").map((entry) => entry.entity_id));
  const state = (snapshot?.states ?? []).find(
    (row) => typeof row?.entity_id === "string" && row.entity_id.startsWith("update.") && row.attributes?.title === APP_TITLE && hassio.has(row.entity_id),
  );
  return state ? appUpdateFrom(state) : null;
}

function appUpdateFrom(state) {
  const version = (value) => (typeof value === "string" && /^[0-9][0-9A-Za-z.+-]{0,30}$/.test(value) ? value : null);
  return {
    entityId: state.entity_id,
    installed: version(state.attributes?.installed_version),
    latest: version(state.attributes?.latest_version),
    inProgress: state.attributes?.in_progress === true || (typeof state.attributes?.in_progress === "number" && state.attributes.in_progress > 0),
  };
}
const MAX_SETUP_RESULTS = 50;
const SYNC_PATH = "/api/hub/v1/sync";
const ENROLL_PATH = "/api/hub/v1/enroll";
const MAX_PENDING_RESULTS = 200;
const POOL_OR_WATER = /\b(pool|spa|hot ?tub|pump|heater|chlorinator|water|valve|shut ?-?off)\b/i;

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

/** http is allowed only for a StayBeam on this machine (local tests). */
export function checkStayBeamUrl(raw, { allowInsecureHttp = false } = {}) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "StayBeam URL is not a valid URL" };
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && (loopback || allowInsecureHttp))) {
    return { ok: false, reason: "StayBeam URL must use https" };
  }
  return { ok: true, base: `${url.protocol}//${url.host}` };
}

export class StayBeamHub {
  constructor({ config, store, ha, logger = console, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
    this.config = { pollSeconds: 5, criticalControl: false, ...config };
    this.store = store;
    this.ha = ha;
    this.logger = logger;
    this.fetch = fetchImpl;
    this.now = now;
    this.abort = new AbortController();
    this.paused = false;
    this.status = "starting";
    this.entities = new Map();
    this.inventory = [];
    this.inventoryHash = null;
    this.sentInventoryHash = null;
    this.forceInventory = true;
    this.pendingStates = new Map();
    this.pendingResults = [];
    this.lastError = null;
    this.syncs = 0;
    this.wake = null;
    this.pendingSetupResults = [];
    this.forceSetupInfo = true;
    this.appUpdate = null;
    // Versions, disk, Bluetooth, backups; and this app's own record in the Supervisor.
    this.health = new HubHealth({ ha, logger, now });
    this.appEntityRefreshAt = 0;
    this.setup = new HubSetup({
      ha,
      logger,
      now,
      sleep: (ms) => sleep(ms, this.abort.signal),
      knownDevice: (haDeviceId) => this.inventory.some((entity) => entity.haDeviceId === haDeviceId),
      // A Matter device added in the background: its answer goes out on the next check-in.
      deliverLater: (result) => {
        this.pendingSetupResults.push(result);
        this.refreshInventory().catch(() => undefined);
        this.wake?.();
      },
      appStatus: () => this.appStatus(),
      store,
      health: this.health,
    });
  }

  /**
   * This app's versions and how it is updated: its update entity in Home
   * Assistant (StayBeam's "Update hub" uses it), or, while Home Assistant has
   * not made one, its own record in the Supervisor (versions only; managed:
   * installed from a repository, so the entity will come).
   */
  appStatus() {
    if (this.appUpdate) return { ...this.appUpdate, managed: true };
    const self = this.health.selfApp;
    if (self && self.repository !== "local") return { entityId: null, installed: self.installed ?? COMPANION_VERSION, latest: self.latest, inProgress: false, managed: true };
    return { entityId: null, installed: COMPANION_VERSION, latest: null, inProgress: false, managed: false };
  }

  /**
   * Seen on a real Pi: Home Assistant had made no update entity for any app
   * until its Supervisor integration was reloaded. When this app comes from a
   * repository and has no update entity, the hub asks Home Assistant to
   * reload that integration (a normal service call; at most every 6 hours).
   * The new entity then arrives with the registry update.
   */
  async refreshAppEntity() {
    const self = this.health.selfApp;
    if (!self || self.repository === "local" || this.appUpdate || !this.ha.connected) return false;
    if (this.now() - this.appEntityRefreshAt < APP_ENTITY_REFRESH_MS) return false;
    this.appEntityRefreshAt = this.now();
    const entries = await this.ha.configEntries().catch(() => []);
    const supervisor = (Array.isArray(entries) ? entries : []).find((entry) => entry?.domain === "hassio" && entry.state === "loaded");
    if (!supervisor) return false;
    this.log("info", "Home Assistant has no update entry for this app yet; asking it to reload its Supervisor integration.");
    try {
      await this.ha.reloadConfigEntry(supervisor.entry_id);
    } catch (error) {
      this.log("warn", `reloading the Supervisor integration failed: ${error instanceof Error ? error.message : "error"}`);
      return false;
    }
    this.scheduleInventoryRefresh();
    return true;
  }

  log(level, message) {
    (this.logger[level] ?? this.logger.log).call(this.logger, `[staybeam-hub] ${message}`);
  }

  get base() {
    const checked = checkStayBeamUrl(this.config.staybeamUrl, { allowInsecureHttp: this.config.allowInsecureHttp });
    if (!checked.ok) throw new Error(checked.reason);
    return checked.base;
  }

  // ------------------------------------------------------------ enrollment
  async enroll() {
    const code = String(this.config.enrollmentCode ?? "").trim();
    if (!code) {
      this.status = "waiting_for_enrollment_code";
      return false;
    }
    const response = await this.fetch(`${this.base}${ENROLL_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        name: this.config.hubName,
        platform: this.config.platform,
        arch: this.config.arch,
        companionVersion: COMPANION_VERSION,
        haVersion: this.ha.version ?? undefined,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok || typeof body.hubId !== "string" || !HUB_KEY_PATTERN.test(String(body.hubKey))) {
      this.status = "enrollment_refused";
      this.lastError = `enrollment refused (${response.status})`;
      this.log("warn", `${this.lastError}; get a new code from the StayBeam dashboard.`);
      return false;
    }
    this.store.setCredentials({ hubId: body.hubId, hubKey: body.hubKey, keyVersion: body.keyVersion, base: this.base });
    if (Number.isFinite(body.pollSeconds)) this.config.pollSeconds = Math.max(2, Math.min(60, body.pollSeconds));
    this.config.enrollmentCode = "";
    this.forceInventory = true;
    this.log("info", `enrolled as hub ${body.hubId} for "${body.propertyName}".`);
    return true;
  }

  // ------------------------------------------------------- Home Assistant
  async connectHomeAssistant() {
    await this.ha.connect();
    await this.ha.subscribeStates((state) => this.onState(state));
    await this.ha.subscribeRegistry?.(() => this.scheduleInventoryRefresh());
    await this.refreshInventory();
    await this.setup.maybeRefresh(true);
    this.forceSetupInfo = true;
    this.log("info", `connected to Home Assistant ${this.ha.version ?? ""} (${this.inventory.length} devices).`);
  }

  async refreshInventory() {
    const snapshot = await this.ha.snapshot();
    this.appUpdate = findAppUpdate(snapshot);
    this.inventory = buildInventory(snapshot);
    this.entities = new Map(this.inventory.map((entity) => [entity.entityId, entity]));
    this.inventoryHash = inventoryHash(this.inventory);
  }

  scheduleInventoryRefresh() {
    clearTimeout(this.inventoryTimer);
    this.inventoryTimer = setTimeout(() => {
      this.refreshInventory().catch((error) => this.log("warn", `inventory refresh failed: ${error.message}`));
    }, 2000);
  }

  onState(state) {
    if (this.appUpdate && state.entity_id === this.appUpdate.entityId) {
      this.appUpdate = appUpdateFrom(state);
      this.setup.refreshedAt = 0;
      return;
    }
    if (!this.entities.has(state.entity_id)) return;
    const update = stateUpdate(state);
    this.pendingStates.set(update.entityId, update);
    const entity = this.entities.get(update.entityId);
    entity.state = update.state;
    entity.available = update.available;
  }

  async homeAssistantLoop() {
    let delay = 1000;
    const disconnected = () => this.log("warn", "lost the Home Assistant connection; reconnecting.");
    this.ha.onDisconnect?.(disconnected);
    while (!this.abort.signal.aborted) {
      if (!this.ha.connected) {
        try {
          await this.connectHomeAssistant();
          delay = 1000;
          this.forceInventory = true;
        } catch (error) {
          this.lastError = `Home Assistant: ${error instanceof Error ? error.message : "error"}`;
          await sleep(delay, this.abort.signal);
          delay = Math.min(delay * 2, 60_000);
          continue;
        }
      }
      await this.setup.maybeRefresh();
      await this.refreshAppEntity().catch(() => undefined);
      await sleep(1000, this.abort.signal);
    }
  }

  // ---------------------------------------------------------------- sync
  async signedPost(path, payload) {
    const credentials = this.store.credentials;
    const body = JSON.stringify(payload);
    const timestamp = String(Math.floor(this.now() / 1000));
    const nonce = randomBytes(24).toString("base64url");
    const signature = signRequest(credentials.hubKey, { method: "POST", path, timestamp, nonce, body });
    const response = await this.fetch(`${credentials.base ?? this.base}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [HUB_HEADER]: credentials.hubId,
        [TIMESTAMP_HEADER]: timestamp,
        [NONCE_HEADER]: nonce,
        [SIGNATURE_HEADER]: signature,
      },
      body,
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    const signed = verifyResponse(credentials.hubKey, { nonce, body: text, signature: response.headers.get(SIGNATURE_HEADER) });
    return { status: response.status, json, signed };
  }

  buildPayload() {
    const haConnected = Boolean(this.ha.connected);
    const sendInventory = haConnected && this.inventoryHash && (this.forceInventory || this.inventoryHash !== this.sentInventoryHash);
    return {
      hub: {
        companionVersion: COMPANION_VERSION,
        haVersion: this.ha.version ?? null,
        platform: this.config.platform ?? null,
        arch: this.config.arch ?? null,
        haConnected,
      },
      inventoryHash: this.inventoryHash,
      inventory: sendInventory ? { hash: this.inventoryHash, entities: this.inventory } : null,
      states: [...this.pendingStates.values()],
      results: this.pendingResults.slice(0, MAX_PENDING_RESULTS),
      setupInfo: null,
      setupResults: this.pendingSetupResults.slice(0, MAX_SETUP_RESULTS),
    };
  }

  async syncOnce() {
    const payload = this.buildPayload();
    const setupInfo = haConnectedSetup(this) ? this.setup.payload(this.forceSetupInfo) : null;
    if (setupInfo) payload.setupInfo = setupInfo.info;
    const sentStates = new Map(this.pendingStates);
    const sentResults = payload.results.length;
    const sentSetupResults = payload.setupResults.length;
    // The app update starts only once StayBeam has the "updating" answer (the
    // update restarts this app, so nothing after it would reach StayBeam).
    const updateAfterSync = this.setup.updateRequested && payload.setupResults.some((item) => item?.ok && item.result?.type === "updating") ? this.setup.updateRequested : null;
    const reply = await this.signedPost(SYNC_PATH, payload);
    if (reply.status === 401) {
      if (reply.json?.error === "hub_revoked") {
        this.log("warn", "StayBeam revoked this hub; enroll again with a new code.");
        this.store.setCredentials(null);
        this.status = "revoked";
      } else {
        this.status = "unauthorized";
      }
      return null;
    }
    if (!reply.signed) {
      // Not from StayBeam for this request (or tampered with): act on nothing.
      this.lastError = `unsigned reply (${reply.status})`;
      return null;
    }
    if (reply.status !== 200 || !reply.json?.ok) {
      this.lastError = `StayBeam answered ${reply.status}`;
      return null;
    }
    this.syncs += 1;
    this.status = "online";
    this.lastError = null;
    if (payload.inventory) {
      this.sentInventoryHash = payload.inventory.hash;
      this.forceInventory = false;
    }
    if (reply.json.needInventory) this.forceInventory = true;
    for (const [entityId, update] of sentStates) {
      if (this.pendingStates.get(entityId) === update) this.pendingStates.delete(entityId);
    }
    this.pendingResults.splice(0, sentResults);
    this.pendingSetupResults.splice(0, sentSetupResults);
    if (updateAfterSync) {
      this.setup.updateRequested = null;
      this.log("info", "starting the StayBeam Hub app update (Home Assistant installs it and restarts this app).");
      // Only this app's own update entity; Home Assistant asks the Supervisor to update it.
      this.ha.callService("update", "install", {}, updateAfterSync).catch((error) => this.log("warn", `app update: ${error instanceof Error ? error.message : "error"}`));
    }
    if (setupInfo) {
      this.setup.markSent(setupInfo.text);
      this.forceSetupInfo = false;
    }
    if (reply.json.needSetupInfo) this.forceSetupInfo = true;
    if (Number.isFinite(reply.json.pollSeconds)) this.config.pollSeconds = Math.max(2, Math.min(60, reply.json.pollSeconds));
    const commands = Array.isArray(reply.json.commands) ? reply.json.commands : [];
    for (const command of commands) {
      this.pendingResults.push(await this.execute(command));
    }
    if (this.pendingResults.length > MAX_PENDING_RESULTS) this.pendingResults.splice(0, this.pendingResults.length - MAX_PENDING_RESULTS);
    // Device setup requests ("Add devices" in StayBeam), one at a time.
    const setups = Array.isArray(reply.json.setup) ? reply.json.setup.slice(0, 5) : [];
    const credentials = this.store.credentials;
    for (const request of setups) {
      const result = await this.setup.execute(request, {
        key: credentials.hubKey,
        hubId: credentials.hubId,
        seen: this.store.seenSet(this.now()),
        markSeen: (id, expiresAt) => this.store.markSeen(id, expiresAt),
      });
      // null: it finishes in the background (adding a Matter device) and is delivered then.
      if (result) this.pendingSetupResults.push(result);
    }
    if (setups.length > 0) {
      await this.setup.maybeRefresh(true);
      await this.refreshInventory().catch(() => undefined);
    }
    if (this.pendingSetupResults.length > MAX_SETUP_RESULTS) this.pendingSetupResults.splice(0, this.pendingSetupResults.length - MAX_SETUP_RESULTS);
    return { commands: commands.length + setups.length, reply: reply.json };
  }

  /** Runs one StayBeam command after every check; returns its result. */
  async execute(command) {
    const credentials = this.store.credentials;
    const fail = (error) => ({ commandId: String(command?.id ?? "").slice(0, 64), ok: false, error });
    const check = verifyCommand(credentials.hubKey, command, { hubId: credentials.hubId, nowMs: this.now(), seen: this.store.seenSet(this.now()) });
    if (!check.ok) return fail(`refused: ${check.reason}`);
    this.store.markSeen(command.id, command.expiresAt);
    const entity = this.entities.get(command.entityId);
    if (!entity) return fail("refused: unknown device");
    const domain = domainOf(command.entityId);
    const call = serviceFor(domain, command.action, command.params ?? {});
    if (!call) return fail("refused: action not allowed for this device");
    const invalid = invalidParams(command.action, command.params ?? {});
    if (invalid) return fail(`refused: ${invalid}`);
    const critical = CRITICAL_DOMAINS.includes(domain) || (["switch", "climate", "water_heater"].includes(domain) && POOL_OR_WATER.test(entity.name));
    if (critical && !isSimulatedIntegration(entity.integration) && !this.config.criticalControl) {
      return fail("refused: critical device control is off on this hub");
    }
    if (!this.ha.connected) return fail("Home Assistant is not connected");
    try {
      await this.ha.callService(call.domain, call.service, call.data, command.entityId);
      this.log("info", `ran ${command.action} on ${command.entityId}.`);
      return { commandId: command.id, ok: true };
    } catch (error) {
      return fail(`Home Assistant: ${error instanceof Error ? error.message : "error"}`.slice(0, 200));
    }
  }

  async syncLoop() {
    let delay = 5000;
    while (!this.abort.signal.aborted) {
      if (this.paused) {
        await sleep(250, this.abort.signal);
        continue;
      }
      try {
        if (!this.store.credentials) {
          const enrolled = await this.enroll();
          if (!enrolled) {
            await sleep(30_000, this.abort.signal);
            continue;
          }
        }
        const result = await this.syncOnce();
        delay = 5000;
        // Report command results at once, then back to the normal pace.
        const wait = result?.commands ? 300 : this.config.pollSeconds * 1000;
        await this.waitOrWake(wait);
      } catch (error) {
        this.status = "offline";
        this.lastError = `StayBeam: ${error instanceof Error ? error.message : "error"}`;
        await sleep(delay, this.abort.signal);
        delay = Math.min(delay * 2, 60_000);
      }
    }
  }

  waitOrWake(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
      this.abort.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
    });
  }

  start() {
    this.loops = Promise.all([this.homeAssistantLoop(), this.syncLoop()]);
    return this.loops;
  }

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    this.wake?.();
  }

  async stop() {
    this.abort.abort();
    this.ha.close?.();
    await this.loops?.catch(() => undefined);
  }
}

function haConnectedSetup(hub) {
  return Boolean(hub.ha.connected && hub.ha.setupAvailable);
}

function invalidParams(action, params) {
  const pct = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
  switch (action) {
    case "set_brightness":
      return pct(params.brightness) ? null : "brightness out of range";
    case "set_percentage":
      return pct(params.percentage) ? null : "percentage out of range";
    case "set_temperature":
      return typeof params.temperature === "number" && params.temperature > -50 && params.temperature < 250 ? null : "temperature out of range";
    case "set_temperature_range": {
      const ok = (value) => typeof value === "number" && Number.isFinite(value) && value > -50 && value < 250;
      return ok(params.target_temp_low) && ok(params.target_temp_high) && params.target_temp_low < params.target_temp_high ? null : "temperature range out of range";
    }
    case "set_hvac_mode":
      return typeof params.hvac_mode === "string" && /^[a-z_]{1,20}$/.test(params.hvac_mode) ? null : "invalid mode";
    default:
      return null;
  }
}
