// Minimal Home Assistant WebSocket API client (documented API only:
// auth, get_states, get_config, the device/entity/area registry lists,
// subscribe_events, call_service, ping). Uses Node's built-in WebSocket.
//
// As an app (add-on) on Home Assistant OS: ws://supervisor/core/websocket with
// SUPERVISOR_TOKEN. Elsewhere: ws(s)://<host>:8123/api/websocket with a
// long-lived access token. The token never leaves this process.

const REQUEST_TIMEOUT_MS = 15_000;
const PING_EVERY_MS = 30_000;
/** Commands the Supervisor's proxy refuses from apps (supervisor/…, hassio/…). */
export const BLOCKED_COMMAND = /^(?:supervisor|hassio)\//;

export class HomeAssistantClient {
  constructor({ url, token, restUrl = null, logger = console, WebSocketImpl = globalThis.WebSocket, fetchImpl = globalThis.fetch }) {
    if (!url || !token) throw new Error("Home Assistant URL and token are required");
    this.url = url;
    // REST base ("…/api"), used only for device setup (config flows).
    this.restUrl = restUrl ? String(restUrl).replace(/\/+$/, "") : null;
    this.fetch = fetchImpl;
    this.token = token;
    this.logger = logger;
    this.WebSocketImpl = WebSocketImpl;
    this.ws = null;
    this.connected = false;
    this.version = null;
    this.nextId = 1;
    this.pending = new Map();
    this.subscriptions = new Map();
    this.disconnectHandlers = new Set();
    this.pingTimer = null;
  }

  onDisconnect(handler) {
    this.disconnectHandlers.add(handler);
    return () => this.disconnectHandlers.delete(handler);
  }

  connect() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (error) => {
        if (settled) return;
        settled = true;
        if (error) reject(error);
        else resolve();
      };
      let ws;
      try {
        ws = new this.WebSocketImpl(this.url);
      } catch (error) {
        done(error);
        return;
      }
      this.ws = ws;
      const timer = setTimeout(() => {
        done(new Error("Home Assistant did not answer in time"));
        try {
          ws.close();
        } catch {}
      }, REQUEST_TIMEOUT_MS);
      ws.addEventListener("message", (event) => {
        let message;
        try {
          message = JSON.parse(typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8"));
        } catch {
          return;
        }
        const messages = Array.isArray(message) ? message : [message];
        for (const item of messages) this.handle(item, (error) => {
          clearTimeout(timer);
          done(error);
        });
      });
      ws.addEventListener("close", () => {
        clearTimeout(timer);
        const wasConnected = this.connected;
        this.teardown();
        done(new Error("Home Assistant connection closed"));
        if (wasConnected) for (const handler of this.disconnectHandlers) handler();
      });
      ws.addEventListener("error", () => {
        // "close" follows; nothing else to do.
      });
    });
  }

  handle(message, authDone) {
    switch (message?.type) {
      case "auth_required":
        this.ws.send(JSON.stringify({ type: "auth", access_token: this.token }));
        return;
      case "auth_ok":
        this.connected = true;
        this.version = typeof message.ha_version === "string" ? message.ha_version : null;
        this.pingTimer = setInterval(() => this.ping(), PING_EVERY_MS);
        authDone();
        return;
      case "auth_invalid":
        authDone(new Error("Home Assistant refused the access token"));
        try {
          this.ws.close();
        } catch {}
        return;
      case "result":
      case "pong": {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.type === "pong" || message.success) pending.resolve(message.result ?? null);
        else pending.reject(new Error(message.error?.code ?? "request failed"));
        return;
      }
      case "event": {
        const handler = this.subscriptions.get(message.id);
        if (handler) {
          try {
            handler(message.event);
          } catch (error) {
            this.logger.warn?.(`event handler failed: ${error instanceof Error ? error.message : "error"}`);
          }
        }
        return;
      }
      default:
        return;
    }
  }

  teardown() {
    this.connected = false;
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Home Assistant connection closed"));
    }
    this.pending.clear();
    this.subscriptions.clear();
  }

  request(type, payload = {}, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    // The Supervisor refuses these from an app (they act with Home Assistant's own
    // Supervisor rights); never sent, so a mistake shows here and not on a hub.
    if (BLOCKED_COMMAND.test(String(type))) return Promise.reject(new Error(`${type} is not allowed for an app`));
    if (!this.connected || !this.ws) return Promise.reject(new Error("not connected to Home Assistant"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${type} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, type, ...payload }));
    });
  }

  async ping() {
    try {
      await this.request("ping");
    } catch {
      try {
        this.ws?.close();
      } catch {}
    }
  }

  async subscribe(eventType, handler) {
    const id = this.nextId;
    this.subscriptions.set(id, handler);
    try {
      await this.request("subscribe_events", { event_type: eventType });
    } catch (error) {
      this.subscriptions.delete(id);
      throw error;
    }
  }

  async snapshot() {
    const [states, devices, entities, areas, config, sources] = await Promise.all([
      this.request("get_states"),
      this.request("config/device_registry/list"),
      this.request("config/entity_registry/list"),
      this.request("config/area_registry/list"),
      this.request("get_config"),
      // Which integration created each entity, including entities that have
      // no registry entry (no unique ID). Optional: older cores may lack it.
      this.request("entity/source").catch(() => ({})),
    ]);
    return { version: config?.version ?? this.version, states, devices, entities, areas, sources };
  }

  subscribeStates(handler) {
    return this.subscribe("state_changed", (event) => {
      if (event?.data?.new_state) handler(event.data.new_state);
    });
  }

  async subscribeRegistry(handler) {
    for (const type of ["entity_registry_updated", "device_registry_updated", "area_registry_updated"]) {
      await this.subscribe(type, handler);
    }
  }

  callService(domain, service, data, entityId) {
    return this.request("call_service", { domain, service, service_data: data ?? {}, target: { entity_id: entityId } });
  }

  // ------------------------------------------------ device setup (StayBeam)
  // Home Assistant's documented config-flow API (the same one its own "Add
  // integration" screens use). The hub only calls these for setup requests
  // StayBeam signed, for allowlisted brands (see setup-core.mjs).
  get setupAvailable() {
    return Boolean(this.restUrl);
  }

  async rest(method, path, body) {
    if (!this.restUrl) throw new Error("Home Assistant setup access is not configured");
    const response = await this.fetch(`${this.restUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS * 2),
    });
    const raw = await response.text();
    let json = null;
    try {
      json = raw ? JSON.parse(raw) : null;
    } catch {}
    if (!response.ok) {
      const error = new Error(typeof json?.message === "string" ? json.message.slice(0, 200) : `Home Assistant answered ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return json;
  }

  flowProgress() {
    return this.request("config_entries/flow/progress");
  }

  configEntries() {
    return this.request("config_entries/get");
  }

  areas() {
    return this.request("config/area_registry/list");
  }

  async translations(domain) {
    const result = await this.request("frontend/get_translations", { language: "en", category: "config", integration: [domain] });
    return result?.resources ?? {};
  }

  startFlow(domain) {
    return this.rest("POST", "/config/config_entries/flow", { handler: domain, show_advanced_options: false });
  }

  getFlow(flowId) {
    return this.rest("GET", `/config/config_entries/flow/${encodeURIComponent(flowId)}`);
  }

  stepFlow(flowId, input) {
    return this.rest("POST", `/config/config_entries/flow/${encodeURIComponent(flowId)}`, input ?? {});
  }

  abortFlow(flowId) {
    return this.rest("DELETE", `/config/config_entries/flow/${encodeURIComponent(flowId)}`);
  }

  ignoreFlow(flowId, title) {
    return this.request("config_entries/ignore_flow", { flow_id: flowId, title });
  }

  /** Used only for "ignored" placeholders (StayBeam: stop ignoring). */
  removeEntry(entryId) {
    return this.rest("DELETE", `/config/config_entries/entry/${encodeURIComponent(entryId)}`);
  }

  zigbeePermit(seconds) {
    return this.request("zha/devices/permit", { duration: seconds });
  }

  /**
   * Adds a Matter device with its pairing code: one already on the network
   * (shared from its own app; network only), or a new one over Bluetooth
   * (Home Assistant's Bluetooth through the Matter app; it joins the Wi-Fi
   * given with matterSetWifi).
   */
  matterCommission(code, { timeoutMs = 150_000, networkOnly = true } = {}) {
    return this.request("matter/commission", { code, network_only: networkOnly }, { timeoutMs });
  }

  /** The Wi-Fi a new Matter device is given when it is paired over Bluetooth. */
  matterSetWifi(ssid, password) {
    return this.request("matter/set_wifi_credentials", { network_name: ssid, password });
  }

  /**
   * Home Assistant's System Health report (its "System information"): per
   * integration, values such as Home Assistant's version and, from its
   * Supervisor integration, the OS, disk total and used. Slow values arrive
   * as updates until "finish"; whatever arrived by the time limit is returned.
   */
  systemHealth({ timeoutMs = 20_000 } = {}) {
    if (!this.connected || !this.ws) return Promise.reject(new Error("not connected to Home Assistant"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const report = {};
      let timer = null;
      const finish = () => {
        clearTimeout(timer);
        this.subscriptions.delete(id);
        resolve(report);
      };
      timer = setTimeout(finish, timeoutMs);
      this.subscriptions.set(id, (event) => {
        if (event?.type === "initial" && event.data && typeof event.data === "object") Object.assign(report, event.data);
        else if (event?.type === "update" && typeof event.domain === "string" && typeof event.key === "string") {
          const domain = (report[event.domain] ??= { info: {} });
          domain.info ??= {};
          domain.info[event.key] = event.success ? event.data : { type: "failed" };
        } else if (event?.type === "finish") finish();
      });
      this.pending.set(id, {
        resolve: () => undefined,
        reject: (error) => {
          clearTimeout(timer);
          this.subscriptions.delete(id);
          reject(error);
        },
        timer: undefined,
      });
      this.ws.send(JSON.stringify({ id, type: "system_health/info" }));
    });
  }

  /**
   * This app's own record in the Supervisor (name, slug, version, newest
   * version, repository): a read every app may make, with no Supervisor API
   * permission. Only as an app on Home Assistant OS; null elsewhere.
   */
  async selfAppInfo() {
    if (!this.restUrl?.startsWith("http://supervisor/")) return null;
    const response = await this.fetch("http://supervisor/addons/self/info", {
      headers: { authorization: `Bearer ${this.token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`the Supervisor answered ${response.status}`);
    const json = await response.json().catch(() => null);
    return json?.data ?? null;
  }

  /** Asks Home Assistant to reload one integration entry (its Supervisor integration, see hub-core). */
  reloadConfigEntry(entryId) {
    return this.request("call_service", { domain: "homeassistant", service: "reload_config_entry", service_data: { entry_id: entryId } });
  }

  backupInfo() {
    return this.request("backup/info");
  }

  backupConfig() {
    return this.request("backup/config/info");
  }

  backupAgents() {
    return this.request("backup/agents/info");
  }

  backupConfigUpdate(changes) {
    return this.request("backup/config/update", changes);
  }

  /** A backup now, with the automatic backups' settings (where, what, encryption). */
  backupNow() {
    return this.request("backup/generate_with_automatic_settings", {}, { timeoutMs: 60_000 });
  }

  async registryDevices() {
    const list = await this.request("config/device_registry/list");
    return (Array.isArray(list) ? list : []).map((device) => ({
      id: device.id,
      name: device.name_by_user ?? device.name ?? null,
      areaId: device.area_id ?? null,
      configEntries: Array.isArray(device.config_entries) ? device.config_entries : [],
    }));
  }

  createArea(name) {
    return this.request("config/area_registry/create", { name });
  }

  setDeviceArea(deviceId, areaId) {
    return this.request("config/device_registry/update", { device_id: deviceId, area_id: areaId });
  }

  close() {
    try {
      this.ws?.close();
    } catch {}
    this.teardown();
  }
}

/** http(s)://host:port/api from an http(s) Home Assistant URL. */
export function restUrl(haUrl) {
  const url = new URL(haUrl);
  if (url.protocol === "ws:") url.protocol = "http:";
  if (url.protocol === "wss:") url.protocol = "https:";
  url.pathname = "/api";
  url.search = "";
  return url.toString().replace(/\/+$/, "");
}

/** ws(s)://host:port/api/websocket from an http(s) Home Assistant URL. */
export function websocketUrl(haUrl) {
  const url = new URL(haUrl);
  if (url.protocol === "ws:" || url.protocol === "wss:") return url.toString();
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/api/websocket";
  url.search = "";
  return url.toString();
}
