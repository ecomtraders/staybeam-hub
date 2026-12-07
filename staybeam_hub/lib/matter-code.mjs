// Matter pairing codes: the 11- or 21-digit manual code and the QR code
// ("MT:" + base-38 text). No Node-only imports: StayBeam's server, the hub
// and the owner's browser (the camera scanner) all use this file.

// Verhoeff check digit (the last digit of a Matter manual pairing code).
const VERHOEFF_D = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6], [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
  [5, 9, 8, 7, 6, 0, 4, 3, 2, 1], [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4], [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VERHOEFF_P = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2], [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
  [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1], [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

export function verhoeffValid(digits) {
  let check = 0;
  const reversed = [...digits].reverse();
  for (let i = 0; i < reversed.length; i += 1) check = VERHOEFF_D[check][VERHOEFF_P[i % 8][Number(reversed[i])]];
  return check === 0;
}

// The Matter QR code ("MT:" + base-38 text): version, vendor, product, how the
// device can be found (Bluetooth for a new device, the network once it is
// set up and shared), discriminator and passcode, packed low bit first.
const BASE38 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-.";
const QR_FIELDS = [["version", 3], ["vendorId", 16], ["productId", 16], ["flow", 2], ["discovery", 8], ["discriminator", 12], ["passcode", 27]];

function base38Bytes(text) {
  const bytes = [];
  for (let i = 0; i < text.length; i += 5) {
    const chunk = text.slice(i, i + 5);
    const size = { 5: 3, 4: 2, 2: 1 }[chunk.length];
    if (!size) return null;
    let value = 0;
    for (let j = chunk.length - 1; j >= 0; j -= 1) {
      const digit = BASE38.indexOf(chunk[j]);
      if (digit < 0) return null;
      value = value * 38 + digit;
    }
    for (let k = 0; k < size; k += 1) {
      bytes.push(value % 256);
      value = Math.floor(value / 256);
    }
    if (value !== 0) return null;
  }
  return bytes;
}

/** What a Matter QR code says about its device (never the passcode), or null. */
export function decodeMatterQr(text) {
  if (typeof text !== "string" || !/^MT:[0-9A-Z.-]{19,200}$/.test(text)) return null;
  const bytes = base38Bytes(text.slice(3));
  if (!bytes || bytes.length < 11) return null;
  let bit = 0;
  const out = {};
  for (const [name, size] of QR_FIELDS) {
    let value = 0;
    for (let i = 0; i < size; i += 1, bit += 1) if (bytes[bit >> 3] & (1 << (bit & 7))) value += 2 ** i;
    out[name] = value;
  }
  if (out.version !== 0 || out.passcode < 1 || out.passcode > 99999998) return null;
  return {
    vendorId: out.vendorId,
    productId: out.productId,
    discriminator: out.discriminator,
    // Bit 1: Bluetooth (a new device); bit 2: already on the network (shared from its app).
    bluetooth: Boolean(out.discovery & 2),
    onNetwork: Boolean(out.discovery & 4),
  };
}

/** Builds a Matter QR text (tests and the simulator). */
export function encodeMatterQr({ vendorId = 0xfff1, productId = 0x8000, flow = 0, softAp = false, bluetooth = false, onNetwork = true, discriminator = 3840, passcode = 20202021 } = {}) {
  const values = { version: 0, vendorId, productId, flow, discovery: (softAp ? 1 : 0) | (bluetooth ? 2 : 0) | (onNetwork ? 4 : 0), discriminator, passcode };
  const bytes = new Array(11).fill(0);
  let bit = 0;
  for (const [name, size] of QR_FIELDS) {
    for (let i = 0; i < size; i += 1, bit += 1) if (Math.floor(values[name] / 2 ** i) % 2) bytes[bit >> 3] |= 1 << (bit & 7);
  }
  let text = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const chunk = bytes.slice(i, i + 3);
    let value = chunk.reduce((sum, byte, k) => sum + byte * 256 ** k, 0);
    const chars = { 3: 5, 2: 4, 1: 2 }[chunk.length];
    for (let k = 0; k < chars; k += 1) {
      text += BASE38[value % 38];
      value = Math.floor(value / 38);
    }
  }
  return `MT:${text}`;
}

/**
 * A Matter pairing code as the owner typed or scanned it: the 11- or 21-digit
 * manual code (spaces and dashes allowed, check digit verified) or the text
 * of the QR code ("MT:…"). Returns the code to give Home Assistant and, for a
 * QR code, whether it is a new device (paired over Bluetooth) or one already
 * on the network (shared from its own app).
 */
export function normalizeMatterCode(raw) {
  if (typeof raw !== "string") return { ok: false, reason: "Enter the pairing code." };
  const value = raw.trim();
  if (value.startsWith("MT:")) {
    const qr = decodeMatterQr(value);
    if (!qr) return { ok: false, reason: "That QR code is not a Matter pairing code. Scan the code marked Matter, or type its 11 digits." };
    return { ok: true, code: value, kind: "qr", bluetooth: qr.bluetooth, onNetwork: qr.onNetwork };
  }
  const digits = value.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(digits)) return { ok: false, reason: "A pairing code has only digits (or starts with MT: for a QR code)." };
  if (digits.length !== 11 && digits.length !== 21) return { ok: false, reason: "A pairing code has 11 digits (or 21 for some devices)." };
  if (!verhoeffValid(digits)) return { ok: false, reason: "That code doesn't look right. Check the digits and try again." };
  return { ok: true, code: digits, kind: "manual", bluetooth: false, onNetwork: true };
}

/** The private Wi-Fi a new Matter device joins (given to the hub once, kept only there). */
export function validateMatterWifi(input) {
  const ssid = typeof input?.network_name === "string" ? input.network_name : "";
  const password = typeof input?.password === "string" ? input.password : "";
  if (!ssid.trim() || new TextEncoder().encode(ssid).length > 32) return { ok: false, reason: "Enter the Wi-Fi name (up to 32 characters)." };
  if (password.length < 8 || password.length > 63) return { ok: false, reason: "A Wi-Fi password has 8 to 63 characters." };
  return { ok: true, ssid, password };
}
