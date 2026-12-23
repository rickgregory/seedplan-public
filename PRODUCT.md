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
transplant, when to direct sow, and the last dates that still work for each. It also watches the grow tent and the
gateway sensors and raises alerts.

## Positioning

Dates are worked out for the seeds actually on hand and the local climate, and each planting window can explain why it
is what it is.

## Operating Context

- Self-hosted on a home server and used from a computer and a phone browser. There is no login, so it is not
  meant to be exposed to the internet.
- Areas of the app: Planting plan, Weather & climate, Grow tent, Irrigation, Seed inventory, Plant profiles, Settings,
  plus a separate view-only gateway monitor.
- Seeds are added from packet photos, CSV import or by hand.
- Weather comes from Open-Meteo and from an Ecowitt gateway and sensors. Tent alerts go to the phone.

## Capabilities and Constraints

- Web UI in `apps/web` and `apps/monitor` (Vite + React). Shared logic in `packages/core` has no Node or DOM APIs, so it
  stays reusable for a native app.
- Server is Fastify with `node:sqlite` in `apps/server`.
- Irrigation controls a real valve. Automatic watering stays locked until a supervised test run is confirmed.
- Some sensor and valve behavior has not been verified on real hardware; the README records what has.
- Plant-by alerts are shown on the page only.
- Terminology used in the app: start indoors, transplant, direct sow, harvest, plant by, plant profile, seed inventory.

## Brand Commitments

- Name: Seedplan.
- Keep the current look: the light green-and-gold theme (palette variables in `packages/core/theme.css`) and
  the seedling icon.

## Evidence on Hand

- A sample seed inventory in `apps/server/data/seed-inventory.csv`.
- Curated plant data in `apps/server/data/crops.json` and `varieties.json`. Profiles carry their source (curated, AI,
  user) and whether they have been reviewed.
- There are no testimonials, other users or benchmarks, and none should be invented.

## Product Principles

1. **Show the why.** A date or recommendation can always explain how it was worked out.
2. **Be honest about sources.** Estimates, AI lookups, assumptions and unverified hardware stay clearly labelled.
3. **Serve the next action.** What needs doing soon should be findable quickly, at a desk or on a phone outdoors.
4. **Plan from what is owned and where it grows.** The seed inventory and local climate drive the advice.

## Accessibility & Inclusion

Standard good practice: WCAG AA contrast, keyboard operation and adequate touch targets. No further specific needs.
