// Builds the device inventory StayBeam sees from a Home Assistant snapshot
// (states + entity, device and area registries). Manufacturer-independent:
// only Home Assistant's generic domains and registry fields are used.
import { SYSTEM_INTEGRATIONS, canonicalJson, sha256Hex } from "./protocol-core.mjs";
import { redactAttributes, redactState } from "./redact.mjs";

export const SUPPORTED_DOMAINS = Object.freeze([
  "camera",
  "light",
  "switch",
  "fan",
  "climate",
  "water_heater",
  "lock",
  "valve",
  "binary_sensor",
  "sensor",
  "event",
]);
// Sensors only count when they belong to a device (skips Home Assistant's
// own system sensors).
const NEEDS_DEVICE = new Set(["sensor", "binary_sensor", "event"]);
export const MAX_ENTITIES = 1000;

export function domainOf(entityId) {
  return String(entityId).split(".")[0];
}

function text(value, max) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

function sourceDomain(sources, entityId) {
  if (!sources || typeof sources !== "object" || !Object.hasOwn(sources, entityId)) return null;
  const domain = sources[entityId]?.domain;
  return typeof domain === "string" && /^[a-z0-9_]{1,80}$/.test(domain) ? domain : null;
}

/** Entities StayBeam may see, sorted by entityId. */
export function buildInventory(snapshot) {
  const registry = new Map((snapshot.entities ?? []).map((entry) => [entry.entity_id, entry]));
  const devices = new Map((snapshot.devices ?? []).map((device) => [device.id, device]));
  const areas = new Map((snapshot.areas ?? []).map((area) => [area.area_id, area.name]));
  const out = [];
  for (const state of snapshot.states ?? []) {
    const entityId = state?.entity_id;
    if (typeof entityId !== "string" || !/^[a-z_]+\.[a-z0-9_]+$/.test(entityId)) continue;
    const domain = domainOf(entityId);
    if (!SUPPORTED_DOMAINS.includes(domain)) continue;
    const entry = registry.get(entityId);
    if (entry?.disabled_by || entry?.hidden_by || entry?.entity_category) continue;
    const device = entry?.device_id ? devices.get(entry.device_id) : undefined;
    if (NEEDS_DEVICE.has(domain) && !device) continue;
    const attributes = state.attributes ?? {};
    // Registry platform first; otherwise the integration Home Assistant
    // reports as the entity's source. Unknown stays null, which StayBeam
    // treats as real hardware. Home Assistant's own system entities are skipped.
    const integration = text(entry?.platform, 80) ?? text(sourceDomain(snapshot.sources, entityId), 80);
    if (integration && SYSTEM_INTEGRATIONS.includes(integration)) continue;
    out.push({
      entityId,
      haDeviceId: entry?.device_id ?? null,
      name: text(attributes.friendly_name, 200) ?? text(entry?.name, 200) ?? text(entry?.original_name, 200) ?? entityId,
      domain,
      deviceClass: text(attributes.device_class, 60) ?? text(entry?.device_class, 60) ?? text(entry?.original_device_class, 60),
      manufacturer: text(device?.manufacturer, 120),
      model: text(device?.model, 120),
      integration,
      area: text(areas.get(entry?.area_id ?? device?.area_id), 120),
      supportedFeatures: Number.isInteger(attributes.supported_features) ? attributes.supported_features : 0,
      state: redactState(domain, state.state),
      attributes: redactAttributes(attributes),
      available: state.state !== "unavailable",
    });
    if (out.length >= MAX_ENTITIES) break;
  }
  out.sort((a, b) => (a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0));
  return out;
}

/** Hash of what identifies the inventory (not the moving state). */
export function inventoryHash(entities) {
  const fixed = entities.map((entity) => ({
    entityId: entity.entityId,
    haDeviceId: entity.haDeviceId,
    name: entity.name,
    domain: entity.domain,
    deviceClass: entity.deviceClass,
    manufacturer: entity.manufacturer,
    model: entity.model,
    integration: entity.integration,
    area: entity.area,
    supportedFeatures: entity.supportedFeatures,
  }));
  return sha256Hex(canonicalJson(fixed));
}

/** A state update for StayBeam from a Home Assistant state object. */
export function stateUpdate(newState) {
  const domain = domainOf(newState.entity_id);
  return {
    entityId: newState.entity_id,
    state: redactState(domain, newState.state),
    attributes: redactAttributes(newState.attributes ?? {}),
    available: newState.state !== "unavailable",
    lastChanged: typeof newState.last_changed === "string" ? newState.last_changed.slice(0, 40) : null,
  };
}
