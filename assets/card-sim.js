/*
  card-sim.js
  -----------
  "Turn a knob, watch the voltages" on the four card pages: part of one channel strip
  (surface.js) next to a simplified schematic of the card, with live control voltages.

  Where the numbers come from
  - The settings follow the bucket firmware's cv_mapping.c: tapers, pan law, fader law,
    DAC range (0 to 2.0475 V in 0.5 mV steps) and which logic lines go high.
  - Every control voltage is shown after its scaling op-amp, at the VCA's control pin. It is
    worked out from the resistors in the final report's appendix schematics, with the
    thermistor at its nominal 47.0 kOhm (24 degrees C).
  - Logic lines are 3.3 V from the 74HC595s. On the EQ card they are shown after its 10k/120k divider.
  The drawings leave out most parts on purpose.

  The section is hidden in the HTML and shown from here, so without JavaScript the page
  simply doesn't have it.
*/
var CardSim = (function () {
  "use strict";

  /* ================================================================ model (no page needed) */
  var NTC = 47.0, VREF = -2.5, DAC_STEP = 0.0005, DAC_MAX = 4095;   // kOhm, V
  var MV_2180 = 6.1, MV_SSI = 33;                                   // VCA control: mV per dB
  var LOGIC = 3.3;

  /* The scaling op-amp: DAC through rcv and the -2.5 V reference through roff, then the thermistor
     with rp across it, then an inverting op-amp with feedback rf. All in kOhm.
     Pin voltage in mV = offset - slope * DAC volts */
  function scaler(rcv, roff, rp, rf) {
    var rth = rcv * roff / (rcv + roff), zt = rp * NTC / (rp + NTC), k = rf * rth / (rth + zt);
    return { offset: -1000 * k * VREF / roff, slope: 1000 * k / rcv };
  }
  var SCALE = {
    input: scaler(182, 301, 39.2, 66.5),
    eqFreq: scaler(88.7 + 14, 130, 20, 20 + 29.4),
    eqQ: scaler(88.7 + 14, 130, 20, 29.4 + 14),
    eqGain: scaler(88.7, 130, 20, 20 + 10),
    send: scaler(200, 274, 42.2, 357),
    out: scaler(133, 698, 38.3, 24)
  };
  function code(volts) { return !(volts > 0) ? 0 : Math.min(DAC_MAX, Math.round(volts / DAC_STEP)); }
  function pin(scale, n) { return scale.offset - scale.slope * n * DAC_STEP; }          // mV
  // the DAC code whose pin voltage is closest to mv
  function codeFor(scale, mv) { return code((scale.offset - mv) / scale.slope); }

  function log10(x) { return Math.log(x) / Math.LN10; }
  function dB(x) { return 20 * log10(x); }
  function gain(db) { return Math.pow(10, db / 20); }
  function panDb(c) {
    var t = (c + 1) * Math.PI / 4, l = Math.cos(t), r = Math.sin(t);
    return [l > 1e-6 ? dB(l) : -Infinity, r > 1e-6 ? dB(r) : -Infinity];
  }

  // cv_mapping.c, sections 6-11: DAC code at the two ends of each knob
  var LINES = {
    LF: { shelf: [92, 3265.349], bell: [832, 4004.016] }, LMF: { bell: [99.632, 3996.632] },
    HMF: { bell: [114, 4011.353] }, HF: { shelf: [838.325, 4051.675], bell: [78, 3288.683] }
  };
  var Q_LINES = { LMF: [3943, 56.314], HMF: [3932, 63.98] };
  var RANGES = { LF: [65, 550], LMF: [180, 2500], HMF: [500, 7000], HF: [1500, 13000] };
  var INPUT_RANGE = [[10, 65], [-36, 21], [-24, 33]], INPUT_FIXED = [40, -6, 6];
  function line(ends, x) { return Math.max(0, Math.min(DAC_MAX, Math.round(ends[0] + (ends[1] - ends[0]) * x))); }

  // one EQ band. s: { g: -1..1, f: 0..1, q: 0..1 (mid bands), bell }
  function band(name, s) {
    var mid = name === "LMF" || name === "HMF", bell = mid || s.bell;
    var a = bell ? 0.8501585 : 0.7806492, boost = 15 * (a * s.g + (1 - a) * s.g * s.g * s.g);
    var amount = gain(Math.abs(boost)) - 1;                           // how much of the filter is added back
    var gCode = amount > 1e-6 ? codeFor(SCALE.eqGain, -MV_2180 * dB(amount)) : 0;
    var fCode = line(LINES[name][bell ? "bell" : "shelf"], s.f);
    var out = { name: name, mid: mid, bell: bell, boost: boost, cut: boost < 0, amount: amount, off: gCode === 0,
                freq: RANGES[name][0] * Math.pow(RANGES[name][1] / RANGES[name][0], s.f), codes: { gain: gCode, freq: fCode },
                gainMv: pin(SCALE.eqGain, gCode), freqMv: pin(SCALE.eqFreq, fCode), q: 0.7 };
    out.gainDb = -out.gainMv / MV_2180;
    out.freqDb = -out.freqMv / MV_SSI;
    if (mid) {
      out.q = 0.5 * Math.pow(10, s.q);
      out.codes.q = line(Q_LINES[name], s.q);
      out.qMv = pin(SCALE.eqQ, out.codes.q);
      out.qDb = -out.qMv / MV_SSI;
    }
    // As a shelf, the filter itself is tuned a bit past the shelf so that the knob reads its half-way point
    var ends = LINES[name];
    out.f0 = bell ? out.freq : out.freq * gain((ends.shelf[0] - ends.bell[0]) * DAC_STEP * SCALE.eqFreq.slope / MV_SSI);
    return out;
  }
  // what a band does at frequency f, in dB, from its transfer function
  function bandDb(b, f) {
    if (b.off) return 0;
    var w = f / b.f0, re = 1 - w * w, im = w / b.q, d = re * re + im * im, nr = 0, ni = im;
    if (!b.bell) { ni = 20 / 46.4 * w; nr = b.name === "LF" ? 1 : -w * w; }   // the shelf keeps a little band-pass (46.4k)
    var hr = 1 + b.amount * (nr * re + ni * im) / d, hi = b.amount * (ni * re - nr * im) / d;
    var db = 10 * log10(hr * hr + hi * hi);
    return b.cut ? -db : db;
  }

  // the input card. s: { source: 0 mic, 1 line, 2 Hi-Z, gain: 0..1, phase, hpf, p48 }, wasPadded: pad state before
  function input(s, wasPadded) {
    var r = INPUT_RANGE[s.source], c = 2 * s.gain - 1, a = 3 / 3.8;
    var total = 0.5 * (r[0] + r[1]) + 0.5 * (r[1] - r[0]) * (a * c + (1 - a) * c * c * c);
    var mic = s.source === 0, pad = mic && (total < 38 || (total <= 42 && wasPadded));
    var fixed = mic && pad ? 20 : INPUT_FIXED[s.source];
    var n = codeFor(SCALE.input, -MV_2180 * (total - fixed)), mv = pin(SCALE.input, n), vcaDb = -mv / MV_2180;
    return { total: fixed + vcaDb, fixed: fixed, code: n, mv: mv, vcaDb: vcaDb, pad: pad, mic: mic, line: s.source === 1, hiz: s.source === 2,
             phase: !!s.phase, hpf: !!s.hpf, p48: !!s.p48 && mic, source: s.source };
  }
  function lowCutDb(f) { var x = Math.pow(f / 90.6, 4); return 10 * log10(x / (1 + x)); }

  // the sends card. s: { levels: [0..1 x 4], pans: [-1..1 x 2] }
  function sends(s) {
    function level(x) { return x > 0 ? 10 + 60 * log10(x) : -Infinity; }
    function cell(name, wanted) {
      var n = wanted > -1000 ? codeFor(SCALE.send, -MV_SSI * wanted) : 0, mv = pin(SCALE.send, n);
      return { name: name, code: n, mv: mv, db: -mv / MV_SSI, off: n === 0 };
    }
    var l = s.levels.map(level), p1 = panDb(s.pans[0]), p2 = panDb(s.pans[1]);
    return [cell("Send 1 L", l[0] + p1[0]), cell("Send 1 R", l[0] + p1[1]), cell("Send 2 L", l[1] + p2[0]),
            cell("Send 2 R", l[1] + p2[1]), cell("Send 3", l[2]), cell("Send 4", l[3])];
  }

  // the output card. travel and pan: 0..1 and -1..1
  var FADER = [[65535, 12], [57140, 6], [44380, 0], [32007, -6], [23612, -12], [18160, -20], [12956, -30], [8828, -40], [5433, -50], [2543, -60]];
  function faderDb(travel) {
    var p = Math.round(travel * 65535);
    if (p <= 0) return -Infinity;
    if (p < 2543) return -60 - 40 * (2543 - p) / 2543;
    for (var i = 1; i < FADER.length; i++) {
      if (p >= FADER[i][0]) return FADER[i][1] + (p - FADER[i][0]) / (FADER[i - 1][0] - FADER[i][0]) * (FADER[i - 1][1] - FADER[i][1]);
    }
    return 12;
  }
  function output(travel, pan) {
    var fader = faderDb(travel), p = panDb(pan);
    var over = Math.max(0, fader + Math.max(p[0], p[1]) - SCALE.out.offset / MV_2180);  // past the VCAs' most gain
    function side(wanted) {
      var n = wanted > -1000 ? codeFor(SCALE.out, MV_2180 * wanted) : DAC_MAX, mv = pin(SCALE.out, n);
      return { code: n, mv: mv, db: mv / MV_2180, floor: n === DAC_MAX };
    }
    return { fader: fader, left: side(fader + p[0] - over), right: side(fader + p[1] - over), on: fader > -Infinity, pan: pan };
  }
  // logic lines after their dividers (series resistor, then the pull-down), in volts
  var DIVIDER = { eq: 120 / 130, input: 1, relay: 1, mix: 1 };
  function logicVolts(on, where) { return on ? LOGIC * DIVIDER[where] : 0; }

  var model = { SCALE: SCALE, pin: pin, band: band, bandDb: bandDb, input: input, sends: sends, output: output, logicVolts: logicVolts };
  if (typeof document === "undefined") return model;

  /* ================================================================ page helpers */
  var hot = {}, HOT_MS = 1300;
  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  function sign(v) { return v < 0 ? "\u2212" : "+"; }
  function mV(v) { var r = Math.round(v); return (r === 0 ? "" : sign(r)) + Math.abs(r) + " mV"; }
  function volt(v) { var r = Math.round(v / 10) / 100; return (r === 0 ? "" : sign(r)) + Math.abs(r).toFixed(2) + " V"; }
  function db1(v) {
    if (v === -Infinity) return "\u2212\u221e dB";
    var r = Math.round(v * 10) / 10;
    return (r === 0 ? "" : sign(r)) + Math.abs(r).toFixed(1) + " dB";
  }
  function db0(v) { return sign(v) + Math.abs(v) + " dB"; }
  function hertz(f) { return f < 1000 ? Math.round(f) + " Hz" : (f / 1000).toFixed(f < 10000 ? 2 : 1) + " kHz"; }
  function times(db) { var g = gain(db); return "\u00d7" + (g >= 10 ? g.toFixed(0) : g >= 0.1 ? g.toFixed(2) : g.toFixed(3)); }

  /* ---------------------------------------------------------------- drawing */
  function hotClass(id) { return hot[id] ? " is-hot" : ""; }
  function wire(d, off) { return '<path class="sch-w' + (off ? " is-off" : "") + '" d="' + d + '"/>'; }
  function dot(x, y) { return '<circle class="sch-dot" cx="' + x + '" cy="' + y + '" r="4.5"/>'; }
  function text(cls, x, y, t, anchor) { return '<text class="' + cls + '" x="' + x + '" y="' + y + '" text-anchor="' + (anchor || "middle") + '">' + t + "</text>"; }
  function note(x, y, t, anchor) { return text("cs-note", x, y, t, anchor); }
  function strong(x, y, t, anchor) { return text("cs-strong", x, y, t, anchor); }
  function port(x, y, w, t) {
    return '<path class="sch-port" d="M' + x + " " + (y - 15) + "h" + (w - 12) + "l12 15l-12 15h-" + (w - 12) + 'z"/>' + strong(x + (w - 6) / 2, y + 5.5, t);
  }
  function amp(x, y, w, h) { return '<path class="sch-p" d="M' + x + " " + (y - h) + "L" + (x + w) + " " + y + "L" + x + " " + (y + h) + 'Z"/>'; }
  function vca(cx, cy, dir, id) {        // a gain cell: triangle pointing right (1), left (-1) or down (0)
    var d = dir === 0 ? "M" + (cx - 27) + " " + (cy - 25) + "H" + (cx + 27) + "L" + cx + " " + (cy + 27) + "Z"
      : "M" + (cx - 25 * dir) + " " + (cy - 27) + "L" + (cx + 27 * dir) + " " + cy + "L" + (cx - 25 * dir) + " " + (cy + 27) + "Z";
    return '<path class="cs-vca' + hotClass(id) + '" d="' + d + '"/>';
  }
  function sum(x, y) { return '<circle class="sch-p" cx="' + x + '" cy="' + y + '" r="21"/><path class="sch-icon" d="M' + (x - 9) + " " + y + "h18M" + x + " " + (y - 9) + 'v18"/>'; }
  function integrator(x, y) {
    return '<rect class="sch-p" x="' + x + '" y="' + (y - 27) + '" width="52" height="54" rx="8"/><path class="sch-icon" d="M' + (x + 35) + " " + (y - 14) + 'c-7 -5 -9 1 -9 8v13c0 7 -2 12 -9 7"/>';
  }
  function badge(id, kind, cx, y, w, title, value) {     // a voltage: rounded for control voltages, square for logic
    return '<g class="cs-badge is-' + kind + hotClass(id) + '"><rect x="' + (cx - w / 2) + '" y="' + y + '" width="' + w + '" height="58" rx="' + (kind === "cv" ? 14 : 2) + '"/>' +
      '<text class="cs-badge__title" x="' + cx + '" y="' + (y + 21) + '">' + title + '</text><text class="cs-badge__volts" x="' + cx + '" y="' + (y + 47) + '">' + value + "</text></g>";
  }
  function cvLine(id, d) { return '<path class="cs-line is-cv' + hotClass(id) + '" d="' + d + '"/>'; }
  function logicLine(id, on, d) { return '<path class="cs-line is-logic' + (on ? " is-high" : "") + hotClass(id) + '" d="' + d + '"/>'; }
  // a switch: contacts at a (0) and b (1), moving arm from the common contact c
  function toggle(id, a, b, c, on) {
    var to = on ? b : a, o = '<path class="cs-arm' + hotClass(id) + '" d="M' + c[0] + " " + c[1] + "L" + to[0] + " " + to[1] + '"/>';
    [a, b, c].forEach(function (p) { o += '<circle class="cs-contact" cx="' + p[0] + '" cy="' + p[1] + '" r="5"/>'; });
    return o;
  }
  // on/off switch along a horizontal wire
  function breaker(id, x, y, on) {
    return '<path class="cs-arm' + hotClass(id) + '" d="M' + x + " " + y + (on ? "h40" : "l35 -20") + '"/><circle class="cs-contact" cx="' + x + '" cy="' + y + '" r="5"/><circle class="cs-contact" cx="' + (x + 40) + '" cy="' + y + '" r="5"/>';
  }
  // a little scope: the size of the sine follows the level in dB
  function scope(x, y, w, db, flip) {
    var size = db === -Infinity ? 0 : 27 * Math.min(1, gain((db - 12) * 0.55)), d = "";
    for (var i = 0; i <= 32; i++) d += (i ? "L" : "M") + (x + 8 + (w - 16) * i / 32).toFixed(1) + " " + (y - (flip ? -1 : 1) * size * Math.sin(i / 32 * 4 * Math.PI)).toFixed(1);
    return '<rect class="cs-scope" x="' + x + '" y="' + (y - 32) + '" width="' + w + '" height="64" rx="8"/><path class="cs-wave" d="' + d + '"/>';
  }

  function plot(range, step, curve) {    // response, 20 Hz to 20 kHz
    var W = 1000, H = 230, L = 58, B = 200, T = 14, o = "";
    function x(f) { return L + (W - L - 14) * log10(f / 20) / 3; }
    function y(v) { return B - (B - T) * (v - range[0]) / (range[1] - range[0]); }
    [100, 1000, 10000].forEach(function (f) { o += '<path class="cs-grid" d="M' + x(f).toFixed(1) + " " + T + "V" + B + '"/>' + note(x(f), 222, f < 1000 ? f + " Hz" : f / 1000 + " kHz"); });
    for (var v = Math.ceil(range[0] / step) * step; v <= range[1]; v += step) {
      o += '<path class="cs-grid' + (v === 0 ? " is-zero" : "") + '" d="M' + L + " " + y(v).toFixed(1) + "H" + (W - 14) + '"/>' + note(L - 8, y(v) + 5, (v > 0 ? "+" : v < 0 ? "\u2212" : "") + Math.abs(v), "end");
    }
    var d = "";
    for (var i = 0; i <= 200; i++) {
      var f = 20 * Math.pow(1000, i / 200), val = Math.max(range[0], Math.min(range[1], curve.at(f)));
      d += (i ? "L" : "M") + x(f).toFixed(1) + " " + y(val).toFixed(1);
    }
    o += '<path class="cs-curve" d="' + d + '"/>';
    (curve.marks || []).forEach(function (m) {
      o += '<circle class="cs-mark' + (m.active ? " is-active" : "") + '" cx="' + x(m.f).toFixed(1) + '" cy="' + y(Math.max(range[0], Math.min(range[1], curve.at(m.f)))).toFixed(1) + '" r="' + (m.active ? 8 : 5) + '"/>';
    });
    return o;
  }

  /* ================================================================ the four cards */
  var U = 65535;
  function s16(v) { return v >= 0 ? v / 32767 : v / 32768; }
  var EQ_NAMES = ["LF", "LMF", "HMF", "HF"];
  var CARDS = {};

  /* ---------------------------------------------------------------- input */
  CARDS.input = {
    part: { crops: [[17, 76.5], [265, 300.5]], controls: ["knob0", "source", "mic", "line", "hiz", "phase", "p48", "hpf"],
            label: "Input controls of channel 1",
            setup: function (ch) { ch.source = 0; ch.p.input = 40000; ch.page = "eq"; } },
    size: [1100, 450],
    title: "input card",
    hint: "Turn the red knob (drag up or down, scroll, or use the arrow keys) and press the buttons.",
    start: "Turn the red knob, or press a button, to see which voltage changes and what it does to the sound.",
    unit: mV,
    read: function (ch, was) {
      return input({ source: ch.source, gain: ch.p.input / U, phase: ch.on.phase, hpf: ch.on.hpf, p48: ch.on.p48 }, was ? was.pad : false);
    },
    values: function (m) {
      function l(id, name, on, where, what) { return { id: id, name: name, on: on, volts: logicVolts(on, where), what: what }; }
      return {
        cv: [{ id: "gain", name: "Input gain", mv: m.mv, from: -SCALE.input.slope * 2.0475 + SCALE.input.offset, to: SCALE.input.offset, what: "VCA at " + db1(m.vcaDb) }],
        logic: [l("p48", "Phantom", m.p48, "relay", m.p48 ? "+48 V on" : "off"), l("mic", "Mic select", m.mic, "relay", m.mic ? "allows +48 V" : "blocks +48 V"),
                l("pad", "Pad", m.pad, "relay", m.mic ? "preamp at " + db0(m.fixed) : "preamp not in use"), l("line", "Line select", m.line, "input", m.line ? "line" : "mic"),
                l("hiz", "Hi-Z select", m.hiz, "input", m.hiz ? "Hi-Z" : "mic or line"), l("phase", "Phase", m.phase, "input", m.phase ? "flipped" : "normal"),
                l("hpf", "High-pass", m.hpf, "input", m.hpf ? "in" : "out")]
      };
    },
    draw: function (m, v) {
      function lv(i) { return v.logic[i].volts.toFixed(2) + " V"; }
      var o = "", mic = m.mic, w = 114;
      // audio
      o += port(14, 190, 64, "Mic") + port(14, 290, 64, "Line") + port(14, 390, 64, "Hi-Z");
      o += wire("M78 190H282", !mic) + wire("M78 290H282", !m.line) + wire("M78 390H282", !m.hiz);
      o += wire("M345 190H421", !mic) + wire("M345 290H421", !m.line) + wire("M345 390H520V290H546", !m.hiz) + wire("M456 240H546", m.hiz);
      o += amp(282, 190, 63, 32) + amp(282, 290, 63, 32) + amp(282, 390, 63, 32);
      o += strong(310, 241, mic ? db0(m.fixed) : "+40 dB") + strong(310, 341, "\u22126 dB") + strong(310, 441, "+6 dB");
      o += note(158, 180, "mic preamp") + note(180, 280, "line receiver") + note(180, 380, "instrument buffer");
      // phantom: two switches in a row
      o += strong(14, 119, "48 V", "start").replace("cs-strong", "cs-strong is-small");
      o += wire("M52 114H60M100 114H166M206 114H232V190", !m.p48) + dot(232, 190) + breaker("p48", 60, 114, m.p48) + breaker("mic", 166, 114, mic);
      // polarity
      o += wire("M582 265H604") + wire("M604 265V235H672", m.phase) + wire("M604 265V300H614M652 300H672", !m.phase) + dot(604, 265);
      o += amp(614, 300, 38, 24) + note(626, 305, "\u22121") + note(645, 346, "flip");
      // low cut
      o += wire("M708 268H732") + wire("M732 268V235H802", m.hpf) + wire("M732 268V300H744M790 300H802", !m.hpf) + dot(732, 268);
      o += '<rect class="sch-p" x="744" y="280" width="46" height="40" rx="7"/><path class="sch-icon" d="M752 309c9 0 9 -17 16 -17h14"/>' + note(767, 346, "90 Hz high-pass");
      o += wire("M838 268H926M977 268H1002") + scope(1002, 268, 88, m.total - (mic ? 40 : m.line ? 0 : 12), m.phase);
      o += strong(1046, 326, db1(m.total)) + note(1046, 346, "in total") + strong(950, 326, db1(m.vcaDb)) + note(950, 346, "gain VCA");
      // voltages
      o += logicLine("p48", m.p48, "M62 66V80L80 104") + logicLine("mic", mic, "M186 66V104") + logicLine("pad", m.pad, "M310 66V172");
      o += logicLine("line", m.line, "M437 66V" + (m.line ? 262 : 212)) + logicLine("hiz", m.hiz, "M564 66V" + (m.hiz ? 275 : 250));
      o += logicLine("phase", m.phase, "M690 66V" + (m.phase ? 282 : 250)) + logicLine("hpf", m.hpf, "M820 66V" + (m.hpf ? 282 : 250)) + cvLine("gain", "M950 66V255");
      o += toggle("line", [421, 190], [421, 290], [456, 240], m.line) + toggle("hiz", [546, 240], [546, 290], [582, 265], m.hiz);
      o += toggle("phase", [672, 235], [672, 300], [708, 268], m.phase) + toggle("hpf", [802, 235], [802, 300], [838, 268], m.hpf);
      o += vca(950, 268, 1, "gain");
      o += badge("p48", "logic", 62, 8, w, "PHANTOM", lv(0)) + badge("mic", "logic", 186, 8, w, "MIC", lv(1)) + badge("pad", "logic", 310, 8, w, "PAD", lv(2));
      o += badge("line", "logic", 437, 8, w, "LINE", lv(3)) + badge("hiz", "logic", 564, 8, w, "HI-Z", lv(4)) + badge("phase", "logic", 690, 8, w, "PHASE", lv(5));
      o += badge("hpf", "logic", 820, 8, w, "HIGH-PASS", lv(6)) + badge("gain", "cv", 950, 8, 130, "GAIN", mV(m.mv));
      return o;
    },
    plot: function (m) { return plot([-40, 70], 20, { at: function (f) { return m.total + (m.hpf ? lowCutDb(f) : 0); } }); },
    plotTitle: "Gain of the whole card, in dB",
    explain: function (m, was) {
      if (m.source !== was.source) return ["mic", "line", "Hi-Z"][m.source] + " input selected" + ". The logic lines moved the source switches" + (m.mic ? "." : ", and with the mic line low, phantom power can\u2019t turn on.") + " The gain voltage changed too, because each source starts from a different fixed gain.";
      if (m.pad !== was.pad) return m.pad ? "Below about 40 dB in total, the pad line goes high and a relay drops the preamp from +40 to +20 dB. The gain voltage jumps to " + mV(m.mv) + " so the VCA makes up the 20 dB, and the level you hear stays put."
        : "The pad line went low, so the preamp is back at +40 dB. The gain voltage jumped to " + mV(m.mv) + " to take the extra 20 dB back out.";
      if (m.phase !== was.phase) return m.phase ? "The phase line is high. The switch now takes the signal after the \u22121 amplifier, so the wave comes out upside down." : "The phase line is low, and the signal skips the \u22121 amplifier.";
      if (m.hpf !== was.hpf) return m.hpf ? "The high-pass line is high. The signal now goes through the 90 Hz filter, which takes out rumble below the voice." : "The high-pass line is low, and the signal goes around the filter.";
      if (m.p48 !== was.p48) return m.p48 ? "Phantom power is on. It needs both lines high, the phantom line and the mic line, so one stuck line can\u2019t put 48 V on the wrong input." : "Phantom power is off.";
      return "The gain voltage is now " + mV(m.mv) + ", so the VCA is at " + db1(m.vcaDb) + ". With the fixed " + db0(m.fixed) + " in front of it, the card\u2019s total is " + db1(m.total) + ".";
    },
    blocked: function (ch) { return ch.on.p48 && ch.source !== 0; },
    blockedText: "The phantom button is lit, but this isn\u2019t the mic input. The mic line is low, so 48 V stays off."
  };

  /* ---------------------------------------------------------------- EQ */
  var active = "HMF";
  CARDS.eq = {
    part: { crops: [[98, 300.5]], controls: ["knob1", "knob2", "knob3", "knob4", "knob5", "knob6", "knob7", "knob8"],
            label: "EQ controls of channel 1",
            setup: function (ch) {
              ch.page = "eq";
              var e = ch.p.eq;
              e.LF.g = 9000; e.LMF.g = -14000; e.LMF.f = 26000; e.LMF.q = 38000; e.HMF.g = 16000; e.HMF.f = 36000; e.HMF.q = 24000; e.HF.g = 11000; e.HF.f = 38000;
            } },
    size: [1040, 470],
    title: "EQ card",
    hint: "On each pair of knobs, the upper one is gain and the lower one is frequency. Push a mid band\u2019s gain knob in while you turn it to set Q. Hold the LF or HF gain knob for two seconds to switch between shelf and bell.",
    start: "Turn any knob to see which voltage changes, and what it does inside that band.",
    unit: mV,
    push: "Push the gain knobs in (Q)",
    read: function (ch) {
      var bands = {};
      EQ_NAMES.forEach(function (n) { var b = ch.p.eq[n]; bands[n] = band(n, { g: s16(b.g), f: b.f / U, q: (b.q || 0) / U, bell: b.bell }); });
      return bands;
    },
    // which band was touched, so the drawing can follow
    follow: function (m, was) {
      EQ_NAMES.forEach(function (n) { if (JSON.stringify(m[n]) !== JSON.stringify(was[n])) active = n; });
    },
    values: function (m) {
      var cv = [], logic = [];
      EQ_NAMES.forEach(function (n) {
        var b = m[n], lo = SCALE.eqGain;
        cv.push({ id: n + " gain", name: n + " gain", mv: b.gainMv, from: lo.offset - lo.slope * 2.0475, to: lo.offset, what: b.off ? "VCA shut off" : "VCA at " + db1(b.gainDb), active: n === active });
        cv.push({ id: n + " freq", name: n + " freq", mv: b.freqMv, from: pin(SCALE.eqFreq, 4095), to: SCALE.eqFreq.offset, what: hertz(b.freq), active: n === active });
        if (b.mid) cv.push({ id: n + " q", name: n + " Q", mv: b.qMv, from: pin(SCALE.eqQ, 4095), to: SCALE.eqQ.offset, what: "Q " + b.q.toFixed(2), active: n === active });
      });
      EQ_NAMES.forEach(function (n) { logic.push({ id: n + " cut", name: n + " cut", on: m[n].cut, volts: logicVolts(m[n].cut, "eq"), what: m[n].cut ? "wired to cut" : "wired to boost", active: n === active }); });
      ["LF", "HF"].forEach(function (n) { logic.push({ id: n + " bell", name: n + " shape", on: m[n].bell, volts: logicVolts(m[n].bell, "eq"), what: m[n].bell ? "bell" : "shelf", active: n === active }); });
      return { cv: cv, logic: logic };
    },
    draw: function (m) {
      var b = m[active], n = active, cut = b.cut, shelf = !b.bell, high = n === "HF", o = "";
      var F = n + " freq", G = n + " gain", Q = n + " q", CUT = n + " cut", BELL = n + " bell";
      // audio straight through, along the bottom
      o += port(14, 400, 56, "In") + wire("M70 400H889M931 400H966") + port(966, 400, 62, "Out") + note(560, 390, "original signal");
      // boost or cut
      o += wire("M118 400V300", cut) + wire("M950 400V448H174V408A8 8 0 0 1 174 392V300", !cut) + dot(118, 400) + dot(950, 400);
      o += note(108, 322, "boost", "end") + note(167, 322, "cut", "end");
      if (cut) o += note(560, 440, "from the output, back into the filter");
      o += '<rect class="cs-group" x="' + (b.mid ? 185 : 226) + '" y="100" width="' + (b.mid ? 547 : 488) + '" height="236" rx="14"/>' + note(500, 326, "filter: picks out one part of the sound");
      o += wire(b.mid ? "M146 250V200H190M242 200H259" : "M146 250V200H259");
      // filter
      o += wire("M301 200H345M397 200H425M477 200H545M597 200H620M672 200H700");
      o += wire("M700 200V298H280V221") + dot(700, 200);
      o += b.mid ? wire("M500 200V136H344M293 136H280V179") : wire("M500 200V136H280V179");
      o += dot(500, 200) + sum(280, 200) + integrator(425, 200) + integrator(620, 200);
      // which filter output is used
      if (b.mid) o += wire("M500 136H740V200H829") + dot(500, 136);
      else {
        o += wire("M500 136H768V168", shelf) + dot(500, 136);
        o += high ? wire("M322 200V272H768V232", !shelf) + dot(322, 200) : wire("M700 200H740V232H768", !shelf);
        o += wire("M804 200H829") + note(762, 126, "bell") + note(762, 252, "shelf", "end");
      }
      o += wire("M881 200H910V379") + sum(910, 400);
      // voltages
      o += cvLine(F, "M452 66V84M370 185V84H570V185") + cvLine(G, "M855 66V185");
      if (b.mid) o += cvLine(Q, "M216 66V185M216 84H318V121");
      o += logicLine(CUT, cut, "M98 272H" + (cut ? 154 : 132));
      if (!b.mid) o += logicLine(BELL, b.bell, "M816 262L" + (b.bell ? "788 186" : "788 218"));
      o += toggle(CUT, [118, 300], [174, 300], [146, 250], cut);
      if (!b.mid) o += toggle(BELL, [768, 232], [768, 168], [804, 200], b.bell);
      o += vca(370, 200, 1, F) + vca(570, 200, 1, F) + vca(855, 200, 1, G);
      if (b.mid) o += vca(216, 200, 1, Q) + vca(318, 136, -1, Q);
      o += badge(F, "cv", 452, 8, 166, n + " FREQUENCY", mV(b.freqMv)) + badge(G, "cv", 855, 8, 150, n + " GAIN", mV(b.gainMv));
      if (b.mid) o += badge(Q, "cv", 216, 8, 150, n + " Q", mV(b.qMv)) + strong(216, 250, times(b.qDb)); else o += note(216, 40, "Q is fixed at 0.7");
      o += badge(CUT, "logic", 50, 243, 94, n + " CUT", logicVolts(cut, "eq").toFixed(2) + " V");
      if (!b.mid) o += badge(BELL, "logic", 836, 262, 100, n + " SHAPE", logicVolts(b.bell, "eq").toFixed(2) + " V");
      o += strong(370, 250, times(b.freqDb)) + strong(570, 250, times(b.freqDb)) + strong(b.mid ? 855 : 862, 250, b.off ? "off" : times(b.gainDb));
      o += note(451, 246, "integrator") + note(648, 246, "integrator");
      return o;
    },
    plot: function (m) {
      return plot([-18, 18], 6, { at: function (f) { return EQ_NAMES.reduce(function (t, n) { return t + bandDb(m[n], f); }, 0); },
                                  marks: EQ_NAMES.map(function (n) { return { f: m[n].freq, active: n === active }; }) });
    },
    plotTitle: "Frequency response of all four bands, in dB",
    explain: function (m, was) {
      var b = m[active], w = was[active], n = active;
      if (b.bell !== w.bell) return "The " + n + " shape line went " + (b.bell ? "high" : "low") + ". The band now takes its sound from a different output of the same filter, which makes it a " + (b.bell ? "bell" : "shelf") + ". The frequency voltage shifted as well, so the knob still reads the right frequency.";
      if (b.freq !== w.freq) return n + " is now at " + hertz(b.freq) + ". One voltage, " + mV(b.freqMv) + ", sets two VCAs together. They let " + times(b.freqDb) + " of the current into both integrators, and how fast those run is the frequency.";
      if (b.q !== w.q) return n + " Q is now " + b.q.toFixed(2) + ". At " + mV(b.qMv) + ", the two Q VCAs are at " + times(b.qDb) + ". " + (b.q > 1.6 ? "Less damping makes the bell narrower," : "More damping makes the bell wider,") + " and turning the input down with it keeps the peak at the same height.";
      if (b.off) return n + " gain is at 0 dB. The voltage sits at " + mV(b.gainMv) + ", which shuts the VCA off, so this band adds nothing to the sound.";
      if (b.cut !== w.cut) return "The " + n + " cut line went " + (b.cut ? "high. The filter now listens to the band\u2019s own output, so it sits in a feedback loop and takes its frequencies away." : "low. The filter listens to the input again, so its frequencies are added on top.");
      return n + " gain is now " + db1(b.boost) + ". At " + mV(b.gainMv) + ", the gain VCA lets through " + times(b.gainDb) + " of the filtered sound. " + (b.cut ? "The cut line is high, so that much feedback pulls the band down." : "The cut line is low, so it is added to the original signal.");
    }
  };

  /* ---------------------------------------------------------------- sends */
  CARDS.sends = {
    part: { crops: [[98, 300.5]], controls: ["knob1", "knob2", "knob3", "knob4", "knob5", "knob7"],
            blank: [[0, 208, 37, 224.6], [0, 250, 37, 266]],   // the two knobs that sends don't use
            label: "Sends controls of channel 1", setup: function (ch) { ch.page = "sends"; ch.p.sends[2].l = 36000; ch.p.sends[3].l = 48000; } },
    size: [1040, 420],
    title: "sends card",
    hint: "The orange knobs are send 1 level and pan, and the yellow knobs are send 2. The green and blue knobs are the levels of sends 3 and 4, which are mono and have no pan.",
    start: "Turn any knob to see which voltages change, and how much sound each send gets.",
    unit: volt,
    read: function (ch) {
      var s = ch.p.sends;
      return { cells: sends({ levels: s.map(function (x) { return x.l / U; }), pans: [s16(s[0].pan), s16(s[1].pan)] }), raw: s.map(function (x) { return [x.l, x.pan]; }) };
    },
    values: function (m) {
      return { logic: [], cv: m.cells.map(function (c) {
        return { id: c.name, name: c.name, mv: c.mv, from: pin(SCALE.send, 4095), to: SCALE.send.offset, what: c.off ? "VCA shut off" : "VCA at " + db1(c.db) };
      }) };
    },
    draw: function (m) {
      var o = port(12, 116, 52, "In") + wire("M64 116H78M116 116H" + (178 + 5 * 150)) + amp(78, 116, 38, 26) + note(97, 162, "buffer");
      m.cells.forEach(function (c, i) {
        var x = 178 + i * 150, id = c.name;
        o += wire("M" + x + " 116V165M" + x + " 217V262") + (i < 5 ? dot(x, 116) : "");
        o += cvLine(id, "M" + (x + 46) + " 66V188H" + (x + 14)) + vca(x, 190, 0, id);
        o += badge(id, "cv", x + 14, 8, 134, id.toUpperCase(), volt(c.mv));
        o += strong(x + 26, 236, c.off ? "off" : db1(c.db), "start") + scope(x - 50, 294, 100, c.off ? -Infinity : c.db) + wire("M" + x + " 326V348");
        o += '<rect class="sch-port" x="' + (x - 46) + '" y="348" width="92" height="30" rx="4"/>' + strong(x, 368, id);
      });
      return o + note(553, 408, "each output goes to its own aux bus, where the other channels are added in");
    },
    explain: function (m, was) {
      var i = 0;
      for (var k = 0; k < 4; k++) if (m.raw[k][0] !== was.raw[k][0] || m.raw[k][1] !== was.raw[k][1]) i = k;
      if (i > 1) {
        var c = m.cells[i + 2];
        return c.off ? c.name + " is off. Its voltage is at the top, " + volt(c.mv) + ", which turns the VCA all the way down."
          : c.name + " is mono, so one voltage does it all. At " + volt(c.mv) + ", its VCA is at " + db1(c.db) + "." + (i === 2 ? " On the card, that voltage drives two VCA cells side by side." : "");
      }
      var l = m.cells[i * 2], r = m.cells[i * 2 + 1], moved = m.raw[i][1] !== was.raw[i][1];
      if (l.off && r.off) return "Send " + (i + 1) + " is off. Both voltages are at the top, " + volt(l.mv) + ", which turns both VCAs all the way down.";
      return (moved ? "Panning send " + (i + 1) + " moves its two voltages in opposite directions" : "The level of send " + (i + 1) + " moves both of its voltages together") + ": " + volt(l.mv) + " on the left and " + volt(r.mv) + " on the right. " +
        (moved ? "There is no pan circuit, only two VCAs set to different gains." : "A lower voltage means a louder send.");
    }
  };

  /* ---------------------------------------------------------------- output */
  CARDS.output = {
    part: { crops: [[265, 300.5], [312, 479]], controls: ["knob9", "fader"], blank: [[0, 425, 13, 500]],   // insert buttons
            label: "Fader and pan of channel 1", setup: function (ch) { ch.page = "sends"; ch.p.sends.forEach(function (x) { x.l = 0; x.pan = 0; }); } },
    size: [1040, 440],
    title: "output card",
    hint: "Drag the fader and turn the purple pan knob. Double-click the fader to put it back at 0 dB.",
    start: "Move the fader or the pan knob to see both voltages change.",
    unit: mV,
    read: function (ch) { return output(ch.fader, s16(ch.p.pan)); },
    values: function (m) {
      function side(id, name, s) { return { id: id, name: name, mv: s.mv, from: pin(SCALE.out, 4095), to: SCALE.out.offset, zero: 0, what: "VCA at " + db1(s.db) }; }
      return { cv: [side("L", "Fader + pan, L", m.left), side("R", "Fader + pan, R", m.right)],
               logic: [{ id: "mix", name: "Mix on", on: m.on, volts: logicVolts(m.on, "mix"), what: m.on ? "on the mix bus" : "off the mix bus" }] };
    },
    draw: function (m) {
      var o = port(14, 220, 56, "In") + wire("M70 220H130V130H205M130 220V310H205") + dot(130, 220);
      [["L", 130, m.left], ["R", 310, m.right]].forEach(function (s) {
        var y = s[1], up = s[0] === "L";
        o += wire("M257 " + y + "H350M412 " + y + "H545") + wire("M585 " + y + "H700", !m.on) + scope(700, y, 150, m.on ? s[2].db : -Infinity) + wire("M850 " + y + "H916", !m.on);
        o += amp(350, y, 62, 32) + note(378, y + 52, "balanced driver") + port(916, y, 88, up ? "Mix L" : "Mix R");
        o += cvLine(s[0], up ? "M230 66V115" : "M230 374V325") + vca(230, y, 1, s[0]) + strong(300, y - 14, db1(s[2].db));
        o += badge(s[0], "cv", 230, up ? 8 : 374, 190, up ? "FADER + PAN, LEFT" : "FADER + PAN, RIGHT", mV(s[2].mv));
      });
      o += '<rect class="cs-group is-open" x="478" y="76" width="176" height="288" rx="14"/>' + note(566, 66, "on the routing board");
      o += logicLine("mix", m.on, "M565 191V" + (m.on ? 134 : 121) + "M565 249V" + (m.on ? 306 : 301)) + breaker("mix", 545, 130, m.on) + breaker("mix", 545, 310, m.on);
      return o + badge("mix", "logic", 565, 191, 116, "MIX ON", logicVolts(m.on, "mix").toFixed(2) + " V");
    },
    explain: function (m, was) {
      if (!m.on) return "The fader is all the way down. The VCAs only reach about " + db1(pin(SCALE.out, 4095) / MV_2180) + ", so the mix line goes low and a switch takes the channel off the mix bus completely.";
      if (!was.on) return "The mix line is high again, so the channel is back on the mix bus.";
      var v = mV(m.left.mv) + " on the left and " + mV(m.right.mv) + " on the right";
      if (m.pan !== was.pan) return "Panning moves the two voltages apart: " + v + ". There is no pan circuit. The firmware just gives the two VCAs different gains.";
      if (m.left.floor && m.right.floor) return "Both VCAs are at their lowest, about " + db1(m.left.db) + ". The last bit of the fader\u2019s travel ends in a switch that takes the channel off the mix bus.";
      return "The fader is at " + db1(m.fader) + ". Both voltages moved together: " + v + ". 0 mV means the VCA leaves the sound alone, and every 6.1 mV below that turns it down by 1 dB.";
    }
  };

  /* ================================================================ the section */
  function build(root) {
    var card = CARDS[root.getAttribute("data-card-sim")];
    if (!card || typeof DigilogSurface === "undefined") return;
    root.className += " card-sim is-" + root.getAttribute("data-card-sim");
    var grid = make("div", "card-sim__grid"), strip = make("div", "card-sim__strip surface__window"), screen = make("div", "card-sim__screen");
    var info = make("div", "card-sim__info"), circuit = make("div", "card-sim__circuit"), volts = make("div", "card-sim__volts");
    [strip, screen, info, circuit, volts].forEach(function (n) { grid.appendChild(n); });

    info.appendChild(make("p", "card-sim__hint", card.hint));
    var tools = make("div", "card-sim__tools"), api = null, push = null;
    if (card.push) {
      push = make("button", "card-sim__button", card.push);
      push.type = "button"; push.setAttribute("aria-pressed", "false");
      push.addEventListener("click", function () { api.channel.pushed = !api.channel.pushed; push.setAttribute("aria-pressed", String(api.channel.pushed)); });
      tools.appendChild(push);
    }
    var again = make("button", "card-sim__button", "Reset");
    again.type = "button";
    tools.appendChild(again);
    info.appendChild(tools);
    var status = make("p", "card-sim__status", card.start);
    status.setAttribute("role", "status");
    info.appendChild(status);

    var chips = null;
    if (card === CARDS.eq) {
      chips = make("div", "card-sim__chips");
      chips.appendChild(make("span", "card-sim__chips-label", "Circuit of band"));
      EQ_NAMES.forEach(function (n) {
        var b = make("button", "card-sim__button", n);
        b.type = "button";
        b.addEventListener("click", function () { active = n; render(); });
        chips.appendChild(b);
      });
      circuit.appendChild(chips);
    }
    var scroll = make("div", "card-sim__scroll"), svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 " + card.size.join(" ")); svg.setAttribute("class", "sch"); svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Simplified schematic of the " + card.title + " with its live voltages, which are also listed below");
    scroll.appendChild(svg); circuit.appendChild(scroll);
    var graph = null;
    if (card.plot) {
      circuit.appendChild(make("p", "card-sim__plot-title", card.plotTitle));
      graph = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      graph.setAttribute("viewBox", "0 0 1000 230"); graph.setAttribute("class", "card-sim__plot"); graph.setAttribute("role", "img");
      graph.setAttribute("aria-label", card.plotTitle);
      var graphScroll = make("div", "card-sim__scroll is-plot");
      graphScroll.appendChild(graph); circuit.appendChild(graphScroll);
    }

    // the lists of voltages are made once, then updated
    var rows = {};
    function list(kind, heading, items) {
      if (!items.length) return;
      var box = make("div", "card-sim__list is-" + kind), ul = make("ul");
      box.appendChild(make("h3", "", heading)); box.appendChild(ul);
      items.forEach(function (v) {
        var li = make("li"), row = { li: li, name: make("span", "card-sim__name", v.name), value: make("b"), what: make("small") };
        li.appendChild(row.name); li.appendChild(row.value);
        if (kind === "cv") {
          var bar = make("span", "card-sim__bar");
          row.fill = make("i"); bar.appendChild(row.fill); li.appendChild(bar);
        }
        li.appendChild(row.what); ul.appendChild(li); rows[v.id] = row;
      });
      volts.appendChild(box);
    }

    var now = null, lastKey = "", first = true, blocked = false;
    function render() {
      var v = card.values(now);
      if (first) { list("cv", "Continuous control voltages", v.cv); list("logic", "Logic lines", v.logic); first = false; }
      svg.innerHTML = card.draw(now, v);
      if (graph) graph.innerHTML = card.plot(now);
      v.cv.concat(v.logic).forEach(function (x) {
        var row = rows[x.id], isCv = x.mv !== undefined;
        row.li.className = (hot[x.id] ? "is-hot" : "") + (x.active ? " is-active" : "") + (x.on ? " is-high" : "");
        row.value.textContent = isCv ? card.unit(x.mv) : x.volts.toFixed(2) + " V";
        row.what.textContent = (isCv ? "" : x.on ? "high, " : "low, ") + x.what;
        if (isCv) row.fill.style.left = Math.max(0, Math.min(100, (x.mv - x.from) / (x.to - x.from) * 100)).toFixed(1) + "%";
      });
      if (chips) Array.prototype.forEach.call(chips.querySelectorAll("button"), function (b) { b.setAttribute("aria-pressed", String(b.textContent === active)); });
    }
    function snapshot(v) { var o = {}; v.cv.concat(v.logic).forEach(function (x) { o[x.id] = x.mv !== undefined ? x.mv : x.volts; }); return o; }
    function heat(id) {
      clearTimeout(hot[id]);
      hot[id] = setTimeout(function () { delete hot[id]; render(); }, HOT_MS);
    }
    function onFrame(ch) {
      var m = card.read(ch, now), key = JSON.stringify(m), stuck = card.blocked ? card.blocked(ch) : false;
      if (stuck !== blocked) { blocked = stuck; if (stuck) status.textContent = card.blockedText; }
      if (key === lastKey) return;
      lastKey = key;
      if (now) {
        if (card.follow) card.follow(m, now);
        var a = snapshot(card.values(now)), b = snapshot(card.values(m));
        Object.keys(b).forEach(function (id) { if (a[id] !== b[id]) heat(id); });
        var said = card.explain(m, now);
        status.textContent = said.charAt(0).toUpperCase() + said.slice(1);
      }
      now = m;
      render();
      // on phones the drawing is wider than the screen: bring the voltage that moved into view
      var moved = scroll.scrollWidth > scroll.clientWidth + 4 && svg.querySelector(".cs-badge.is-hot rect");
      if (moved) scroll.scrollLeft = (+moved.getAttribute("x") + moved.getAttribute("width") / 2) / card.size[0] * svg.clientWidth - scroll.clientWidth / 2;
    }
    card.part.onFrame = onFrame;
    root.hidden = false;
    root.insertBefore(grid, root.querySelector(".results-note"));
    api = DigilogSurface.mount(strip, screen, card.part);
    onFrame(api.channel);
    again.addEventListener("click", function () {
      api.reset();
      api.channel.pushed = false;
      if (push) push.setAttribute("aria-pressed", "false");
      if (card === CARDS.eq) active = "HMF";
      Object.keys(hot).forEach(function (id) { clearTimeout(hot[id]); delete hot[id]; });
      now = null; lastKey = "";
      onFrame(api.channel);
      status.textContent = card.start;
    });
  }
  function init() { Array.prototype.forEach.call(document.querySelectorAll("[data-card-sim]"), build); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
  return model;
})();
if (typeof module !== "undefined") module.exports = CardSim;
