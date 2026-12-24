# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Built for one household: a home gardener in the maritime Pacific Northwest who also uses an indoor grow tent.

It is used in three situations:
- **Desk planning:** sitting at a computer to plan the season.
- **Phone in the garden:** quick checks outdoors, possibly in bright light or with dirty hands.
- **Alerts on the go:** opening it away from home after a phone notification.

## Product Purpose

A garden planner built around the owner's own seed inventory. It combines current weather, forecasts and weather
history for the location with growing details for each variety owned, and says when to start seeds indoors, when to
transplant, when to direct sow, and the last dates that still work for each.

It also:
- maps the garden: what is planted in each bed and when, with rotation, companion, sun and spacing warnings, a harvest
  log, and reminders for pest covers;
- says how much water each bed needs and, if set up, runs an irrigation valve;
- watches the grow tent, the gateway sensors and tonight's frost risk, and raises alerts.

## Positioning

Dates are worked out for the seeds actually on hand and the local climate, and each planting window can explain why it
is what it is.

## Operating Context

- Runs on the owner's computer, or self-hosted on a home server and used from a computer and a phone browser.
- Login: none when run with `npm start`, which only answers on that computer. A deployed copy always asks for one (one
  account, with a password or passkeys), and can be put on the internet by following `docs/deploying.md`.
- Areas of the app: Home (the page it opens on), Planting plan, Garden map, Weather & climate, Grow tent, Irrigation,
  Seed inventory, Plant profiles and Settings.
- View-only companions: a gateway monitor page, a Mac menu bar app for the grow tent, and readings in Apple Home.
- Seeds are added from packet photos, CSV import or by hand.
- Weather comes from Open-Meteo and from an Ecowitt gateway and sensors.
- Phone alerts, through ntfy or Pushover, cover the grow tent, frost tonight, gateway sensors and dry beds.

## Capabilities and Constraints

- Web UI in `apps/web` and `apps/monitor` (Vite + React). Shared logic in `packages/core` has no Node or DOM APIs, so it
  stays reusable for a native app.
- Server is Fastify with `node:sqlite` in `apps/server`.
- Irrigation can open a real valve. Automatic watering stays locked until a supervised test run is confirmed.
- Irrigation has not been tried on a real valve from Seedplan, and some sensors are untested too; the README records what
  has been confirmed.
- Plant-by alerts are shown on the page only.
- Terminology used in the app: start indoors, transplant, direct sow, harvest, plant by, plant profile, seed inventory,
  bed, planting, canvas (a garden map), zone (irrigation).

## Brand Commitments

- Name: Seedplan. It has no affiliation with the similarly named projects listed in the README.
- Keep the current look: the light green-and-gold theme (palette variables in `packages/core/theme.css`) and
  the seedling icon.

## Evidence on Hand

- A sample seed inventory in `apps/server/data/seed-inventory.csv`.
- Curated plant data in `apps/server/data/`: `crops.json`, `varieties.json`, `water.json` and `hardiness.json`.
  Profiles carry their source (curated, AI, user) and whether they have been reviewed.
- There are no testimonials, other users or benchmarks, and none should be invented.

## Product Principles

1. **Show the why.** A date or recommendation can always explain how it was worked out.
2. **Be honest about sources.** Estimates, AI lookups, assumptions and unverified hardware stay clearly labelled.
3. **Serve the next action.** What needs doing soon should be findable quickly, at a desk or on a phone outdoors.
4. **Plan from what is owned and where it grows.** The seed inventory and local climate drive the advice.

## Accessibility & Inclusion

Standard good practice: WCAG AA contrast, keyboard operation and adequate touch targets. No further specific needs.
