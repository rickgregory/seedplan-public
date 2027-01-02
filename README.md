# Seedplan

> **Putting it on a publicly accessible server?** Seedplan can run irrigation valves, so a deployed copy always asks for a login. Follow [docs/deploying.md](docs/deploying.md), and don't forward a port to it without the HTTPS steps there.

Seedplan is a garden planner built around a simple idea - that you want to plan a garden using the plants that you have, in the precise location where you live. Tell Seedplan where you are and what seeds you have and it pulls current weather, forecasts and 10 years of history from [Open-Meteo](https://open-meteo.com), looks up growing details for each variety, then tells you when to start seeds indoors, direct sow them outside or transplant them. You can freely edit each plant profile if you need to, as well.

You can also lay out beds on a garden plan then define what's planted in each bed and, since Seedplan is aware of dates and when plants are typically harvested, it will use that information to show when a bed will become available for the next planting. You can preview how your beds change on an interactive timeline.

If you have Ecowitt sensors and a gateway, Seedplan can pick up the data from those, show it in its dashboards and use it to refine planting dates.

### Disclaimer 
I named this Seedplan on a whim when it was a private project. This has no affiliation with any of the following projects: 

• Seed Plan (seedplanag.com) — Agricultural software for growers, seed dealers, and agronomists to build field-by-field seed plans, map boundaries, and track farm management practices.

• SeedPlan App (seedplan.app) — A Swedish gardening web application that acts as a frost-date-based sowing calendar, seed inventory tracker, and garden layout planner.

• Seed Plan NGO (seedplan.org) — A non-profit organization operating evening study centers and scholarship programs for students in and around Madurai, India.

• SEEDPLAN by Tree Breeding Australia (treebreeding.com/technology/seedplan) — Forestry and plant breeding software tools used to optimize genetic selection, mating, and seed orchard design.

## Contents
- [Disclaimer](#disclaimer)
- [Quick start](#quick-start)
- [What's in the app](#whats-in-the-app)
- [Apps in this repository](#apps-in-this-repository)
- [Setting it up](#setting-it-up)
- [Settings](#settings)
- [Garden map](#garden-map)
- [Frost tonight](#frost-tonight)
- [How watering works](#how-watering-works)
  - [Watering needs](#watering-needs)
  - [Clashes and bed suggestions](#clashes-and-bed-suggestions)
  - [Water this week](#water-this-week)
  - [Suggested zone rules](#suggested-zone-rules)
- [How the weather data works](#how-the-weather-data-works)
- [How planting windows are chosen](#how-planting-windows-are-chosen)
- [Plant data](#plant-data)
- [Adding seeds](#adding-seeds)
- [Adding seeds from packet photos](#adding-seeds-from-packet-photos)
- [Grow tent](#grow-tent)
  - [Phone alerts](#phone-alerts)
- [Irrigation (soil-moisture watering with an Ecowitt valve)](#irrigation-soil-moisture-watering-with-an-ecowitt-valve)
- [AI features and choosing the provider](#ai-features-and-choosing-the-provider)
- [Weather station (Ecowitt)](#weather-station-ecowitt)
- [Your yard and beds](#your-yard-and-beds)
- [Gateway monitor](#gateway-monitor)
- [Grow tent in the Mac menu bar](#grow-tent-in-the-mac-menu-bar)
- [Apple Home (HomeKit)](#apple-home-homekit)
- [Login](#login)
- [Security notes](#security-notes)
- [Changing the code](#changing-the-code)
- [License](#license)

## Quick start
**Using an AI agent? Point it at [AGENTS.md](https://github.com/rickgregory/seedplan-public/blob/main/AGENTS.md).**

You need [Node.js](https://nodejs.org) 22.13 or later and git.

**On your own computer** (Mac or Linux; on Windows, run `npm install` instead of `./install.sh`):
```bash
git clone https://github.com/rickgregory/seedplan-public.git
cd seedplan-public
./install.sh
npm start
```
Then open <http://localhost:5173> and [set your location](#setting-it-up).

**On a Linux home server**, to use it from your phone and other computers, you also need nginx and systemd:
```bash
sudo mkdir -p /srv/seedplan && sudo chown "$USER" /srv/seedplan
git clone https://github.com/rickgregory/seedplan-public.git /srv/seedplan
cd /srv/seedplan
./install.sh --server
```
It lists what it will change and asks before it starts; add `--dry-run` to see the list and stop there. More in [docs/deploying.md](docs/deploying.md).

**Something not working?** `./install.sh --check` says what's installed and running, and what to do next. 

## What's in the app
| Tab | What it does |
|---|---|
| **Home** | The page the app opens on: current yard conditions and beds, the grow tent's temperature, humidity and VPD with its 24-hour VPD chart, and the coming month's to-do list. |
| **Planting plan** | A to-do list for the coming month, plant-by deadlines and a planting calendar for the next 3, 6 or 12 months. Choose a seed to see its windows and the reasons for them. See [How planting windows are chosen](#how-planting-windows-are-chosen). |
| **Garden map** | Named canvases the size of your yard (or part of it), where you draw areas, beds, buildings, paths and trees. See *Garden map* below. |
| **Weather & climate** | Current conditions, 30-day outlook chart, 16-day forecast, frost dates (32°F and 28°F), monthly normals, growing-degree days and chill hours. |
| **Grow tent** | Live temperature, humidity and lights-on status for an indoor tent (citrus over winter, seed starting), 24-hour charts, and active alerts. A red banner shows on every page while an alert is active. |
| **Irrigation** | Watering zones, their rules and modes: tells you when a zone needs water and, if you opt in and have an Ecowitt irrigation valve, runs a timed valve. See [Irrigation](#irrigation-soil-moisture-watering-with-an-ecowitt-valve). |
| **Seed inventory** | Your packets with the resolved plant info: seasons to plant, sow method (direct / transplant), days to maturity, fertility, soil-germination and growing temperatures, light. Click a row for quantity, expiration and notes. Add, edit, import and export. |
| **Plant profiles** | Edit the crop and variety data the planner uses (seasons, days to maturity, temperatures, fertility, light, spacing, watering…). Each profile shows its source (curated / AI / you) and whether it's reviewed. |
| **Settings** | Location, frost dates, plant-out rules, sensors, alerts, beds, Apple Home, AI provider and login. See [Settings](#settings). |

## Apps in this repository
Seedplan is made of four apps, in the [`apps`](apps) folder:

| App | What it does |
|---|---|
| [`apps/web`](apps/web) | The main Seedplan site, with all the tabs listed above. Runs in a browser on a computer or phone. |
| [`apps/server`](apps/server) | The API and database behind the other three. It fetches and caches weather, receives sensor readings, sends phone alerts, runs irrigation, publishes to Apple Home and calls the AI provider. It also handles login. |
| [`apps/monitor`](apps/monitor) | A small view-only page showing the Ecowitt gateway and its sensors. See [Gateway monitor](#gateway-monitor). |
| [`apps/tent-mac`](apps/tent-mac) | A Mac menu bar app showing the grow tent's temperature, humidity and VPD. See [Grow tent in the Mac menu bar](#grow-tent-in-the-mac-menu-bar). |

How the code is organized, including the shared `packages/core`, is in [docs/development.md](docs/development.md).

## Setting it up
No accounts or API keys are needed for the planner, weather or garden map.

**1. Install and start it** as in the [quick start](#quick-start), and open <http://localhost:5173>. Leave the terminal open while you use it; Ctrl-C stops Seedplan. The first load downloads 10 years of weather history, which takes a few seconds.

**2. Set your location.** Go to **Settings → Location**, search for your town or ZIP code, pick it and press Save. It starts as Seattle, and every date depends on it. A search gives the middle of the town, so enter your yard's own coordinates if you know them. Planting dates assume northern-hemisphere seasons.

**3. Check the frost dates.** **Settings → Frost dates** shows what the weather history says. If you know your yard runs earlier or later, enter your own dates; anything left blank uses the history.

**4. Swap the sample seeds for yours.** The seed inventory starts with sample packets. Under **Seed inventory**, use **+ Add seed** or **Import CSV…** (**Export CSV** gives you a file with the right columns), then open each sample and delete it. Add yours first: if the inventory is empty when the server starts, the samples are loaded again.

That's all the planner needs. Everything below is optional, and off until you set it up:

| To get | You need | Where to set it up |
|---|---|---|
| Profiles filled in by AI for plants it doesn't know | An Anthropic API key, or any OpenAI-compatible model, including a local one | **Settings → AI provider** ([details](#ai-features-and-choosing-the-provider)) |
| Seeds added from packet photos | The same, with a model that reads images | `npm run packets` ([details](#adding-seeds-from-packet-photos)) |
| Phone alerts | The free ntfy app, or Pushover | **Settings → Grow tent → Phone alerts** ([details](#phone-alerts)) |
| Your yard's own weather and soil readings | An Ecowitt gateway and sensors | **Settings → Weather station** ([details](#weather-station-ecowitt)) |
| Sensor and battery status, and soil readings by bed | An Ecowitt gateway | **Settings → Gateway monitor**, then **Beds** ([details](#gateway-monitor)) |
| Grow tent readings and alerts | An indoor sensor, such as a WN31 on the gateway | **Settings → Grow tent** ([details](#grow-tent)) |
| Watering by soil moisture | An Ecowitt gateway and valve | **Irrigation** tab ([details](#irrigation-soil-moisture-watering-with-an-ecowitt-valve)). Not yet tested on a real valve |
| Readings in Apple Home | An iPhone on the same network | **Settings → Apple Home** ([details](#apple-home-homekit)) |

**Using it from your phone or other computers:** run this way, Seedplan only answers on the computer it runs on. To reach it from the rest of your home network, or from anywhere, and keep it running, follow [docs/deploying.md](docs/deploying.md).

**Your data** is in one file, `apps/server/data/seedplan.db`, which git ignores. Back it up; to start again, stop the server and move it away, along with any `seedplan.db-wal` and `seedplan.db-shm` beside it.

## Settings
Everything here is changed in the app, on the **Settings** tab. You don't need to edit any files, and changes take effect without a restart.

| Section | What you can set |
|---|---|
| **Frost dates** | Your own typical last spring and first fall dates, for light frost at 32°F and hard freeze at 28°F. Leave a date blank to use the weather history; **Reset to history** clears them all. Only the typical date moves; the year-to-year spread still comes from the history. |
| **Frost tonight** (under Frost dates) | Phone alerts for [frost tonight](#frost-tonight), on or off. |
| **Plant-out** | When nights are mild enough for tomatoes, squash, beans and other tender crops: what counts as a cold night (below 48°F for at least 4 hours), how many are allowed in a week (1), and the temperature that always means wait (38°F). |
| **Weather station** | Receiving data from an Ecowitt gateway on or off, the receiver's port (8788), the soil temperature and soil moisture channels, and pairing. [Details](#weather-station-ecowitt) |
| **Grow tent** | Monitoring on or off, the tent's name, which sensor readings to use, the limits for temperature, humidity, light and VPD, and how long a problem lasts before an alert and between reminders. [Details](#grow-tent) |
| **Phone alerts** (under Grow tent) | ntfy or Pushover, with a test button. [Details](#phone-alerts) |
| **Gateway monitor** | The gateway's IP address (blank turns the monitor off), phone alerts for sensors and dry beds, and your own names for sensors. [Details](#gateway-monitor) |
| **Apple Home** | Publishing to Apple Home on or off, the bridge's port (51827), whether alerts are published, the setup code, and resetting the pairing. [Details](#apple-home-homekit) |
| **Beds** | Add, rename and delete beds, choose the soil sensors in each, and set the moisture level that triggers an alert (20%; blank for none). [Details](#your-yard-and-beds) |
| **AI provider** | Anthropic or an OpenAI-compatible service, the model, its address and your API key. [Details](#ai-features-and-choosing-the-provider) |
| **Location** | Search for a town or ZIP code, or enter the name, coordinates and time zone yourself. |
| **Login** (only on a copy that asks for one) | Password, passkeys, access tokens and signed-in browsers. [Details](#login) |

Numbers in parentheses are the defaults. Some things are set elsewhere:
- **Irrigation** zones, rules and modes, and the valve gateway, are on the **Irrigation** tab.
- **Plant data**, such as days to maturity and temperatures, is under **Plant profiles**.
- A few options for servers and scripts are [environment variables](docs/deploying.md#environment-variables).

## Garden map
- **Canvases:** make as many as you like (for example Front yard, Backyard), each with its own width and depth. Lengths can be typed as `40`, `12.5` (feet), `12' 6"` or `6"`.
- **Drawing:** rectangle, ellipse, polygon (click each corner) and freehand. A freehand outline closes and smooths itself into a shape whose points you can edit; **Edit points** does the same for rectangles and ellipses. Each shape has a kind (area, bed, house, path, patio, tree, other) and a name.
- **Editing:** click to select, shift-click or drag a box for several, drag to move, drag handles to resize (shift keeps proportions), or type position and size in the side panel. A new shape drawn around others goes behind them.
- **Groups:** select two or more objects and **Group** them to move and resize them as one. Groups can be nested; **Ungroup** gives back the original objects. Double-click a group to edit inside it.
- **Beds:** a shape of kind *bed* can create, or link to, one of the named beds under Settings → Beds, so it shows that bed's soil moisture and temperature. Deleting the shape keeps the bed and its sensors.
- **Saving** is automatic, with undo and redo. If the same canvas was changed in another tab or device, the app asks you to reload it instead of overwriting.
- **Keys:** V select, R rectangle, E ellipse, P polygon, F freehand, H pan; arrows nudge (shift: 1 ft); ⌘G / ⇧⌘G group and ungroup; ⌘D duplicate; ⌘Z / ⇧⌘Z undo and redo; `[` `]` send back and bring forward; ⌫ delete; Esc backs out. Scroll pans; ⌘-scroll or pinch zooms.
- **Plantings:** select a bed and **Add planting**. Pick a packet from the seed inventory, or name any other plant (starts, garlic, fruit trees), optionally borrowing a plant profile for dates and spacing. Drag on the map inside the bed to place the patch, or type its position and size, then **Save to map** at the foot of the panel. To change a planting later, click it on the map (or **Edit** in the bed's list): drag the patch to move it or its handles to resize it, then **Save changes**. A planting stays within its bed, and dragging a planting without clicking it first still moves the whole bed.
  - *Fit:* the number of plants is the patch on a square grid at the spacing, which you can change; it is compared with what's left in the packet ("unknown" if the packet has no count).
  - *Dates:* suggested from the plant's planting windows; clear-out is days to maturity plus harvest length (14 days assumed when that isn't known), cut short when the season ends. A date outside a window is allowed, with a warning and the window's reasons. If weather data is unavailable you enter dates yourself.
  - *Clashes:* two plantings wanting the same ground at the same time are flagged, as is a patch left outside its bed.
- **Sun:** set how much sun each bed gets (full sun, part sun, part shade, shade). A plant whose profile needs more is flagged; a bed left unset gives no sun warnings. Shadows aren't calculated.
- **Rotation:** planting the same botanical family on ground that held it within the previous 3 years is flagged, going by the plantings recorded on that bed's shape (a bed deleted and redrawn starts fresh). The family comes from a bundled genus table applied to the profile's Latin name, or from **Plant family** on the profile; without either it says the family is unknown.
- **Companions:** pairs of plants that do well or badly together are listed on each plant's profile, where you can add, edit and remove them. **Suggest pairs (AI)** asks your AI provider about the plants placed on the map; its answers are marked unreviewed until you check them, and a pair you remove isn't suggested again. Patches within 3 ft of each other (in the same or neighbouring beds) that share time in the ground are flagged. No pairs are bundled.
- **Watering:** plantings that clash on watering are flagged, beds are ranked by watering fit, and each bed shows its water target for the week. See *How watering works* below.
- Each warning has a **Why**, naming where the facts came from.
- **Over time:** the date bar under the map shows what is in the ground on any day this year or next. Dashed patches are planned; solid ones have happened.
- **Tracking:** mark each step as it happens (started indoors, sown or planted, removed). When sowing you can have seeds subtracted from the packet; nothing is subtracted unless you tick the box. Removed plantings stay under *Past plantings*; **Delete** removes the record altogether.
- **Harvest log:** **Log harvest** on a planting records the date you picked and, if you like, how much. Each planting shows when its first harvest is expected by the plant profile and, once you have picked the same crop before (put in the same way, in the same half of the year), by your own record on that canvas. The first pick also starts the *finishing* stage for watering, in place of the estimate. The two predictions are shown side by side; your record doesn't change the planting calendar.
- **To do:** steps that are overdue or due within a month appear on the Planting plan under *In your garden*, with a button to mark them done and a link to the bed. Planned dates are marked with a diamond on the planting calendar.
- **Pest covers:** the to-do list says when to cover brassicas (cabbage maggot), carrots, parsnips, celery and parsley (carrot rust fly), and beets, chard and spinach (leafminer), and when a cover you marked as on can come off. Only plantings on the garden map count, and a plant needs a profile with a Latin name to be recognized. The dates are regional estimates: cabbage maggot's spring flight follows this year's warmth using a western Oregon model, the rest are usual dates for Oregon, southern British Columbia and the Pacific Northwest. Leafminer has no published end date, so its cover stays on until harvest.
- Deleting a bed shape that has plantings asks first and keeps the records, so Undo brings them back. Deleting a canvas deletes its plantings.
- **Phone and touch screens** can look around, tap for details and soil readings, and mark planting steps; drawing and adding plantings are done with a mouse.
- Canvases and plantings are stored in the database and included in `/api/export.json`.

## Frost tonight
The Home page warns when the coming night may hurt something in the ground (marked *In the ground* or *Harvesting* on the garden map), naming each plant and bed.
- **How cold:** the lowest hourly forecast from now until 10 am, less an allowance for clear, still skies, when leaves get colder than the air: 3.6°F under little cloud and almost no wind, 1.8°F when partly clear with a light wind, 0.5°F otherwise. If cloud or wind isn't forecast, nothing is taken off and the warning says so.
- **What it hurts:** damage is taken to start at about 32°F for tender plants, 28°F half-hardy, 24°F hardy and 15°F very hardy. Within 3°F of that is shown as *close*. These are rules of thumb; seedlings and new transplants stand less.
- Plants without a profile are listed as not judged, and if there is no current forecast the page says frost can't be checked.
- **Phone alert:** one a night, between 8 am and 10 pm, through your [phone alert service](#phone-alerts); a second goes out only if a near miss turns into frost. Switch it off under **Settings → Frost dates**.

## How watering works
Plant profiles say how each plant wants to be watered. The garden map uses that to warn about clashes, suggest beds and set each bed's target, and the Irrigation tab uses it to suggest valve rules.

### Watering needs
Each plant profile can describe three stages: **establishing** (germinating or just transplanted, 21 days unless set), **growing** and **finishing** (harvest, or drying off). Each stage has an amount (low about 0.5 in/week, moderate about 1, high about 1.5, or your own figure) and a rhythm (frequent and light, or infrequent and deep). Finishing can also be *stop watering*, from 14 days before clear-out unless set.

- **Where figures come from:** the built-in crops, and a bundled table (`apps/server/data/water.json`) for other common ones such as tomato and pepper. The table only fills profiles that exist and have no need yet, when the server starts, so it needs no AI key and leaves your edits alone.
- **How solid they are:** each need is marked *sourced* (with its references), *estimate*, *AI* or *yours*; editing one makes it yours. *Sourced* means a page supports the main guidance, not every setting. Some rhythms are judged from rooting depth, establishing needs are judgement calls throughout, and each crop's notes say what was judged. Many sources are from Utah, which is drier than Seattle.
- **AI:** new plants get a need when enriched, and **Fill missing watering needs (AI)** fills profiles that have none.
- A planting with no plant profile has no watering need.

### Clashes and bed suggestions
Plantings in the same bed are compared stage by stage, from today on. Each warning gives the dates and has a **Why**. Nothing blocks saving.

| Situation | What you see |
|---|---|
| Low against high, a different amount *and* rhythm, or any watering against *stop watering* | Red **conflict** |
| One step apart in amount, or only the rhythm differs | Amber **caution** |
| Either plant is still establishing | A note to hand-water the new patch |
| A neighbour's need is unknown | A note that it isn't compared |

While you add a planting, **Beds by watering fit** lists the canvas's beds best first (matches, empty, unknown, caution, conflict), with sun, rotation and companion warnings alongside; **Use** moves the planting there.

- Only beds on the current canvas are ranked, and space isn't considered: a full bed can still show *Watering matches*.
- Stage dates are estimates: establishing from going in, finishing from the expected first harvest (or the dry-off days before clear-out).
- Amounts are compared by class, so 1 and 1.25 in/week in the same class count as the same.

### Water this week
A bed's panel gives the inches still to give, with approximate gallons:

1. The thirstiest established planting sets the starting figure. Establishing patches set it only when nothing else in the bed is established.
2. It is scaled by the last 7 days' evapotranspiration against a typical July or August week at your location (Open-Meteo, past 5 years).
3. The last 7 days' rain is taken off, never going below zero.
4. If the bed has a drip layout and belongs to an irrigation zone, what Seedplan's own valve runs gave over the same days is taken off too. Runs it couldn't confirm, hand-watering and watering from another app aren't counted.

Establishing patches are listed for hand-watering, and plants wanting less are named. Give a bed its **drip layout** (emitter spacing, line spacing, gallons per hour per emitter) to see run time: three runs a week for frequent watering, one for deep. The layout is entered on a computer; phones show it read-only.

- Only plantings marked as sown or planted count; planned ones that are due are listed as not counted.
- All rain and drip water is assumed to reach the roots, so treat the minutes as a starting point. Heavy rain counts in full.
- In cool, wet weather the target can read zero.
- Nothing here touches the valve.

### Suggested zone rules
On the Irrigation tab, tick the beds a zone waters under **Edit zone** (a bed can belong to only one zone). The zone then suggests three rules, with a **Why**. Nothing changes until you press **Apply suggestion** and confirm.

- **Which planting leads:** the thirstiest established planting in the linked beds. As above, only plantings marked as sown or planted count, and a bed needs its drip layout to be included.
- **Water below (soil moisture) and wait between runs:**

  | Leading need | Frequent and light | Infrequent and deep |
  |---|---|---|
  | High | 35% | 30% |
  | Moderate | 30% | 25% |
  | Low | 22% | 18% |
  | Wait between runs | 48 hours | 120 hours |

  These are judgement calls, **not calibrated to your soil or sensors**. Watch a few days of readings before trusting them in automatic mode.
- **Run length:** the weekly need in a typical summer week, at the drip rate, split into the weekly runs. It isn't adjusted for this week's weather, which is left to the moisture trigger and the rain and freeze checks. A run longer than the zone allows is held to its limit, and the share of the weekly need that covers is shown.
- **Several beds on one valve:** the run suits the bed needing longest, and beds that would get more than needed are named.
- **Drying off:** you're warned to stop watering a bed whose leading crop is drying off.
- **What doesn't change:** only those three rules are applied; mode, test-run confirmation and safety limits stay as they are. A zone doesn't follow later changes in plantings or growth stage, so check back and apply again.

## How the weather data works
- **Forecast:** an *average of four models* (ECMWF, ICON, GEM, GFS) from Open-Meteo, per day over the models that cover it (ICON ≈ 7 days, GEM ≈ 10, others 16). Open-Meteo's default "best match" is effectively GFS alone here and ran several °F cooler than other models and NWS. It is still a ~11 km grid forecast, so it can differ from a downtown or hillside spot by a few °F.
- **History & frost dates:** 10 years of ERA5 reanalysis (~9 km grid) → day-of-year normals, last-spring / first-fall frost dates at 32°F (light) and 28°F (hard) with early/median/late (1-in-10 / median / 9-in-10) dates. Backyard frost can come earlier or later, especially in low spots.
- **Refinement:** the forecast is mapped into ERA5's frame using the last ~2 weeks of model-vs-ERA5 differences (capped), trusted fully for 7 days, faded to climate by day 16, and then climate normals shifted by the recent anomaly (decaying over ~10 days) out to a year. Each day carries an uncertainty (±σ). This "refined" series is what the planner uses.
- **Caching:** forecast 1 hour, recent ERA5 6 hours, yearly history 1 year (in the `http_cache` table). If Open-Meteo is unreachable a stale copy is used.

**Weekly averages** (Weather & climate): high, low, mean, soil temperature, daily light integral (DLI) and day length for each week, for the typical year and for this year so far. Weeks count from Jan 1. DLI is estimated from ERA5 solar radiation (MJ/m² × 2.04) for open, level ground, so a shaded bed gets less. Day length is shown both sunrise to sunset and with civil twilight. This year's figures are ERA5 too, so they compare like with like; they run a few days behind. If your station has a light sensor (e.g. WS69), each day's DLI is added up from its readings and kept for good (days covering under 22 hours are left out), and appears as **Your DLI** once a week has 5 such days. Light does not yet affect planting dates (see `docs/light-temperature-daylength.md`).

**Chill hours** (Weather & climate): the number of hours from 32°F to 45°F since October 1, for comparing with the chill requirement on a fruit tree's or berry's label. The season runs to March 31; from April to September the page shows the one that just ended. The running total covers whole days up to yesterday and is charted against the past 10 seasons (median, lowest and highest). Each hour uses your station's temperature if it has one, otherwise ERA5, or the forecast models for the last few days that ERA5 lacks. The comparison with a typical season leaves your station out, so like is compared with like. This is the simple 32–45°F count, not the Utah or Dynamic (chill portions) model, and it does not affect planting dates.

## How planting windows are chosen
Rules of thumb applied to the plant profile and the refined weather (in `packages/core/src/planner.ts`). You can adjust the frost dates and the plant-out rule under [Settings](#settings), and each plant's own figures under *Plant profiles*:
- **Warm-season (frost-tender) crops:** not before ~90% of years are past the last 32°F frost *and* soil is warm enough (direct sow: germination minimum − 5°F, "best from" the minimum; transplants: minimum − 10°F) *and* the nights around the date are mild enough, by the rule under **Settings → Plant-out**. Must reach maturity plus 14 days of harvest before the season ends (the median first frost, or earlier if 7-day average highs fall below the crop's minimum growing temperature; crops with a minimum of 60°F or more use at least 65°F, because they stop ripening).
- **Cool-season spring crops:** start 2–6 weeks before the median last frost depending on hardiness, but no transplanting or direct sowing until the 7-day average high reaches 45°F and soil reaches 42°F (or, if higher, the germination minimum when direct sowing, or 10°F below it when transplanting); end in time to mature before highs exceed the crop's limit. If highs never get that far, planting stops by June 30, or earlier if the fall window opens or the crop couldn't mature before growth ends. Crops marked as growing through summer can be planted until the fall window opens.
- **Fall crops:** work backwards from when growth effectively stops — daylight under 10 hours (early November at your latitude), highs below the crop's minimum, or the hard-freeze date for half-hardy crops — minus days to maturity plus a slower-fall-growth allowance. Overwintering greens only need ~75% of full size before winter.
- **Plant by (long-season crops):** crops that never get too hot to grow but need 100+ days (e.g. celeriac) can set a latest planting date (`plantBy`, "MM-DD") in their profile; without it, spring planting stops by June 30, or earlier if they couldn't mature before growth ends. An explicit `plantBy` overrides the heat limit and the June 30 stop; `plantByFall` does the same for the computed fall date.
- **Plant-by dates:** the plant profile shows one line per planting season (the last date to direct sow or transplant, and to start seeds indoors), computed from the profile as edited and your climate. The Planting plan lists them for the next 3, 6 or 12 months and flags any seed-start or planting date within 21 days (on the page only; no phone alert).
- **Overwintering crops** (e.g. purple sprouting broccoli, 150+ days): planted mid-summer for a late-winter harvest.
- **Start indoors** = the transplant window shifted back by the crop's weeks indoors plus 7 days of hardening off. Windows under 2 weeks are flagged "tight". Succession-sowing crops show a repeat interval.
- **Harvest window** = planting window + days to maturity (first picks) through the plant's **harvest length** (how long one planting keeps producing). It only covers plantings that can still happen (a closed planting window gives no harvest; an open one counts from today). Tender crops stop at the end of the season, and heat-sensitive spring crops stop when highs pass their limit. Without a harvest length, only first-pick dates are shown.
- Windows are computed for this year and next; closed windows are hidden unless you tick "include closed".
- **On the Planting plan:** the calendar lists a seed when its start-indoors, transplant or direct-sow window overlaps the period you choose. The to-do list leaves out empty packets, assumes ideal warmth and light for seeds started indoors, and checks the forecast for those sown outdoors.

## Plant data
All 20 starter seeds have curated crop and variety profiles with reference links; everything starts as **unreviewed** until you check it in *Plant profiles* ("Mark reviewed" or save). **Harvest length** (days one planting keeps producing) is stored per crop, with variety overrides where a variety differs (e.g. Aspabroc, Purple Sprouting). Each value is tagged *sourced* (a published figure, with reference links), *estimate* (a judgement call where no number was found — e.g. cabbage, napa, kale, miner's lettuce, perilla, mizuna, shallots, spinach, tatsoi), *AI estimate* or *yours*; edit it in *Plant profiles*. Plants without one — your own profiles, or older ones — can be filled by **Fill missing harvest lengths (AI)** on that page, and **Enrich** includes it for new plants; AI values are marked as such. Edits are never overwritten when the bundled data reloads; "Restore curated defaults" discards them. Temperatures are °F, lengths inches.

## Adding seeds
- **Import CSV** (same columns as your export: Plant, Plant Type, Variety, Packet Type, Supplier, Remaining/Initial Quantity, Expiration date, Purchase date). Matching is on Plant + Variety + Supplier; it previews first, adds new packets and updates quantities/dates, **never deletes**, and blank cells don't overwrite existing values. Re-importing the same file changes nothing.
- **+ Add seed** or edit any row; **Export CSV** any time.
- A seed whose plant has no profile shows **needs data** → press **Enrich** (AI fills it in as *AI / unreviewed*) or create a profile under *Plant profiles*.
- Packets 3 or more years past the date entered get a note such as "3+ years past the date entered" when you open the seed to edit it (seed fades gradually, so it's only a nudge).

## Adding seeds from packet photos
Put photos in a folder **in pairs — packet front, then packet back** (next packet's front, back, …) and run:
```bash
npm run packets -- ~/Pictures/packets            # read each pair and add it to the database
npm run packets -- ~/Pictures/packets --dry-run  # preview what would be added, save nothing
npm run packets -- ~/Pictures/packets --sort time  # pair by file time instead of filename
```
- **Order matters:** images are paired by filename in natural order (`IMG_2` before `IMG_10`), or by modification time with `--sort time`. Dotfiles (`.DS_Store`, `._*`) and non-images are ignored; an odd leftover image is skipped. The model also checks that front and back are the same packet and skips a pair that isn't.
- **What it saves:** the seed row (plant, variety, supplier, notes with weight/price/lot/traits, expiration — a printed date, else "Packed for 2026" becomes Dec 2026 — and a seed count if printed) and, from the packet's own text, a **variety record**: days to maturity, soil temperature, sowing depth, spacing, frost tolerance, description. If the plant has no profile yet it creates one with the AI provider (marked *AI / unreviewed*). Packet-derived data is marked unreviewed too.
- **Safe to re-run:** a seed already in the inventory (same plant + variety + supplier) is reported as "already there" and left alone. For an existing variety only *missing* values are filled in; yours are never overwritten. Plant and supplier names are matched to the spellings already in your inventory.
- **Needs a model that reads images**, set up as in [AI features](#ai-features-and-choosing-the-provider). Photos are sent to that provider. If it isn't set up, the script stops with a message after the first pair.
- **Photos:** JPEG, PNG, WebP, GIF; on a Mac, HEIC and large photos are converted/shrunk automatically (`sips`). Elsewhere, export JPEGs under 5 MB.
- **Which database:** it talks to a running Seedplan API — `http://localhost:8787` by default (`--api` or `SEEDPLAN_API` to change). If Seedplan runs on a server behind nginx, tunnel to its API (nginx's default 1 MB upload limit is too small for photos), then point the script at the tunnel:
  ```bash
  ssh -N -L 8789:127.0.0.1:8787 you@your-server.local     # leave running in another terminal
  npm run packets -- ~/Pictures/packets --api http://localhost:8789
  ```
  A deployed Seedplan also needs an access token: create one that can add seed packets under **Settings → Login**, and set `SEEDPLAN_TOKEN` to it.
- The same reader is available as `POST /api/packets/ingest` (1–3 base64 images, optional `dryRun`) for a future in-app "scan packet" button.

## Grow tent
Monitors an indoor tent and alerts you (in the app and on your phone) when something goes wrong. Set it up under **Settings → Grow tent**.
- **Rules (all adjustable):** temperature **below 50°F** or humidity **below 40%** for at least 5 minutes (ignores blips; clears only after a small margin, +2°F / +3%, so it doesn't flap); **less than 10 hours of light in the trailing 24 hours** (meant to catch the lights failing — it fires roughly 6 hours after a 16-hour lighting schedule stops, and only once a full day of readings exists); **vapor pressure deficit (VPD)** outside the range for the plant stage (see below), and **no readings for 20 minutes** (sensor offline — so silence never looks like "all fine"). An unresolved alert repeats every 6 hours and sends an "all clear" when fixed. Readings are kept 60 days.
- **VPD (vapor pressure deficit)** is computed from temperature and humidity (Tetens saturation pressure; kPa) and shown with a target band on the Grow tent tab. It tells you how hard the air is pulling water from leaves: too low (humid/cool) invites mold and slow growth, too high (dry/warm) stresses plants. Pick the tent's use under Settings: *Seedlings & cuttings* 0.4–0.8 kPa, *Vegetative growth* 0.8–1.2, *Flowering & fruiting* 1.2–1.6 (the widely quoted ranges, e.g. Trimleaf and Toledo Indoor Garden), or *Citrus, overwintering indoors* 0.7–1.4 — **my own derivation** from Maryland Extension's advice of about 50–60% humidity at 65–75°F, since I found no published citrus VPD range. Choose *Custom* to set your own. VPD must stay out of range 30 minutes before alerting (it drifts slowly) and clears with a 0.05 kPa margin. If a low-humidity or low-temperature alert is already active you won't get a second VPD alert for the same problem; if VPD is still off after it clears, it alerts on its own. The default leaf offset of 0 gives "air VPD", which is what most meters show; a canopy that runs a few °F cooler than the air can be modelled with a negative offset. With an offset set, VPD becomes **leaf VPD** (leaf saturation pressure minus the air's actual vapor pressure, as in [Pulse Grow's guide](https://pulsegrow.com/blogs/learn/vpd)): alerts and the target band use it, and the Grow tent tile and charts show air VPD alongside. The offset is an assumption unless you measure leaf temperature with an infrared thermometer, and changing it also redraws past readings. A sensor that reports temperature and humidity separately is paired with the other reading if it's under 15 minutes old. VPD alerts can be turned off in Settings.
- **VPD charts:** the Grow tent tab plots VPD twice: the **last 24 hours as 15-minute values** and the **last 30 days as 2-hour values** (average per period with the lowest–highest reading shaded, your target band, out-of-range points in red, gaps where the sensor was silent). VPD is calculated per reading and then averaged. Nothing extra is collected: both are built from the stored readings (also `GET /api/tent/vpd?range=24h` or `30d`).
- **Light hours** = time the light reading is at or above the "lights ON when light ≥" value. Use a lux/radiation reading, or an on/off value (1/0) from a smart plug on the lights. A gap in readings never counts as lit.
- **Sensors:** (1) *Ecowitt gateway* — choose the report fields in Settings (the list shows what your gateway is sending right now, e.g. `temp1f` / `humidity1` for a multi-channel temperature-humidity sensor). They arrive through the weather-station receiver, so that must be enabled and paired. Temperature must be °F. (2) *Anything else* can POST readings: `POST /api/tent/readings` with JSON like `{"tempF": 68, "humidity": 55, "lightOn": true}` (any of `tempF`, `humidity`, `light`, `lightOn`) — from Home Assistant, an ESP32, an iPhone Shortcut, etc. **Apple Home/HomeKit has no web API**, so HomeKit sensors need a bridge such as Home Assistant (HomeKit Controller or Matter) forwarding readings to that endpoint. Ecowitt has no indoor light sensor that I know of; a smart plug on the lights, or a separate lux sensor posting `light`, covers it.
- The checks run every minute on the server (and on every reading), so alerts don't depend on having the page open.

### Phone alerts
Grow tent, frost, gateway and bed alerts all go to your phone through one service, set up under **Settings → Grow tent → Phone alerts**. Tick *Monitor my grow tent* to see it, even if you only want the other alerts.
- **Service:** [ntfy](https://ntfy.sh) (install the app, subscribe to a hard-to-guess topic; free) or [Pushover](https://pushover.net). Use **Save & send test** to check.
- Topics and keys are write-only (never shown again) and stored only in the local database. Changing the ntfy server removes the saved topic, so enter it again.
- **Your own ntfy server** needs `https://`, unless it's on this computer, your home network or Tailscale.
- If a grow tent, gateway or bed alert fails to send, it's tried again after 5 minutes instead of being lost. Grow tent alerts always show in the app regardless.

## Irrigation (soil-moisture watering with an Ecowitt valve)
The **Irrigation** tab tells you when a zone needs water and, only if you opt in, opens a timed valve for you. It needs an Ecowitt gateway with IoT support (GW1200, GW2000, GW3000), a WFC01/WFC02 valve paired to it, and WH51 soil-moisture sensors feeding Seedplan's weather-station receiver.
- **Suggested rules:** a zone linked to beds on the garden map suggests its moisture trigger, run length and wait between runs. See [Suggested zone rules](#suggested-zone-rules).
- **Zones:** each zone links a valve to one or more moisture channels and has its own rules: water below X% moisture, run length, longest run, max minutes per day, hours between runs, a local-time watering window (default 05:00–09:00), skip if rain ≥ 0.1″ is forecast for today/tomorrow or already fell, and skip if it could freeze (default ≤ 34°F). Moisture readings older than 30 minutes are ignored. Defaults are conservative starting points, not horticultural advice — watch your readings for a few days, then tune.
- **Modes:** *Off*; *Advice only* (default: shows "needs water" and why, logs one suggestion a day, never touches the valve); *Automatic* (starts timed runs).
- **Locked until you've tested:** *Automatic* can't be selected until you've pressed **Water now** for a minute or two, watched **at the valve** as it opened and closed by itself, and confirmed on the page.
- **Safety, enforced in the server (not just the screen):** every run is *timed* so the valve closes itself (Seedplan never sends "stay on"); no run longer than 120 min and no more than 240 min per zone per day, whatever the settings; one run per zone at a time; manual runs need an explicit confirmation; after each run a watchdog reads the valve and sends a stop if it's still open (and pauses automation with an alert if it ignores that); stale/missing data, rain, freezing, cooldown and daily-cap block automatic runs; three failures in a row pause automation; nothing is retried in a loop.
- **The gateway API is unofficial.** The request format (`/get_iot_device_list`, `/parse_quick_cmd_iot` with `quick_run` in minutes and `quick_stop`) follows the community project [ecowitt-controller](https://github.com/mplogas/ecowitt-controller) (MIT), whose notes say it was verified on real WFC01/WFC02 hardware. It has **not** been tried against a real gateway from Seedplan yet — that is what the supervised test run is for. A firmware update could change it. The gateway address must be a local one (192.168.x.x, 10.x, 172.16–31.x or `.local`), written in the usual way, and can't be this computer. Its optional password is stored in the local database and never sent back to the browser.
- **Run it on one machine only.** If two computers run Seedplan with the same gateway configured and automatic mode on, both would try to water. Enable automation on exactly one.
- Drip lines need a filter and pressure regulator, and the WFC01's flow range must suit your layout; Seedplan doesn't check that.

## AI features and choosing the provider
An LLM is optional. These features use one:
- **Enrich** (Seed inventory, on a seed marked *needs data*): fills in a crop or variety profile. Needs a text model.
- **Fill missing harvest lengths (AI)** (Plant profiles): looks up harvest length for plants without one. Needs a text model.
- **Fill missing watering needs (AI)** (Plant profiles): does the same for [watering needs](#watering-needs). Needs a text model.
- **Suggest pairs (AI)** (companions, under Plant profiles): suggests which plants on your garden map do well or badly together. Needs a text model.
- **Packet photo import** (`npm run packets`, `POST /api/packets/ingest`): reads packet photos, and may look up a new plant's profile too. Needs a vision-capable model.

**Save & test** in Settings also calls the model, to check the connection. Everything else (planting plan, weather, grow tent, irrigation, weather station, gateway monitor, CSV import/export, editing by hand) works without one, and data a model already filled in stays usable.

Choose the provider, model and API key under **Settings → AI provider**, then press **Save & test**.
- **OpenAI-compatible** covers Ollama, LM Studio, llama.cpp, vLLM, OpenRouter, hosted Hermes and others. Enter its address, such as `http://localhost:11434/v1`. Servers on `localhost` need no key. Plain `http://` works only for this computer, your home network (a private address, a one-word name, or one ending in `.local`, `.lan`, `.home`, `.internal` or `.home.arpa`) and Tailscale; anything else needs `https://`.
- If you'd rather not save a key in Settings, put it in an [environment variable](docs/deploying.md#environment-variables): `ANTHROPIC_API_KEY`, or `OPENAI_API_KEY` for an OpenAI-compatible service. To use a different variable name, set the provider, address and `apiKeyEnv` in `config.json`. A name entered only under **Advanced** isn't read, so that Settings can't be used to send some other secret on your computer to an outside address.
- A key saved in Settings lives only in the local database, is never sent back to the browser, and is deleted if you change the provider or endpoint without re-entering it.
- Replies are validated against the profile schema (one automatic retry); `<think>` blocks and code fences are tolerated. A Claude subscription (e.g. Pro) does not include API access; an Anthropic API key is separate and pay-per-use.

## Weather station (Ecowitt)
Optional. An Ecowitt gateway (GW1100, GW2000, …) can push your **yard's real readings** to the app over your home network — no cloud account, no subscription. Set it up under **Settings → Weather station**:
1. Tick *Receive data from my station*, pick the channel of your soil-temperature probe (WN34) and optionally a soil-moisture sensor (WH51), and Save. This opens a receiver (default port **8788**).
2. In the Ecowitt app (WS View Plus): your gateway → *Weather Services* → *Customized* (menu names vary): Protocol **Ecowitt**, Server = your computer's address (shown in Settings), Path `/data/report/`, Port `8788`, interval 60 s.
3. The gateway appears in Settings within a minute — press **Pair this gateway** (or type its PASSKEY).

What it does with the data:
- **Weather tab → "Your yard":** live temperature, humidity, wind, rain, soil temperature/moisture; a warning if reports stop for 15+ minutes; the last days' lows/highs; and the frost your station actually recorded this year.
- **Measured soil wins:** once the soil-temperature channel is reporting, its readings outrank the forecast and history at once (no 7-day wait). Past days use the probe's daily means; today is its 24-hour mean; the next 7 days keep the forecast's day-to-day trend but start from your reading, and the difference then fades out. If the probe is silent for 6 hours, the outlook falls back to the forecast.
- **Prediction log:** once a day, while the probe is reporting, the soil forecast for the next 30 days is saved, both as modelled and as corrected to the probe. `/api/soil-accuracy` compares them with the probe's daily means for days it covered in full. Nothing adjusts the forecast from this yet.
- **Forecast correction:** once there are 7 *full* days of station data, the forecast is corrected to your yard (station − model), so lows/highs/soil in the outlook reflect your garden. Until then it's corrected to the ERA5 history. This wait doesn't apply to measured soil temperature, which counts at once, as above.
- **Frost log:** after a full year, you can enter the recorded dates as your own.
- Raw readings are kept 14 days; daily summaries (low/high, soil mean/min/max, moisture, rain) are kept indefinitely. Full days need ≥ 20 hours of coverage. Daily summaries use the channels selected when the reading arrived.

Security: the receiver runs on its **own port** and accepts only the paired gateway's PASSKEY (an identifier, not a secret — anyone on your network who sniffs it could send fake readings, so keep it on your home LAN). It can only store weather readings. The receiver starts only while the setting is on. Only the default Ecowitt (imperial: °F, inches, mph) protocol is supported — not the Wunderground-style GET upload.

## Your yard and beds
The top of **Weather & climate** has two sections:
- **General conditions:** air temperature, rain today, rain over the last 7 days (today included), wind and hours of light. Each says where its number came from: your station when it measures it, otherwise the forecast model. Rain only comes from your gauge when it covers all seven days. Hours of light is today's sunrise-to-sunset time (calculated from your latitude), with the forecast sunshine under it.
- **Beds:** one row per bed with soil moisture and soil temperature, each with the sensor's name underneath. A silent sensor's last value is greyed out. Beds with no sensor are listed on one line. They're grouped into front yard and backyard (side by side on a wide screen) from the words "front" and "back" in their names.

Add beds under **Settings → Beds** and tick the soil sensors in each (a sensor is in one bed). Moisture comes from a WH51, soil temperature from a WN34 (not yet tried on real hardware; a WH52 isn't supported yet). Readings come from the gateway monitor, so set that up first.

Each bed has a low-moisture level (default 20%, blank for none). After 30 minutes below it you get an alert such as "Soil moisture in Front Yard Tomato is low", then a daily reminder, and an all-clear once it's 3 points above the level. This needs **Send phone alerts** on under Gateway monitor. A sensor's silent, battery and signal alerts name its bed too.

## Gateway monitor
A separate, view-only page showing the Ecowitt gateway and every sensor registered on it: readings, battery, signal, when each was last heard, the gateway's built-in sensor, uptime and firmware. When deployed as in [docs/deploying.md](docs/deploying.md), it is at `/seedplan/monitor/`. On your own computer, run `npm run dev:monitor` while Seedplan is running and open <http://localhost:5174>.

- **Set up:** Seedplan → Settings → Gateway monitor → enter the gateway's LAN IP address. The server then reads it every minute over the gateway's local API. It only sends GET requests, and keeps only the fields it shows (some responses contain Wi-Fi and access-point passwords, which are never stored or returned).
- **Soil moisture ranges:** a soil sensor's card shows where its reading falls: Dry (under 20%), Getting dry (20–29%), Moist (30–50%), Very moist (51–60%), Wet (over 60%). These are a rule of thumb, not an Ecowitt or horticultural standard, and are only labels. Low-moisture alerts use each bed's [own level](#your-yard-and-beds), which also starts at 20% but can be changed.
- **Alerts** use your [phone alert service](#phone-alerts): gateway not answering or sensor silent (after 10 minutes), low battery (5 minutes), weak signal of 1 bar or less (30 minutes). Reminders repeat until fixed (6 or 24 hours), with an all-clear. If the grow tent watches the same sensor, you'll get both its "Sensor offline" alert and this one.
- A sensor removed from the gateway stays listed as silent until you press **Forget it** in Settings.
- **Friendly names:** under Settings → Gateway monitor → Sensor names, give a sensor your own name. It's used on the monitor, in its alerts, and on the Grow tent, Irrigation and Weather & Climate pages; the gateway's name, model and ID stay visible on the monitor. Names are stored in Seedplan only (nothing changes on the gateway) and are tied to the sensor's ID. The other pages can match WN31, WH51 and WN34 sensors to their readings.
- **What's confirmed:** a GW3000B (firmware V1.2.1) with a WN31 and a WH51 soil moisture sensor. The WH51's battery is judged by its voltage: low at 1.2 V or less, recovered above 1.3 V (our own thresholds; Ecowitt doesn't publish one that we found). Readings and battery levels from other sensor types haven't been checked against real hardware (their battery value is shown as-is and never alerts), nor has exactly how the gateway reports a sensor that stops transmitting.

## Grow tent in the Mac menu bar
`apps/tent-mac` is a small Mac app that shows the tent's temperature, humidity and VPD in the menu bar, e.g. `72° 59% 0.92 kPa`. It reads `/api/tent` from Seedplan every minute and changes nothing there. Click it for the time of the reading, active alerts and the last 24 hours of VPD against your target range.

Needs macOS 15 or later on Apple silicon, and Xcode to build (tried only on macOS 27.3). Build it, install it in `/Applications` and open it:
```bash
apps/tent-mac/build.sh --install
```
- **Allow local network access** when macOS asks, or it can't reach your server.
- **Settings** (in the panel): open at login, and Seedplan's address (default `http://localhost:8787/`; for a server, something like `http://your-server.local/seedplan/`). A server also needs an access token that can read the grow tent, from Seedplan's **Settings → Login**; it's kept in your Mac's keychain.
- **Icon:** a green leaf is normal, an orange triangle means Seedplan has an active tent alert, and a gray crossed-out Wi-Fi symbol means the reading is out of date (older than the tent's *sensor offline* time, because the sensor is silent or Seedplan can't be reached).
- **Signing:** ad hoc, so it needs no Apple developer account but only suits the Mac it was built on.
- **Why not a Live Activity:** macOS ends those after 8 hours, and an app can only start another while it has a window open.

## Apple Home (HomeKit)
Seedplan can act as a HomeKit bridge, so the Home app shows your readings. It is **read-only**: nothing, including irrigation, can be switched from Home, Siri or an automation. Neither the Ecowitt gateway nor its settings change.

| Published | In the Home app |
|---|---|
| Grow tent temperature and humidity | Temperature and humidity sensors (WN31 low battery too) |
| Each WH51 soil sensor | A humidity sensor named "… soil" (the value is soil moisture), with low battery |
| Grow tent alerts, if **Also publish alerts** is on (low temperature, low humidity, VPD too low/high, not enough light, sensor offline) | One contact sensor each: **open** means the alert is on |
| Each bed with a low-moisture level, if **Also publish alerts** is on | A "… soil is dry" contact sensor (needs **Send phone alerts** on under Gateway monitor) |

Alerts are **off by default**, because HomeKit has no alert type and each one shows up in Home as a sensor of its own. Phone alerts through ntfy or Pushover don't depend on this switch.

VPD itself isn't shown: Apple's Home app has no sensor type for it. A value that's out of date shows as **No Response**.

- **Turn it on:** Settings → Apple Home → *Publish to Apple Home* → Save. Then on your iPhone, on the same network: Home → + → Add Accessory → More options → **Seedplan**, choose *Add Anyway* for the uncertified-accessory warning, and enter the code shown in Settings.
- **Away from home and automations** need a HomePod or Apple TV set up as a home hub. For a notification, open a contact sensor in Home and turn on its notifications.
- **Run it on one machine.** Pairing keys are kept in `apps/server/data/homekit/` (not in git; the database holds the bridge's identity and setup code). Losing either means pairing again.
- **Firewall (Linux with ufw):** the bridge listens on TCP 51827 (unless you change the port in Settings) and is found by mDNS (UDP 5353, via the system's Avahi). From your home network only (change the address range to match yours):
```bash
sudo ufw allow from 192.168.0.0/24 to any port 51827 proto tcp
```
```bash
sudo ufw allow from 192.168.0.0/24 to any port 5353 proto udp
```
- **Tested** by pairing a software HomeKit client with the bridge on a Mac.

## Login
There is one account: yours. `npm start` and `npm run dev:server` need no login. Started any other way, such as the service in [docs/deploying.md](docs/deploying.md), Seedplan always asks for one.
- **Password:** set it with `npm run password` on the computer Seedplan runs on, at least 12 characters. Run it again if you lose it.
- **Passkeys:** under **Settings → Login** you can add your fingerprint, face or device PIN. They need HTTPS and a host name.
- **Staying signed in:** 30 days after you last used it. Settings → Login lists the browsers signed in and can sign them out.
- **Confirming:** watering, irrigation settings, API keys and anything that controls a device or the login ask for your password or passkey again if you haven't given it in the last 10 minutes. Stopping or pausing watering never asks.
- **Access tokens** let the Mac app and `npm run packets` in without your password. Each can do one thing, is shown once, and can be removed at any time.

## Security notes
The API only accepts requests addressed to `localhost`/`127.0.0.1` and, for cross-origin calls, the web app and the gateway monitor (`http://localhost:5173` and `:5174`). If you serve it elsewhere, list the names people use in [`SEEDPLAN_ALLOWED_HOSTS`](docs/deploying.md#environment-variables). It listens on `127.0.0.1` only, so other computers reach it through a web server on the same machine. Without a login (`npm start`), it also refuses changes that a page on another site sends from your browser. Passwords are stored as scrypt hashes, and sessions and tokens as SHA-256 hashes. API keys saved in Settings are stored as they are in the database file, so keep it and its backups private. On macOS and Linux, Seedplan makes the file readable only by the account it runs as. References on plant profiles must be `http://` or `https://` links.

## Changing the code
How the code is organized, and the commands for working on it, are in [docs/development.md](docs/development.md).

## License
[MIT](LICENSE)
