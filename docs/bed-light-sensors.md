# Measuring light in beds: sensor notes

Status: idea only. Nothing is built in Seedplan yet. Prices are rough estimates and were not checked against current stock.

## Goal

Measure the amount and intensity of light in each bed, well enough to tell apart:

- 8 hours of shade
- 8 hours of sun
- 3 hours of shade and 5 hours of sun

The result would feed the bed's existing "Sun it gets" setting, shown as measured rather than set by hand.

## Sensor options

| Option | Cost | Notes |
|---|---|---|
| ESP32 or ESP8266 with a VEML7700 or TSL2591 lux chip | about $8-15 for the board and sensor | Preferred, with the VEML7700. It reads to about 120,000 lux with its gain set to minimum, enough for midday sun (around 100,000). The TSL2591 tops out near 88,000, so it can clip in full sun. |
| ESP32 with a BH1750 chip | about $5 | Cheapest. At default settings it tops out near 65k lux, below bright midday sun, so it needs a diffuser or reduced sensitivity. |
| Xiaomi Mi Flora-type Bluetooth plant sensor | about $10-15 | Ready-made, with battery. Reports lux with moisture and temperature. Accuracy at full sun is unknown, and it is not weatherproof. |
| Small solar cell as the sensor | about $3 | Current tracks sunlight closely over a wide range and never saturates. Crude. |

Avoid photoresistor (LDR) modules: nonlinear and they drift.

No Ecowitt light-only sensor that plugs into the gateway is known. Ecowitt weather stations measure solar radiation, but only at one point. A per-bed sensor would be a home-built node that posts readings to Seedplan over Wi-Fi.

## Telling sun from shade

- **Sample often.** Read every 10-60 seconds and post averages every few minutes, since passing clouds can mislead single readings. That gives a day-long timeline per bed.
- **Use a reference sensor in open sun.** A bed reading of 15k lux could be shade on a clear day or full sun under cloud. Compare each bed to the open-sky reading at the same moment. The Ecowitt station's solar-radiation reading could serve as the reference if the model has one. Otherwise use a second node in an open spot.
- **Count direct-sun hours per day.** An interval counts as direct sun when the bed reads close to the reference. Average the daily total over a week or two, then map to the bed's sun setting using the usual rules of thumb (adjustable):
  - Full sun: 6 or more hours
  - Part sun: 4-6 hours
  - Part shade: 2-4 hours
  - Shade: under 2 hours
- **Show the why.** Each bed would show a day timeline bar of sunny and shaded stretches, and advice would cite it as "measured".
- **Collect over a season.** Sun angle changes, so a December reading does not describe July.

## Daily light integral (DLI)

DLI is the total light plants can use in a day, in mol/m²/day. These sensors should be accurate enough for it if each node is calibrated once. The figures here are rough estimates, not tested on this hardware.

- **Conversion:** under natural light, PPFD (µmol/m²/s) is about lux ÷ 54. DLI is the sum over the day of PPFD × seconds between readings, ÷ 1,000,000.
- **Useful ranges:** roughly 12-17 for leafy greens and 20-30 for fruiting crops.

| Setup | Likely DLI error |
|---|---|
| Uncalibrated, with a diffuser dome | ±25% or worse |
| Calibrated against a known reference | about ±10-15% |
| Shade under leaves | worse, because leaves change the light's colour |

- **Calibrate with the dome on.** It blocks an unknown share of light, probably the largest error. Run the node in open sun for a few clear days and scale it to Open-Meteo's solar radiation for the location (DLI is roughly 2 × MJ/m²/day), or compare it with a borrowed PAR meter.
- **Reference:** unless your weather station measures solar radiation, an open-sun node is needed.
- **Grow tent:** the lux conversion above is for daylight. Grow lights need a factor for the particular lamp, and lux sensors are poor with red/blue LEDs.
- **Bright light:** the VEML7700 reads less accurately in strong sun and needs a correction formula there. ESPHome's notes say direct sun can still be well off after correction, so calibrate it. Range figures are from [Adafruit](https://learn.adafruit.com/adafruit-veml7700?view=all) (VEML7700) and ESPHome ([TSL2591](https://esphome.io/components/sensor/tsl2591/), [VEML7700](https://esphome.io/components/sensor/veml7700/)); quoted limits vary with the gain setting and datasheet revision.

## Option 1 in detail: ESP32 or ESP8266 with a VEML7700 or TSL2591

### Parts per node (about $15-25 with enclosure, dome and cables)

1. **Wi-Fi microcontroller board.** An ESP32 dev board (ESP32-DevKitC) or a Wemos/LOLIN D1 Mini for ESP8266. About $4-8 on Amazon or AliExpress, or $10-15 from Adafruit or SparkFun.
2. **Light sensor breakout board** (not a bare chip, to avoid fine soldering):
   - Adafruit VEML7700, about $5-7. The one to pick for full sun. Easiest, with a documented header and Stemma QT/Qwiic connector.
   - Adafruit TSL2591, about $7. Better in dim light, but can clip in midday sun.
   - Generic AliExpress copies are cheaper but vary in quality.
3. **Jumper wires or a Stemma QT cable.** Four connections: power, ground, SDA, SCL. A Stemma QT cable plugs in without soldering.
4. **Weatherproof enclosure.** A small plastic project box or junction box with a clear lid. Light-coloured, to limit summer heat.
5. **Diffuser dome.** A white translucent cap over the sensor (for example half a ping-pong ball, or a frosted dome), so the reading doesn't depend on exactly where the sun hits.
6. **Power, one of:**
   - A USB power adapter on an outdoor extension lead, if the bed is near an outlet.
   - A solar-charged battery for a remote bed: small 5 V solar panel, an 18650 cell and a charge board (for example a TP4056 module, or an ESP32 board with a built-in charger). The ESP32 sleeps between readings. More assembly.

### Assembly

1. Wire the sensor to the board's I2C pins: 3.3 V, GND, SDA, SCL. On many ESP32 boards SDA is GPIO21 and SCL is GPIO22; check the board's pinout.
2. Mount the sensor under the clear lid or dome, facing up, with a short cable to the board if needed. Seal cable entries with silicone.
3. Give the sensor a clear view of the sky, with no shadow from its own housing, level, at plant height.

### Firmware

- **ESPHome** (free, no coding). A short YAML file names the sensor type and Wi-Fi details. Flash once from a browser or the command line; later updates go over Wi-Fi. It has built-in `veml7700` and `tsl2591` sensor types and can send readings to a URL or MQTT.
- **Arduino sketch.** Adafruit publishes a library for each chip. The sketch reads lux, averages it and sends an HTTP POST every few minutes. More work than ESPHome, but gives full control of what is sent.

For Seedplan, the node would post `{node, lux, time}` to a new endpoint, so either route works. The YAML or sketch would be written once the server side exists.

### Check before relying on it

- **Full-sun readings.** Midday sun is around 100,000 lux. Confirm gain and exposure settings don't clip, against a phone lux-meter app or a known sunny reading.
- **Condensation and heat.** Fogging inside a sealed box ruins readings, and a dark box in summer sun can overheat the electronics.
- **Wi-Fi range.** Check signal at the bed before mounting. A weak signal drains a battery quickly.

## Suggested first purchase

Two nodes: one in the open as the reference, one in the bed most worth understanding. Roughly $30-50 with enclosures and cables. Enough to test the sun-hours idea before buying more.

## Seedplan side (not started)

- An endpoint for sensor readings.
- A table of readings per node, linked to a bed.
- A daily direct-sun-hours calculation, normalised against the reference node.
- A timeline on the bed's inspector, with a suggestion for (or fill-in of) the bed's sun setting.
- Tests with simulated readings.
