// StayBeam hub protocol, version SBH1. Shared by the StayBeam server (Next.js)
// and the StayBeam Hub companion that runs next to Home Assistant, so both
// sides sign and check messages with exactly the same code. Plain JavaScript,
// no dependencies (Node 22+).
//
// Transport: the hub always calls StayBeam (outbound HTTPS only). Nothing on
// the property is reachable from the internet.
//
// Every hub request carries:
//   x-staybeam-hub        hub id
//   x-staybeam-timestamp  unix seconds
//   x-staybeam-nonce      16–64 random base64url characters, never reused
//   x-staybeam-signature  base64url HMAC-SHA256(hub key, signing string)
// The server answers with x-staybeam-signature over the request nonce and the
// reply body, so the hub only acts on replies made for its own request.
// Each command is signed on its own and carries an expiry; the hub refuses
// expired, unsigned, altered or repeated commands.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const PROTOCOL = "SBH1";
export const HUB_HEADER = "x-staybeam-hub";
export const TIMESTAMP_HEADER = "x-staybeam-timestamp";
export const NONCE_HEADER = "x-staybeam-nonce";
export const SIGNATURE_HEADER = "x-staybeam-signature";
/** Requests older or newer than this (seconds) are refused. */
export const MAX_CLOCK_SKEW_SECONDS = 300;
export const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
export const HUB_ID_PATTERN = /^[a-z0-9]{8,40}$/;
export const HUB_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

// Device categories StayBeam manages. Locks, pool equipment and water
// protection are "critical": real ones are never operated automatically, and
// manual control needs a separate approval switch (see policy).
export const CATEGORIES = Object.freeze([
  "camera",
  "light",
  "switch",
  "fan",
  "thermostat",
  "lock",
  "sensor",
  "pool",
  "water_protection",
  "other",
]);
export const CRITICAL_CATEGORIES = Object.freeze(["lock", "pool", "water_protection"]);
/** Home Assistant domains whose devices are critical whatever their category. */
export const CRITICAL_DOMAINS = Object.freeze(["lock", "valve"]);
/**
 * Home Assistant's own system integrations (backups, sun, the Pi's power
 * checker, …): not home devices, never listed in StayBeam.
 */
export const SYSTEM_INTEGRATIONS = Object.freeze([
  "analytics",
  "backup",
  "cloud",
  "go2rtc",
  "google_translate",
  "hardware",
  "hassio",
  "homeassistant",
  "met",
  "mobile_app",
  "person",
  "radio_browser",
  "raspberry_pi",
  "rpi_power",
  "shopping_list",
  "sun",
  "systemmonitor",
  "update",
  "uptime",
  "zone",
]);
/** Home Assistant integrations that only simulate devices. */
// "smartthings_sim", "hubitat_sim", "homey_sim", "seam_sim", "resideo_sim",
// "minut_sim", "nuki_sim": StayBeam's cloud-hub simulators (sandbox and tests only).
// "seam_sandbox": Seam's own virtual devices in a Seam sandbox workspace (only
// a seam_test key reaches it).
export const SIMULATED_INTEGRATIONS = Object.freeze(["demo", "kitchen_sink", "staybeam_sim", "smartthings_sim", "hubitat_sim", "homey_sim", "seam_sim", "seam_sandbox", "resideo_sim", "minut_sim", "nuki_sim"]);

export function sha256Hex(data) {
  return createHash("sha256").update(data ?? "", "utf8").digest("hex");
}

function keyBytes(key) {
  return Buffer.from(String(key), "base64url");
}

export function hmacB64(key, message) {
  return createHmac("sha256", keyBytes(key)).update(message, "utf8").digest("base64url");
}

/** Constant-time comparison of two base64url strings. */
export function safeEqual(left, right) {
  const a = Buffer.from(String(left ?? ""));
  const b = Buffer.from(String(right ?? ""));
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

/** JSON with object keys sorted, so both sides sign the same bytes. */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value ?? null);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

export function requestSigningString({ method, path, timestamp, nonce, body }) {
  return [PROTOCOL, String(method).toUpperCase(), path, String(timestamp), nonce, sha256Hex(body ?? "")].join("\n");
}

export function signRequest(key, parts) {
  return hmacB64(key, requestSigningString(parts));
}

export function responseSigningString({ nonce, body }) {
  return [`${PROTOCOL}-RESPONSE`, nonce, sha256Hex(body ?? "")].join("\n");
}

export function signResponse(key, parts) {
  return hmacB64(key, responseSigningString(parts));
}

export function verifyResponse(key, { nonce, body, signature }) {
  return safeEqual(signature, signResponse(key, { nonce, body }));
}

export function commandSigningString(command) {
  return [
    `${PROTOCOL}-COMMAND`,
    command.id,
    command.hubId,
    command.entityId,
    command.action,
    canonicalJson(command.params ?? {}),
    String(command.expiresAt),
  ].join("\n");
}

export function signCommand(key, command) {
  return hmacB64(key, commandSigningString(command));
}

/**
 * Checks a command received from StayBeam. `seen` is a Set of command ids
 * already executed (persisted by the hub), so a repeated command is refused.
 */
export function verifyCommand(key, command, { hubId, nowMs = Date.now(), seen } = {}) {
  if (!command || typeof command !== "object") return { ok: false, reason: "malformed" };
  for (const field of ["id", "hubId", "entityId", "action", "signature"]) {
    if (typeof command[field] !== "string" || command[field].length === 0) return { ok: false, reason: "malformed" };
  }
  if (typeof command.expiresAt !== "number" || !Number.isFinite(command.expiresAt)) return { ok: false, reason: "malformed" };
  if (hubId && command.hubId !== hubId) return { ok: false, reason: "wrong_hub" };
  if (!safeEqual(command.signature, signCommand(key, command))) return { ok: false, reason: "bad_signature" };
  if (command.expiresAt * 1000 <= nowMs) return { ok: false, reason: "expired" };
  if (seen?.has(command.id)) return { ok: false, reason: "replayed" };
  return { ok: true };
}

/**
 * The Home Assistant service call for a StayBeam action on an entity of a
 * domain, or null when the pair is not allowed. This is the hub's allowlist:
 * nothing outside it is ever sent to Home Assistant.
 */
export function serviceFor(domain, action, params = {}) {
  const p = params ?? {};
  const table = {
    light: {
      turn_on: () => ({ service: "turn_on", data: {} }),
      turn_off: () => ({ service: "turn_off", data: {} }),
      toggle: () => ({ service: "toggle", data: {} }),
      set_brightness: () => ({ service: "turn_on", data: { brightness_pct: p.brightness } }),
    },
    switch: {
      turn_on: () => ({ service: "turn_on", data: {} }),
      turn_off: () => ({ service: "turn_off", data: {} }),
      toggle: () => ({ service: "toggle", data: {} }),
    },
    fan: {
      turn_on: () => ({ service: "turn_on", data: {} }),
      turn_off: () => ({ service: "turn_off", data: {} }),
      set_percentage: () => ({ service: "set_percentage", data: { percentage: p.percentage } }),
    },
    climate: {
      set_temperature: () => ({ service: "set_temperature", data: { temperature: p.temperature } }),
      // Heat·Cool (two set points, e.g. a Nest thermostat over Matter): Home
      // Assistant's own set_temperature with the low (heat) and high (cool) values.
      set_temperature_range: () => ({ service: "set_temperature", data: { target_temp_low: p.target_temp_low, target_temp_high: p.target_temp_high } }),
      set_hvac_mode: () => ({ service: "set_hvac_mode", data: { hvac_mode: p.hvac_mode } }),
      turn_on: () => ({ service: "turn_on", data: {} }),
      turn_off: () => ({ service: "turn_off", data: {} }),
    },
    water_heater: {
      set_temperature: () => ({ service: "set_temperature", data: { temperature: p.temperature } }),
      turn_on: () => ({ service: "turn_on", data: {} }),
      turn_off: () => ({ service: "turn_off", data: {} }),
    },
    lock: {
      lock: () => ({ service: "lock", data: {} }),
      unlock: () => ({ service: "unlock", data: {} }),
    },
    valve: {
      open_valve: () => ({ service: "open_valve", data: {} }),
      close_valve: () => ({ service: "close_valve", data: {} }),
    },
  };
  // Own properties only: "__proto__", "constructor" and the like are not actions.
  if (!Object.hasOwn(table, domain) || !Object.hasOwn(table[domain], action)) return null;
  const build = table[domain][action];
  return typeof build === "function" ? { domain, ...build() } : null;
}

export function isSimulatedIntegration(integration) {
  return SIMULATED_INTEGRATIONS.includes(String(integration ?? ""));
}
