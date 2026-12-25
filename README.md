# AquaShield

**Live demo:** [aquashield.shayannoorullah.tech](https://aquashield.shayannoorullah.tech)

Fire detection system on an Arduino UNO R3, with a web dashboard that shows its serial monitor readings live.

## Dashboard

Plain HTML, CSS and JavaScript. Nothing to build or install.

```
index.html
css/style.css
js/app.js
```

### Run it

1. Upload the AquaShield sketch to the Arduino (it prints at **9600 baud**).
2. Close the Arduino IDE Serial Monitor (only one program can hold the port).
3. Open the dashboard in **Chrome or Edge on a computer**:
   - double-click `index.html`, or
   - serve the folder (`python -m http.server`) and open `http://localhost:8000`, or
   - host it on any HTTPS site (for example GitHub Pages).
4. Click **Connect Arduino** and pick the board's port.

Reading the board uses the browser's [Web Serial API](https://developer.mozilla.org/docs/Web/API/Web_Serial_API). It needs Chrome or Edge, served over HTTPS, `localhost` or `file://`. Firefox, Safari and most phone browsers don't support it. They can still open the dashboard and use **Demo mode**, which simulates readings in exactly the sketch's format.

### Features

- Overall status banner: All clear (green), Warning (blue) or FIRE ALERT (red), with the reason
- LED, pump relay, buzzer and red-alert indicators that follow the sketch's logic
- Flame, MQ-2 gas and LM35 temperature cards with threshold meters and live charts
- Formatted readings table, CSV export and a raw serial monitor (pause, clear, auto-scroll)
- Event timeline, session stats and an optional alarm sound
- Dark and light modes (saved, and follows the system setting by default)
- Mobile-first responsive layout

### Serial format parsed

The dashboard reads any line shaped like `Label: value | Label: value | ...`. Order does not matter and extra fields (ADC, Voltage, ...) are ignored, so you can edit the Arduino code freely as long as you keep these labels:

| Label | Example | Needed? |
|---|---|---|
| `Flame AO` | `Flame AO: 512` | yes |
| `MQ2` | `MQ2: 300` | yes |
| `Temperature` | `Temperature: 25.3 C` | yes |
| `Flame Status` | `BLUE - FAR` / `RED - NEAR` / `NORMAL` | optional (computed from thresholds if missing) |
| `Gas` | `DETECTED` / `NORMAL` | optional |
| `Temperature Alert` | `YES` / `NO` | optional |
| `Red Alert` | `YES` / `NO` | optional |
| `Pump`, `Buzzer` | `ON` / `OFF` | optional |

Example:

```
Flame AO: 512 | Flame Status: BLUE - FAR | MQ2: 300 | Gas: NORMAL | ADC: 51.2 | Voltage: 0.250 V | Temperature: 25.3 C | Temperature Alert: NO | Red Alert: NO
```

If you change the thresholds in the sketch, change them in **one place only**: `CFG` at the top of `js/app.js`. The meter markers and labels update automatically.
