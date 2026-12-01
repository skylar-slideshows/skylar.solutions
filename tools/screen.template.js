/* The channel strip's 240 x 240 screen, ported from the bucket firmware: ui/ui_render.c (row renderer,
   bitmap text), ui/channel_screen.c (layout, EQ graph, sends bars, compressor meter) and
   ui/channel_screen.h (colours, geometry). The laws and text formats follow cv_mapping.c,
   comp_engine.c and channel_display.c, as written up in digilog_screen_behaviour.md.
   Pure functions: works in a page or in Node (tools/check-screens.js compares it with the
   firmware's reference renders). */
var DigilogScreen = (function () {
  "use strict";
  var W = 240, H = 240;
  // the firmware works in 32-bit floats; rounding every step the same way keeps edge pixels identical
  var f32 = Math.fround;

  /* ---------------------------------------------------------------- colours (channel_screen.h) */
  // displays.c shows every interface colour 25% brighter, keeping its hue
  function bright(rgb) {
    var r = rgb >> 16 & 255, g = rgb >> 8 & 255, b = rgb & 255, peak = Math.max(r, g, b);
    if (!peak) return rgb;
    var k = Math.min(1.25, 255 / peak);
    return (Math.floor(r * k) << 16) | (Math.floor(g * k) << 8) | Math.floor(b * k);
  }
  var RAW = {
    SCREEN: 0x000000, SCREEN_MUTED: 0x380E0E, SCREEN_SOLO: 0x3A3208, HEADER: 0x2C2C38, HEADER_LIT: 0x60606E,
    NUMBER: 0xA0A0B4, NUMBER_MUTED: 0xBE5A5A, NUMBER_SOLO: 0xE6C84A,
    INPUT_MIC: 0xFF4848, INPUT_LINE: 0xFFFFFF, INPUT_HIZ: 0x8CFF8C,
    POPUP_EQ: 0xD68A3A, POPUP_INPUT: 0xFFFFFF, POPUP_PAN: 0xB0B0C6, POPUP_SEND: 0x8CFF8C, POPUP_COMP: 0xFFFFFF,
    SEND_MASTER: 0x7FC8FF, SEND_AUX: 0x8CFF8C, BYPASSED: 0x80808C, BYPASSED_FILL: 0x303038, BYPASS_TEXT: 0xE0E0E8,
    BADGE_48V: 0xFF3030, BADGE_PHASE: 0xFFFFFF, BADGE_HPF: 0xFFD820, BADGE_TEXT: 0x000000,
    COMP_MAJOR: 0xECECF6, COMP_MINOR: 0x6E6E7E, COMP_ARC: 0x3A3A48, COMP_NEEDLE: 0xFAF6EC,
    COMP_PEAK: 0xFFD820, COMP_RMS: 0x7FC8FF,
    MUTE_BAR: 0xFF2020, SOLO_BAR: 0xFFD820, BAR_TEXT: 0x000000,
    TROUGH: 0x22222A, PAN: 0xB0B0C6, CENTRE: 0x6E6E7E,
    EQ: 0xD68A3A, EQ_FILL: 0x4A3014, EQ_MUTED: 0xD63E3E, EQ_FILL_MUTED: 0x6A1E1E,
    EQ_SOLO: 0xF0D040, EQ_FILL_SOLO: 0x5C4C12, EQ_GRID: 0x1A1A22, EQ_ZERO: 0x3A3A48, NO_MASTER: 0xFF3030
  };
  var C = {};
  for (var key in RAW) C[key] = bright(RAW[key]);

  /* ---------------------------------------------------------------- geometry (channel_screen.h) */
  var HEADER_H = 28, TEXT_MARGIN = 4, TEXT_Y = 2, TEXT_SIZE = 24, INPUT_SIZE = 16, INPUT_Y = 6;
  var BAR_Y = 28, BAR_H = 28;
  var EQ_Y = 60, EQ_H = 160, EQ_MID = 140, EQ_RANGE_DB = 24, EQ_DB_PX = 77, EQ_SOFT_DB = 10;
  var EQ_LAST_ROW = EQ_Y + EQ_H - 1, EQ_GRID_X = [56, 135, 215], EQ_MARKER_H = 3;
  var POPUP_SIZE = 40, POPUP_H = POPUP_SIZE + 2, POPUP_TOP_Y = BAR_Y;
  var PAN_HALF = 112, PAN_X = 8, PAN_W = 2 * PAN_HALF + 1, PAN_H = 8, PAN_Y = 220, PAN_CENTRE_X = PAN_X + PAN_HALF;
  var POPUP_LOW_Y = PAN_Y - 1 - POPUP_H;
  var FOOTER_Y = 228, FOOTER_SIZE = 12;
  var STATUS_Y = POPUP_TOP_Y + POPUP_H + 1;
  var SENDS_LABEL_Y = BAR_Y + BAR_H + 2, SENDS_BAR_TOP = SENDS_LABEL_Y + 19, SENDS_BAR_BOTTOM = 196, SENDS_PAN_Y = 200;
  var SENDS_TEXT_SIZE = 16, SEND_BAR_X = [10, 54, 94, 134, 174], SEND_BAR_W = [30, 22, 22, 22, 22];
  var SEND_LABELS = ["M", "A1", "A2", "A3", "A4"], SEND_INNER_H = SENDS_BAR_BOTTOM - SENDS_BAR_TOP - 1, SEND_DASH_W = 5;
  var MASTER_0DB_X = 44380 / 65535, SEND_0DB_X = 0.68129207;
  var COMP_PIVOT_X = 120, COMP_PIVOT_Y = 206, COMP_RADIUS = 100, COMP_NEEDLE = 96, COMP_GR_MAX_DB = 20;
  var COMP_READOUT_Y = 72, COMP_MODE_Y = 204;
  var BADGE_TEXT_SIZE = 16, BADGE_W = 44, BADGE_H = HEADER_H, BADGE_GAP = 2, BADGE_X0 = W - BADGE_W;
  var EQ_RANGES = { LF: [65, 550], LMF: [180, 2500], HMF: [500, 7000], HF: [1500, 13000] };
  var INPUT_NAMES = ["MIC", "LINE", "HI-Z"], INPUT_COLOURS = [C.INPUT_MIC, C.INPUT_LINE, C.INPUT_HIZ];

  /* ---------------------------------------------------------------- bitmap fonts (driver_st7789_font.h, ui_font_big.h) */
  var FONT_DATA = /*FONTS*/null, FONTS = {};
  function decode(b64) {
    if (typeof atob === "function") {
      var s = atob(b64), out = new Uint8Array(s.length);
      for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
      return out;
    }
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  function font(size) {
    if (!FONTS[size]) FONTS[size] = { cols: size / 2, bpc: (size + 7) >> 3, data: decode(FONT_DATA[size]) };
    return FONTS[size];
  }
  function textWidth(text, size) { return text.length * (size / 2); }
  function txt(x, y, size, rgb, text) { return { x: x, y: y, size: size, rgb: rgb, text: text }; }
  // ui_draw_text_row(): characters are size/2 columns, each column top to bottom, MSB first
  function drawTextRow(t, y, row) {
    if (!t.text || y < t.y || y >= t.y + t.size) return;
    var f = font(t.size), gr = y - t.y, x = t.x;
    for (var i = 0; i < t.text.length; i++, x += f.cols) {
      var code = t.text.charCodeAt(i), index = (code < 32 || code > 126) ? 0 : code - 32;
      var base = index * f.cols * f.bpc, bit = 0x80 >> (gr & 7), byteRow = gr >> 3;
      for (var col = 0; col < f.cols; col++) {
        var px = x + col;
        if (px < 0 || px >= W) continue;
        if (f.data[base + col * f.bpc + byteRow] & bit) row[px] = t.rgb;
      }
    }
  }

  /* ---------------------------------------------------------------- EQ graph */
  var EQ_SCALE = f32(EQ_DB_PX / f32(Math.asinh(f32(EQ_RANGE_DB / EQ_SOFT_DB))));
  function dbRow(db) { return f32(EQ_MID - f32(EQ_SCALE * f32(Math.asinh(f32(db / EQ_SOFT_DB))))); }
  function limited(db) { return Math.max(-EQ_RANGE_DB, Math.min(EQ_RANGE_DB, db)); }
  var GRID_ROWS = [20, 10, -10, -20].map(function (d) { return Math.round(dbRow(d)); });
  function bellDb(b, f) {
    var o = f32(Math.log2(f32(f / f32(b.freq)))), w = f32(f32(0.9) / Math.max(f32(0.3), f32(b.q)));
    return f32(f32(b.gain) * f32(Math.exp(f32(f32(-f32(o * o)) / f32(f32(2 * w) * w)))));
  }
  function shelfDb(b, f, high) {
    var t = f32(Math.tanh(f32(f32(f32(1.4) * f32(Math.log2(f32(f / f32(b.freq))))) * (high ? 1 : -1))));
    return f32(f32(f32(b.gain) * 0.5) * f32(1 + t));
  }
  function bandsDb(B, f) {
    var db = B.HF.bell ? bellDb(B.HF, f) : shelfDb(B.HF, f, true);
    db = f32(db + f32(bellDb(B.HMF, f) + bellDb(B.LMF, f)));
    return f32(db + (B.LF.bell ? bellDb(B.LF, f) : shelfDb(B.LF, f, false)));
  }
  function hpfDb(f) { var x = f32(Math.pow(f32(f / 80), 4)); return f32(10 * f32(Math.log10(f32(x / f32(1 + x))))); }
  // channel_screen_eq_compute(): bands are { gain (dB), freq (Hz), q, bell }
  function eqView(B, hpf) {
    var v = { fillFrom: new Int16Array(W), fillTo: new Int16Array(W), lineFrom: new Int16Array(W), lineTo: new Int16Array(W),
              hpfRow: [new Int16Array(W), new Int16Array(W)], hpfCols: 0, markerX: [], markerActive: [] };
    var y = new Float32Array(W), x;
    for (x = 0; x < W; x++) {
      var f = f32(20 * f32(Math.pow(1000, f32(x / (W - 1))))), eq = bandsDb(B, f);
      y[x] = dbRow(limited(eq));
      if (hpf) {
        var h = hpfDb(f);
        v.hpfRow[0][x] = Math.round(dbRow(limited(f32(eq + h))));
        v.hpfRow[1][x] = Math.round(dbRow(limited(h)));
        if (h < -0.25) v.hpfCols = x + 1;
      }
    }
    for (x = 0; x < W; x++) {
      if (y[x] < EQ_MID) { v.fillFrom[x] = Math.ceil(f32(y[x] - 0.5)); v.fillTo[x] = EQ_MID - 1; }
      else { v.fillFrom[x] = EQ_MID; v.fillTo[x] = Math.ceil(f32(y[x] - 0.5)) - 1; }
      var left = x > 0 ? f32(f32(y[x - 1] + y[x]) * 0.5) : y[x], right = x < W - 1 ? f32(f32(y[x] + y[x + 1]) * 0.5) : y[x];
      v.lineFrom[x] = Math.ceil(f32(f32(Math.min(y[x], left, right) - 1) - 0.5));
      v.lineTo[x] = Math.floor(f32(f32(Math.max(y[x], left, right) + 1) - 0.5));
    }
    ["LF", "LMF", "HMF", "HF"].forEach(function (k) {
      var mx = f32(f32(f32(Math.log10(f32(f32(B[k].freq) / 20))) / 3) * (W - 1));
      v.markerX.push(Math.round(Math.max(0, Math.min(W - 2, f32(mx - 1)))));
      v.markerActive.push(Math.abs(B[k].gain) > 0.5);
    });
    return v;
  }
  function paintEq(s, v, y, row) {
    if (y < EQ_Y || y > EQ_LAST_ROW) return;
    var gridRow = GRID_ROWS.indexOf(y) >= 0, markerRow = y > EQ_LAST_ROW - EQ_MARKER_H, x, i;
    for (x = 0; x < W; x++) {
      if (gridRow || x === EQ_GRID_X[0] || x === EQ_GRID_X[1] || x === EQ_GRID_X[2]) row[x] = C.EQ_GRID;
      if (y === EQ_MID) row[x] = C.EQ_ZERO;
      if (y >= v.fillFrom[x] && y <= v.fillTo[x]) row[x] = v.fill;
      if (y >= v.lineFrom[x] && y <= v.lineTo[x]) row[x] = v.curve;
      if (markerRow) {
        for (i = 0; i < 4; i++) if (x === v.markerX[i] || x === v.markerX[i] + 1) row[x] = v.markerActive[i] ? v.curve : C.EQ_ZERO;
      }
    }
    if (v.hpfCols > 0) {
      var line = v.hpfRow[v.off ? 1 : 0];
      for (x = 0; x < v.hpfCols && x < W; x++) {
        if ((x & 3) >= 2) continue;
        var here = line[x], l = x > 0 ? Math.trunc((line[x - 1] + here) / 2) : here, r = x < W - 1 ? Math.trunc((line[x + 1] + here) / 2) : here;
        if (y >= Math.min(here, l, r) && y <= Math.max(here, l, r)) row[x] = C.BADGE_HPF;
      }
    }
    if (v.off) drawTextRow(txt((W - textWidth("EQ OFF", 16)) >> 1, STATUS_Y, 16, C.BYPASS_TEXT, "EQ OFF"), y, row);
  }

  /* ---------------------------------------------------------------- sends window */
  function panText(c) { var pc = Math.round(Math.abs(c) * 100); return pc === 0 ? "C" : pc + (c < 0 ? "L" : "R"); }
  function sendsView(levels, pans, off) {
    var v = { level: levels, off: off, texts: [] }, bar, i;
    for (bar = 0; bar < 5; bar++) {
      var centre = SEND_BAR_X[bar] + (SEND_BAR_W[bar] >> 1), label = SEND_LABELS[bar];
      v.texts.push(txt(centre - (textWidth(label, 16) >> 1), SENDS_LABEL_Y, 16, bar === 0 ? C.SEND_MASTER : C.SEND_AUX, label));
    }
    for (i = 0; i < 2; i++) {
      var cx = SEND_BAR_X[i + 1] + (SEND_BAR_W[i + 1] >> 1);
      v.texts.push(txt(cx - Math.trunc(textWidth(pans[i], 16) / 2), SENDS_PAN_Y, 16, C.SEND_AUX, pans[i]));
    }
    return v;
  }
  function paintSends(s, v, y, row) {
    if (y < SENDS_LABEL_Y || y > EQ_LAST_ROW) return;
    for (var bar = 0; bar < 5; bar++) {
      var colour = (v.off && bar !== 0) ? C.BYPASSED : (bar === 0 ? C.SEND_MASTER : C.SEND_AUX);
      var left = SEND_BAR_X[bar], right = left + SEND_BAR_W[bar] - 1, x;
      var dash = SENDS_BAR_BOTTOM - 1 - Math.round((bar === 0 ? MASTER_0DB_X : SEND_0DB_X) * SEND_INNER_H);
      if (y === dash) for (x = left - 2 - SEND_DASH_W; x < left - 2; x++) if (x >= 0) row[x] = colour;
      if (y < SENDS_BAR_TOP || y > SENDS_BAR_BOTTOM) continue;
      var edge = (y === SENDS_BAR_TOP || y === SENDS_BAR_BOTTOM);
      var filled = y >= SENDS_BAR_BOTTOM - Math.round(v.level[bar] / 65535 * SEND_INNER_H);
      for (x = left; x <= right; x++) if (edge || x === left || x === right || filled) row[x] = colour;
    }
    for (var t = 0; t < v.texts.length; t++) {
      var tx = v.texts[t];
      if (v.off && t >= 1 && t < 5) continue;
      if (v.off && tx.rgb === C.SEND_AUX) tx = txt(tx.x, tx.y, tx.size, C.BYPASSED, tx.text);
      drawTextRow(tx, y, row);
    }
    if (v.off) {
      var mid = (SEND_BAR_X[1] + SEND_BAR_X[4] + SEND_BAR_W[4]) >> 1;
      drawTextRow(txt(mid - (textWidth("SENDS OFF", 16) >> 1), SENDS_LABEL_Y, 16, C.BYPASS_TEXT, "SENDS OFF"), y, row);
    }
  }

  /* ---------------------------------------------------------------- compressor meter */
  function compDeg(d) { return f32(f32(25 + f32(f32(f32(d) / COMP_GR_MAX_DB) * 130)) * f32(0.017453293)); }
  function compX(r, a) { return f32(COMP_PIVOT_X + f32(f32(r) * f32(Math.cos(a)))); }
  function compY(r, a) { return f32(COMP_PIVOT_Y - f32(f32(r) * f32(Math.sin(a)))); }
  function compView(gr, rms, off) {
    if (!(gr > 0)) gr = 0;
    if (gr > COMP_GR_MAX_DB) gr = COMP_GR_MAX_DB;
    var a = compDeg(gr), tenths = Math.round(f32(gr * 10)), v = { off: off, tipX: compX(COMP_NEEDLE, a), tipY: compY(COMP_NEEDLE, a), texts: [] };
    ["0", "5", "10", "15", "20"].forEach(function (t, i) {
      var ta = compDeg(5 * i);
      v.texts.push(txt(Math.round(f32(compX(120, ta) - textWidth(t, 12) / 2)), Math.round(f32(compY(120, ta) - 6)), 12, off ? C.COMP_MINOR : C.COMP_MAJOR, t));
    });
    v.texts.push(txt(4, COMP_READOUT_Y, 16, C.COMP_MINOR, "GR " + Math.floor(tenths / 10) + "." + (tenths % 10) + " dB"));
    v.texts.push(txt(4, COMP_MODE_Y, 16, rms ? C.COMP_RMS : C.COMP_PEAK, rms ? "RMS" : "PEAK"));
    if (off) v.texts.push(txt(192 - textWidth("COMP OFF", 16), COMP_READOUT_Y, 16, C.BYPASS_TEXT, "COMP OFF"));
    return v;
  }
  // line_row(): pixels where the line from a to b crosses row y; width extra pixels to the right
  function lineRow(xa, ya, xb, yb, y, width, rgb, row) {
    var lo = Math.min(ya, yb), hi = Math.max(ya, yb), left, right;
    if (y < f32(lo - 0.5) || y > f32(hi + 0.5)) return;
    if (Math.abs(f32(yb - ya)) < f32(1e-3)) { left = Math.min(xa, xb); right = Math.max(xa, xb); }
    else {
      var dyab = f32(yb - ya), t0 = f32(f32(f32(y - 0.5) - ya) / dyab), t1 = f32(f32(f32(y + 0.5) - ya) / dyab);
      var ta = Math.min(Math.max(Math.min(t0, t1), 0), 1), tb = Math.min(Math.max(Math.max(t0, t1), 0), 1);
      var dxab = f32(xb - xa), xa2 = f32(xa + f32(ta * dxab)), xb2 = f32(xa + f32(tb * dxab));
      left = Math.min(xa2, xb2); right = Math.max(xa2, xb2);
    }
    for (var x = Math.round(left); x <= Math.round(right) + width; x++) if (x >= 0 && x < W) row[x] = rgb;
  }
  function paintComp(s, v, y, row) {
    if (y < BAR_Y + BAR_H || y > EQ_LAST_ROW) return;
    var dy = COMP_PIVOT_Y - y, x;
    var rOut = COMP_RADIUS + 0.5, rIn = COMP_RADIUS - 1.5;
    if (dy >= f32(COMP_RADIUS * f32(0.42261826)) && dy <= rOut) {
      var outer = f32(Math.sqrt(f32(f32(rOut * rOut) - dy * dy))), inner = dy < rIn ? f32(Math.sqrt(f32(f32(rIn * rIn) - dy * dy))) : 0;
      for (var sgn = -1; sgn <= 1; sgn += 2) {
        var a = f32(COMP_PIVOT_X + sgn * inner), b = f32(COMP_PIVOT_X + sgn * outer);
        for (x = Math.round(Math.min(a, b)); x <= Math.round(Math.max(a, b)); x++) if (x >= 0 && x < W) row[x] = C.COMP_ARC;
      }
    }
    for (var i = 0; i <= 8; i++) {
      var major = i % 2 === 0, ang = compDeg(f32(2.5 * i)), r0 = f32(major ? 102.6 : 106.4), r1 = 111.5;
      lineRow(compX(r0, ang), compY(r0, ang), compX(r1, ang), compY(r1, ang), y, 0,
              v.off ? C.COMP_MINOR : (major ? C.COMP_MAJOR : C.COMP_MINOR), row);
    }
    lineRow(COMP_PIVOT_X, COMP_PIVOT_Y, v.tipX, v.tipY, y, 1, v.off ? C.COMP_MINOR : C.COMP_NEEDLE, row);
    if (Math.abs(dy) <= 4) {
      var half = f32(Math.sqrt(16 - dy * dy));
      for (x = Math.round(COMP_PIVOT_X - half); x <= Math.round(COMP_PIVOT_X + half); x++) row[x] = C.COMP_ARC;
    }
    for (var t = 0; t < v.texts.length; t++) drawTextRow(v.texts[t], y, row);
  }

  /* ---------------------------------------------------------------- the whole screen (channel_screen_full) */
  function background(s) { return s.muted ? C.SCREEN_MUTED : (s.soloed ? C.SCREEN_SOLO : C.SCREEN); }
  function numberColour(s) { return s.muted ? C.NUMBER_MUTED : (s.soloed ? C.NUMBER_SOLO : C.NUMBER); }
  function rect(x0, y0, x1, y1, rgb) { return { x0: x0, y0: y0, x1: x1, y1: y1, rgb: rgb }; }
  /* s: { number (0 = unknown), input (0 MIC, 1 LINE, 2 HI-Z), phantom, phase, hpf, muted, soloed, titleLit,
          noMaster, page ("eq" | "comp" | "sends"), eqOff, compOff, sendsOff, pan (-1..1),
          popup: null | { where: "top" | "low", text, rgb, sub },
          bands: { LF, LMF, HMF, HF: { gain, freq, q, bell } }, levels: [5 x 0..65535], sendPans: [c, c],
          gr (dB), rms }  ->  out: Uint32Array(240 * 240), pixels as 0xAABBGGRR */
  function render(s, out) {
    var rects = [], texts = [], bg = background(s), n = s.number % 100;
    // header_shapes()
    var number = n ? (n < 10 ? "0" + n : String(n)) : "--", which = s.input >= 0 && s.input <= 2 ? s.input : 1;
    rects.push(rect(0, 0, W - 1, HEADER_H - 1, s.titleLit ? C.HEADER_LIT : C.HEADER));
    texts.push(txt(TEXT_MARGIN, TEXT_Y, TEXT_SIZE, numberColour(s), number));
    texts.push(txt(W - TEXT_MARGIN - textWidth(INPUT_NAMES[which], INPUT_SIZE), INPUT_Y, INPUT_SIZE, INPUT_COLOURS[which], INPUT_NAMES[which]));
    var popupShapes = function (y, last) {
      rects.push(rect(0, y, W - 1, last, bg));
      var p = s.popup, line = p.text || "";
      if (p.sub) {
        texts.push(txt((W - textWidth(line, TEXT_SIZE)) >> 1, y + 1, TEXT_SIZE, p.rgb, line));
        texts.push(txt((W - textWidth(p.sub, 16)) >> 1, y + 1 + TEXT_SIZE, 16, p.rgb, p.sub));
      } else texts.push(txt(Math.trunc((W - textWidth(line, POPUP_SIZE)) / 2), y + 1, POPUP_SIZE, p.rgb, line));
    };
    var barShapes = function (x0, x1, rgb, word) {
      rects.push(rect(x0, BAR_Y, x1, BAR_Y + BAR_H - 1, rgb));
      texts.push(txt(((x0 + x1 + 1) >> 1) - (textWidth(word, TEXT_SIZE) >> 1), BAR_Y + TEXT_Y, TEXT_SIZE, C.BAR_TEXT, word));
    };
    // bar_slot_shapes(): the top pop-up, or the MUTE/SOLO bar and the badges
    if (s.popup && s.popup.where === "top") {
      var normal = POPUP_TOP_Y + POPUP_H - 1, labels = SENDS_LABEL_Y + SENDS_TEXT_SIZE;
      popupShapes(POPUP_TOP_Y, (s.page === "sends" && labels > normal) ? labels : normal);
    } else {
      if (s.muted && s.soloed) { barShapes(0, 119, C.MUTE_BAR, "MUTE"); barShapes(120, W - 1, C.SOLO_BAR, "SOLO"); }
      else if (s.muted) barShapes(0, W - 1, C.MUTE_BAR, "MUTE");
      else if (s.soloed) barShapes(0, W - 1, C.SOLO_BAR, "SOLO");
      var top = (s.muted || s.soloed) ? BAR_Y + BAR_H + BADGE_GAP : BAR_Y;
      [[s.phantom, "48V", C.BADGE_48V], [s.phase, "PHASE", C.BADGE_PHASE], [s.hpf, "HPF", C.BADGE_HPF]].forEach(function (b) {
        if (!b[0]) return;
        rects.push(rect(BADGE_X0, top, W - 1, top + BADGE_H - 1, b[2]));
        texts.push(txt(BADGE_X0 + ((BADGE_W - textWidth(b[1], BADGE_TEXT_SIZE)) >> 1), top + ((BADGE_H - BADGE_TEXT_SIZE) >> 1), BADGE_TEXT_SIZE, C.BADGE_TEXT, b[1]));
        top += BADGE_H + BADGE_GAP;
      });
    }
    if (s.popup && s.popup.where === "low") popupShapes(POPUP_LOW_Y, POPUP_LOW_Y + POPUP_H - 1);
    // pan_rects(): trough, fill toward the pan side, centre line
    var mag = Math.round(Math.abs(s.pan) * 32767), fill = Math.min(PAN_HALF, Math.floor((mag * PAN_HALF + 16384) / 32768));
    if (s.pan < 0) fill = -fill;
    rects.push(rect(PAN_X, PAN_Y, PAN_X + PAN_W - 1, PAN_Y + PAN_H - 1, C.TROUGH));
    if (fill < 0) rects.push(rect(PAN_CENTRE_X + fill, PAN_Y, PAN_CENTRE_X - 1, PAN_Y + PAN_H - 1, C.PAN));
    else if (fill > 0) rects.push(rect(PAN_CENTRE_X + 1, PAN_Y, PAN_CENTRE_X + fill, PAN_Y + PAN_H - 1, C.PAN));
    rects.push(rect(PAN_CENTRE_X, PAN_Y, PAN_CENTRE_X, PAN_Y + PAN_H - 1, C.CENTRE));
    if (s.noMaster) texts.push(txt((W - textWidth("NO MASTER", FOOTER_SIZE)) >> 1, FOOTER_Y, FOOTER_SIZE, C.NO_MASTER, "NO MASTER"));
    // the middle: whichever page the knobs control
    var paint = null, view = null;
    if (s.page === "eq") {
      view = eqView(s.bands, s.hpf); view.off = s.eqOff;
      view.curve = s.eqOff ? C.BYPASSED : (s.muted ? C.EQ_MUTED : (s.soloed ? C.EQ_SOLO : C.EQ));
      view.fill = s.eqOff ? C.BYPASSED_FILL : (s.muted ? C.EQ_FILL_MUTED : (s.soloed ? C.EQ_FILL_SOLO : C.EQ_FILL));
      paint = paintEq;
    } else if (s.page === "sends") {
      view = sendsView(s.levels, s.sendPans.map(panText), s.sendsOff); paint = paintSends;
    } else if (s.page === "comp") {
      view = compView(s.gr, s.rms, s.compOff); paint = paintComp;
    }
    // ui_render_row(): background, the page, rectangles, then text
    var row = new Uint32Array(W), abgr = new Uint32Array(1 << 0), i, r, t;
    for (var y = 0; y < H; y++) {
      row.fill(bg);
      if (paint) paint(s, view, y, row);
      for (r = 0; r < rects.length; r++) {
        var q = rects[r];
        if (y < q.y0 || y > q.y1) continue;
        for (var x = Math.max(q.x0, 0); x <= Math.min(q.x1, W - 1); x++) row[x] = q.rgb;
      }
      for (t = 0; t < texts.length; t++) drawTextRow(texts[t], y, row);
      var o = y * W;
      for (i = 0; i < W; i++) {
        var v = row[i];
        out[o + i] = 0xFF000000 | ((v & 255) << 16) | (v & 0xFF00) | (v >> 16 & 255);
      }
    }
    return out;
  }

  /* ---------------------------------------------------------------- laws and text formats */
  var Laws = {
    INPUT_RANGE: [[10, 65], [-36, 21], [-24, 33]],          // MIC, LINE, HI-Z
    inputGainDb: function (input, p) {
      var r = Laws.INPUT_RANGE[input], c = 2 * p - 1, a = 3 / 3.8;
      return 0.5 * (r[0] + r[1]) + 0.5 * (r[1] - r[0]) * (a * c + (1 - a) * c * c * c);
    },
    eqGainDb: function (c, shelf) { var a = shelf ? 0.7806492 : 0.8501585; return 15 * (a * c + (1 - a) * c * c * c); },
    eqFreqHz: function (band, p) { var r = EQ_RANGES[band]; return r[0] * Math.pow(r[1] / r[0], p); },
    eqQ: function (p) { return 0.5 * Math.pow(10, p); },
    compInputDb: function (p) { return -10 + 30 * p; },
    compOutputDb: function (p) { return -10 + 30 * p; },
    compThreshDbu: function (p) { return -30 + 50 * p; },
    compAttackMs: function (p) { return 0.1 * Math.pow(1000, p); },
    compReleaseMs: function (p) { return 10 * Math.pow(200, p); },
    compSlope: function (p) { var x = 1 - p; return 1 - x * x; },
    compRatio: function (p) { var s = Laws.compSlope(p); return s >= 1 ? Infinity : 1 / (1 - s); },
    sendDb: function (p) { return p <= 0 ? -Infinity : 10 + 60 * Math.log10(p); }
  };
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  var Fmt = {
    db: function (db) {
      var h = Math.round(db * 20) * 5;
      if (h === 0) return "0.00 dB";
      var sgn = h < 0 ? "-" : "+"; h = Math.abs(h);
      return sgn + Math.floor(h / 100) + "." + pad2(h % 100) + " dB";
    },
    hz: function (hz) {
      if (hz < 99.95) { var t = Math.round(hz * 10); return Math.floor(t / 10) + "." + (t % 10) + " Hz"; }
      if (hz < 999.5) return Math.round(hz) + " Hz";
      if (hz < 9995) { var h = Math.round(hz / 10); return Math.floor(h / 100) + "." + pad2(h % 100) + " kHz"; }
      var k = Math.round(hz / 100); return Math.floor(k / 10) + "." + (k % 10) + " kHz";
    },
    q: function (q) { var h = Math.round(q * 100); return "Q " + Math.floor(h / 100) + "." + pad2(h % 100); },
    dbu: function (dbu) {
      var t = Math.round(dbu * 10), sgn = t < 0 ? "-" : (t > 0 ? "+" : ""); t = Math.abs(t);
      return sgn + Math.floor(t / 10) + "." + (t % 10) + " dBu";
    },
    time: function (ms) {
      if (ms < 9.995) { var h = Math.round(ms * 100); return Math.floor(h / 100) + "." + pad2(h % 100) + " ms"; }
      if (ms < 99.95) { var t = Math.round(ms * 10); return Math.floor(t / 10) + "." + (t % 10) + " ms"; }
      if (ms < 999.5) return Math.round(ms) + " ms";
      var s = Math.round(ms / 10); return Math.floor(s / 100) + "." + pad2(s % 100) + " s";
    },
    ratio: function (r) {
      if (!(r < 1000)) return "inf:1";
      if (r < 9.95) { var t = Math.round(r * 10); return Math.floor(t / 10) + "." + (t % 10) + ":1"; }
      return Math.round(r) + ":1";
    },
    pan: panText,
    send: function (p) { return p <= 0 ? "OFF" : Fmt.db(Laws.sendDb(p)); }
  };

  return { W: W, H: H, render: render, Laws: Laws, Fmt: Fmt, colours: C, raw: RAW, bright: bright,
           MASTER_0DB_X: MASTER_0DB_X, SEND_0DB_X: SEND_0DB_X };
})();
if (typeof module !== "undefined") module.exports = DigilogScreen;
