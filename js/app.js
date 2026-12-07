/*
  AquaShield dashboard
  Reads the Arduino's serial output (Web Serial API), parses each line and
  renders it.

  The parser is FLEXIBLE: a data line is "Label: value | Label: value | ..."
  Order does not matter and extra fields (ADC, Voltage, ...) are ignored, so
  you can change the Arduino code freely as long as these labels are kept:

    Flame AO      raw flame reading            (e.g. Flame AO: 512)
    Flame Status  text containing NEAR / FAR   (optional, else computed)
    MQ2           raw gas reading              (e.g. MQ2: 300)
    Gas           DETECTED / NORMAL            (optional, else computed)
    Temperature   degrees C                    (e.g. Temperature: 25.3 C)
    Temperature Alert  YES / NO                (optional, else computed)
    Red Alert     YES / NO                     (optional, else computed)
    Pump / Buzzer ON / OFF                     (optional, else computed)
*/
(function () {
  "use strict";

  // Same thresholds as the Arduino sketch (display only)
  const CFG = {
    FLAME_BLUE: 700,
    FLAME_RED: 400,
    GAS_LIMIT: 400,
    TEMP_LIMIT: 60,
    TEMP_SCALE_MAX: 100,
    HISTORY: 60,        // points in each chart
    TABLE_ROWS: 100,    // rows kept in readings table
    CONSOLE_LINES: 400, // lines kept in serial monitor
    STORE_MAX: 5000,    // readings kept for CSV export
    STALE_MS: 3000      // no data for this long = stale
  };

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const el = {
    themeBtn: $("themeBtn"), connPill: $("connPill"), connText: $("connText"),
    baud: $("baudSelect"), connectBtn: $("connectBtn"), demoBtn: $("demoBtn"), hint: $("supportHint"),
    banner: $("statusBanner"), statusTitle: $("statusTitle"), statusDesc: $("statusDesc"), lastUpdate: $("lastUpdate"),
    ledGreen: $("ledGreen"), ledBlue: $("ledBlue"), ledRed: $("ledRed"),
    pump: $("pumpState"), buzzer: $("buzzerState"), redAlert: $("redAlertState"),
    flameCard: $("flameCard"), flameValue: $("flameValue"), flameBadge: $("flameBadge"), flameMeter: $("flameMeter"),
    gasCard: $("gasCard"), gasValue: $("gasValue"), gasBadge: $("gasBadge"), gasMeter: $("gasMeter"),
    tempCard: $("tempCard"), tempValue: $("tempValue"), tempBadge: $("tempBadge"), tempMeter: $("tempMeter"),
    statReadings: $("statReadings"), statAlerts: $("statAlerts"), statMaxTemp: $("statMaxTemp"),
    statMaxGas: $("statMaxGas"), statUptime: $("statUptime"),
    tbody: $("readingsBody"), exportBtn: $("exportBtn"),
    console: $("console"), autoScroll: $("autoScroll"), pauseBtn: $("pauseBtn"), clearBtn: $("clearBtn"),
    events: $("eventList"), sound: $("soundToggle"), toast: $("toast")
  };

  // ---------- STATE ----------
  const state = {
    mode: "off",          // off | serial | demo
    port: null, reader: null, readLoop: null, keepReading: false,
    paused: false,
    lastLevel: null,
    lastDataAt: 0,
    sessionStart: 0,
    count: 0, alerts: 0, maxTemp: null, maxGas: null,
    store: [],
    hist: { flame: [], gas: [], temp: [] },
    audio: null, lastBeep: 0
  };

  // ---------- THEME ----------
  function setTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem("aqua-theme", t);
    document.querySelector('meta[name="theme-color"]').setAttribute("content", t === "dark" ? "#0b1220" : "#f3f6fb");
    drawCharts();
  }
  el.themeBtn.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme");
    setTheme(cur === "dark" ? "light" : "dark");
  });
  document.querySelector('meta[name="theme-color"]').setAttribute(
    "content", document.documentElement.getAttribute("data-theme") === "dark" ? "#0b1220" : "#f3f6fb"
  );

  // ---------- HELPERS ----------
  const pad = (n) => String(n).padStart(2, "0");
  const timeStr = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  let toastTimer;
  function toast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove("show"), 2600);
  }

  function setConn(stateName, text) {
    el.connPill.dataset.state = stateName;
    el.connText.textContent = text;
  }

  // ---------- SERIAL MONITOR ----------
  function consoleLine(text, cls) {
    if (state.paused) return;
    const d = new Date();
    const line = document.createElement("div");
    line.innerHTML = `<span class="ts">[${timeStr(d)}]</span> <span class="${cls || ""}">${escapeHtml(text)}</span>`;
    el.console.appendChild(line);
    while (el.console.childElementCount > CFG.CONSOLE_LINES) el.console.firstChild.remove();
    if (el.autoScroll.checked) el.console.scrollTop = el.console.scrollHeight;
  }

  el.pauseBtn.addEventListener("click", () => {
    state.paused = !state.paused;
    el.pauseBtn.textContent = state.paused ? "Resume" : "Pause";
    el.pauseBtn.classList.toggle("is-active", state.paused);
  });
  el.clearBtn.addEventListener("click", () => { el.console.innerHTML = ""; });

  // ---------- EVENTS ----------
  function addEvent(kind, text) {
    const empty = el.events.querySelector(".empty");
    if (empty) empty.remove();
    const li = document.createElement("li");
    li.className = "ev-" + kind;
    li.innerHTML = `<span class="ev-dot"></span><span>${escapeHtml(text)}</span><span class="ev-time">${timeStr(new Date())}</span>`;
    el.events.prepend(li);
    while (el.events.childElementCount > 50) el.events.lastChild.remove();
  }

  // ---------- PARSING ----------
  // Turn "Label: value | Label: value" into { normalisedlabel: "value" }
  function splitFields(raw) {
    const f = {};
    raw.split("|").forEach((seg) => {
      const i = seg.indexOf(":");
      if (i < 0) return;
      const key = seg.slice(0, i).toLowerCase().replace(/[^a-z0-9]/g, "");
      const val = seg.slice(i + 1).trim();
      if (key && val !== "") f[key] = val;
    });
    return f;
  }
  const firstOf = (f, keys) => { for (const k of keys) if (f[k] !== undefined) return f[k]; return undefined; };
  const toNum = (v) => {
    if (v === undefined) return null;
    const m = String(v).match(/-?\d+(?:\.\d+)?/);
    return m ? parseFloat(m[0]) : null;
  };
  const isNum = (v) => v !== undefined && /^-?\d+(\.\d+)?$/.test(String(v).trim());
  const toBool = (v) => (v === undefined ? null : /^(YES|ON|TRUE|1|DETECTED|ALERT|HIGH)\b/i.test(String(v).trim()));

  function parseLine(raw) {
    if (raw.indexOf("|") < 0) return null;
    const f = splitFields(raw);

    // Raw values (labels can be written a few ways)
    const flame = toNum(firstOf(f, ["flameao", "flame", "flamevalue"]));
    const gasRawLabel = firstOf(f, ["mq2", "mq2value", "gasvalue", "gasao", "gasanalog"]);
    const gas = gasRawLabel !== undefined ? toNum(gasRawLabel) : (isNum(f.gas) ? toNum(f.gas) : null);
    const tVal = firstOf(f, ["temperature", "temp", "temperaturec", "tempc"]);
    const t = toNum(tVal);
    if (flame === null && gas === null && t === null) return null; // not a data line

    const temperature = t !== null && !/nan|inf/i.test(String(tVal)) ? t : NaN;

    // Flame state: use the board's text if given, otherwise work it out
    let status = (firstOf(f, ["flamestatus", "flamestate"]) || "").toUpperCase();
    if (!status && flame !== null) {
      status = flame < CFG.FLAME_RED ? "RED - NEAR" : flame < CFG.FLAME_BLUE ? "BLUE - FAR" : "NORMAL";
    }
    if (!status) status = "NORMAL";

    // Gas state
    let gasDetected;
    if (f.gas !== undefined && !isNum(f.gas)) gasDetected = toBool(f.gas) === true && !/^NO/i.test(f.gas);
    else gasDetected = gas !== null && gas > CFG.GAS_LIMIT;
    if (f.gas !== undefined && /^(NORMAL|NO|OFF|SAFE|CLEAR|OK)/i.test(f.gas)) gasDetected = false;

    const r = {
      time: new Date(),
      flame: flame,
      flameStatus: status,
      gas: gas,
      gasDetected: gasDetected,
      temperature: temperature
    };
    r.flameNear = status.includes("NEAR");
    r.flameFar = status.includes("FAR") && !r.flameNear;

    const tempAlert = toBool(firstOf(f, ["temperaturealert", "tempalert", "hightemperature", "hightemp"]));
    r.highTemp = tempAlert !== null ? tempAlert : (isFinite(temperature) && temperature >= CFG.TEMP_LIMIT);

    const red = toBool(firstOf(f, ["redalert", "firealert", "alert"]));
    r.redAlert = red !== null ? red : (r.flameNear || r.highTemp);

    r.blueAlert = r.flameFar || r.gasDetected;

    const pump = toBool(firstOf(f, ["pump", "relay", "waterpump"]));
    const buzzer = toBool(firstOf(f, ["buzzer", "alarm"]));
    r.pump = pump !== null ? pump : r.flameNear;          // relay only on flame near
    r.buzzer = buzzer !== null ? buzzer : r.redAlert;      // buzzer only with red alert
    r.level = r.redAlert ? "danger" : r.blueAlert ? "warn" : "safe";
    return r;
  }

  function handleLine(raw) {
    const line = raw.replace(/\r/g, "").trim();
    if (!line) return;
    const r = parseLine(line);
    if (!r) {
      consoleLine(line, "sys");
      if (/AQUASHIELD SYSTEM (STARTED|READY)/i.test(line)) addEvent("info", "Arduino reported: system ready");
      return;
    }
    consoleLine(line, r.redAlert ? "alert" : "");
    render(r);
  }

  // ---------- RENDER ----------
  function render(r) {
    state.lastDataAt = Date.now();
    state.count++;
    if (isFinite(r.temperature)) state.maxTemp = state.maxTemp === null ? r.temperature : Math.max(state.maxTemp, r.temperature);
    if (r.gas !== null) state.maxGas = state.maxGas === null ? r.gas : Math.max(state.maxGas, r.gas);

    // Banner
    const titles = { safe: "All clear", warn: "Warning", danger: "FIRE ALERT" };
    let desc;
    if (r.level === "danger") {
      const why = [];
      if (r.flameNear) why.push("flame detected nearby");
      if (r.highTemp) why.push(isFinite(r.temperature) ? `temperature ${r.temperature.toFixed(1)} °C` : "high temperature");
      desc = (why.length ? why.join(" and ") : "red alert reported") + (r.pump ? ". Pump running." : ".");
    } else if (r.level === "warn") {
      const why = [];
      if (r.flameFar) why.push("distant flame detected");
      if (r.gasDetected) why.push("gas / smoke detected");
      desc = why.join(" and ") + ".";
    } else {
      desc = "No flame, gas or heat detected.";
    }
    desc = desc.charAt(0).toUpperCase() + desc.slice(1);
    el.banner.dataset.level = r.level;
    el.statusTitle.textContent = titles[r.level];
    el.statusDesc.textContent = desc;
    el.lastUpdate.textContent = timeStr(r.time);

    // Level transitions
    if (r.level !== state.lastLevel) {
      if (r.level === "danger") { state.alerts++; addEvent("danger", "Red alert: " + desc); }
      else if (r.level === "warn") addEvent("warn", "Warning: " + desc);
      else if (state.lastLevel) addEvent("safe", "Back to normal");
      state.lastLevel = r.level;
    }

    // LEDs & outputs
    el.ledRed.classList.toggle("on", r.level === "danger");
    el.ledBlue.classList.toggle("on", r.level === "warn");
    el.ledGreen.classList.toggle("on", r.level === "safe");
    setOnOff(el.pump, r.pump, "ON", "OFF");
    setOnOff(el.buzzer, r.buzzer, "ON", "OFF");
    setOnOff(el.redAlert, r.redAlert, "YES", "NO");

    // Flame
    const flameLevel = r.flameNear ? "danger" : r.flameFar ? "warn" : "safe";
    el.flameCard.dataset.level = flameLevel;
    el.flameValue.textContent = r.flame === null ? "--" : r.flame;
    el.flameBadge.textContent = r.flameNear ? "NEAR" : r.flameFar ? "FAR" : "NORMAL";
    el.flameMeter.style.width = clamp((r.flame || 0) / 1023 * 100, 0, 100) + "%";

    // Gas
    el.gasCard.dataset.level = r.gasDetected ? "warn" : "safe";
    el.gasValue.textContent = r.gas === null ? "--" : r.gas;
    el.gasBadge.textContent = r.gasDetected ? "DETECTED" : "NORMAL";
    el.gasMeter.style.width = clamp((r.gas || 0) / 1023 * 100, 0, 100) + "%";

    // Temperature
    el.tempCard.dataset.level = r.highTemp ? "danger" : "safe";
    el.tempValue.textContent = isFinite(r.temperature) ? r.temperature.toFixed(1) : "--";
    el.tempBadge.textContent = r.highTemp ? "HIGH" : "NORMAL";
    el.tempMeter.style.width = clamp((r.temperature || 0) / CFG.TEMP_SCALE_MAX * 100, 0, 100) + "%";

    // Stats
    el.statReadings.textContent = state.count;
    el.statAlerts.textContent = state.alerts;
    el.statMaxTemp.textContent = state.maxTemp === null ? "--" : state.maxTemp.toFixed(1) + "°";
    el.statMaxGas.textContent = state.maxGas === null ? "--" : state.maxGas;

    // History + charts
    pushHist("flame", r.flame);
    pushHist("gas", r.gas);
    pushHist("temp", isFinite(r.temperature) ? r.temperature : null);
    drawCharts();

    // Table + store
    addRow(r);
    state.store.push(r);
    if (state.store.length > CFG.STORE_MAX) state.store.shift();

    if (r.redAlert) beep();
  }

  function setOnOff(node, on, onText, offText) {
    node.dataset.on = String(on);
    node.textContent = on ? onText : offText;
  }

  function addRow(r) {
    const empty = el.tbody.querySelector(".empty");
    if (empty) empty.remove();
    const fl = r.flameNear ? "danger" : r.flameFar ? "warn" : "safe";
    const tr = document.createElement("tr");
    tr.innerHTML =
      `<td>${timeStr(r.time)}</td>` +
      `<td>${r.flame === null ? "--" : r.flame}</td>` +
      `<td><span class="tag ${fl}">${escapeHtml(r.flameStatus)}</span></td>` +
      `<td>${r.gas === null ? "--" : r.gas}</td>` +
      `<td><span class="tag ${r.gasDetected ? "warn" : "safe"}">${r.gasDetected ? "DETECTED" : "NORMAL"}</span></td>` +
      `<td>${isFinite(r.temperature) ? r.temperature.toFixed(1) + " °C" : "--"}</td>` +
      `<td><span class="tag ${r.redAlert ? "danger" : "safe"}">${r.redAlert ? "YES" : "NO"}</span></td>`;
    el.tbody.prepend(tr);
    while (el.tbody.childElementCount > CFG.TABLE_ROWS) el.tbody.lastChild.remove();
  }

  // ---------- CHARTS (canvas, no libraries) ----------
  function pushHist(key, v) {
    const h = state.hist[key];
    h.push(v);
    if (h.length > CFG.HISTORY) h.shift();
  }

  const charts = [
    { id: "flameChart", key: "flame", min: 0, max: 1023, lines: [CFG.FLAME_RED, CFG.FLAME_BLUE], color: "#f97316" },
    { id: "gasChart", key: "gas", min: 0, max: 1023, lines: [CFG.GAS_LIMIT], color: "#a855f7" },
    { id: "tempChart", key: "temp", min: 0, max: CFG.TEMP_SCALE_MAX, lines: [CFG.TEMP_LIMIT], color: "#ef4444" }
  ];

  function drawCharts() {
    const css = getComputedStyle(document.documentElement);
    const grid = css.getPropertyValue("--grid").trim();
    const muted = css.getPropertyValue("--muted").trim();
    const dpr = window.devicePixelRatio || 1;

    charts.forEach((c) => {
      const cv = $(c.id);
      const w = cv.clientWidth, h = cv.clientHeight;
      if (!w) return;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      const ctx = cv.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const padY = 4;
      const y = (v) => h - padY - (clamp(v, c.min, c.max) - c.min) / (c.max - c.min) * (h - padY * 2);
      const x = (i) => (i / (CFG.HISTORY - 1)) * w;

      // threshold lines
      ctx.setLineDash([4, 4]);
      ctx.lineWidth = 1;
      ctx.strokeStyle = muted;
      ctx.globalAlpha = 0.6;
      c.lines.forEach((t) => { ctx.beginPath(); ctx.moveTo(0, y(t)); ctx.lineTo(w, y(t)); ctx.stroke(); });
      ctx.globalAlpha = 1;
      ctx.setLineDash([]);

      // baseline
      ctx.strokeStyle = grid;
      ctx.beginPath(); ctx.moveTo(0, h - 0.5); ctx.lineTo(w, h - 0.5); ctx.stroke();

      const data = state.hist[c.key];
      if (data.length < 2) return;
      const offset = CFG.HISTORY - data.length;

      // area + line
      const pts = [];
      data.forEach((v, i) => { if (v !== null) pts.push([x(i + offset), y(v)]); });
      if (pts.length < 2) return;

      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, c.color + "55");
      grad.addColorStop(1, c.color + "00");
      ctx.beginPath();
      ctx.moveTo(pts[0][0], h);
      pts.forEach((p) => ctx.lineTo(p[0], p[1]));
      ctx.lineTo(pts[pts.length - 1][0], h);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
      ctx.strokeStyle = c.color;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.stroke();

      // last point
      const last = pts[pts.length - 1];
      ctx.beginPath();
      ctx.arc(last[0] - 3, last[1], 3.5, 0, Math.PI * 2);
      ctx.fillStyle = c.color;
      ctx.fill();
    });
  }

  let resizeTimer;
  window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(drawCharts, 100); });

  // ---------- ALARM SOUND ----------
  el.sound.addEventListener("change", () => {
    if (el.sound.checked && !state.audio) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) state.audio = new AC();
    }
    if (state.audio && state.audio.state === "suspended") state.audio.resume();
  });

  function beep() {
    if (!el.sound.checked || !state.audio) return;
    const now = Date.now();
    if (now - state.lastBeep < 900) return;
    state.lastBeep = now;
    const ctx = state.audio;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "square";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  }

  // ---------- WEB SERIAL ----------
  const hasSerial = "serial" in navigator;
  if (!hasSerial) {
    el.hint.classList.add("warn");
    el.hint.textContent =
      "This browser can't open USB serial ports. Use Chrome or Edge on a computer with the Arduino plugged in, or try demo mode.";
    el.connectBtn.disabled = true;
  } else if (!window.isSecureContext) {
    el.hint.classList.add("warn");
    el.hint.textContent = "Web Serial needs HTTPS or localhost. Open this page from a secure address.";
    el.connectBtn.disabled = true;
  } else {
    el.hint.textContent = "Plug in the Arduino over USB, close the Arduino IDE Serial Monitor, then click Connect.";
  }

  async function connectSerial() {
    try {
      const port = await navigator.serial.requestPort();
      setConn("busy", "Connecting…");
      await port.open({ baudRate: parseInt(el.baud.value, 10) });
      state.port = port;
      startSession("serial");
      setConn("on", "Connected");
      addEvent("info", `Connected at ${el.baud.value} baud`);
      consoleLine(`--- Connected at ${el.baud.value} baud ---`, "sys");
      toast("Arduino connected");
      state.keepReading = true;
      state.readLoop = readLoop(port);
    } catch (err) {
      if (err && err.name === "NotFoundError") { setConn("off", "Disconnected"); return; } // user cancelled
      console.error(err);
      setConn("off", "Disconnected");
      const msg = err && err.name === "InvalidStateError"
        ? "Port is already open. Close the Arduino IDE Serial Monitor."
        : "Couldn't open port: " + (err && err.message ? err.message : err);
      toast(msg);
      consoleLine(msg, "err");
      await cleanupPort();
    }
  }

  async function readLoop(port) {
    let buffer = "";
    while (port.readable && state.keepReading) {
      const decoder = new TextDecoderStream();
      const closed = port.readable.pipeTo(decoder.writable).catch(() => {});
      const reader = decoder.readable.getReader();
      state.reader = reader;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += value;
          let idx;
          while ((idx = buffer.indexOf("\n")) >= 0) {
            handleLine(buffer.slice(0, idx));
            buffer = buffer.slice(idx + 1);
          }
          if (buffer.length > 4096) buffer = ""; // garbage guard (e.g. wrong baud)
        }
      } catch (err) {
        consoleLine("Read error: " + err.message, "err");
      } finally {
        reader.releaseLock();
        await closed;
      }
    }
  }

  async function cleanupPort() {
    state.keepReading = false;
    try { if (state.reader) await state.reader.cancel(); } catch (_) {}
    try { if (state.readLoop) await state.readLoop; } catch (_) {}
    try { if (state.port) await state.port.close(); } catch (_) {}
    state.reader = null; state.readLoop = null; state.port = null;
  }

  async function disconnectSerial(reason) {
    await cleanupPort();
    stopSession();
    addEvent("info", reason || "Disconnected");
    consoleLine(`--- ${reason || "Disconnected"} ---`, "sys");
    toast(reason || "Disconnected");
  }

  if (hasSerial) {
    navigator.serial.addEventListener("disconnect", (e) => {
      if (state.mode === "serial" && e.target === state.port) disconnectSerial("Arduino unplugged");
    });
  }

  el.connectBtn.addEventListener("click", () => {
    if (state.mode === "serial") disconnectSerial("Disconnected");
    else {
      if (state.mode === "demo") stopDemo();
      connectSerial();
    }
  });

  // ---------- DEMO MODE ----------
  // Produces lines in exactly the same format the sketch prints.
  let demoTimer = null, demoT = 0;
  function demoReading() {
    demoT++;
    const phase = Math.floor(demoT / 20) % 5; // ~10 s per phase
    const n = (a) => (Math.random() - 0.5) * a;
    let flame = 950 + n(40), gas = 180 + n(30), temp = 27 + n(1);
    if (phase === 1) gas = 470 + n(60);                       // gas leak -> blue
    if (phase === 2) { flame = 560 + n(80); gas = 260 + n(40); temp = 34 + n(2); } // distant flame -> blue
    if (phase === 3) { flame = 250 + n(120); gas = 520 + n(60); temp = 48 + n(4) + (demoT % 20); } // near flame -> red
    if (phase === 4) { flame = 900 + n(60); gas = 300 + n(40); temp = 40 - (demoT % 20) * 0.6; } // cooling down

    flame = Math.round(clamp(flame, 0, 1023));
    gas = Math.round(clamp(gas, 0, 1023));
    // Quantise temperature like the LM35 on a 10-bit ADC
    const adc = Math.round(temp / 100 / (5 / 1023));
    temp = adc * (5 / 1023) * 100;

    const flameNear = flame < CFG.FLAME_RED;
    const flameFar = flame < CFG.FLAME_BLUE;
    const gasDetected = gas > CFG.GAS_LIMIT;
    const redAlert = flameNear || temp >= CFG.TEMP_LIMIT;
    const status = flameNear ? "RED - NEAR" : flameFar ? "BLUE - FAR" : "NORMAL";
    return `Flame AO: ${flame} | Flame Status: ${status} | MQ2: ${gas} | Gas: ${gasDetected ? "DETECTED" : "NORMAL"} | Temperature: ${temp.toFixed(1)} C | Red Alert: ${redAlert ? "YES" : "NO"}`;
  }

  function startDemo() {
    startSession("demo");
    setConn("demo", "Demo");
    demoT = 0;
    handleLine("AQUASHIELD SYSTEM STARTED");
    demoTimer = setInterval(() => handleLine(demoReading()), 500);
    addEvent("info", "Demo mode started (simulated data)");
    toast("Demo mode: simulated readings");
  }

  function stopDemo() {
    clearInterval(demoTimer);
    demoTimer = null;
    stopSession();
    addEvent("info", "Demo mode stopped");
  }

  el.demoBtn.addEventListener("click", async () => {
    if (state.mode === "demo") { stopDemo(); return; }
    if (state.mode === "serial") await disconnectSerial("Disconnected");
    startDemo();
  });

  // ---------- SESSION ----------
  function startSession(mode) {
    state.mode = mode;
    state.sessionStart = Date.now();
    state.lastDataAt = 0;
    updateButtons();
  }

  function stopSession() {
    state.mode = "off";
    setConn("off", "Disconnected");
    updateButtons();
  }

  function updateButtons() {
    const serialOn = state.mode === "serial";
    el.connectBtn.querySelector("span").textContent = serialOn ? "Disconnect" : "Connect Arduino";
    el.connectBtn.classList.toggle("is-danger", serialOn);
    el.demoBtn.querySelector("span").textContent = state.mode === "demo" ? "Stop demo" : "Demo mode";
    el.demoBtn.classList.toggle("is-active", state.mode === "demo");
    el.baud.disabled = serialOn;
  }

  // Uptime + stale-data watchdog
  setInterval(() => {
    if (state.mode !== "off") {
      const s = Math.floor((Date.now() - state.sessionStart) / 1000);
      const hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
      el.statUptime.textContent = hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${pad(mm)}:${pad(ss)}`;

      const silent = state.lastDataAt ? Date.now() - state.lastDataAt : Date.now() - state.sessionStart;
      if (silent > CFG.STALE_MS && state.mode === "serial") {
        el.statusDesc.textContent = state.lastDataAt
          ? `No data for ${Math.round(silent / 1000)} s. Check the cable and baud rate.`
          : "Connected. Waiting for readings… (check the baud rate if nothing appears)";
      }
    }
  }, 1000);

  // ---------- CSV EXPORT ----------
  el.exportBtn.addEventListener("click", () => {
    if (!state.store.length) { toast("No readings to export yet"); return; }
    const head = ["timestamp", "flame_ao", "flame_status", "mq2", "gas", "temperature_c", "red_alert", "pump", "buzzer"];
    const rows = state.store.map((r) => [
      r.time.toISOString(), r.flame === null ? "" : r.flame, `"${r.flameStatus}"`, r.gas === null ? "" : r.gas, r.gasDetected ? "DETECTED" : "NORMAL",
      isFinite(r.temperature) ? r.temperature.toFixed(1) : "", r.redAlert ? "YES" : "NO",
      r.pump ? "ON" : "OFF", r.buzzer ? "ON" : "OFF"
    ].join(","));
    const blob = new Blob([head.join(",") + "\n" + rows.join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    const d = new Date();
    a.href = URL.createObjectURL(blob);
    a.download = `aquashield-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // ---------- THRESHOLD LABELS (driven by CFG, nothing to edit in index.html) ----------
  function applyThresholds() {
    const setMark = (id, left, title) => { const n = $(id); if (n) { n.style.left = left; n.title = title; } };
    const setText = (id, t) => { const n = $(id); if (n) n.textContent = t; };
    setMark("flameRedMark", `${CFG.FLAME_RED / 1023 * 100}%`, `Near threshold ${CFG.FLAME_RED}`);
    setMark("flameBlueMark", `${CFG.FLAME_BLUE / 1023 * 100}%`, `Far threshold ${CFG.FLAME_BLUE}`);
    setText("flameFoot", `Near < ${CFG.FLAME_RED} \u00b7 Far < ${CFG.FLAME_BLUE}`);
    setMark("gasMark", `${CFG.GAS_LIMIT / 1023 * 100}%`, `Gas limit ${CFG.GAS_LIMIT}`);
    setText("gasFoot", `Alert above ${CFG.GAS_LIMIT}`);
    setMark("tempMark", `${CFG.TEMP_LIMIT / CFG.TEMP_SCALE_MAX * 100}%`, `Limit ${CFG.TEMP_LIMIT} \u00b0C`);
    setText("tempFoot", `Alert at ${CFG.TEMP_LIMIT} \u00b0C \u00b7 scale 0\u2013${CFG.TEMP_SCALE_MAX} \u00b0C`);
  }
  applyThresholds();

  // Initial empty charts
  drawCharts();
})();
