#!/usr/bin/env node
// StayBeam Hub companion entry point.
//
// As a Home Assistant app (add-on): options from /data/options.json, Home
// Assistant through ws://supervisor/core/websocket with SUPERVISOR_TOKEN.
// As a container next to Home Assistant: environment variables
//   STAYBEAM_URL, STAYBEAM_ENROLLMENT_CODE, STAYBEAM_HUB_NAME,
//   HA_URL (http://homeassistant:8123), HA_TOKEN or HA_TOKEN_FILE,
//   STAYBEAM_DATA_DIR (default /data), STAYBEAM_CRITICAL_CONTROL (false).
// Simulated hub (no Home Assistant): STAYBEAM_SIMULATED_HA=true.
//
// Outbound only: it opens no port. It never prints keys, tokens or codes.
import { existsSync, readFileSync } from "node:fs";
import { HomeAssistantClient, restUrl, websocketUrl } from "./lib/ha-client.mjs";
import { COMPANION_VERSION, StayBeamHub, checkStayBeamUrl } from "./lib/hub-core.mjs";
import { SimulatedHomeAssistant } from "./lib/sim-ha.mjs";
import { FileStore } from "./lib/store.mjs";

const env = process.env;
const options = existsSync("/data/options.json") ? JSON.parse(readFileSync("/data/options.json", "utf8")) : {};
const supervisorToken = env.SUPERVISOR_TOKEN?.trim();
const simulated = env.STAYBEAM_SIMULATED_HA === "true";

const config = {
  staybeamUrl: String(options.staybeam_url ?? env.STAYBEAM_URL ?? "").trim(),
  enrollmentCode: String(options.enrollment_code ?? env.STAYBEAM_ENROLLMENT_CODE ?? "").trim(),
  hubName: String(options.hub_name ?? env.STAYBEAM_HUB_NAME ?? "StayBeam Hub").trim().slice(0, 60),
  criticalControl: options.critical_control === true || env.STAYBEAM_CRITICAL_CONTROL === "true",
  allowInsecureHttp: env.STAYBEAM_ALLOW_INSECURE_HTTP === "true",
  platform: simulated ? "simulated" : supervisorToken ? "haos" : "container",
  arch: { x64: "amd64", arm64: "aarch64" }[process.arch] ?? process.arch,
};

const checked = checkStayBeamUrl(config.staybeamUrl, { allowInsecureHttp: config.allowInsecureHttp });
if (!checked.ok) {
  console.error(`[staybeam-hub] ${checked.reason}. Set staybeam_url (app option) or STAYBEAM_URL.`);
  process.exit(1);
}

let ha;
if (simulated) {
  ha = new SimulatedHomeAssistant();
} else if (supervisorToken) {
  ha = new HomeAssistantClient({ url: "ws://supervisor/core/websocket", restUrl: "http://supervisor/core/api", token: supervisorToken });
} else {
  const token = env.HA_TOKEN?.trim() || (env.HA_TOKEN_FILE && existsSync(env.HA_TOKEN_FILE) ? readFileSync(env.HA_TOKEN_FILE, "utf8").trim() : "");
  if (!env.HA_URL || !token) {
    console.error("[staybeam-hub] HA_URL and HA_TOKEN (or HA_TOKEN_FILE) are required outside Home Assistant OS.");
    process.exit(1);
  }
  ha = new HomeAssistantClient({ url: websocketUrl(env.HA_URL), restUrl: restUrl(env.HA_URL), token });
}

const store = new FileStore(env.STAYBEAM_DATA_DIR?.trim() || "/data");
const hub = new StayBeamHub({ config, store, ha });
console.log(`[staybeam-hub] StayBeam Hub ${COMPANION_VERSION} (${config.platform}, ${config.arch}) → ${checked.base}; ${store.credentials ? "enrolled" : config.enrollmentCode ? "enrolling" : "waiting for an enrollment code"}; critical control ${config.criticalControl ? "ON" : "off"}.`);

const status = setInterval(() => {
  console.log(`[staybeam-hub] status ${hub.status}; Home Assistant ${ha.connected ? "connected" : "not connected"}; ${hub.inventory.length} devices; ${hub.syncs} check-ins${hub.lastError ? `; last error: ${hub.lastError}` : ""}`);
}, 5 * 60 * 1000);
status.unref();

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    await hub.stop();
    process.exit(0);
  });
}
await hub.start();
