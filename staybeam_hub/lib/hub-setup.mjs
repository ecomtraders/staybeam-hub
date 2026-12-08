// Device setup on the hub ("Add devices" in StayBeam): reports what Home
// Assistant discovered for allowlisted brands, which of those brands are set
// up, the rooms (areas) and Zigbee status; runs the setup requests StayBeam
// signed. Every request is checked again here: signature, expiry, single use,
// allowlisted brand, a flow that really belongs to that brand, plain input.
import {
  DISCOVERY_SOURCES,
  SETUP_BRANDS,
  cleanSetupInfo,
  describeFlow,
  isSetupBrand,
  normalizeMatterCode,
  openInput,
  validateMatterWifi,
  translator,
  validateInput,
  validateSetupParams,
  verifySetup,
} from "./setup-core.mjs";
import { enableBackupChanges } from "./hub-health.mjs";

const INFO_REFRESH_MS = 30_000;
const TRANSLATIONS_TTL_MS = 10 * 60_000;
// Keeps one request well under the time after which StayBeam calls a hub offline.
const PROGRESS_POLLS = 10;
// Adding a Matter device takes up to a couple of minutes; it runs beside the
// check-ins and its result goes to StayBeam when it is done.
const MATTER_COMMISSION_TIMEOUT_MS = 150_000;

/** Home Assistant's commissioning errors, in words an owner can act on. */
function matterError(error, { bluetooth = false } = {}) {
  const message = error instanceof Error ? error.message : String(error ?? "error");
  if (/not set up/i.test(message)) return "Matter is not set up on this hub yet. Add Matter first.";
  if (/no wi-?fi/i.test(message)) return "Enter the private Wi-Fi for new devices first (Matter, Wi-Fi for new devices).";
  // Matter checks a device's certificate (attestation) before adding it. This
  // has been seen with some Google Nest thermostats shared from Google Home;
  // StayBeam never turns the check off.
  if (/attestation|\bPAA\b|\bPAI\b|certificate/i.test(message)) {
    return "Matter could not verify this device's certificate, so the hub did not add it. StayBeam does not skip this security check. Make sure Home Assistant and its Matter Server app are up to date, then try again with a new code.";
  }
  if (bluetooth) {
    return "The hub could not pair the new device over Bluetooth. Keep the hub within about 10 m of the device, make sure it is new or reset (its light blinking), and try again.";
  }
  if (/timed out/i.test(message)) {
    return "The device did not answer in time. Make a new code in its app and use it right away (Google Home's codes last only a few minutes, others about 10), and check that the device is on the same private Wi-Fi as the hub.";
  }
  return `Home Assistant could not add the device: ${message}`.replace(/[^\w .:,()'/%-]/g, "").slice(0, 200);
}

export class HubSetup {
  /**
   * deliverLater(result): sends a result that finishes after its request
   * (adding a Matter device). Without it, such requests are awaited.
   * appStatus(): this StayBeam Hub app's update entity (installed, latest).
   * @param {{
   *   ha: any,
   *   logger?: any,
   *   now?: () => number,
   *   sleep?: (ms: number) => Promise<unknown>,
   *   knownDevice?: (haDeviceId: string) => boolean,
   *   deliverLater?: ((result: any) => void) | null,
   *   appStatus?: () => ({ entityId: string | null, installed: string | null, latest: string | null, inProgress?: boolean, managed?: boolean } | null),
   *   store?: { matterWifi?: { ssid: string, password: string } | null, setMatterWifi?: (wifi: { ssid: string, password: string } | null) => void } | null,
   *   health?: { snapshot: any, due: () => boolean, refresh: () => Promise<any>, soon: (ms?: number) => void } | null,
   * }} options
   */
  constructor({ ha, logger = console, now = () => Date.now(), sleep, knownDevice = () => false, deliverLater = null, appStatus = () => null, store = null, health = null }) {
    this.ha = ha;
    this.store = store;
    this.health = health;
    this.logger = logger;
    this.now = now;
    this.sleep = sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.knownDevice = knownDevice;
    this.deliverLater = deliverLater;
    this.appStatus = appStatus;
    this.translationCache = new Map();
    this.info = null;
    this.infoText = null;
    this.sentText = null;
    this.refreshedAt = 0;
    this.pairingUntil = null;
    this.commissioning = null;
    // Set when StayBeam asked for the app update; the hub starts it once that answer is delivered.
    this.updateRequested = null;
  }

  get available() {
    return Boolean(this.ha.connected && this.ha.setupAvailable);
  }

  async translationsFor(domain) {
    const cached = this.translationCache.get(domain);
    if (cached && this.now() - cached.at < TRANSLATIONS_TTL_MS) return cached.resources;
    let resources = {};
    try {
      resources = (await this.ha.translations?.(domain)) ?? {};
    } catch {
      resources = {};
    }
    this.translationCache.set(domain, { at: this.now(), resources });
    return resources;
  }

  async refreshInfo() {
    this.refreshedAt = this.now();
    if (!this.available) return;
    if (this.health?.due()) await this.health.refresh().catch(() => undefined);
    const [progress, entries, areas] = await Promise.all([this.ha.flowProgress(), this.ha.configEntries(), this.ha.areas()]);
    const discovered = [];
    for (const flow of Array.isArray(progress) ? progress : []) {
      if (!isSetupBrand(flow?.handler) || !DISCOVERY_SOURCES.includes(flow?.context?.source)) continue;
      const values = flow.context?.title_placeholders ?? {};
      const t = translator(flow.handler, await this.translationsFor(flow.handler));
      const title = t("flow_title");
      const name = title
        ? title.replace(/\{([A-Za-z0-9_]{1,40})\}/g, (match, key) => (typeof values[key] === "string" ? values[key] : match))
        : (typeof values.name === "string" ? values.name : SETUP_BRANDS[flow.handler].name);
      discovered.push({ flowId: flow.flow_id, domain: flow.handler, name, source: flow.context.source });
    }
    const list = Array.isArray(entries) ? entries : [];
    const pairingUntil = this.pairingUntil && this.pairingUntil > this.now() ? this.pairingUntil : null;
    // An ignored discovery is kept by Home Assistant as a placeholder entry
    // (source "ignore"); it is not a set-up brand.
    const brandEntries = list.filter((entry) => isSetupBrand(entry?.domain));
    this.info = cleanSetupInfo({
      discovered,
      entries: brandEntries.filter((entry) => entry.source !== "ignore").map((entry) => ({ entryId: entry.entry_id, domain: entry.domain, title: entry.title, state: entry.state })),
      ignored: brandEntries.filter((entry) => entry.source === "ignore").map((entry) => ({ entryId: entry.entry_id, domain: entry.domain, title: entry.title })),
      areas: (Array.isArray(areas) ? areas : []).map((area) => ({ areaId: area.area_id, name: area.name, icon: area.icon ?? null })),
      zigbee: { ready: list.some((entry) => entry?.domain === "zha" && entry.state === "loaded"), pairingUntil },
      matter: { ready: list.some((entry) => entry?.domain === "matter" && entry.state === "loaded"), adding: Boolean(this.commissioning), wifi: Boolean(this.store?.matterWifi) },
      app: this.appInfo(),
      health: this.health?.snapshot ?? null,
    });
    this.infoText = JSON.stringify(this.info);
  }

  /** What StayBeam is told about this app: versions, and whether StayBeam can start its update. */
  appInfo() {
    const app = this.appStatus?.() ?? null;
    if (!app) return { installed: null, latest: null, updating: false, updatable: false, managed: false };
    return {
      installed: app.installed ?? null,
      latest: app.latest ?? null,
      updating: Boolean(app.inProgress || this.updateRequested),
      // Through its update entity in Home Assistant.
      updatable: Boolean(app.entityId),
      // Installed from a repository (Home Assistant manages its updates), not by hand.
      managed: Boolean(app.entityId || app.managed),
    };
  }

  /**
   * Adds a Matter device with its pairing code, then lists the devices it
   * brought. A new device's printed QR code (Bluetooth) is paired by the hub
   * over Bluetooth and given the property's private Wi-Fi; a code shared from
   * the device's own app is used over the network only.
   */
  async commission(code, { bluetooth = false } = {}) {
    const entries = await this.ha.configEntries();
    const matter = (Array.isArray(entries) ? entries : []).find((entry) => entry?.domain === "matter" && entry.state === "loaded");
    if (!matter) throw new Error("Matter is not set up on this hub yet");
    if (bluetooth) {
      const wifi = this.store?.matterWifi;
      if (!wifi) throw new Error("no Wi-Fi for new devices");
      await this.ha.matterSetWifi(wifi.ssid, wifi.password);
    }
    const before = new Set((await this.ha.registryDevices()).map((device) => device.id));
    await this.ha.matterCommission(code, { timeoutMs: MATTER_COMMISSION_TIMEOUT_MS, networkOnly: !bluetooth });
    let devices = [];
    for (let attempt = 0; attempt < 10 && devices.length === 0; attempt += 1) {
      if (attempt > 0) await this.sleep(1000);
      devices = (await this.ha.registryDevices()).filter((device) => !before.has(device.id) && device.configEntries.includes(matter.entry_id));
    }
    this.logger.info?.(`[staybeam-hub] Matter device added from StayBeam (${devices.length} device${devices.length === 1 ? "" : "s"}).`);
    return {
      type: "commissioned",
      domain: "matter",
      brand: SETUP_BRANDS.matter.name,
      title: devices[0]?.name ?? "Matter device",
      devices: devices.slice(0, 50).map((device) => ({ haDeviceId: device.id, name: device.name ?? "Matter device", areaId: device.areaId })),
    };
  }

  /** Refreshes now and then (and after every setup request). */
  async maybeRefresh(force = false) {
    if (!force && this.now() - this.refreshedAt < INFO_REFRESH_MS) return;
    try {
      await this.refreshInfo();
    } catch (error) {
      this.logger.warn?.(`[staybeam-hub] setup info refresh failed: ${error instanceof Error ? error.message : "error"}`);
    }
  }

  /** The setup info to send on this check-in: only when it changed (or asked for). */
  payload(force = false) {
    if (!this.info) return null;
    return force || this.infoText !== this.sentText ? { text: this.infoText, info: this.info } : null;
  }

  markSent(text) {
    this.sentText = text;
  }

  async allowedFlow(flowId, { discoveredOnly = false } = {}) {
    const progress = await this.ha.flowProgress();
    const flow = (Array.isArray(progress) ? progress : []).find((item) => item?.flow_id === flowId);
    if (!flow || !isSetupBrand(flow.handler)) return null;
    if (discoveredOnly && !DISCOVERY_SOURCES.includes(flow.context?.source)) return null;
    return flow;
  }

  async describe(raw, domain) {
    let current = raw;
    for (let poll = 0; poll < PROGRESS_POLLS && current?.type === "progress" && current.flow_id; poll += 1) {
      await this.sleep(2000);
      current = await this.ha.getFlow(current.flow_id);
    }
    const handler = isSetupBrand(current?.handler) ? current.handler : domain;
    const result = describeFlow(current, { domain: handler, resources: await this.translationsFor(handler) });
    if (result.type === "create_entry" && result.entryId) {
      let devices = [];
      for (let attempt = 0; attempt < 6 && devices.length === 0; attempt += 1) {
        if (attempt > 0) await this.sleep(1000);
        devices = (await this.ha.registryDevices()).filter((device) => device.configEntries.includes(result.entryId));
      }
      result.devices = devices.slice(0, 50).map((device) => ({ haDeviceId: device.id, name: device.name ?? "Device", areaId: device.areaId }));
    }
    return result;
  }

  /** Runs one setup request after every check; returns its result for StayBeam. */
  async execute(request, { key, hubId, seen, markSeen }) {
    const setupId = String(request?.id ?? "").slice(0, 64);
    const fail = (error) => ({ setupId, ok: false, error });
    const ok = (result) => ({ setupId, ok: true, result });
    const check = verifySetup(key, request, { hubId, nowMs: this.now(), seen });
    if (!check.ok) return fail(`refused: ${check.reason}`);
    markSeen(request.id, request.expiresAt);
    const valid = validateSetupParams(request.kind, request.params);
    if (!valid.ok) return fail(`refused: ${valid.reason}`);
    if (!this.available) return fail("Home Assistant is not connected");
    const p = request.params;
    try {
      switch (request.kind) {
        case "flow_start": {
          const raw = await this.ha.startFlow(p.domain);
          if (raw?.handler && raw.handler !== p.domain) {
            if (raw.flow_id) await this.ha.abortFlow(raw.flow_id).catch(() => null);
            return fail("refused: unexpected brand");
          }
          this.logger.info?.(`[staybeam-hub] setup of ${p.domain} started from StayBeam.`);
          return ok(await this.describe(raw, p.domain));
        }
        case "flow_show": {
          const flow = await this.allowedFlow(p.flowId);
          if (!flow) return fail("refused: not a StayBeam setup");
          return ok(await this.describe(await this.ha.getFlow(p.flowId), flow.handler));
        }
        case "flow_step": {
          const flow = await this.allowedFlow(p.flowId);
          if (!flow) return fail("refused: not a StayBeam setup");
          let input;
          try {
            input = openInput(key, request.id, p.sealed);
          } catch {
            return fail("refused: sealed input could not be opened");
          }
          const checked = validateInput(input);
          if (!checked.ok) return fail(`refused: ${checked.reason}`);
          return ok(await this.describe(await this.ha.stepFlow(p.flowId, checked.input), flow.handler));
        }
        case "flow_abort": {
          const flow = await this.allowedFlow(p.flowId);
          if (!flow) return fail("refused: not a StayBeam setup");
          await this.ha.abortFlow(p.flowId);
          return ok({ type: "aborted", flowId: p.flowId, domain: flow.handler, brand: SETUP_BRANDS[flow.handler].name });
        }
        case "flow_ignore": {
          const flow = await this.allowedFlow(p.flowId, { discoveredOnly: true });
          if (!flow) return fail("refused: not a discovered device");
          const label = flow.context?.title_placeholders?.name;
          await this.ha.ignoreFlow(p.flowId, typeof label === "string" && label.trim() ? label.trim().slice(0, 120) : SETUP_BRANDS[flow.handler].name);
          return ok({ type: "ignored", flowId: p.flowId, domain: flow.handler, brand: SETUP_BRANDS[flow.handler].name });
        }
        case "unignore": {
          // Only removes Home Assistant's "ignored" placeholder of an allowlisted
          // brand, so the device is offered again under Discovered.
          const entries = await this.ha.configEntries();
          const entry = (Array.isArray(entries) ? entries : []).find((item) => item?.entry_id === p.entryId);
          if (!entry || entry.source !== "ignore" || !isSetupBrand(entry.domain)) return fail("refused: not an ignored device");
          await this.ha.removeEntry(p.entryId);
          return ok({ type: "unignored", domain: entry.domain, brand: SETUP_BRANDS[entry.domain].name });
        }
        case "zigbee_permit": {
          const entries = await this.ha.configEntries();
          if (!(Array.isArray(entries) ? entries : []).some((entry) => entry?.domain === "zha" && entry.state === "loaded")) {
            return fail("Zigbee is not set up on this hub yet");
          }
          await this.ha.zigbeePermit(p.seconds);
          this.pairingUntil = this.now() + p.seconds * 1000;
          this.logger.info?.(`[staybeam-hub] Zigbee pairing open for ${p.seconds} s (from StayBeam).`);
          return ok({ type: "pairing", domain: "zha", brand: SETUP_BRANDS.zha.name, until: this.pairingUntil });
        }
        case "set_area": {
          if (!this.knownDevice(p.haDeviceId)) {
            const devices = await this.ha.registryDevices();
            const entries = await this.ha.configEntries();
            const setUp = new Set((Array.isArray(entries) ? entries : []).filter((entry) => isSetupBrand(entry?.domain)).map((entry) => entry.entry_id));
            const device = devices.find((item) => item.id === p.haDeviceId);
            if (!device || !device.configEntries.some((id) => setUp.has(id))) return fail("refused: not a device StayBeam manages");
          }
          const areas = (await this.ha.areas()) ?? [];
          let areaId = p.areaId ?? null;
          if (p.areaName) {
            const wanted = p.areaName.trim();
            const existing = areas.find((area) => String(area.name).toLowerCase() === wanted.toLowerCase());
            areaId = existing ? existing.area_id : (await this.ha.createArea(wanted))?.area_id;
          } else if (!areas.some((area) => area.area_id === areaId)) {
            return fail("refused: unknown room");
          }
          if (!areaId) return fail("Home Assistant did not create the room");
          await this.ha.setDeviceArea(p.haDeviceId, areaId);
          return ok({ type: "area_set" });
        }
        case "matter_commission": {
          if (this.commissioning) return fail("Another Matter device is being added. Try again in a minute.");
          let input;
          try {
            input = openInput(key, request.id, p.sealed);
          } catch {
            return fail("refused: sealed input could not be opened");
          }
          const code = normalizeMatterCode(input?.code);
          if (!code.ok) return fail(code.reason);
          // A QR code that offers Bluetooth is a new device: the hub pairs it itself.
          const bluetooth = code.kind === "qr" && code.bluetooth;
          if (bluetooth && !this.store?.matterWifi) return fail(matterError(new Error("no Wi-Fi for new devices")));
          const run = this.commission(code.code, { bluetooth })
            .then((result) => ok(result))
            .catch((error) => fail(matterError(error, { bluetooth })))
            .finally(() => {
              this.commissioning = null;
              this.refreshedAt = 0;
            });
          this.commissioning = run;
          this.refreshedAt = 0;
          if (!this.deliverLater) return await run;
          run.then((result) => this.deliverLater(result));
          return null;
        }
        case "matter_wifi": {
          // The private Wi-Fi new Matter devices join: kept on this hub only (StayBeam
          // erased its sealed copy when the hub took it) and given to Home Assistant's
          // Matter now and before each new device.
          if (!this.store?.setMatterWifi) return fail("This hub cannot keep the Wi-Fi for new devices.");
          let input;
          try {
            input = openInput(key, request.id, p.sealed);
          } catch {
            return fail("refused: sealed input could not be opened");
          }
          const wifi = validateMatterWifi(input);
          if (!wifi.ok) return fail(wifi.reason);
          const entries = await this.ha.configEntries();
          if (!(Array.isArray(entries) ? entries : []).some((entry) => entry?.domain === "matter" && entry.state === "loaded")) {
            return fail("Matter is not set up on this hub yet. Add Matter first.");
          }
          await this.ha.matterSetWifi(wifi.ssid, wifi.password);
          this.store.setMatterWifi({ ssid: wifi.ssid, password: wifi.password });
          this.logger.info?.("[staybeam-hub] Wi-Fi for new Matter devices saved on this hub (from StayBeam).");
          return ok({ type: "wifi_set", domain: "matter", brand: SETUP_BRANDS.matter.name, title: "Wi-Fi for new devices saved on the hub" });
        }
        case "hub_update": {
          const app = this.appStatus?.() ?? null;
          if (!app?.entityId) {
            return fail(
              app?.managed
                ? "Home Assistant has not offered this app's update yet; the hub asked it to refresh. Try again in a minute."
                : "This hub was not installed from the StayBeam Hub repository, so it cannot update itself. Install it from the repository once.",
            );
          }
          if (!app.latest || app.latest === app.installed) return fail(`The StayBeam Hub app is up to date (${app.installed ?? "unknown"}).`);
          this.updateRequested = app.entityId;
          this.logger.info?.(`[staybeam-hub] update to ${app.latest} requested from StayBeam.`);
          return ok({ type: "updating", title: `Updating the StayBeam Hub app to ${app.latest}`, message: `From ${app.installed ?? "unknown"} to ${app.latest}. The hub restarts and is back in about a minute.` });
        }
        case "backup_enable": {
          // Home Assistant's own daily backups, kept on the hub (see enableBackupChanges).
          const [config, agents] = await Promise.all([this.ha.backupConfig(), this.ha.backupAgents()]);
          const changes = enableBackupChanges(config, agents);
          if (!changes) return fail("Home Assistant has no place on this hub to keep backups.");
          await this.ha.backupConfigUpdate(changes);
          this.health?.soon(0);
          this.logger.info?.("[staybeam-hub] daily backups turned on from StayBeam.");
          return ok({ type: "backup_on", title: "Daily backups on", message: `Home Assistant backs up the hub every day and keeps the last ${changes.retention.copies} on the hub.` });
        }
        case "backup_now": {
          const config = await this.ha.backupConfig();
          const agentIds = config?.config?.create_backup?.agent_ids;
          if (!Array.isArray(agentIds) || agentIds.length === 0) return fail("Turn on daily backups first.");
          await this.ha.backupNow();
          // Read again shortly (and every minute while Home Assistant is still at it).
          this.health?.soon(20_000);
          this.logger.info?.("[staybeam-hub] backup started from StayBeam.");
          return ok({ type: "backup_started", title: "Backing up the hub", message: "Home Assistant is backing up the hub. It takes a few minutes; the hub's health shows it when it is done." });
        }
        default:
          return fail("refused: unknown setup kind");
      }
    } catch (error) {
      return fail(`Home Assistant: ${error instanceof Error ? error.message : "error"}`.replace(/[^\w .:,()'/%-]/g, "").slice(0, 200));
    } finally {
      this.refreshedAt = 0;
    }
  }
}
