# Temperature, light and day length: notes for Seedplan

Status: step 1 (weekly light, day length and temperatures on Weather & climate) is built. The rest is idea only. Prompted by a gardener's post on temperature, light and day length.

## Summary of the post

Hardiness zones say little about vegetable growing, and frost dates are a weak guide, especially as the climate warms. Three things decide what a plant does. Compare your local values with what each crop wants.

1. **Weekly temperatures:** average low, high, mean and soil temperature. Use recent years only (about 2010 on).
2. **DLI (daily light integral):** total usable light per day, in mol/m²/day. It depends on latitude, elevation and cloud.
3. **Photoperiod (day length):** the post counts morning to evening civil twilight. It controls flowering and bolting in long-day and short-day plants, and which onion type suits a region.

Figures the post gives (not independently checked):

| Crop | DLI wanted |
|---|---|
| Most greens | 10-15 |
| A few greens, snap and snow peas | can manage under 10 |
| Mustard | 8-10 for decent growth |
| Tomato, leafy growth | 20-25 |
| Tomato, fruiting | about 30 |

It also notes that shade cloth, or a shaded bed, can push a crop below the light it needs, mostly in the darker months.

## Seattle light, checked

Monthly average DLI for 47.6 N, 122.3 W, estimated from Open-Meteo solar radiation, 2016-2025 (DLI ≈ MJ/m²/day × 2.04). Open sky, level ground. A real bed gets less.

| Jan | Feb | Mar | Apr | May | Jun | Jul | Aug | Sep | Oct | Nov | Dec |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 7.6 | 12.4 | 22.0 | 32.0 | 38.9 | 43.3 | 46.7 | 40.0 | 27.8 | 16.3 | 8.7 | 6.0 |

The post's Seattle figures (Nov 7.9, Dec 5.2, Jan 7.2, Feb 13.2, Mar about 19) are close to these.

## What Seedplan already does

- Plans from 7-day rolling highs, lows and soil temperature, using 10 years of history plus the forecast. This covers the post's temperature advice.
- Shows weekly temperatures, soil temperature, DLI and day length on Weather & climate, for a typical year and for this year so far. DLI is estimated from solar radiation (MJ/m²/day × 2.04).
- Uses frost dates only as one gate among several, with a manual override.
- Ends fall growth when day length (sunrise to sunset) drops under 10 hours.
- Treats bolting as a matter of heat only.
- Has a "sun needed" level per plant and a "Sun it gets" setting per bed. Neither is a measured amount.

## Additions, in suggested order

1. **Show light and day length** on Weather & climate, by week, beside temperatures. **Built.** It changes no planting dates.
2. **A minimum DLI in plant profiles**, labelled estimate or AI estimate. Use it to warn on fall, winter and early spring windows ("light averages 6 in December; this crop wants about 10"). Warn only, until the figures have proved themselves.
3. **A day-length response in plant profiles** (long-day, short-day, day-neutral, with a trigger length where known). Warn when a sowing would run into the bolting trigger. Matters for spinach and other greens, shallots and onions, and some flowers.
4. **Light per bed:** reduce open-sky DLI by the bed's sun setting, or by measurements (see `bed-light-sensors.md`). The reduction factors would be guesses until measured.

## Cautions

- In Seattle, do not move tomatoes earlier because March light is adequate. Cool air and soil still hold them back.
- The 10-hour fall rule and a DLI of 10 are reached at about the same time here (late October to early November), so switching the rule would change little. The gain is telling crops apart.
- Crop DLI figures mostly come from greenhouse research or AI lookups. Cite a source where one exists.
