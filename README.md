# AquaShield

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

```
Flame AO: 512 | Flame Status: BLUE - FAR | MQ2: 300 | Gas: NORMAL | Temperature: 25.3 C | Red Alert: NO
```

If you change the thresholds in the sketch, update `CFG` at the top of `js/app.js` and the marker positions in `index.html`. They only affect how readings are displayed. The alert states themselves come from the board's own output.
