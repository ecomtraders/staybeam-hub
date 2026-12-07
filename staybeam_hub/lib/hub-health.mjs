// Hub health: what StayBeam shows on the hub's health page, read from Home
// Assistant's own System Health report (its versions, the OS, disk total and
// used) and its backups, plus this app's own record in the Supervisor (its
// version and the newest one: a read every app may make). No Supervisor API
// permission: the Supervisor refuses supervisor/… and hassio/… commands from
// apps, and this app asks for neither.
import { randomBytes } from "node:crypto";

/** How often the health snapshot is read again (and right after a backup). */
export const HEALTH_REFRESH_MS = 10 * 60_000;
/** Daily backups kept on the hub when StayBeam turns them on. */
export const BACKUP_COPIES = 7;
const APP_NAME = "StayBeam Hub";

const version = (value) => (typeof value === "string" && /^[0-9A-Za-z][0-9A-Za-z.+-]{0,30}$/.test(value) ? value : null);
const time = (value) => {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
};
const gigabytes = (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 1e6 ? Math.round(value * 10) / 10 : null);

/**
 * The facts StayBeam shows, from Home Assistant's System Health report:
 * "homeassistant" (version) and its Supervisor integration ("hassio": host
 * OS, Supervisor version, disk total and used as "57.8 GB", board). Values
 * that failed or are missing are left out.
 * @param {any} report
 * @param {string | null} [fallbackVersion] Home Assistant's version from its sign-in, if the report lacks it.
 */
export function systemHealthFacts(report, fallbackVersion = null) {
  const core = report?.homeassistant?.info ?? {};
  const hassio = report?.hassio?.info ?? {};
  const text = (value) => (typeof value === "string" ? value.trim() : null);
  const number = (value) => {
    const match = /^(\d+(?:\.\d+)?)\s*GB$/i.exec(text(value) ?? "");
    return match ? gigabytes(Number(match[1])) : null;
  };
  const os = /(\d+(?:\.\d+)+)\s*$/.exec(text(hassio.host_os) ?? "")?.[1] ?? null;
  const total = number(hassio.disk_total);
  const used = number(hassio.disk_used);
  return {
    ha: {
      // Home Assistant OS reports "core-2026.12.0".
      core: version(text(core.version)?.replace(/^core-/, "") ?? null) ?? version(fallbackVersion),
      supervisor: version(text(hassio.supervisor_version)?.replace(/^supervisor-/, "") ?? null),
      os: version(os),
      machine: /^[a-z0-9_-]{1,40}$/i.test(text(hassio.board) ?? "") ? text(hassio.board) : null,
    },
    disk: total ? { totalGb: total, usedGb: used, freeGb: used !== null ? gigabytes(total - used) : null } : null,
  };
}

/**
 * Home Assistant's backups in a few facts (never its encryption key):
 * automatic: a schedule and somewhere to keep them; failed: the latest
 * automatic backup did not finish and Home Assistant is no longer working on it.
 */
export function backupSummary(info, configInfo) {
  const config = configInfo?.config ?? {};
  const create = config.create_backup ?? {};
  const backups = Array.isArray(info?.backups) ? info.backups : [];
  const dated = backups
    .map((backup) => {
      const agents = backup?.agents && typeof backup.agents === "object" ? Object.values(backup.agents) : [];
      const size = agents.map((agent) => agent?.size).find((value) => Number.isInteger(value) && value >= 0) ?? null;
      return { at: time(backup?.date), size };
    })
    .filter((backup) => backup.at !== null)
    .sort((a, b) => b.at - a.at);
  const attempted = time(info?.last_attempted_automatic_backup ?? config.last_attempted_automatic_backup);
  const completedAutomatic = time(info?.last_completed_automatic_backup ?? config.last_completed_automatic_backup);
  const state = typeof info?.state === "string" ? info.state.slice(0, 30) : null;
  const automatic = typeof config.schedule?.recurrence === "string" && config.schedule.recurrence !== "never" && Array.isArray(create.agent_ids) && create.agent_ids.length > 0;
  const newest = dated[0] ?? null;
  return {
    automatic,
    encrypted: typeof create.password === "string" && create.password.length > 0,
    copies: Number.isInteger(config.retention?.copies) ? config.retention.copies : null,
    state,
    lastCompleted: Math.max(newest?.at ?? 0, completedAutomatic ?? 0) || null,
    lastAttempted: attempted,
    next: time(info?.next_automatic_backup ?? config.next_automatic_backup),
    count: backups.length,
    lastSize: newest?.size ?? null,
    failed: Boolean(attempted && (!completedAutomatic || attempted > completedAutomatic) && state === "idle"),
  };
}

/**
 * The change that turns on Home Assistant's own daily backups, kept on the hub:
 * every day (Home Assistant's default time), the last 7, with every app (the
 * StayBeam Hub app and the Matter Server's data) and the database. An existing
 * encryption key is kept; without one, a new key is made here and given only
 * to Home Assistant (it shows it under Settings, System, Backups). null when
 * Home Assistant has no local backup location.
 */
export function enableBackupChanges(configInfo, agentsInfo, newKey = () => randomBytes(18).toString("base64url")) {
  const config = configInfo?.config ?? {};
  const create = config.create_backup ?? {};
  const agents = Array.isArray(agentsInfo?.agents) ? agentsInfo.agents : [];
  const local = agents.map((agent) => agent?.agent_id).find((id) => typeof id === "string" && /\.local$/.test(id)) ?? null;
  if (!local) return null;
  const agentIds = [...new Set([...(Array.isArray(create.agent_ids) ? create.agent_ids.filter((id) => typeof id === "string") : []), local])];
  const copies = Number.isInteger(config.retention?.copies) && config.retention.copies > BACKUP_COPIES ? config.retention.copies : BACKUP_COPIES;
  return {
    automatic_backups_configured: true,
    create_backup: {
      agent_ids: agentIds,
      include_all_addons: true,
      include_database: true,
      ...(typeof create.password === "string" && create.password ? {} : { password: newKey() }),
    },
    retention: { copies, days: null },
    schedule: { recurrence: "daily", time: config.schedule?.time ?? null },
  };
}

export class HubHealth {
  /**
   * @param {{ ha: any, logger?: any, now?: () => number }} options
   */
  constructor({ ha, logger = console, now = () => Date.now() }) {
    this.ha = ha;
    this.logger = logger;
    this.now = now;
    /** @type {Record<string, any> | null} */
    this.snapshot = null;
    /**
     * This app in the Supervisor (installed from a repository unless repository is "local").
     * @type {{ slug: string, installed: string | null, latest: string | null, repository: string | null } | null}
     */
    this.selfApp = null;
    this.checkedAt = 0;
    /** @type {Promise<any> | null} */
    this.refreshing = null;
  }

  due() {
    return this.now() - this.checkedAt >= HEALTH_REFRESH_MS;
  }

  /** Reads everything again within about this many milliseconds. */
  soon(ms = 0) {
    this.checkedAt = Math.min(this.checkedAt, this.now() - HEALTH_REFRESH_MS + ms);
  }

  refresh() {
    if (!this.refreshing) {
      this.refreshing = this.read().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  async read() {
    const ha = this.ha;
    const quietly = (call) => {
      try {
        return Promise.resolve(call()).catch(() => null);
      } catch {
        return Promise.resolve(null);
      }
    };
    const [report, self, backups, backupConfig, entries] = await Promise.all([
      quietly(() => ha.systemHealth()),
      quietly(() => ha.selfAppInfo()),
      quietly(() => ha.backupInfo()),
      quietly(() => ha.backupConfig()),
      quietly(() => ha.configEntries()),
    ]);
    this.selfApp =
      self && self.name === APP_NAME && typeof self.slug === "string"
        ? { slug: self.slug, installed: version(self.version), latest: version(self.version_latest), repository: typeof self.repository === "string" ? self.repository : null }
        : null;
    const adapters = (Array.isArray(entries) ? entries : []).filter((entry) => entry?.domain === "bluetooth" && entry.state === "loaded").length;
    this.snapshot = {
      ...systemHealthFacts(report, ha.version),
      bluetooth: { adapters },
      backups: backups || backupConfig ? backupSummary(backups, backupConfig) : null,
      checkedAt: this.now(),
    };
    this.checkedAt = this.now();
    // A backup in progress: look again in a minute rather than in ten.
    if (this.snapshot.backups?.state && this.snapshot.backups.state !== "idle") this.soon(60_000);
    return this.snapshot;
  }
}
