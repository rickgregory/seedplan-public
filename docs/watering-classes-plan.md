# Watering classes

> **Status: all four steps are built** (2026-12-05). How it works day to day is in the [README](../README.md); this is the design behind it.
> Items marked *(proposed)* were not asked about; accepted when step 1 was approved.

## Goals
1. Say how each plant should be watered: how much per week, and whether often and lightly or rarely and deeply.
2. Help group plants with like needs in a bed, and alert when contradictory needs share one.

## Decisions

| Topic | Decision |
|---|---|
| Description | Two settings: **amount** (low / moderate / high) and **rhythm** (frequent and light / infrequent and deep) |
| Growth stages | Three, each with its own need: **establishing**, **growing**, **finishing**. Finishing can be "stop watering" |
| Data | The 15 built-in crops researched from extension-service sources; a bundled table (`apps/server/data/water.json`) covers other common crops; AI fills the rest, marked unreviewed; all editable |
| Alerts | Two levels, conflict and caution. Mismatches while a plant is establishing are only a note |
| Beyond alerts | Suggest a bed, weekly water target per bed, irrigation suggestions |
| Weather | Target adjusted for measured rain, for heat (Open-Meteo evapotranspiration) and for water Seedplan's own valve runs gave, with the working shown |
| Mixed beds | The thirstiest plant sets the target; name those that may get too much |
| Watering hardware | Drip or soaker, run by the Ecowitt valve |
| Drip rate | From emitter spacing, line spacing and gallons per hour per emitter, plus the bed's size |
| Scope | Plantings in beds that use a plant profile. Not hand-named plantings without one, containers or the grow tent |

## Alert rules
Compared between plantings in the **same bed** whose time in the ground overlaps, stage by stage.

| Difference | Level |
|---|---|
| Low against high amount | Conflict |
| Different rhythm **and** different amount | Conflict |
| One step apart in amount, same rhythm | Caution |
| Same amount, different rhythm | Caution |
| "Stop watering" against any watering *(proposed)* | Conflict |
| Any of the above while either plant is establishing | Note: hand-water the new patch |
| Either need unknown | No alert; shown as unknown |

Each alert has a **Why**: the two needs, the weeks affected, and where the facts came from. Alerts never block saving.

## Details *(proposed)*
- **Amounts:** low about 0.5 in/week, moderate about 1, high about 1.5, in typical summer weather. A
  profile can give its own figure.
- **Stage dates:** establishing is 3 weeks after direct sowing or planting out. Finishing starts at the expected
  first harvest, or at the first pick you log. For dry-off crops (shallot, garlic) it starts 14 days before clear-out.
  Both lengths are editable per profile. All dates except a logged pick are estimates.
- **Varieties** inherit the crop's need and can override it, like other profile fields.
- **Bed target:** establishing patches don't set it (they get the hand-water note), unless nothing else is in the bed.
- **Suggest a bed:** when adding a planting, beds are ordered match, empty, unknown, caution, conflict over the planting's dates,
  with sun, rotation and companion warnings shown alongside.
- **Alerts appear** on the garden map only. No phone alerts.

## Bed target and irrigation
- Weekly need = class amount × (evapotranspiration over the last 7 days ÷ a typical July or August week at your
  location) − rain over the same 7 days − what Seedplan's own valve runs gave the bed, never below zero. Valve runs count
  only when the bed has a drip layout and belongs to an irrigation zone.
- Drip layout per bed gives inches per hour, so the need becomes minutes per week, split by rhythm (for example three
  short runs or one long one).
- For a valve zone, propose run length, hours between runs and soil-moisture trigger. The user applies them; nothing
  changes the rules by itself, and the existing safety limits stay as they are.
- Each zone is linked to the beds it waters.
- Moisture triggers by class are a judgement call, not calibrated to this soil, and are labelled as such.

## Build order (all done)
1. **Classes:** profile fields (core schema, variety overrides, profile form), researched data for the built-in crops,
   AI fill for the rest. Includes a way to fill existing AI profiles without overwriting edits.
2. **Alerts:** stage dates and comparison in `packages/core`, shown with the other garden map warnings; suggest a bed.
3. **Bed target:** evapotranspiration, rain adjustment, drip layout and minutes.
4. **Irrigation suggestions:** zone-to-bed link, proposed rules with an apply button.

Each step is usable on its own and has tests.
