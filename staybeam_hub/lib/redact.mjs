// What may leave the property about a device. Used by the hub before sending
// and by StayBeam again on receipt (defense in depth).
//
// Only allowlisted attributes are kept. Anything that could carry an access
// token, stream address, credential or picture URL is dropped (camera
// entities' entity_picture and access_token in particular), and string values
// that look like URLs or tokens are dropped even under an allowed name.

export const ALLOWED_ATTRIBUTES = Object.freeze([
  "brightness",
  "color_mode",
  "supported_color_modes",
  "percentage",
  "percentage_step",
  "preset_mode",
  "preset_modes",
  "current_temperature",
  "temperature",
  "target_temp_high",
  "target_temp_low",
  "hvac_modes",
  "hvac_action",
  "min_temp",
  "max_temp",
  "temperature_unit",
  "unit_of_measurement",
  "device_class",
  "battery_level",
  "current_position",
  "operation_mode",
  "current_operation",
  "motion_detection",
  "frontend_stream_type",
  "event_type",
  "supported_features",
  // Locks whose hub lets StayBeam manage codes: the names of StayBeam's own
  // codes on the lock ("StayBeam K7Q2XM"; never a code or a guest's name) and
  // how many code slots are free.
  "staybeam_codes",
  "code_slots_free",
  // What the lock's keypad accepts, when stricter than 4–8 digits (Nuki: 6
  // digits from 1–9, never starting 12). Rules only, never a code.
  "code_length",
  "code_digits",
  "code_no_prefix",
]);

const ALLOWED = new Set(ALLOWED_ATTRIBUTES);
const UNSAFE_VALUE = /(:\/\/|token|passw|secret|bearer|apikey|api_key|signature=|authsig|@)/i;
const CAMERA_STATES = /^(idle|recording|streaming|unavailable|unknown|on|off)$/;

function safeValue(value, depth = 0) {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string") return value.length <= 120 && !UNSAFE_VALUE.test(value) ? value : undefined;
  if (Array.isArray(value) && depth === 0) {
    return value
      .slice(0, 24)
      .map((item) => safeValue(item, 1))
      .filter((item) => item !== undefined);
  }
  return undefined;
}

export function redactAttributes(attributes) {
  const out = {};
  if (!attributes || typeof attributes !== "object") return out;
  for (const [key, value] of Object.entries(attributes)) {
    if (!ALLOWED.has(key)) continue;
    const safe = safeValue(value);
    if (safe !== undefined) out[key] = safe;
  }
  return out;
}

export function redactState(domain, state) {
  if (state === null || state === undefined) return null;
  const text = String(state).slice(0, 64);
  if (UNSAFE_VALUE.test(text)) return null;
  if (domain === "camera" && !CAMERA_STATES.test(text)) return "unknown";
  return text;
}
