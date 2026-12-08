// Device setup from StayBeam ("Add devices"), shared by the StayBeam server
// and the StayBeam Hub companion:
//   - which integrations StayBeam may set up through a hub (SETUP_BRANDS),
//   - how a setup request is signed (like a command: id, expiry, single use),
//   - how what the owner types (a device's access token, an address) is
//     sealed for the hub: AES-256-GCM with a key derived from the hub key,
//     bound to the request id, so StayBeam never keeps it in clear and erases
//     the sealed copy once the hub has it,
//   - how Home Assistant's setup steps ("config flows") are reduced to plain,
//     bounded descriptions for the owner (no secrets, no defaults for
//     password fields).
// The owner never needs Home Assistant's own screens.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { PROTOCOL, canonicalJson, hmacB64, safeEqual } from "./protocol-core.mjs";

/** First companion version that understands setup requests. */
export const SETUP_COMPANION_VERSION = "0.2.0";

/**
 * Integrations StayBeam may start, show, answer or dismiss setup steps for.
 * Everything else that Home Assistant discovers stays out of StayBeam.
 */
export const SETUP_BRANDS = Object.freeze({
  bond: { name: "Bond", about: "Ceiling fans, shades and fireplaces through a Bond bridge" },
  zha: { name: "Zigbee", about: "Zigbee sensors, valves, plugs and lights (needs a Zigbee adapter)" },
  shelly: { name: "Shelly", about: "Shelly relays, plugs, dimmers and sensors" },
  tplink: { name: "TP-Link Kasa and Tapo", about: "TP-Link plugs, switches, bulbs and strips" },
  hue: { name: "Philips Hue", about: "Hue lights through a Hue Bridge" },
  lutron_caseta: { name: "Lutron Caséta", about: "Lutron switches, dimmers and shades" },
  esphome: { name: "ESPHome", about: "ESPHome devices" },
  wiz: { name: "WiZ", about: "WiZ lights and plugs" },
  lifx: { name: "LIFX", about: "LIFX lights" },
  nanoleaf: { name: "Nanoleaf", about: "Nanoleaf lights" },
  yeelight: { name: "Yeelight", about: "Yeelight lights" },
  wemo: { name: "Belkin WeMo", about: "WeMo plugs and switches" },
  govee_light_local: { name: "Govee lights", about: "Govee lights on the local network" },
  broadlink: { name: "Broadlink", about: "Broadlink remotes and plugs" },
  reolink: { name: "Reolink", about: "Reolink cameras and doorbells (outdoor only in StayBeam)" },
  onvif: { name: "ONVIF camera", about: "Cameras that support ONVIF (outdoor only in StayBeam)" },
  matter: { name: "Matter", about: "Matter switches, plugs, lights and thermostats (e.g. Tapo S505, Google Nest): scan their Matter QR code or type their pairing code" },
});

export const SETUP_KINDS = Object.freeze(["flow_start", "flow_show", "flow_step", "flow_abort", "flow_ignore", "unignore", "zigbee_permit", "set_area", "matter_commission", "matter_wifi", "hub_update", "backup_enable", "backup_now"]);

/** First companion version that adds Matter devices and updates itself from StayBeam. */
export const MATTER_COMPANION_VERSION = "0.3.0";
/** First companion version that pairs new Matter devices over Bluetooth (keeps the Wi-Fi for them). */
export const MATTER_BLUETOOTH_COMPANION_VERSION = "0.3.1";
/** First companion version that reports its health and turns on and runs backups. */
export const HEALTH_COMPANION_VERSION = "0.3.2";
/** First companion version that sets both set points of a Heat·Cool thermostat (e.g. Google Nest over Matter). */
export const CLIMATE_RANGE_COMPANION_VERSION = "0.3.4";

// Matter pairing codes (shared with the browser; see matter-code.mjs).
export { decodeMatterQr, encodeMatterQr, normalizeMatterCode, validateMatterWifi, verhoeffValid } from "./matter-code.mjs";

export const ENTRY_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;
/** Discovery sources whose flows StayBeam lists under "Discovered". */
export const DISCOVERY_SOURCES = Object.freeze(["zeroconf", "ssdp", "dhcp", "usb", "bluetooth", "homekit", "discovery", "integration_discovery", "hassio", "mqtt"]);
export const FLOW_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;
export const HA_DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const AREA_ID_PATTERN = /^[a-z0-9_]{1,64}$/;
const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const RESERVED_NAMES = new Set(["__proto__", "constructor", "prototype"]);
const FIELD_NAME = { test: (name) => typeof name === "string" && NAME_PATTERN.test(name) && !RESERVED_NAMES.has(name) };
const DOMAIN_NAME = /^[a-z0-9_]{1,64}$/;
/** Values that must never be shown or kept (tokens, passwords, keys). */
const SECRET_VALUE = /token|passw|secret|bearer|apikey|api_key|signature=|authsig/i;
const SECRET_FIELD = /pass|token|secret|api_?key|pin|code|key$/i;
const MAX_FIELDS = 30;

export function isSetupBrand(domain) {
  return typeof domain === "string" && Object.hasOwn(SETUP_BRANDS, domain);
}

/** True when `version` is `minimum` or later (plain x.y.z versions). */
export function versionAtLeast(version, minimum) {
  const parse = (value) => String(value ?? "").split(".").map((part) => Number.parseInt(part, 10) || 0);
  const [a, b, c] = parse(version);
  const [x, y, z] = parse(minimum);
  return a !== x ? a > x : b !== y ? b > y : c >= z;
}

/** True when a companion version understands setup requests. */
export function supportsSetup(companionVersion) {
  return versionAtLeast(companionVersion, SETUP_COMPANION_VERSION);
}

/** True when a companion version adds Matter devices and updates itself from StayBeam. */
export function supportsMatter(companionVersion) {
  return versionAtLeast(companionVersion, MATTER_COMPANION_VERSION);
}

/** True when a companion version pairs new Matter devices over Bluetooth (their printed QR code). */
export function supportsMatterBluetooth(companionVersion) {
  return versionAtLeast(companionVersion, MATTER_BLUETOOTH_COMPANION_VERSION);
}

/** True when a companion version reports its health and runs backups from StayBeam. */
export function supportsHubHealth(companionVersion) {
  return versionAtLeast(companionVersion, HEALTH_COMPANION_VERSION);
}

/** True when a companion version sets both set points of a Heat·Cool thermostat (set_temperature_range). */
export function supportsClimateRange(companionVersion) {
  return versionAtLeast(companionVersion, CLIMATE_RANGE_COMPANION_VERSION);
}

// ------------------------------------------------------------- signing
export function setupSigningString(request) {
  return [
    `${PROTOCOL}-SETUP`,
    request.id,
    request.hubId,
    request.kind,
    canonicalJson(request.params ?? {}),
    String(request.expiresAt),
  ].join("\n");
}

export function signSetup(key, request) {
  return hmacB64(key, setupSigningString(request));
}

/** Checks a setup request received from StayBeam (as verifyCommand does for commands). */
export function verifySetup(key, request, { hubId, nowMs = Date.now(), seen } = {}) {
  if (!request || typeof request !== "object") return { ok: false, reason: "malformed" };
  for (const field of ["id", "hubId", "kind", "signature"]) {
    if (typeof request[field] !== "string" || request[field].length === 0) return { ok: false, reason: "malformed" };
  }
  if (typeof request.expiresAt !== "number" || !Number.isFinite(request.expiresAt)) return { ok: false, reason: "malformed" };
  if (!request.params || typeof request.params !== "object" || Array.isArray(request.params)) return { ok: false, reason: "malformed" };
  if (hubId && request.hubId !== hubId) return { ok: false, reason: "wrong_hub" };
  if (!safeEqual(request.signature, signSetup(key, request))) return { ok: false, reason: "bad_signature" };
  if (request.expiresAt * 1000 <= nowMs) return { ok: false, reason: "expired" };
  if (seen?.has(request.id)) return { ok: false, reason: "replayed" };
  return { ok: true };
}

// -------------------------------------------------------------- sealing
function sealKey(hubKey) {
  return createHmac("sha256", Buffer.from(String(hubKey), "base64url")).update("staybeam-setup-seal:v1", "utf8").digest();
}

/** Seals what the owner typed for one setup request (only that hub can open it). */
export function sealInput(hubKey, setupId, input) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", sealKey(hubKey), iv);
  cipher.setAAD(Buffer.from(`setup:${setupId}`, "utf8"));
  const ct = Buffer.concat([cipher.update(JSON.stringify(input ?? {}), "utf8"), cipher.final()]);
  return { v: 1, iv: iv.toString("base64url"), ct: ct.toString("base64url"), tag: cipher.getAuthTag().toString("base64url") };
}

export function openInput(hubKey, setupId, sealed) {
  if (!sealed || sealed.v !== 1 || typeof sealed.iv !== "string" || typeof sealed.ct !== "string" || typeof sealed.tag !== "string") {
    throw new Error("sealed input is malformed");
  }
  const decipher = createDecipheriv("aes-256-gcm", sealKey(hubKey), Buffer.from(sealed.iv, "base64url"));
  decipher.setAAD(Buffer.from(`setup:${setupId}`, "utf8"));
  decipher.setAuthTag(Buffer.from(sealed.tag, "base64url"));
  const text = Buffer.concat([decipher.update(Buffer.from(sealed.ct, "base64url")), decipher.final()]).toString("utf8");
  return JSON.parse(text);
}

// --------------------------------------------------------- validation
/** What an owner may type into a setup step: small, plain values only. */
export function validateInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "input must be an object" };
  const keys = Object.keys(input);
  if (keys.length > MAX_FIELDS) return { ok: false, reason: "too many fields" };
  const clean = {};
  for (const key of keys) {
    if (!FIELD_NAME.test(key)) return { ok: false, reason: "invalid field name" };
    const value = input[key];
    if (typeof value === "string") {
      if (value.length > 1000) return { ok: false, reason: `${key} is too long` };
      clean[key] = value;
    } else if (typeof value === "number") {
      if (!Number.isFinite(value)) return { ok: false, reason: `${key} is not a number` };
      clean[key] = value;
    } else if (typeof value === "boolean") {
      clean[key] = value;
    } else if (Array.isArray(value)) {
      if (value.length > 20 || value.some((item) => typeof item !== "string" || item.length > 200)) return { ok: false, reason: `${key} has invalid choices` };
      clean[key] = [...value];
    } else {
      return { ok: false, reason: `${key} has an unsupported value` };
    }
  }
  return { ok: true, input: clean };
}

/** Parameters of a setup request, by kind (both sides check them). */
export function validateSetupParams(kind, params) {
  const p = params && typeof params === "object" && !Array.isArray(params) ? params : null;
  if (!p) return { ok: false, reason: "malformed" };
  const flowId = () => typeof p.flowId === "string" && FLOW_ID_PATTERN.test(p.flowId);
  switch (kind) {
    case "flow_start":
      return isSetupBrand(p.domain) ? { ok: true } : { ok: false, reason: "brand not allowed" };
    case "flow_show":
    case "flow_abort":
    case "flow_ignore":
      return flowId() ? { ok: true } : { ok: false, reason: "invalid flow" };
    case "flow_step":
      return flowId() && p.sealed && typeof p.sealed === "object" ? { ok: true } : { ok: false, reason: "invalid step" };
    case "unignore":
      return typeof p.entryId === "string" && ENTRY_ID_PATTERN.test(p.entryId) ? { ok: true } : { ok: false, reason: "invalid entry" };
    case "zigbee_permit":
      return Number.isInteger(p.seconds) && p.seconds >= 30 && p.seconds <= 254 ? { ok: true } : { ok: false, reason: "invalid pairing time" };
    case "set_area": {
      if (typeof p.haDeviceId !== "string" || !HA_DEVICE_ID_PATTERN.test(p.haDeviceId)) return { ok: false, reason: "invalid device" };
      const byId = typeof p.areaId === "string" && AREA_ID_PATTERN.test(p.areaId);
      const byName = typeof p.areaName === "string" && p.areaName.trim().length > 0 && p.areaName.length <= 60;
      return byId !== byName ? { ok: true } : { ok: false, reason: "choose one room" };
    }
    case "matter_commission":
      return p.sealed && typeof p.sealed === "object" && Object.keys(p).length === 1 ? { ok: true } : { ok: false, reason: "invalid pairing request" };
    case "matter_wifi":
      return p.sealed && typeof p.sealed === "object" && Object.keys(p).length === 1 ? { ok: true } : { ok: false, reason: "invalid Wi-Fi request" };
    case "hub_update":
    case "backup_enable":
    case "backup_now":
      return Object.keys(p).length === 0 ? { ok: true } : { ok: false, reason: "invalid request" };
    default:
      return { ok: false, reason: "unknown setup kind" };
  }
}

// ------------------------------------------------ setup step descriptions
const text = (value, max) => (typeof value === "string" && value.trim() ? value.replace(/<[^>]*>/g, "").trim().slice(0, max) : null);

function humanize(name) {
  const words = String(name).replace(/[_.-]+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : String(name);
}

function placeholders(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw)) {
    if (!/^[A-Za-z0-9_]{1,40}$/.test(key)) continue;
    const plain = typeof value === "number" ? String(value) : text(value, 200);
    if (plain && !SECRET_VALUE.test(plain)) out[key] = plain;
  }
  return out;
}

function fill(template, values) {
  if (!template) return null;
  return template.replace(/\{([A-Za-z0-9_]{1,40})\}/g, (match, key) => (Object.hasOwn(values, key) ? values[key] : match));
}

/** A translation lookup over Home Assistant's "config" strings for one domain. */
export function translator(domain, resources) {
  const table = resources && typeof resources === "object" ? resources : {};
  return (suffix) => {
    const value = table[`component.${domain}.config.${suffix}`];
    return typeof value === "string" ? value : null;
  };
}

function options(raw) {
  const out = [];
  const push = (value, label) => {
    const v = typeof value === "number" ? String(value) : text(value, 200);
    if (v === null) return;
    out.push({ value: v, label: text(label, 200) ?? v });
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (Array.isArray(item)) push(item[0], item[1]);
      else if (item && typeof item === "object") push(item.value, item.label);
      else push(item, item);
    }
  } else if (raw && typeof raw === "object") {
    for (const [value, label] of Object.entries(raw)) push(value, label);
  }
  return out.slice(0, 100);
}

function field(raw, t, stepId) {
  if (!raw || typeof raw !== "object" || typeof raw.name !== "string" || !FIELD_NAME.test(raw.name)) return null;
  const name = raw.name;
  let kind = "unsupported";
  let opts = [];
  let min = null;
  let max = null;
  if (raw.selector && typeof raw.selector === "object") {
    const type = Object.keys(raw.selector)[0];
    const conf = raw.selector[type] && typeof raw.selector[type] === "object" ? raw.selector[type] : {};
    if (type === "text") kind = conf.type === "password" ? "password" : "text";
    else if (type === "number") {
      kind = "number";
      min = Number.isFinite(conf.min) ? conf.min : null;
      max = Number.isFinite(conf.max) ? conf.max : null;
    } else if (type === "boolean") kind = "boolean";
    else if (type === "select") {
      kind = conf.multiple ? "multi_select" : "select";
      opts = options(conf.options);
    } else if (type === "constant") kind = "constant";
  } else {
    switch (raw.type) {
      case "string":
        kind = raw.secret === true || raw.format === "password" || SECRET_FIELD.test(name) ? "password" : "text";
        break;
      case "integer":
      case "float":
        kind = "number";
        min = Number.isFinite(raw.valueMin) ? raw.valueMin : null;
        max = Number.isFinite(raw.valueMax) ? raw.valueMax : null;
        break;
      case "boolean":
        kind = "boolean";
        break;
      case "select":
        kind = "select";
        opts = options(raw.options);
        break;
      case "multi_select":
        kind = "multi_select";
        opts = options(raw.options);
        break;
      case "constant":
        kind = "constant";
        break;
      default:
        kind = "unsupported";
    }
  }
  if (raw.secret === true && kind === "text") kind = "password";
  let fallback = null;
  if (kind !== "password" && "default" in raw) {
    const value = raw.default;
    if (typeof value === "string") fallback = SECRET_VALUE.test(value) ? null : value.slice(0, 200);
    else if (typeof value === "number" || typeof value === "boolean") fallback = value;
    else if (Array.isArray(value) && value.every((item) => typeof item === "string")) fallback = value.slice(0, 20).map((item) => item.slice(0, 200));
  }
  return {
    name,
    label: text(t(`step.${stepId}.data.${name}`), 120) ?? humanize(name),
    help: text(t(`step.${stepId}.data_description.${name}`), 300),
    kind,
    required: raw.required === true,
    default: fallback,
    options: opts,
    min,
    max,
  };
}

/**
 * A Home Assistant config-flow result reduced to what the owner sees.
 * `resources` are Home Assistant's translated "config" strings (optional).
 */
export function describeFlow(raw, { domain, resources = null, brand = null } = {}) {
  const handler = typeof raw?.handler === "string" && DOMAIN_NAME.test(raw.handler) ? raw.handler : domain;
  const t = translator(handler, resources);
  const values = placeholders(raw?.description_placeholders);
  const brandName = brand ?? SETUP_BRANDS[handler]?.name ?? humanize(handler ?? "device");
  const flowId = typeof raw?.flow_id === "string" && FLOW_ID_PATTERN.test(raw.flow_id) ? raw.flow_id : null;
  const stepId = typeof raw?.step_id === "string" && /^[A-Za-z0-9_]{1,64}$/.test(raw.step_id) ? raw.step_id : null;
  const base = { flowId, domain: handler, brand: brandName };
  switch (raw?.type) {
    case "form": {
      const fields = (Array.isArray(raw.data_schema) ? raw.data_schema : []).slice(0, MAX_FIELDS).map((item) => field(item, t, stepId)).filter(Boolean);
      const errors = {};
      if (raw.errors && typeof raw.errors === "object") {
        for (const [key, value] of Object.entries(raw.errors)) {
          if (!/^[A-Za-z0-9_.-]{1,64}$/.test(key) || typeof value !== "string" || !/^[A-Za-z0-9_.-]{1,80}$/.test(value)) continue;
          errors[key] = text(fill(t(`error.${value}`), values), 300) ?? humanize(value);
        }
      }
      const unsupported = fields.some((item) => item.kind === "unsupported" && item.required);
      return {
        ...base,
        type: unsupported ? "unsupported" : "form",
        stepId,
        title: text(fill(t(`step.${stepId}.title`), values), 200) ?? text(fill(t("flow_title"), values), 200) ?? brandName,
        description: text(fill(t(`step.${stepId}.description`), values), 1500),
        fields: fields.filter((item) => item.kind !== "unsupported"),
        errors,
        lastStep: raw.last_step === true,
      };
    }
    case "menu": {
      const menu = Array.isArray(raw.menu_options)
        ? raw.menu_options.map((value) => ({ value, label: null }))
        : Object.entries(raw.menu_options ?? {}).map(([value, label]) => ({ value, label }));
      return {
        ...base,
        type: "menu",
        stepId,
        title: text(fill(t(`step.${stepId}.title`), values), 200) ?? brandName,
        description: text(fill(t(`step.${stepId}.description`), values), 1500),
        menu: menu
          .filter((item) => typeof item.value === "string" && /^[A-Za-z0-9_]{1,64}$/.test(item.value))
          .slice(0, 20)
          .map((item) => ({ value: item.value, label: text(t(`step.${stepId}.menu_options.${item.value}`), 120) ?? text(item.label, 120) ?? humanize(item.value) })),
      };
    }
    case "create_entry":
      return {
        ...base,
        type: "create_entry",
        entryId: typeof raw.result?.entry_id === "string" && /^[A-Za-z0-9_-]{6,64}$/.test(raw.result.entry_id) ? raw.result.entry_id : null,
        title: text(raw.title, 200) ?? brandName,
        devices: [],
      };
    case "abort": {
      const reason = typeof raw.reason === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(raw.reason) ? raw.reason : "aborted";
      return { ...base, type: "abort", reason, message: text(fill(t(`abort.${reason}`), values), 500) ?? humanize(reason) };
    }
    case "external":
    case "external_done":
      return { ...base, type: "unsupported", message: `${brandName} signs in through its own website. That is not available from StayBeam yet.` };
    case "progress": {
      // Home Assistant explains what it is doing (e.g. installing Matter's app).
      const action = typeof raw.progress_action === "string" && /^[A-Za-z0-9_]{1,64}$/.test(raw.progress_action) ? raw.progress_action : null;
      const explained = action ? text(fill(t(`progress.${action}`), values), 500) : null;
      return { ...base, type: "progress", stepId, message: explained ?? `${brandName} is working…` };
    }
    default:
      return { ...base, type: "unsupported", message: "This setup step is not available from StayBeam." };
  }
}

const RESULT_TYPES = new Set(["form", "menu", "create_entry", "abort", "progress", "unsupported", "aborted", "ignored", "unignored", "pairing", "area_set", "commissioned", "updating", "wifi_set", "backup_on", "backup_started"]);
const VERSION_PATTERN = /^[0-9][0-9A-Za-z.+-]{0,30}$/;
const FIELD_KINDS = new Set(["text", "password", "number", "boolean", "select", "multi_select", "constant"]);

/**
 * StayBeam's own check of a description the hub sent (bounded strings,
 * known shapes only), before storing it or showing it to the owner.
 */
export function cleanSetupResult(raw) {
  if (!raw || typeof raw !== "object" || !RESULT_TYPES.has(raw.type)) return { type: "unsupported", message: "The hub sent an unexpected answer." };
  const out = {
    type: raw.type,
    flowId: typeof raw.flowId === "string" && FLOW_ID_PATTERN.test(raw.flowId) ? raw.flowId : null,
    domain: typeof raw.domain === "string" && DOMAIN_NAME.test(raw.domain) ? raw.domain : null,
    brand: text(raw.brand, 80),
    stepId: typeof raw.stepId === "string" && /^[A-Za-z0-9_]{1,64}$/.test(raw.stepId) ? raw.stepId : null,
    title: text(raw.title, 200),
    description: text(raw.description, 1500),
    message: text(raw.message, 500),
    reason: typeof raw.reason === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(raw.reason) ? raw.reason : null,
    entryId: typeof raw.entryId === "string" && /^[A-Za-z0-9_-]{6,64}$/.test(raw.entryId) ? raw.entryId : null,
    lastStep: raw.lastStep === true,
    until: Number.isFinite(raw.until) ? raw.until : null,
    fields: [],
    errors: {},
    menu: [],
    devices: [],
  };
  if (Array.isArray(raw.fields)) {
    for (const item of raw.fields.slice(0, MAX_FIELDS)) {
      if (!item || typeof item.name !== "string" || !FIELD_NAME.test(item.name) || !FIELD_KINDS.has(item.kind)) continue;
      const def = item.kind === "password" ? null : item.default;
      out.fields.push({
        name: item.name,
        label: text(item.label, 120) ?? humanize(item.name),
        help: text(item.help, 300),
        kind: item.kind,
        required: item.required === true,
        default:
          typeof def === "string" ? (SECRET_VALUE.test(def) ? null : def.slice(0, 200))
          : typeof def === "number" || typeof def === "boolean" ? def
          : Array.isArray(def) ? def.filter((value) => typeof value === "string").slice(0, 20).map((value) => value.slice(0, 200))
          : null,
        options: Array.isArray(item.options) ? options(item.options) : [],
        min: Number.isFinite(item.min) ? item.min : null,
        max: Number.isFinite(item.max) ? item.max : null,
      });
    }
  }
  if (raw.errors && typeof raw.errors === "object") {
    for (const [key, value] of Object.entries(raw.errors).slice(0, MAX_FIELDS)) {
      if (/^[A-Za-z0-9_.-]{1,64}$/.test(key)) out.errors[key] = text(value, 300) ?? "Invalid value";
    }
  }
  if (Array.isArray(raw.menu)) {
    out.menu = raw.menu
      .filter((item) => item && typeof item.value === "string" && /^[A-Za-z0-9_]{1,64}$/.test(item.value))
      .slice(0, 20)
      .map((item) => ({ value: item.value, label: text(item.label, 120) ?? humanize(item.value) }));
  }
  if (Array.isArray(raw.devices)) {
    out.devices = raw.devices
      .filter((item) => item && typeof item.haDeviceId === "string" && HA_DEVICE_ID_PATTERN.test(item.haDeviceId))
      .slice(0, 50)
      .map((item) => ({ haDeviceId: item.haDeviceId, name: text(item.name, 120) ?? "Device", areaId: typeof item.areaId === "string" && AREA_ID_PATTERN.test(item.areaId) ? item.areaId : null }));
  }
  return out;
}

/** What a hub reports about setup (discovered devices, set-up brands, rooms, Zigbee). */
export function cleanSetupInfo(raw) {
  if (!raw || typeof raw !== "object") return null;
  const list = (value, max) => (Array.isArray(value) ? value.slice(0, max) : []);
  return {
    discovered: list(raw.discovered, 50)
      .filter((item) => item && typeof item.flowId === "string" && FLOW_ID_PATTERN.test(item.flowId) && isSetupBrand(item.domain))
      .map((item) => ({ flowId: item.flowId, domain: item.domain, brand: SETUP_BRANDS[item.domain].name, name: text(item.name, 120) ?? SETUP_BRANDS[item.domain].name, source: typeof item.source === "string" && /^[a-z_]{1,30}$/.test(item.source) ? item.source : null })),
    entries: list(raw.entries, 100)
      .filter((item) => item && typeof item.entryId === "string" && ENTRY_ID_PATTERN.test(item.entryId) && isSetupBrand(item.domain))
      .map((item) => ({ entryId: item.entryId, domain: item.domain, brand: SETUP_BRANDS[item.domain].name, title: text(item.title, 120) ?? SETUP_BRANDS[item.domain].name, state: typeof item.state === "string" && /^[a-z_]{1,30}$/.test(item.state) ? item.state : "unknown" })),
    // Discovered devices the owner chose to ignore (Home Assistant keeps a placeholder).
    ignored: list(raw.ignored, 100)
      .filter((item) => item && typeof item.entryId === "string" && ENTRY_ID_PATTERN.test(item.entryId) && isSetupBrand(item.domain))
      .map((item) => ({ entryId: item.entryId, domain: item.domain, brand: SETUP_BRANDS[item.domain].name, title: text(item.title, 120) ?? SETUP_BRANDS[item.domain].name })),
    areas: list(raw.areas, 100)
      .filter((item) => item && typeof item.areaId === "string" && AREA_ID_PATTERN.test(item.areaId))
      .map((item) => ({ areaId: item.areaId, name: text(item.name, 60) ?? item.areaId, icon: typeof item.icon === "string" && /^mdi:[a-z0-9-]{1,64}$/.test(item.icon) ? item.icon : null })),
    zigbee: {
      ready: raw.zigbee?.ready === true,
      pairingUntil: Number.isFinite(raw.zigbee?.pairingUntil) ? raw.zigbee.pairingUntil : null,
    },
    // Matter is set up on this hub (Home Assistant's Matter integration and its app).
    // wifi: the hub holds the private Wi-Fi new Matter devices join (never sent back).
    matter: { ready: raw.matter?.ready === true, adding: raw.matter?.adding === true, wifi: raw.matter?.wifi === true },
    // The StayBeam Hub app itself: installed and newest version (Home Assistant's update entity).
    app: {
      installed: typeof raw.app?.installed === "string" && VERSION_PATTERN.test(raw.app.installed) ? raw.app.installed : null,
      latest: typeof raw.app?.latest === "string" && VERSION_PATTERN.test(raw.app.latest) ? raw.app.latest : null,
      updating: raw.app?.updating === true,
      updatable: raw.app?.updatable === true,
      // Installed from the StayBeam Hub repository (not by hand); Home Assistant manages its updates.
      managed: raw.app?.managed === true || raw.app?.updatable === true,
    },
    health: cleanHealth(raw.health),
  };
}

/** The hub's health (app 0.3.2+): versions, disk, Bluetooth, backups. Bounded; nothing else. */
function cleanHealth(raw) {
  if (!raw || typeof raw !== "object") return null;
  const version = (value) => (typeof value === "string" && /^[0-9A-Za-z][0-9A-Za-z.+-]{0,30}$/.test(value) ? value : null);
  const gb = (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 1e6 ? Math.round(value * 10) / 10 : null);
  const ms = (value) => (Number.isFinite(value) && value > 1e12 && value < 1e13 ? Math.round(value) : null);
  const count = (value, max) => (Number.isInteger(value) && value >= 0 && value <= max ? value : null);
  const disk = raw.disk && typeof raw.disk === "object" && gb(raw.disk.totalGb) ? { totalGb: gb(raw.disk.totalGb), usedGb: gb(raw.disk.usedGb), freeGb: gb(raw.disk.freeGb) } : null;
  const backups = raw.backups && typeof raw.backups === "object"
    ? {
        automatic: raw.backups.automatic === true,
        encrypted: raw.backups.encrypted === true,
        copies: count(raw.backups.copies, 1000),
        state: typeof raw.backups.state === "string" && /^[a-z_]{1,30}$/.test(raw.backups.state) ? raw.backups.state : null,
        lastCompleted: ms(raw.backups.lastCompleted),
        lastAttempted: ms(raw.backups.lastAttempted),
        next: ms(raw.backups.next),
        count: count(raw.backups.count, 100_000) ?? 0,
        lastSize: Number.isInteger(raw.backups.lastSize) && raw.backups.lastSize >= 0 && raw.backups.lastSize < 1e13 ? raw.backups.lastSize : null,
        failed: raw.backups.failed === true,
      }
    : null;
  return {
    ha: {
      core: version(raw.ha?.core),
      supervisor: version(raw.ha?.supervisor),
      os: version(raw.ha?.os),
      machine: typeof raw.ha?.machine === "string" && /^[a-z0-9_-]{1,40}$/i.test(raw.ha.machine) ? raw.ha.machine : null,
    },
    disk,
    bluetooth: { adapters: count(raw.bluetooth?.adapters, 20) ?? 0 },
    backups,
    checkedAt: ms(raw.checkedAt),
  };
}
