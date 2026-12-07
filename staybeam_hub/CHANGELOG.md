# Changelog

## 0.3.1

- Pairs new Matter devices (in their box, or reset) over Bluetooth from the
  QR code printed on them; StayBeam scans it with the phone's camera.
- Keeps the private Wi-Fi for new Matter devices (entered once in StayBeam,
  sealed for this hub) and gives it to Matter before each new device.
- Codes shared from a device's own app can also be scanned as QR codes.

## 0.3.0

- Adds Matter devices from StayBeam with the pairing code their own app
  shares (e.g. Tapo S505 switches); the hub keeps checking in while a device
  is being added.
- StayBeam can set up Matter itself (Home Assistant installs its official
  Matter Server app) and shows Home Assistant's progress.
- Updates from StayBeam: the hub reports its version and starts an update
  through Home Assistant's own update for this app when the owner asks.
- Published in the StayBeam Hub repository, so Home Assistant offers updates.

## 0.2.2

- Fan speed steps and area icons reported to StayBeam.

## 0.2.0

- Adding devices from StayBeam (Bond, Zigbee and other allowlisted brands),
  rooms, Zigbee pairing.
