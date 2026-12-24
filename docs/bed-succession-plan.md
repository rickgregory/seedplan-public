# Bed succession plan

> **Status: all three phases are built** (Dec 9, 2026). The phase notes below describe what the app does.

Goal: plant each bed two or three times a year in the maritime Pacific Northwest.

| Slot | Planted | Harvested |
|---|---|---|
| 1 — Spring | early spring | late spring to early summer |
| 2 — Summer | late spring to early summer | late summer to early fall |
| 3 — Fall/winter | late summer to early fall | late fall/early winter (**3a, fall harvest**) or overwintered for early spring (**3b, overwinter**) |

## Decisions

- **Both views.** Each crop's planting windows are labeled by slot, and each garden bed gets a three-slot plan with overlap warnings.
- **Slot boundaries come from the climate**, recomputed each year from frost statistics, soil and air temperatures and daylight, not fixed dates.
- **Separate cool and warm rules.**
  - Warm (frost-tender) crops go in Slot 2 only.
  - Cool crops go in Slots 1 and 3. They may also fill Slot 2 if they're marked **summer-tolerant**: beet, carrot, turnip, chard, kale, collards, kohlrabi, scallions, and lettuce varieties marked heat/bolt tolerant. The mark is a setting on each plant profile ("Grows through summer"), so a crop on this list counts only once its profile has it. Spinach, mizuna, tatsoi, choi sum and other crops that bolt in long days are not summer-tolerant.
- **Bed time starts at transplant.** Weeks indoors don't occupy the bed, so a Slot 3 crop can be started indoors while the Slot 2 crop finishes.
- **Indoor starts.**
  - Every transplantable crop gets a seed-starting date: transplant date − weeks indoors − 7 days of hardening off. The calendar shows the hardening-off step.
  - For crops that can be direct sown or transplanted (turnip, lettuce, kale, beet…), the plan recommends transplanting when that lets the crop fit its slot or go out earlier, and direct sowing otherwise.
  - Crops missing `weeksIndoors` (for example turnip) get a value.
- **Long-season crops** get a visible "Long season" badge naming the slots they take up, for example parsnip: Slots 1–2, peppers: Slots 2–3, garlic: Slot 3 through next year's Slot 1. Bed plans place them across those slots and only offer crops that fit the time left.
- **Carry-over.** An overwintered crop (garlic, overwintered onions, purple sprouting broccoli, any 3b sowing) marks the bed's next-year Slot 1 as occupied (see *Long season* under Phase 2 for the date).

## How the slot boundaries are worked out

The changeover dates between slots are in the Phase 2 table below. These are the climate rules behind them:

| Rule | Test | Seattle, approx. |
|---|---|---|
| Slot 1 opens | 7-day highs ≥ 45°F and soil ≥ 42°F (the crop's germination minimum, if higher) | early–mid Mar |
| Warm plant-out | Measured and fuzzy: see below. Slot 2 planting begins when it passes with soil at 50°F; crops that need warmer soil wait longer | from about May 10 |
| Warm crops stop ripening | 7-day highs fall below 65°F. Slot 2 itself hands over earlier, on Aug 20 in 2027, to leave time for a fall crop | late Sep |
| Slot 3a deadline | Full size by growth-end: daylight < 10 h, minus a 14-day fall slowdown | plant by roughly Jul 20 – Aug 25, depending on the crop |
| Slot 3b deadline | ~75% of full size by growth-end; harvest Feb–Apr | plant by roughly Aug 15 – Sep 20 |

### Warm plant-out

The decision uses measurements first and is fuzzy: one cool night, or a few cool hours, doesn't hold planting back.

**Sources, in order of preference**
1. **Soil:** the bed's own soil probe if one is assigned, otherwise the station's soil probe.
2. **Air:** the station's own readings, not forecast or normal lows.
3. **Days ahead:** the hourly forecast, judged by the same rules below.
4. **Before measured days exist:** if the season starts with no qualifying measured days, the date is estimated from climate normals. The boundary moves to the measured date as soon as the measured days qualify.

**Rules for the week around the date (3 days either side: measured days behind, forecast ahead)**
- **Soil:** the 7-day average of daily soil means must reach the crop's transplant minimum (the germination minimum for direct sowing). Soil is checked first, and it decides the date.
- **Nights are judged by how long it's cold, not by the lowest reading.** A night counts as cold only if air stays below 48°F for 4 hours or more. A night above 50°F that dips to 46°F for 3 hours is not cold.
- **One cold night is allowed** in any 7 days, as long as the rest are above the threshold. A single 43°F night does not cause a delay.
- **The only hard stop** is a reading below 38°F (the existing frost-risk line for tender plants). That always holds planting back, including anywhere in the coming week of forecast.
- **Thresholds are settings:** 48°F, 4 hours, 1 night and 38°F are all adjustable.

**Data needed**
- Raw station readings are only kept for 14 days, so hourly mean air and soil temperatures are kept for good in `station_hourly`. Keeping hours rather than a daily count means changing the thresholds still works on past seasons.
- Nights without hourly readings (climate normals beyond the forecast) are estimated from the day's low and high.
- Use the hourly forecast rather than its daily minimum for the days ahead.
- The plan's explanation names the deciding readings, for example "Soil averaged 57°F; 1 cool night (Jun 2, 5 h below 48°F), within the allowance."

## Phase 1 notes (built Dec 9, 2026)

- The summer-tolerant flag (`summerTolerant`) landed in phase 1, because spring windows depend on it. Without a heat limit, other cool crops stop spring planting on Jun 30.
- A transplant is counted as saving about half its weeks indoors, never more than 3 weeks, for crops whose days to maturity run from sowing.
- Fall plantings get 14 extra days for slower growth, and overwintering crops need 75% of full size before winter. Long fall crops (more than 70 days) can be planted from Jun 1.
- Tender crops: heat-lovers (growing minimum 60°F or more) end their season when 7-day highs fall below 65°F, and the summer windows respect `plantBy`.
- Not changed: celeriac still goes out from about Apr 20, because no profile field sets an earliest transplant date.

## Phase 2 notes (built Dec 9, 2026)

**Slot changeovers** (`slotBounds`, recalculated each year; Seattle 2027 in brackets):

| Changeover | Rule | 2027 |
|---|---|---|
| Slot 1 opens | 7-day highs ≥ 45°F and soil ≥ 42°F | Mar 11 |
| Slot 2 planting begins | the tender plant-out check, with soil at 50°F | May 10 |
| Slot 1 hands over | when warm crops stop ripening, minus 84 days (a typical summer crop) | Jul 1 |
| Slot 2 hands over | when fall growth stops, minus 70 days (a typical fall crop) | Aug 20 |
| Fall growth stops | daylight under 10 hours | Oct 29 |

**Window labels:**
- Tender crops are Slot 2.
- Cool spring windows are Slot 1. A summer-tolerant crop's spring window is split where Slot 2 planting begins, and the later part is a summer (Slot 2) window.
- Fall windows are Slot 3a. An overwintering crop's fall window is split at the last date it can still reach full size; the later part is 3b, and its harvest runs to about Apr 30. A fall planting that can't mature before growth stops (garlic) is 3b.

**Long season:**
- A planting's bed time runs from planting to first picks plus the shortest harvest length (14 days if unknown). Overwintered plantings count until at least Apr 15. That is earlier than the Apr 30 end shown for their harvest: the last two weeks of picking aren't counted as using the bed.
- A slot is taken when the planting holds the bed for more than half of it. Next year's Slot 1 counts as taken after 3 weeks of it. Slots in between are taken too.
- A crop is long-season when even the planting that ties up the fewest slots takes two or more. Both ends of every window are tried, and overwintered sowings are a last resort.
- In 2027, long-season crops are: celeriac, parsnip, safflower and alpine strawberry (Slots 1–2); peppers, eggplant, Brussels sprouts, Kalibos cabbage and radicchio (Slots 2–3); purple sprouting broccoli (Slot 2 through next year's Slot 1); garlic (Slot 3 through next year's Slot 1). Bachelor's button and California poppy also show as Slots 1–2, because they bloom for a long time.

## Phase 3 notes (built Dec 9, 2026)

Selecting a bed on the garden map shows a **Season plan** for that bed (this season, or next once fall growth has stopped; a menu switches years).

- **What fills each slot:** a planting counts in a slot by the same rule as a crop's bed time. It must hold the slot for more than half its length, or stay three weeks into Slot 1 when it was planted the season before. Slot 3 is counted to when fall growth stops, and anything in the bed through most of the winter also holds Slot 3. Each planting shows its dates, its share of the bed when it covers less than 90%, a chip naming every slot it takes when that is more than one, and "in since last season" for carry-over.
- **Free parts.** Each part of the bed is followed on its own: the bed is cut along every patch edge, and cells with the same plantings form one part. A slot lists each part nothing fills, with its share of the bed, when it comes free (from the last clear-out there, which can be before the slot starts) and until when (the next planting there). Ground no patch covers counts as free. Parts under 10% of the bed (gaps round a patch drawn a little small) are left out.
- **Seeds that fit:** every seed in the inventory (except packets at 0) with a planting window of that slot, which can go in once the bed is free and be cleared out, by the same rule the planting form uses, before the next booked planting.
  - Each seed is tried at the earliest date, the slot's start and its window's last day. The date that keeps it to its own slot is offered.
  - A seed that would stay more than 14 days into the next slot says how many. One that would take another slot is listed last.
  - **Plan** opens the planting form with the seed, method and date filled in, and the patch set to the free part's largest rectangle.
- Plantings that overlap in the same patch at the same time are still flagged in the bed's planting list, as before. Plantings with no clear-out date are counted as staying, with a note.

## Build order (all done)

1. **Dates.**
   - Fix the planner rules: drop the Jul 31 spring cap, add the fall slowdown, open fall windows from June for long-season crops, and set warm plant-out and season-end rules.
   - Split the planner into cool and warm rules.
   - Add indoor starts with hardening off.
   - Correct the profile values from the vetting. User-edited profiles aren't overwritten by `crops.json`, so update those through the API as well.
   - Re-run the plan and check it against the target dates.
2. **Slot labels and badges.** Label windows by slot (1, 2, 3a, 3b), add a summer-tolerant flag to profiles, and add Long-season badges.
3. **Bed planner.** A three-slot plan per bed with occupancy, overlap warnings and next-year carry-over, building on the existing garden plantings.
