/*
  arcana-demo.js
  --------------
  The "Try it" section on /arcana/software/: an imitation of the Libra plugin,
  the card it controls and the rack. Nothing is sent anywhere and no audio plays.

  The response curve is calculated from the real transfer functions of the EQ, and
  the voltages follow the control laws of the capstone's EQ card (final report,
  table of control voltages), which Libra adapts. The circuit drawing is
  simplified on purpose: op-amp parts, resistors and the second Q cell are left out.

  The section is hidden in the HTML and shown from here, so without JavaScript
  the page simply doesn't have it.
*/
(function () {
  "use strict";

  var root = document.querySelector("[data-arcana-demo]");
  if (!root) return;

  /* ---------------------------------------------------------------- model */
  var BANDS = [
    { id: "LF", name: "Low", fmin: 65, fmax: 550, vmin: 0.42, vminShelf: 0.05, shelf: "low" },
    { id: "LMF", name: "Low mid", fmin: 180, fmax: 2500, vmin: 0.05 },
    { id: "HMF", name: "High mid", fmin: 500, fmax: 7000, vmin: 0.06 },
    { id: "HF", name: "High", fmin: 1500, fmax: 13000, vmin: 0.04, vminShelf: 0.42, shelf: "high" }
  ];
  var VOLTS_PER_OCTAVE = 0.51;  // every band's frequency law
  var SHELF_BLEED = 20 / 46.4;  // a shelf keeps this much of the band-pass output (its resistor ratio)
  var FIXED_Q = 0.7;            // the low and high bands have no Q control
  var MAX_GAIN = 15;            // dB
  var VREF = 2.048;             // the DACs' full scale
  var PARAMS = {
    gain: { label: "Gain", min: -MAX_GAIN, max: MAX_GAIN, step: 0.5 },
    freq: { label: "Freq", min: 0, max: 1, step: 0.005 },   // position on a log scale
    q: { label: "Q", min: 0, max: 1, step: 0.01 }           // likewise, 0.5 to 5
  };

  function log10(x) { return Math.log(x) / Math.LN10; }
  function hertz(band, pos) { return band.fmin * Math.pow(band.fmax / band.fmin, pos); }
  function qOf(pos) { return 0.5 * Math.pow(10, pos); }
  // how much of the filter is added back to the dry signal
  function amount(db) { return Math.pow(10, Math.abs(db) / 20) - 1; }

  // a shelf and a bell use different voltages for the same knob position
  function lowestVolts(band, s) { return band.shelf && s.shelf ? band.vminShelf : band.vmin; }
  // where the filter itself is tuned: a shelf's filter sits past the knob's frequency,
  // so that the shelf is about half way up at the frequency on the knob
  function tuned(band, s) { return hertz(band, s.freq) * Math.pow(2, (lowestVolts(band, s) - band.vmin) / VOLTS_PER_OCTAVE); }

  function volts(band, setting, param) {
    if (param === "freq") return lowestVolts(band, setting) + (VOLTS_PER_OCTAVE * Math.log(hertz(band, setting.freq) / band.fmin)) / Math.LN2;
    if (param === "q") return 1.97 - 1.94 * setting.q;
    var g = amount(setting.gain);
    if (g === 0) return 0;
    return Math.max(0, 2.01 + (20 * log10(g / amount(MAX_GAIN))) / 43.8);
  }
  function code(v) { return Math.min(4095, Math.round((v / VREF) * 4096)); }

  // |H| of one band at frequency f, in dB
  function response(band, s, f) {
    var g = amount(s.gain);
    if (g === 0) return 0;
    var w = f / tuned(band, s);
    var q = band.shelf ? FIXED_Q : qOf(s.q);
    var re = 1 - w * w, im = w / q, d = re * re + im * im;
    var nr = 0, ni = 0;                              // the filter output that is used
    if (s.shelf) {
      nr = band.shelf === "low" ? 1 : -w * w;        // low-pass or high-pass
      ni = SHELF_BLEED * w;
    } else ni = w / q;                               // band-pass
    var hr = 1 + (g * (nr * re + ni * im)) / d;
    var hi = (g * (ni * re - nr * im)) / d;
    var db = 10 * log10(hr * hr + hi * hi);
    return s.gain < 0 ? -db : db;
  }

  function at(band, f) { return Math.log(f / band.fmin) / Math.log(band.fmax / band.fmin); }
  function settings(lf, lmf, hmf, hf) {
    return [
      { gain: lf[0], freq: at(BANDS[0], lf[1]), q: 0, shelf: true },
      { gain: lmf[0], freq: at(BANDS[1], lmf[1]), q: log10(lmf[2] / 0.5), shelf: false },
      { gain: hmf[0], freq: at(BANDS[2], hmf[1]), q: log10(hmf[2] / 0.5), shelf: false },
      { gain: hf[0], freq: at(BANDS[3], hf[1]), q: 0, shelf: true }
    ];
  }
  function flat() { return settings([0, 120], [0, 600, 1], [0, 2500, 1], [0, 8000]); }

  var NUMERALS = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI"];
  var FITTED = [0, 1, 2, 3];          // slots with a Libra card in this pretend rack
  var WAITING = ["Guitar", "Keys"];   // tracks the "add" button brings in
  var tracks = [
    { name: "Lead vocal", slot: 0, bands: settings([-6, 110], [-3, 400, 1.2], [4, 3000, 0.9], [5, 9000]) },
    { name: "Bass", slot: 1, bands: settings([6, 90], [-5, 350, 1.5], [3, 1200, 1], [0, 8000]) },
    { name: "Snare", slot: 2, bands: settings([0, 120], [5, 220, 1.4], [-4, 900, 2], [6, 7000]) }
  ];
  var picked = 0, active = 1, open = true;
  var hot = "", hotTimer = 0;         // the voltage that just moved, such as "1 freq"

  /* -------------------------------------------------------------- helpers */
  function find(name) { return root.querySelector("[data-demo-" + name + "]"); }
  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  var el = {};
  ["tracks", "rack", "plugin", "name", "curve", "marks", "bands", "closed", "circuit", "circuit-title",
    "volts", "volts-title", "session", "add", "status"].forEach(function (n) { el[n] = find(n); });

  function live() { return open && tracks[picked].slot !== null; }
  function say(text) { el.status.textContent = text; }
  function showValue(band, s, param) {
    if (param === "gain") return (s.gain > 0 ? "+" : s.gain < 0 ? "\u2212" : "") + Math.abs(s.gain).toFixed(1) + " dB";
    if (param === "q") return qOf(s.q).toFixed(2);
    var f = hertz(band, s.freq);
    return f < 1000 ? Math.round(f) + " Hz" : (f / 1000).toFixed(2) + " kHz";
  }
  function paramsOf(band) { return band.shelf ? ["gain", "freq"] : ["gain", "freq", "q"]; }
  // what the card is really getting: nothing until a plugin has claimed it
  function cardVolts(i, param) { return live() ? volts(BANDS[i], tracks[picked].bands[i], param) : 0; }

  /* --------------------------------------- the plugin panel, built once */
  var controls = [];
  BANDS.forEach(function (band, i) {
    var column = make("fieldset", "demo__band");
    var legend = make("legend");
    var select = make("button", "", band.id);
    select.type = "button";
    select.setAttribute("aria-label", "Show the circuit of the " + band.name.toLowerCase() + " band");
    select.addEventListener("click", function () { active = i; draw(); });
    legend.appendChild(select);
    column.appendChild(legend);
    var set = { column: column, select: select, inputs: {}, outputs: {} };

    paramsOf(band).forEach(function (param) {
      var p = PARAMS[param];
      var row = make("label", "demo__slider is-" + param);
      var input = make("input");
      input.type = "range";
      input.min = p.min; input.max = p.max; input.step = p.step;
      var output = make("output");
      row.appendChild(make("span", "", p.label));
      row.appendChild(output);
      row.appendChild(input);
      column.appendChild(row);
      input.addEventListener("focus", function () { if (active !== i) { active = i; draw(); } });
      input.addEventListener("input", function () {
        tracks[picked].bands[i][param] = parseFloat(input.value);
        active = i;
        heat(i + " " + param);
        draw();
        explain(i, param);
      });
      set.inputs[param] = input;
      set.outputs[param] = output;
    });

    if (band.shelf) {
      var toggle = make("button", "demo__shape");
      toggle.type = "button";
      toggle.addEventListener("click", function () {
        var s = tracks[picked].bands[i];
        s.shelf = !s.shelf;
        active = i;
        heat(i + " freq");
        draw();
        say(live()
          ? "A logic line flipped a switch, and the " + band.id + " band now takes its sound from a different output of the same filter, which makes it a " + (s.shelf ? "shelf" : "bell") + ". The frequency voltage moved to " + volts(band, s, "freq").toFixed(2) + " V as well, so the knob still reads the right frequency."
          : "This track has no card, so nothing changed in the rack.");
      });
      column.appendChild(toggle);
      set.toggle = toggle;
    } else {
      column.appendChild(make("p", "demo__shape-note", "Always a bell"));
    }
    el.bands.appendChild(column);
    controls.push(set);
  });

  function heat(key) {
    hot = key;
    // on phones the drawing is wider than the screen: show the end that is changing
    var frame = el.circuit.parentNode;
    frame.scrollLeft = / gain$/.test(key) ? frame.scrollWidth : / q$/.test(key) ? 60 : 150;
    clearTimeout(hotTimer);
    hotTimer = setTimeout(function () { hot = ""; drawCircuit(); drawVolts(); }, 1200);
  }

  function explain(i, param) {
    var band = BANDS[i], s = tracks[picked].bands[i];
    if (!live()) { say("This track has no card, so moving its sliders changes nothing in the rack."); return; }
    var v = volts(band, s, param).toFixed(2) + " V";
    if (param === "freq") say(band.id + " frequency is now " + showValue(band, s, "freq") + ". One voltage moved to " + v + ". It sets two VCAs together, and they set how fast both integrators run, which is the frequency.");
    else if (param === "q") say(band.id + " Q is now " + showValue(band, s, "q") + ". Its voltage moved to " + v + " and changed how strongly the filter is damped. " + (qOf(s.q) > 1.5 ? "Less damping gives a narrower bell." : "More damping gives a wider bell."));
    else if (s.gain === 0) say(band.id + " gain is at 0 dB. Its VCA gets 0 V and shuts off, so this band adds nothing at all to the sound.");
    else say(band.id + " gain is now " + showValue(band, s, "gain") + ". Its voltage moved to " + v + ", and the gain VCA lets through that much of the filtered sound. " + (s.gain > 0 ? "The switch is on boost, so it is added to the dry signal." : "The switch is on cut, so the filter sits in a feedback loop and takes its band away."));
  }

  /* -------------------------------------------------------------- drawing */
  function x(f) { return (log10(f / 20) / 3) * 800; }
  function y(db) { return 100 - db * 5; }

  function drawCurve() {
    var d = "", bands = tracks[picked].bands;
    for (var px = 0; px <= 800; px += 5) {
      var f = 20 * Math.pow(10, (px / 800) * 3), sum = 0;
      for (var i = 0; i < 4; i++) sum += response(BANDS[i], bands[i], f);
      d += (px ? "L" : "M") + px + " " + Math.max(3, Math.min(197, y(sum))).toFixed(1);
    }
    el.curve.setAttribute("d", d);
    el.marks.innerHTML = BANDS.map(function (band, n) {
      var s = bands[n];
      return '<circle class="demo__mark' + (n === active ? " is-active" : "") + '" cx="' + x(hertz(band, s.freq)).toFixed(1) + '" cy="' + y(s.gain).toFixed(1) + '" r="' + (n === active ? 9 : 6) + '"/>';
    }).join("");
  }

  function vca(cx, cy, dir, param) {   // triangle centred on cx, pointing right (1) or left (-1)
    var h = hot === active + " " + param ? " is-hot" : "";
    return '<path class="cir-vca is-' + param + h + '" d="M' + (cx - 24 * dir) + " " + (cy - 26) + "L" + (cx + 24 * dir) + " " + cy + "L" + (cx - 24 * dir) + " " + (cy + 26) + 'Z"/>';
  }
  function badge(cx, w, title, param) {
    var v = cardVolts(active, param), h = hot === active + " " + param ? " is-hot" : "";
    return '<g class="cir-badge is-' + param + h + '"><rect x="' + (cx - w / 2) + '" y="6" width="' + w + '" height="62" rx="10"/>' +
      '<text class="cir-badge__title" x="' + cx + '" y="26">' + title + '</text>' +
      '<text class="cir-badge__volts" x="' + cx + '" y="54">' + v.toFixed(2) + " V</text></g>";
  }
  function wire(d, off) { return '<path class="sch-w' + (off ? " is-off" : "") + '" d="' + d + '"/>'; }
  function dot(cx, cy) { return '<circle class="sch-dot" cx="' + cx + '" cy="' + cy + '" r="4.5"/>'; }
  function contact(cx, cy) { return '<circle class="sch-contact" cx="' + cx + '" cy="' + cy + '" r="5"/>'; }
  function cv(param, d) { return '<path class="cir-cv is-' + param + (hot === active + " " + param ? " is-hot" : "") + '" d="' + d + '"/>'; }
  function text(cls, tx, ty, t, anchor) { return '<text class="' + cls + '" x="' + tx + '" y="' + ty + '" text-anchor="' + (anchor || "middle") + '">' + t + "</text>"; }
  function sumBox(cx, cy) { return '<circle class="sch-p" cx="' + cx + '" cy="' + cy + '" r="22"/><path class="sch-icon" d="M' + (cx - 9) + " " + cy + "h18M" + cx + " " + (cy - 9) + 'v18"/>'; }
  function integrator(bx, by) { return '<rect class="sch-p" x="' + bx + '" y="' + (by - 28) + '" width="60" height="56" rx="8"/><path class="sch-icon" d="M' + (bx + 39) + " " + (by - 15) + "c-7 -5 -9 1 -9 8v14c0 7 -2 13 -9 8" + '"/>'; }

  function drawCircuit() {
    var band = BANDS[active], s = tracks[picked].bands[active];
    var cut = s.gain < 0, shelf = band.shelf && s.shelf, high = band.shelf === "high";
    var o = "";

    // audio straight through, along the bottom
    o += '<path class="sch-port" d="M20 427H66L78 440L66 453H20Z"/>' + text("sch-pt", 30, 444.5, "In", "start");
    o += wire("M78 440H938M982 440H1040");
    o += '<path class="sch-port" d="M1040 427H1080L1092 440L1080 453H1040Z"/>' + text("sch-pt", 1047, 444.5, "Out", "start");
    o += text("sch-s", 560, 430, "dry signal");

    // boost or cut: which side of the band feeds the filter
    o += wire("M110 440V310", cut) + wire("M1010 440V500H180V448A8 8 0 0 1 180 432V310", !cut) + dot(110, 440) + dot(1010, 440);
    o += wire("M145 258V220H238") + wire(cut ? "M145 258L178 305" : "M145 258L112 305");
    o += contact(110, 310) + contact(180, 310) + contact(145, 258);
    o += text(cut ? "sch-s" : "sch-in", 98, 314, "boost", "end") + text(cut ? "sch-in" : "sch-s", 192, 314, "cut", "start");
    if (cut) o += text("sch-s", 560, 520, "from the output, back into the filter");

    // the filter
    o += '<rect class="cir-group" x="226" y="106" width="530" height="250" rx="14"/>' + text("sch-s", 484, 346, "filter: picks out one part of the sound");
    o += wire("M282 220H361M409 220H445M505 220H561M609 220H645M705 220H730");
    o += wire("M730 220V318H260V242") + dot(730, 220);                         // low-pass feedback
    o += band.shelf ? wire("M530 220V160H260V198") : wire("M530 220V160H344M296 160H260V198");
    o += dot(530, 220) + sumBox(260, 220) + integrator(445, 220) + integrator(645, 220);
    o += text("sch-s", 475, 266, "integrator") + text("sch-s", 675, 266, "integrator");

    // which filter output is used
    if (band.shelf) {
      o += wire("M530 160H800", shelf) + dot(530, 160);
      if (high) o += wire("M310 220V288H775V225H800", !shelf) + dot(310, 220);
      else o += wire("M730 220H800", !shelf);
      o += wire("M845 190H881") + wire(shelf ? "M845 190L804 221" : "M845 190L804 163");
      o += contact(800, 160) + contact(800, high ? 225 : 220) + contact(845, 190);
      o += text(shelf ? "sch-s" : "sch-in", 800, 146, "bell") + text(shelf ? "sch-in" : "sch-s", 800, 248, "shelf");
    } else {
      o += wire("M530 160H845V190H881") + dot(530, 160);
    }
    o += wire("M929 190H960V418") + sumBox(960, 440);

    // control voltages, from the top
    o += cv("freq", "M485 68V88M385 192V88H585V192") + cv("gain", "M905 68V160");
    if (!band.shelf) o += cv("q", "M320 68V132");
    o += vca(385, 220, 1, "freq") + vca(585, 220, 1, "freq") + vca(905, 190, 1, "gain");
    if (!band.shelf) o += vca(320, 160, -1, "q");
    o += badge(485, 170, "FREQUENCY", "freq") + badge(905, 170, "GAIN", "gain");
    o += band.shelf ? text("sch-s", 320, 40, "Q is fixed here") : badge(320, 130, "Q", "q");
    o += text("sch-s", 385, 266, "VCA") + text("sch-s", 585, 266, "VCA") + text("sch-s", 905, 236, "VCA");

    el.circuit.innerHTML = "<title>Simplified circuit of the " + band.id + " band, with its live control voltages</title>" + o;
    el["circuit-title"].textContent = "Inside the card: the " + band.id + " band";
  }

  function drawVolts() {
    el.volts.innerHTML = "";
    BANDS.forEach(function (band, i) {
      paramsOf(band).forEach(function (param) {
        var v = cardVolts(i, param);
        var item = make("li", "demo__volt is-" + param + (hot === i + " " + param ? " is-hot" : "") + (i === active ? " is-active" : ""));
        item.appendChild(make("span", "demo__volt-name", band.id + " " + (param === "q" ? "Q" : PARAMS[param].label.toLowerCase())));
        item.appendChild(make("b", "", v.toFixed(2) + " V"));
        var bar = make("span", "demo__bar"), fill = make("i");
        fill.style.width = (v / VREF) * 100 + "%";
        bar.appendChild(fill);
        item.appendChild(bar);
        item.appendChild(make("small", "", "number sent: " + code(v)));
        el.volts.appendChild(item);
      });
    });
    var slot = tracks[picked].slot;
    el["volts-title"].textContent = live()
      ? "All ten control voltages of the card in slot " + NUMERALS[slot]
      : open ? "No card, so no control voltages" : "The song is closed, so every voltage is back to zero";
  }

  function drawPlugin() {
    var track = tracks[picked];
    el.plugin.hidden = !open;
    el.closed.hidden = open;
    el.name.textContent = "Libra on " + track.name + (track.slot === null ? ": no free card" : ", using the card in slot " + NUMERALS[track.slot]);
    controls.forEach(function (set, i) {
      var s = track.bands[i], band = BANDS[i];
      set.column.className = "demo__band" + (i === active ? " is-active" : "");
      set.select.setAttribute("aria-pressed", String(i === active));
      paramsOf(band).forEach(function (param) {
        var shown = showValue(band, s, param);
        set.inputs[param].value = s[param];
        set.inputs[param].setAttribute("aria-valuetext", shown);
        set.outputs[param].textContent = shown;
      });
      if (set.toggle) set.toggle.textContent = "Shape: " + (s.shelf ? "shelf" : "bell");
    });
    drawCurve();
  }

  function drawRack() {
    el.tracks.innerHTML = "";
    tracks.forEach(function (track, i) {
      var button = make("button", "", track.name);
      button.type = "button";
      button.disabled = !open;
      button.setAttribute("aria-pressed", String(open && i === picked));
      button.addEventListener("click", function () {
        picked = i;
        drawRack();
        draw();
        el.tracks.children[i].focus();
        say(track.slot === null ? track.name + " has no card." : track.name + " is using the Libra card in slot " + NUMERALS[track.slot] + ".");
      });
      el.tracks.appendChild(button);
    });
    el.rack.innerHTML = "";
    NUMERALS.forEach(function (numeral, slot) {
      var user = -1, fitted = FITTED.indexOf(slot) >= 0;
      if (open) tracks.forEach(function (t, i) { if (t.slot === slot) user = i; });
      var li = make("li", (fitted ? "is-fitted" : "") + (user >= 0 ? " is-used" : "") + (user >= 0 && user === picked ? " is-picked" : ""));
      li.appendChild(make("b", "", numeral));
      li.appendChild(make("span", "", user >= 0 ? tracks[user].name : fitted ? "free" : "empty"));
      el.rack.appendChild(li);
    });
    el.session.textContent = open ? "Save and close the song" : "Open the song again";
    el.add.disabled = !open || !WAITING.length;
  }

  function draw() { drawPlugin(); drawCircuit(); drawVolts(); }

  /* -------------------------------------------------------------- buttons */
  el.session.addEventListener("click", function () {
    open = !open;
    hot = "";
    drawRack();
    draw();
    say(open
      ? "Every plugin loaded its saved numbers and sent them to its card. All the voltages are back where they were, and nobody touched the hardware."
      : "The settings are saved in the session file. The cards are flat again and free for another song.");
  });

  el.add.addEventListener("click", function () {
    var free = FITTED.filter(function (slot) { return !tracks.some(function (t) { return t.slot === slot; }); });
    var slot = free.length ? free[0] : null;
    var track = { name: WAITING.shift(), slot: slot, bands: flat() };
    tracks.push(track);
    picked = tracks.length - 1;
    drawRack();
    draw();
    say(slot === null
      ? "All four Libra cards are in use, so the plugin on " + track.name + " says that no card is free. A fifth card in the rack would fix that."
      : "The plugin on " + track.name + " found a free Libra card in slot " + NUMERALS[slot] + " and claimed it.");
  });

  root.hidden = false;
  drawRack();
  draw();
  say("Move any slider to see which voltage changes, and what it does inside the card.");
  // the section was still hidden when the browser looked for the link's target
  if (/^#demo/.test(location.hash)) root.scrollIntoView();
})();
