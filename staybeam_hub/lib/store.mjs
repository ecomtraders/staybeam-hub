// The hub's own persistent state: its StayBeam credentials, the ids of
// commands it already executed (replay protection across restarts) and the
// private Wi-Fi new Matter devices join (given once from StayBeam, kept only
// here). File mode 0600; written atomically. Never logged.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SEEN_LIMIT = 1000;

export class FileStore {
  constructor(dir) {
    this.dir = dir;
    this.file = join(dir, "staybeam-hub.json");
    this.data = { credentials: null, seen: {}, matterWifi: null };
    if (existsSync(this.file)) {
      try {
        const parsed = JSON.parse(readFileSync(this.file, "utf8"));
        this.data = { credentials: parsed.credentials ?? null, seen: parsed.seen ?? {}, matterWifi: parsed.matterWifi ?? null };
      } catch {
        // A damaged file means re-enrollment; never crash on it.
      }
    }
  }

  get credentials() {
    return this.data.credentials;
  }

  setCredentials(credentials) {
    this.data.credentials = credentials;
    this.save();
  }

  /** Set of command ids already executed (expired ones forgotten). */
  seenSet(nowMs = Date.now()) {
    for (const [id, expiresAt] of Object.entries(this.data.seen)) {
      if (expiresAt * 1000 < nowMs - 60_000) delete this.data.seen[id];
    }
    return new Set(Object.keys(this.data.seen));
  }

  markSeen(id, expiresAt) {
    this.data.seen[id] = expiresAt;
    const ids = Object.keys(this.data.seen);
    if (ids.length > SEEN_LIMIT) {
      for (const old of ids.slice(0, ids.length - SEEN_LIMIT)) delete this.data.seen[old];
    }
    this.save();
  }

  /** { ssid, password } or null. */
  get matterWifi() {
    return this.data.matterWifi;
  }

  setMatterWifi(wifi) {
    this.data.matterWifi = wifi;
    this.save();
  }

  save() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }
}

export class MemoryStore {
  constructor() {
    this.data = { credentials: null, seen: {}, matterWifi: null };
  }
  get credentials() {
    return this.data.credentials;
  }
  setCredentials(credentials) {
    this.data.credentials = credentials;
  }
  seenSet() {
    return new Set(Object.keys(this.data.seen));
  }
  markSeen(id, expiresAt) {
    this.data.seen[id] = expiresAt;
  }
  get matterWifi() {
    return this.data.matterWifi;
  }
  setMatterWifi(wifi) {
    this.data.matterWifi = wifi;
  }
}
