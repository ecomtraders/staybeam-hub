# StayBeam Hub for Home Assistant

The StayBeam Hub app connects a Home Assistant to [StayBeam](https://app.staybeam.net), so a
rental's owner manages its devices from StayBeam only. It connects outbound only (no open
ports), signs everything it sends and carries out only what StayBeam allows.

## Install

1. Home Assistant → **Settings → Apps → App store** → ⋮ → **Repositories** → add
   `https://github.com/ecomtraders/staybeam-hub`.
2. Install **StayBeam Hub**, enter the StayBeam address and the code from StayBeam
   (Smart Home → Hubs → Add a hub) in its Configuration tab, and start it.

See [the app's documentation](staybeam_hub/DOCS.md) and [changes](staybeam_hub/CHANGELOG.md).

Current version: 0.3.4.
