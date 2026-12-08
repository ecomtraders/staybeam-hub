# Changelog

## 0.3.4

- Thermostats in Heat·Cool mode (two set points, e.g. a Google Nest
  thermostat added over Matter): StayBeam can now set the heat and the cool
  set point together (Home Assistant's `climate.set_temperature` with
  `target_temp_low` and `target_temp_high`). Older versions only set one
  value, which a Matter thermostat in Heat·Cool applies to its heating set
  point.
- Adding a Matter device: when Matter cannot verify the device's certificate
  (attestation), the owner is told so in plain words; the check is never
  skipped. The "code expired" hint now mentions that Google Home's codes last
  only a few minutes.

## 0.3.3

- Hub health on Home Assistant OS: versions, OS and storage now come from
  Home Assistant's System Health report, and this app's versions from its
  own record in the Supervisor. 0.3.2 asked the Supervisor through Home
  Assistant, which the Supervisor refuses for apps, so they were blank.
- When Home Assistant has made no update entity for this app (seen on a
  real Pi), the hub asks it to reload its Supervisor integration (at most
  every 6 hours), so "Update hub" works. The update command from 0.3.2,
  which the Supervisor also refuses, is gone.
- Still no Supervisor API permission.

## 0.3.2

- Reports the hub's health to StayBeam: Home Assistant and OS versions,
  storage, Bluetooth adapters and backups.
- Turns on Home Assistant's own daily backups (kept on the hub, the last 7,
  encrypted) and backs up now when the owner asks in StayBeam. The backup key
  stays in Home Assistant.
- Updates itself from StayBeam even when Home Assistant has no update entity
  for it, with Home Assistant's own update command for this app.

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
