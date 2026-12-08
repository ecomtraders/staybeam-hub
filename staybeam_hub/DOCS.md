# StayBeam Hub

Connects this Home Assistant to StayBeam, so a rental's owner manages its
devices from StayBeam only: lights, switches, fans, thermostats, sensors,
locks and cameras, plus adding new devices (Bond, Zigbee, Matter and other
brands StayBeam allows).

## How it connects

- **Outbound only.** The app opens no ports. It checks in with StayBeam over
  HTTPS every few seconds; StayBeam never reaches into the house.
- **Signed.** Every check-in, command and setup step is signed with this
  hub's own key, expires within a minute and works once.
- **Allowlist.** The app carries out only the actions StayBeam allows for each
  kind of device. Real locks, pool heaters and water valves stay blocked
  unless the owner separately approves them.
- **Camera video stays in the house.** StayBeam never records or relays it.

## Set up

1. In StayBeam: **Smart Home → Hubs → Add a hub** and copy the code (shown
   once, valid for 30 minutes).
2. Here, open the app's **Configuration** tab: enter the StayBeam address and
   the code, give the hub a name, leave "Allow real locks, pool heaters and
   water valves" off, and save.
3. Start the app. The hub shows as online in StayBeam within a few seconds,
   with its devices.

## Matter devices

StayBeam adds Matter devices through this hub. A device already set up in its
own app is added over the network with the code that app shares. A new device
is paired from its printed QR code over Bluetooth, so the hub must be within
about 10 m, and joins the private Wi-Fi the owner entered once in StayBeam.
That Wi-Fi is kept only in this app's storage. For Bluetooth pairing, turn on
the Matter Server app's **ble_proxy** option (it uses Home Assistant's
Bluetooth).

Google Nest thermostats with Matter (Nest Thermostat 2020, Nest Learning
Thermostat 4th gen) are shared from the Google Home app with a pairing code
and stay in Google Home too. In Heat·Cool mode this app (0.3.4+) sets their
heat and cool set points together. If Matter cannot verify a device's
certificate, the device is not added; this app never skips that check.

## Health and backups

StayBeam shows this hub's health: versions, storage, Bluetooth, devices that
stopped answering, and backups. From StayBeam the owner can turn on Home
Assistant's own daily backups (kept here, the last 7, encrypted) and back up
now. The encryption key stays in Home Assistant: Settings, System, Backups
shows it; keep a copy if you will ever restore on new hardware.

## Reinstalling or moving to new hardware

In StayBeam: **Hubs → the hub → Reconnect** gives a one-time code that
reconnects the same hub (its devices, rooms, settings and history stay). Enter
it as the enrollment code in the new installation; the old installation stops
working at once.

## Updates

StayBeam shows this app's version and, when there is a new one, **Update
hub**. StayBeam asks the hub, which asks Home Assistant to install it; the app
restarts and is back in about a minute. Updates can also be installed here
like any other app. If Home Assistant has not listed this app's update yet,
the hub asks it to refresh its Supervisor integration (at most every 6
hours); the app needs no Supervisor permission for any of this.
