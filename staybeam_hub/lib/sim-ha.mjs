// A simulated Home Assistant for the StayBeam Hub: same interface as
// HomeAssistantClient, in memory, with one or more devices of every category
// StayBeam supports. Used by StayBeam's automated tests and as the
// "simulated hub" when no Home Assistant is available. Integration
// "staybeam_sim" marks every device as simulated, except the one stand-in
// for real hardware (integration "zwave_js"), which exists to prove that real
// locks are never operated without approval.

/** The StayBeam Hub app version the simulated Supervisor reports as installed. */
export const SIM_APP_VERSION = "0.3.4";
/** This app in the simulated Supervisor (as installed from the StayBeam Hub repository). */
export const SIM_APP_SLUG = "e2df96a7_staybeam_hub";
/** A pairing code the simulated Matter app accepts (a Tapo S505 switch). */
export const SIM_MATTER_CODE = "3497-011-2332";
/** A well-formed pairing code whose device no longer listens (its pairing window closed). */
export const SIM_MATTER_CLOSED_CODE = "00000000005";
/** The QR code printed on a new (never set up) switch: it offers Bluetooth only. */
export const SIM_MATTER_NEW_QR = "MT:292K18O614IPH13SH10";
/** The QR code a device's own app shows when sharing it (already on the network). */
export const SIM_MATTER_SHARED_QR = "MT:292K1E.H14IPH13SH10";

const AREAS = [
  { area_id: "living_room", name: "Living room" },
  { area_id: "bedroom", name: "Bedroom" },
  { area_id: "kitchen", name: "Kitchen" },
  { area_id: "outside", name: "Outside" },
  { area_id: "pool_area", name: "Pool" },
  { area_id: "utility", name: "Utility" },
];

function device(id, name, area, manufacturer = "StayBeam", model = "Simulated") {
  return { id, name, area_id: area, manufacturer, model };
}

function entity(entityId, deviceId, platform = "staybeam_sim", extra = {}) {
  return { entity_id: entityId, device_id: deviceId, platform, area_id: null, entity_category: null, hidden_by: null, disabled_by: null, ...extra };
}

export function simulatedHome() {
  const devices = [
    device("d_light", "Living room ceiling light", "living_room"),
    device("d_porch", "Porch light switch", "outside"),
    device("d_fan", "Bedroom fan", "bedroom"),
    device("d_thermostat", "Thermostat", "living_room"),
    device("d_lock", "Front door lock", "outside"),
    device("d_real_lock", "Back door lock (stand-in for real hardware)", "outside", "Example", "Z-Wave lock"),
    device("d_cam_out", "Driveway camera", "outside", "Generic", "RTSP"),
    device("d_cam_in", "Living room camera", "living_room", "Generic", "RTSP"),
    device("d_temp", "Indoor climate sensor", "living_room"),
    device("d_pool_pump", "Pool pump", "pool_area"),
    device("d_pool_heater", "Pool heater", "pool_area"),
    device("d_valve", "Main water shutoff", "utility"),
    device("d_leak", "Kitchen leak sensor", "kitchen"),
  ];
  const entities = [
    entity("light.living_room_ceiling", "d_light"),
    entity("switch.porch_light", "d_porch"),
    entity("fan.bedroom", "d_fan"),
    entity("climate.thermostat", "d_thermostat"),
    entity("lock.front_door", "d_lock"),
    entity("lock.back_door", "d_real_lock", "zwave_js"),
    entity("camera.driveway", "d_cam_out"),
    entity("binary_sensor.driveway_motion", "d_cam_out"),
    entity("camera.living_room", "d_cam_in"),
    entity("binary_sensor.living_room_motion", "d_cam_in"),
    entity("sensor.indoor_temperature", "d_temp"),
    entity("switch.pool_pump", "d_pool_pump"),
    entity("water_heater.pool_heater", "d_pool_heater"),
    entity("valve.main_water_shutoff", "d_valve"),
    entity("binary_sensor.kitchen_leak", "d_leak"),
    // The StayBeam Hub app's own update entity (Supervisor integration).
    entity("update.staybeam_hub_update", null, "hassio"),
  ];
  const s = (entity_id, state, attributes) => ({ entity_id, state, attributes, last_changed: new Date().toISOString() });
  const states = [
    s("light.living_room_ceiling", "off", { friendly_name: "Living room ceiling light", supported_color_modes: ["brightness"], brightness: null }),
    s("switch.porch_light", "off", { friendly_name: "Porch light" }),
    s("fan.bedroom", "off", { friendly_name: "Bedroom fan", supported_features: 1, percentage: 0 }),
    s("climate.thermostat", "cool", { friendly_name: "Thermostat", supported_features: 1 | 128 | 256, hvac_modes: ["off", "heat", "cool", "auto"], temperature: 74, current_temperature: 76, min_temp: 50, max_temp: 90, temperature_unit: "°F" }),
    s("lock.front_door", "locked", { friendly_name: "Front door lock" }),
    s("lock.back_door", "locked", { friendly_name: "Back door lock (stand-in for real hardware)" }),
    s("camera.driveway", "idle", { friendly_name: "Driveway camera", frontend_stream_type: "hls", access_token: "simulated-token-must-never-leave", entity_picture: "/api/camera_proxy/camera.driveway?token=simulated-token-must-never-leave" }),
    s("binary_sensor.driveway_motion", "off", { friendly_name: "Driveway motion", device_class: "motion" }),
    s("camera.living_room", "idle", { friendly_name: "Living room camera", frontend_stream_type: "hls", access_token: "simulated-token-must-never-leave" }),
    s("binary_sensor.living_room_motion", "off", { friendly_name: "Living room motion", device_class: "motion" }),
    s("sensor.indoor_temperature", "72", { friendly_name: "Indoor temperature", device_class: "temperature", unit_of_measurement: "°F" }),
    s("switch.pool_pump", "off", { friendly_name: "Pool pump" }),
    s("water_heater.pool_heater", "off", { friendly_name: "Pool heater", supported_features: 1 | 8, temperature: 82, min_temp: 60, max_temp: 104, temperature_unit: "°F" }),
    s("valve.main_water_shutoff", "open", { friendly_name: "Main water shutoff", device_class: "water" }),
    s("binary_sensor.kitchen_leak", "off", { friendly_name: "Kitchen leak sensor", device_class: "moisture" }),
    s("update.staybeam_hub_update", "off", { friendly_name: "StayBeam Hub Update", title: "StayBeam Hub", installed_version: SIM_APP_VERSION, latest_version: SIM_APP_VERSION, in_progress: false, auto_update: false }),
  ];
  return { devices, entities, states, areas: AREAS };
}

export class SimulatedHomeAssistant {
  constructor({ home = simulatedHome(), version = "simulated" } = {}) {
    this.home = structuredClone(home);
    this.version = version;
    this.connected = false;
    this.refuseConnections = false;
    this.stateHandlers = [];
    this.registryHandlers = [];
    this.disconnectHandlers = new Set();
    this.calls = [];
    // How many looks at Matter's "installing its app" step before it moves on
    // (more than one look from the hub, as with the real install).
    this.matterInstallPolls = 11;
    // The Supervisor as the hub sees it through Home Assistant (health, this app).
    this.supervised = true;
    this.supervisorApp = { slug: SIM_APP_SLUG, installed: SIM_APP_VERSION, latest: SIM_APP_VERSION };
    this.hiddenAppEntity = null;
    this.disk = { total: 57.8, used: 7.1 };
    // Home Assistant's backups (none, and not set up, as on a new hub).
    this.backupState = {
      config: {
        agents: {},
        automatic_backups_configured: false,
        create_backup: { agent_ids: [], include_addons: null, include_all_addons: false, include_database: true, include_folders: null, name: null, password: null },
        last_attempted_automatic_backup: null,
        last_completed_automatic_backup: null,
        retention: { copies: null, days: null },
        schedule: { days: [], recurrence: "never", time: null },
      },
      backups: [],
      failNext: false,
    };
  }

  /**
   * Test control: Home Assistant has made no update entity for this app (seen
   * on a real Pi). Reloading its Supervisor integration brings it back.
   */
  hideAppUpdateEntity() {
    const isApp = (row) => row.entity_id === "update.staybeam_hub_update";
    this.hiddenAppEntity = { state: this.home.states.find(isApp), entity: this.home.entities.find(isApp) };
    this.home.states = this.home.states.filter((row) => !isApp(row));
    this.home.entities = this.home.entities.filter((row) => !isApp(row));
  }

  /** Home Assistant's System Health report (what its "System information" shows). */
  async systemHealth() {
    if (!this.connected) throw new Error("not connected");
    const report = { homeassistant: { info: { version: this.supervised ? "core-2026.12.0" : "2026.12.0", installation_type: this.supervised ? "Home Assistant OS" : "Home Assistant Container" } } };
    if (this.supervised) {
      report.hassio = {
        info: {
          host_os: "Home Assistant OS 18.5",
          supervisor_version: "supervisor-2026.12.0",
          disk_total: `${this.disk.total} GB`,
          disk_used: `${this.disk.used} GB`,
          board: "rpi5-64",
          healthy: true,
        },
      };
    }
    return report;
  }

  /** This app's own record in the Supervisor (any app may read its own). */
  async selfAppInfo() {
    if (!this.supervised) return null;
    const app = this.supervisorApp;
    return { name: "StayBeam Hub", slug: app.slug, version: app.installed, version_latest: app.latest, update_available: app.latest !== app.installed, repository: "e2df96a7" };
  }

  /** homeassistant.reload_config_entry: reloading the Supervisor integration makes the app's update entity again. */
  async reloadConfigEntry(entryId) {
    if (!this.connected) throw new Error("not connected");
    this.calls.push({ domain: "homeassistant", service: "reload_config_entry", data: { entry_id: entryId }, entityId: null });
    const entry = this.setupState().entries.find((row) => row.entry_id === entryId);
    if (!entry) throw new Error("Config entry not found");
    if (entry.domain === "hassio" && this.hiddenAppEntity?.state) {
      const app = this.supervisorApp;
      this.home.states.push({ ...this.hiddenAppEntity.state, state: app.latest !== app.installed ? "on" : "off", attributes: { ...this.hiddenAppEntity.state.attributes, installed_version: app.installed, latest_version: app.latest } });
      if (this.hiddenAppEntity.entity) this.home.entities.push(this.hiddenAppEntity.entity);
      this.hiddenAppEntity = null;
      this.notifyRegistry();
    }
    return null;
  }

  async backupInfo() {
    const b = this.backupState;
    return structuredClone({
      agent_errors: {},
      backups: b.backups,
      last_attempted_automatic_backup: b.config.last_attempted_automatic_backup,
      last_completed_automatic_backup: b.config.last_completed_automatic_backup,
      next_automatic_backup: b.config.schedule.recurrence === "never" ? null : new Date(Date.now() + 12 * 3600_000).toISOString(),
      state: "idle",
    });
  }

  async backupConfig() {
    return { config: structuredClone(this.backupState.config) };
  }

  async backupAgents() {
    return { agents: [{ agent_id: "hassio.local", name: "local" }] };
  }

  async backupConfigUpdate(changes) {
    const config = this.backupState.config;
    this.calls.push({ domain: "backup", service: "config_update", data: { ...changes, create_backup: changes.create_backup ? { ...changes.create_backup, password: changes.create_backup.password ? "(set)" : undefined } : undefined }, entityId: null });
    if (changes.create_backup) config.create_backup = { ...config.create_backup, ...changes.create_backup };
    if (changes.retention) config.retention = { ...config.retention, ...changes.retention };
    if (changes.schedule) config.schedule = { ...config.schedule, ...changes.schedule };
    if (typeof changes.automatic_backups_configured === "boolean") config.automatic_backups_configured = changes.automatic_backups_configured;
    return null;
  }

  /** A backup with the automatic settings; it "finishes" at once (or fails, as asked). */
  async backupNow() {
    const b = this.backupState;
    if (b.config.create_backup.agent_ids.length === 0) throw new Error("Invalid agent selected");
    const at = new Date().toISOString();
    b.config.last_attempted_automatic_backup = at;
    if (b.failNext) {
      b.failNext = false;
      return { backup_job_id: "simjob-failed" };
    }
    b.config.last_completed_automatic_backup = at;
    const agents = Object.fromEntries(b.config.create_backup.agent_ids.map((id) => [id, { protected: Boolean(b.config.create_backup.password), size: 48_234_496 }]));
    b.backups.push({ backup_id: `simbackup${b.backups.length + 1}`, name: `Automatic backup ${SIM_APP_VERSION}`, date: at, agents, with_automatic_settings: true, failed_agent_ids: [] });
    return { backup_job_id: `simjob${b.backups.length}` };
  }

  onDisconnect(handler) {
    this.disconnectHandlers.add(handler);
  }

  async connect() {
    if (this.refuseConnections) throw new Error("simulated Home Assistant is down");
    this.connected = true;
  }

  async subscribeStates(handler) {
    this.stateHandlers = [handler];
  }

  async subscribeRegistry(handler) {
    this.registryHandlers = [handler];
  }

  async snapshot() {
    if (!this.connected) throw new Error("not connected");
    return structuredClone({ version: this.version, ...this.home });
  }

  state(entityId) {
    return this.home.states.find((row) => row.entity_id === entityId);
  }

  /** Test control: change an entity as if the device changed by itself. */
  setState(entityId, state, attributes = {}) {
    const row = this.state(entityId);
    if (!row) throw new Error(`no entity ${entityId}`);
    row.state = state;
    row.attributes = { ...row.attributes, ...attributes };
    row.last_changed = new Date().toISOString();
    if (this.connected) for (const handler of this.stateHandlers) handler(structuredClone(row));
  }

  /** Test control: a new StayBeam Hub app version appears in the repository. */
  releaseApp(version) {
    this.supervisorApp.latest = version;
    if (this.state("update.staybeam_hub_update")) this.setState("update.staybeam_hub_update", "on", { latest_version: version });
  }

  /** Test control: Home Assistant goes away (and stays away until restore()). */
  drop() {
    this.connected = false;
    this.refuseConnections = true;
    for (const handler of this.disconnectHandlers) handler();
  }

  restore() {
    this.refuseConnections = false;
  }

  async callService(domain, service, data, entityId) {
    if (!this.connected) throw new Error("not connected");
    this.calls.push({ domain, service, data, entityId });
    const row = this.state(entityId);
    if (!row) throw new Error("entity not found");
    const set = (state, attributes = {}) => this.setState(entityId, state, attributes);
    switch (`${domain}.${service}`) {
      case "light.turn_on":
        return set("on", data?.brightness_pct !== undefined ? { brightness: Math.round((data.brightness_pct / 100) * 255) } : {});
      case "light.turn_off":
      case "switch.turn_off":
      case "fan.turn_off":
      case "water_heater.turn_off":
        return set("off");
      case "switch.turn_on":
      case "fan.turn_on":
        return set("on");
      case "light.toggle":
      case "switch.toggle":
        return set(row.state === "on" ? "off" : "on");
      case "fan.set_percentage":
        return set(data.percentage > 0 ? "on" : "off", { percentage: data.percentage });
      case "climate.set_temperature":
        // Heat·Cool thermostats take the low (heat) and high (cool) set points.
        if (data.target_temp_low !== undefined || data.target_temp_high !== undefined) {
          return set(row.state, { target_temp_low: data.target_temp_low, target_temp_high: data.target_temp_high });
        }
        return set(row.state, { temperature: data.temperature });
      case "water_heater.set_temperature":
        return set(row.state, { temperature: data.temperature });
      case "climate.set_hvac_mode":
        return set(data.hvac_mode);
      case "climate.turn_off":
        return set("off");
      case "climate.turn_on":
        return set("auto");
      case "water_heater.turn_on":
        return set("heat_pump");
      case "lock.lock":
        return set("locked");
      case "lock.unlock":
        return set("unlocked");
      case "valve.open_valve":
        return set("open");
      case "valve.close_valve":
        return set("closed");
      case "update.install":
        // The Supervisor installs the new version (the real one restarts the app).
        this.supervisorApp.installed = row.attributes.latest_version;
        return set("off", { installed_version: row.attributes.latest_version, in_progress: false });
      default:
        throw new Error(`service ${domain}.${service} not simulated`);
    }
  }

  close() {
    this.connected = false;
  }

  // ------------------------------------------------ device setup (StayBeam)
  // Simulated config flows: a Bond bridge and a Zigbee adapter waiting under
  // "Discovered", a printer (not a StayBeam brand), manual setup of any brand
  // by address, Zigbee pairing that finds a leak sensor and a water valve.
  get setupAvailable() {
    return true;
  }

  setupState() {
    if (!this.setupSim) {
      this.setupSim = {
        next: 1,
        entries: [
          { entry_id: "simentrysun01", domain: "sun", title: "Sun", state: "loaded", source: "import" },
          // The hub's own Bluetooth adapter (Home Assistant finds it by itself).
          { entry_id: "simentrybt01", domain: "bluetooth", title: "Bluetooth adapter", state: "loaded", source: "integration_discovery" },
          // Home Assistant's Supervisor integration (on Home Assistant OS).
          { entry_id: "simentryhassio01", domain: "hassio", title: "Supervisor", state: "loaded", source: "system" },
        ],
        flows: new Map([
          ["01SIMBONDFLOW000000000001", { flow_id: "01SIMBONDFLOW000000000001", handler: "bond", step_id: "confirm", context: { source: "zeroconf", title_placeholders: { name: "ZZBOND00001", host: "192.168.1.28" } } }],
          ["01SIMIPPFLOW0000000000001", { flow_id: "01SIMIPPFLOW0000000000001", handler: "ipp", step_id: "zeroconf_confirm", context: { source: "zeroconf", title_placeholders: { name: "Office printer" } } }],
          ["01SIMZHAFLOW0000000000001", { flow_id: "01SIMZHAFLOW0000000000001", handler: "zha", step_id: "confirm", context: { source: "usb", title_placeholders: { name: "Zigbee adapter" } } }],
        ]),
        permits: [],
        inputs: [],
        // Matter pairing codes the simulated Matter app received, and the Wi-Fi name it was given.
        commissioned: [],
        wifi: null,
      };
    }
    return this.setupSim;
  }

  notifyRegistry() {
    if (this.connected) for (const handler of this.registryHandlers) handler();
  }

  addSimDevice({ deviceId, name, entityId, platform, entryId, state, attributes }) {
    this.home.devices.push({ id: deviceId, name, area_id: null, manufacturer: "Simulated", model: platform, config_entries: [entryId] });
    this.home.entities.push({ entity_id: entityId, device_id: deviceId, platform, area_id: null, entity_category: null, hidden_by: null, disabled_by: null });
    this.home.states.push({ entity_id: entityId, state, attributes: { friendly_name: name, ...attributes }, last_changed: new Date().toISOString() });
  }

  flowResult(flow) {
    if (flow.handler === "matter") {
      // Like Home Assistant OS: use the official Matter Server app, which is installed and started first.
      if (flow.step_id === "user") {
        return { type: "form", flow_id: flow.flow_id, handler: "matter", step_id: "on_supervisor", data_schema: [{ type: "boolean", name: "use_addon", default: true, optional: true }], errors: {}, description_placeholders: {}, last_step: null };
      }
      return { type: "progress", flow_id: flow.flow_id, handler: "matter", step_id: flow.step_id, progress_action: flow.step_id, description_placeholders: {} };
    }
    if (flow.handler === "bond") {
      return { type: "form", flow_id: flow.flow_id, handler: "bond", step_id: flow.step_id, data_schema: [{ type: "string", name: "access_token", required: true, secret: true }], errors: flow.errors ?? {}, description_placeholders: flow.context.title_placeholders, last_step: null };
    }
    if (flow.handler === "zha" && flow.step_id === "confirm") {
      return { type: "form", flow_id: flow.flow_id, handler: "zha", step_id: "confirm", data_schema: [], errors: {}, description_placeholders: flow.context.title_placeholders, last_step: null };
    }
    if (flow.handler === "zha") {
      return { type: "menu", flow_id: flow.flow_id, handler: "zha", step_id: "choose_setup_strategy", menu_options: ["setup_strategy_recommended", "setup_strategy_advanced"] };
    }
    return { type: "form", flow_id: flow.flow_id, handler: flow.handler, step_id: "user", data_schema: [{ type: "string", name: "host", required: true }], errors: flow.errors ?? {}, description_placeholders: {}, last_step: null };
  }

  createEntry(flow, title, entryId) {
    const sim = this.setupState();
    sim.flows.delete(flow.flow_id);
    sim.entries.push({ entry_id: entryId, domain: flow.handler, title, state: "loaded", source: flow.context.source });
    return { type: "create_entry", flow_id: flow.flow_id, handler: flow.handler, title, result: { entry_id: entryId, domain: flow.handler, title } };
  }

  async flowProgress() {
    if (!this.connected) throw new Error("not connected");
    return [...this.setupState().flows.values()].map((flow) => structuredClone(flow));
  }

  async configEntries() {
    if (!this.connected) throw new Error("not connected");
    return structuredClone(this.setupState().entries);
  }

  async areas() {
    return this.home.areas.map((area) => ({ area_id: area.area_id, name: area.name }));
  }

  async translations(domain) {
    if (domain === "matter") {
      return {
        "component.matter.config.step.on_supervisor.title": "Select connection method",
        "component.matter.config.step.on_supervisor.data.use_addon": "Use the official Matter Server Supervisor app",
        "component.matter.config.progress.install_addon": "Please wait while the Matter Server app installation finishes. This can take several minutes.",
        "component.matter.config.progress.start_addon": "Please wait while the Matter Server app starts. This app is what powers Matter in Home Assistant. This may take some seconds.",
      };
    }
    if (domain !== "bond") return {};
    return {
      "component.bond.config.flow_title": "{name} ({host})",
      "component.bond.config.step.confirm.description": "Do you want to set up {name}?",
      "component.bond.config.step.confirm.data.access_token": "Access token",
      "component.bond.config.error.invalid_auth": "Invalid authentication",
    };
  }

  async startFlow(domain) {
    const sim = this.setupState();
    const flowId = `01SIMUSERFLOW${String(sim.next++).padStart(12, "0")}`;
    const flow = { flow_id: flowId, handler: domain, step_id: "user", context: { source: "user", title_placeholders: {} } };
    sim.flows.set(flowId, flow);
    return this.flowResult(flow);
  }

  async getFlow(flowId) {
    const flow = this.setupState().flows.get(flowId);
    if (!flow) throw Object.assign(new Error("Invalid flow specified"), { status: 404 });
    // Matter: each look at a progress step moves it on, as Home Assistant does when the app is ready.
    if (flow.handler === "matter" && flow.step_id !== "user") {
      if (flow.polls > 0) {
        flow.polls -= 1;
        return this.flowResult(flow);
      }
      if (flow.step_id === "install_addon") {
        flow.step_id = "start_addon";
        flow.polls = 1;
        return this.flowResult(flow);
      }
      return this.createEntry(flow, "Matter", "simentrymatter01");
    }
    return this.flowResult(flow);
  }

  /** The Wi-Fi a new Matter device gets when paired over Bluetooth (only its name is kept here). */
  async matterSetWifi(ssid, password) {
    if (!this.setupState().entries.some((entry) => entry.domain === "matter" && entry.state === "loaded")) throw new Error("Matter is not set up");
    if (typeof password !== "string" || password.length < 8) throw new Error("invalid Wi-Fi password");
    this.setupState().wifi = ssid;
    return null;
  }

  /**
   * Simulated Matter commissioning: the right code brings a Tapo S505 switch.
   * Over Bluetooth (a new device's QR code) it needs the Wi-Fi first.
   */
  async matterCommission(code, { networkOnly = true } = {}) {
    const sim = this.setupState();
    if (!sim.entries.some((entry) => entry.domain === "matter" && entry.state === "loaded")) throw new Error("Matter is not set up");
    sim.commissioned.push(networkOnly ? code : `bluetooth:${code}`);
    if (!networkOnly && !sim.wifi) throw new Error("Commissioning failed: no Wi-Fi credentials set");
    if (code === SIM_MATTER_CLOSED_CODE) throw new Error("Commission with code failed for node 0.");
    const n = sim.commissioned.length;
    this.addSimDevice({ deviceId: `simdevicematter${String(n).padStart(4, "0")}`, name: "Smart Wi-Fi Light Switch", entityId: `switch.tapo_s505_${n}`, platform: "matter", entryId: "simentrymatter01", state: "off", attributes: {} });
    this.notifyRegistry();
    return null;
  }

  async stepFlow(flowId, input) {
    const sim = this.setupState();
    const flow = sim.flows.get(flowId);
    if (!flow) throw Object.assign(new Error("Invalid flow specified"), { status: 404 });
    sim.inputs.push({ flowId, fields: Object.keys(input ?? {}) });
    if (flow.handler === "matter" && flow.step_id === "user") {
      if (input?.use_addon === false) throw Object.assign(new Error("Manual Matter Server address is not simulated"), { status: 400 });
      flow.step_id = "install_addon";
      flow.polls = this.matterInstallPolls;
      return this.flowResult(flow);
    }
    if (flow.handler === "bond") {
      if (input?.access_token !== "sim-bond-token") {
        flow.errors = { base: "invalid_auth" };
        return this.flowResult(flow);
      }
      const result = this.createEntry(flow, "Bond ZZBOND00001", "simentrybond01");
      this.addSimDevice({ deviceId: "simdevicebondfan01", name: "Living room fan", entityId: "fan.living_room_fan", platform: "bond", entryId: "simentrybond01", state: "off", attributes: { supported_features: 1, percentage: 0 } });
      this.notifyRegistry();
      return result;
    }
    if (flow.handler === "zha" && flow.step_id === "confirm") {
      flow.step_id = "choose_setup_strategy";
      return this.flowResult(flow);
    }
    if (flow.handler === "zha") {
      if (input?.next_step_id !== "setup_strategy_recommended" && input?.next_step_id !== "setup_strategy_advanced") throw Object.assign(new Error("User input malformed"), { status: 400 });
      return this.createEntry(flow, "Zigbee adapter", "simentryzha001");
    }
    if (typeof input?.host !== "string" || !input.host.trim()) {
      flow.errors = { host: "cannot_connect" };
      return this.flowResult(flow);
    }
    const entryId = `simentry${flow.handler.replace(/_/g, "")}${String(sim.next++).padStart(4, "0")}`.slice(0, 40);
    const result = this.createEntry(flow, `${flow.handler} ${input.host.trim()}`, entryId);
    this.addSimDevice({ deviceId: `simdevice${entryId}`, name: `${flow.handler} plug`, entityId: `switch.${flow.handler}_plug_${sim.next}`, platform: flow.handler, entryId, state: "off", attributes: {} });
    this.notifyRegistry();
    return result;
  }

  async abortFlow(flowId) {
    this.setupState().flows.delete(flowId);
    return null;
  }

  async ignoreFlow(flowId, title) {
    const sim = this.setupState();
    const flow = sim.flows.get(flowId);
    if (!flow) throw new Error("flow not found");
    sim.flows.delete(flowId);
    // Like Home Assistant: an "ignored" placeholder entry remembers the flow.
    sim.entries.push({ entry_id: `simignored${String(sim.next++).padStart(4, "0")}`, domain: flow.handler, title, state: "not_loaded", source: "ignore", flow });
    return null;
  }

  async removeEntry(entryId) {
    const sim = this.setupState();
    const entry = sim.entries.find((item) => item.entry_id === entryId);
    if (!entry) throw Object.assign(new Error("Invalid entry specified"), { status: 404 });
    sim.entries = sim.entries.filter((item) => item.entry_id !== entryId);
    // Home Assistant offers an un-ignored device again.
    if (entry.source === "ignore" && entry.flow) sim.flows.set(entry.flow.flow_id, entry.flow);
    return { require_restart: false };
  }

  async zigbeePermit(seconds) {
    const sim = this.setupState();
    if (!sim.entries.some((entry) => entry.domain === "zha" && entry.state === "loaded")) throw new Error("zha not loaded");
    sim.permits.push(seconds);
    if (!this.home.devices.some((device) => device.id === "simdevicezigbeeleak")) {
      this.addSimDevice({ deviceId: "simdevicezigbeeleak", name: "Laundry leak sensor", entityId: "binary_sensor.laundry_leak", platform: "zha", entryId: "simentryzha001", state: "off", attributes: { device_class: "moisture" } });
      this.addSimDevice({ deviceId: "simdevicezigbeevalve", name: "Water shutoff valve", entityId: "valve.water_shutoff", platform: "zha", entryId: "simentryzha001", state: "open", attributes: { device_class: "water" } });
      this.notifyRegistry();
    }
    return null;
  }

  async registryDevices() {
    return this.home.devices.map((device) => ({ id: device.id, name: device.name, areaId: device.area_id ?? null, configEntries: device.config_entries ?? [] }));
  }

  async createArea(name) {
    const areaId = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "room";
    this.home.areas.push({ area_id: areaId, name });
    this.notifyRegistry();
    return { area_id: areaId, name };
  }

  async setDeviceArea(deviceId, areaId) {
    const device = this.home.devices.find((item) => item.id === deviceId);
    if (!device) throw new Error("device not found");
    device.area_id = areaId;
    this.notifyRegistry();
    return null;
  }
}
