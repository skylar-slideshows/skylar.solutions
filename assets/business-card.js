/*
  business-card.js
  ----------------
  The front of the NFC business card, with its four pattern pads and 72 LEDs working.

  The patterns are a line by line port of the card's firmware (Core/Src/patterns/ and rng.c in
  github.com/skylar-slideshows/nfc_business_card), including its random number generator, so the
  LEDs show what the firmware computes. If the firmware changes, change it here too.

  A frame is 9 bytes: byte c = column c (0 = left), bit r = row r (0 = top), 1 = lit.
  next() fills the frame and returns how long to show it, in ticks of 1/30 s.

  The section is hidden in the HTML and shown from here, so without JavaScript the page
  simply doesn't have it.
*/
var BusinessCard = (function () {
  "use strict";

  var W = 9, H = 8, CELLS = W * H, TICK_MS = 1000 / 30;

  /* ================================================================ rng.c */
  var seed = 0x2545F491;
  function rngNext() {
    var x = seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    seed = x >>> 0;
    return seed;
  }
  function rngStir(entropy) {
    seed = (seed ^ Math.imul(entropy, 0x9E3779B1)) >>> 0;
    if (seed === 0) seed = 0x2545F491;
    rngNext();
  }
  function rngBelow(n) { return Math.floor((rngNext() >>> 8) * n / 16777216); }

  function zeros(n) { var a = []; while (n--) a.push(0); return a; }

  /* ================================================================ name.c */
  var name = (function () {
    var TEXT = "SKYLAR DENNO", GLYPH = 5, GAP = 1, SPACE = 3;
    var FONT = {   // the letters used, from the firmware's 5 x 7 font
      A: [0x7E, 0x11, 0x11, 0x11, 0x7E], D: [0x7F, 0x41, 0x41, 0x22, 0x1C], E: [0x7F, 0x49, 0x49, 0x49, 0x41],
      K: [0x7F, 0x08, 0x14, 0x22, 0x41], L: [0x7F, 0x40, 0x40, 0x40, 0x40], N: [0x7F, 0x04, 0x08, 0x10, 0x7F],
      O: [0x3E, 0x41, 0x41, 0x41, 0x3E], R: [0x7F, 0x09, 0x19, 0x29, 0x46], S: [0x46, 0x49, 0x49, 0x49, 0x31],
      Y: [0x07, 0x08, 0x70, 0x08, 0x07]
    };
    var strip = [], position = 0;
    TEXT.split("").forEach(function (c) {
      var n = (c === " " ? SPACE : GLYPH) + GAP;
      for (var i = 0; i < n; i++) strip.push(FONT[c] && i < GLYPH ? FONT[c][i] : 0);
    });
    return {
      reset: function () { position = 0; },
      next: function (frame) {
        position++;
        if (position > strip.length + W) position = 1;
        for (var c = 0; c < W; c++) frame[c] = strip[position - W + c] || 0;
        return 3;
      }
    };
  })();

  /* ================================================================ snake.c */
  var snake = (function () {
    var PLAYING = 0, FLASHING = 1, BLANK = 2;
    var STEP = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    var body = zeros(CELLS), headPos, length, occupied = zeros(W), food, dirX, dirY, state, countdown;

    function cellOf(x, y) { return x * H + y; }
    function cellX(c) { return c >> 3; }
    function cellY(c) { return c & 7; }
    function inBoard(x, y) { return x >= 0 && x < W && y >= 0 && y < H; }
    function isOccupied(x, y) { return (occupied[x] >> y) & 1; }
    // position of a cell along the loop that visits every cell once
    function loopIndex(x, y) {
      if (y === 0) return x;
      if (x === 0) return CELLS - y;
      return W + (y - 1) * (W - 1) + ((y & 1) ? (W - 1 - x) : (x - 1));
    }
    function loopDistance(a, b) { return b < a ? b - a + CELLS : b - a; }
    function tailCell() { return body[(headPos + CELLS - (length - 1)) % CELLS]; }

    function placeFood() {
      var n = rngBelow(CELLS - length);
      for (var c = 0; c < CELLS; c++) {
        if (!isOccupied(cellX(c), cellY(c)) && n-- === 0) { food = c; return; }
      }
    }

    function newGame() {
      occupied = zeros(W);
      var x = rngBelow(W), y = rngBelow(H);
      headPos = 1;
      for (var i = 1; i >= 0; i--) {
        var previous = (loopIndex(x, y) + CELLS - 1) % CELLS;
        body[i] = cellOf(x, y);
        occupied[x] |= 1 << y;
        for (var d = 0; d < 4; d++) {
          var px = x + STEP[d][0], py = y + STEP[d][1];
          if (inBoard(px, py) && loopIndex(px, py) === previous) {
            if (i === 1) { dirX = -STEP[d][0]; dirY = -STEP[d][1]; }
            x = px; y = py;
            break;
          }
        }
      }
      length = 2;
      placeFood();
      state = PLAYING;
    }

    function die() { state = FLASHING; countdown = 8; }

    function step() {
      var hx = cellX(body[headPos]), hy = cellY(body[headPos]);
      // running at a wall: 2% of the time the turn comes too late
      if (!inBoard(hx + dirX, hy + dirY) && rngBelow(100) < 2) { die(); return; }

      var tail = tailCell(), head = loopIndex(hx, hy);
      var toFood = loopDistance(head, loopIndex(cellX(food), cellY(food)));
      var toTail = loopDistance(head, loopIndex(cellX(tail), cellY(tail)));
      var free = CELLS - length - 1, reach = toTail - length - 4;
      if (free < CELLS / 2) reach = 0;
      else if (toFood < toTail) {
        reach -= 1;
        if ((toTail - toFood) * 4 > free) reach -= 10;
      }
      if (reach > toFood) reach = toFood;
      if (reach < 1) reach = 1;

      var best = 0, bestX = 0, bestY = 0;
      for (var d = 0; d < 4; d++) {
        var nx = hx + STEP[d][0], ny = hy + STEP[d][1];
        if (!inBoard(nx, ny)) continue;
        if (isOccupied(nx, ny) && cellOf(nx, ny) !== tail) continue;
        var ahead = loopDistance(head, loopIndex(nx, ny));
        if (ahead <= reach && ahead > best) { best = ahead; bestX = nx; bestY = ny; }
      }
      if (best === 0) { die(); return; }

      var next = cellOf(bestX, bestY), eats = next === food;
      if (eats) length++;
      else occupied[cellX(tail)] &= ~(1 << cellY(tail));
      headPos = (headPos + 1) % CELLS;
      body[headPos] = next;
      occupied[bestX] |= 1 << bestY;
      dirX = bestX - hx;
      dirY = bestY - hy;
      if (eats) { if (length === CELLS) die(); else placeFood(); }
    }

    function draw(frame, visible) {
      for (var x = 0; x < W; x++) frame[x] = visible ? occupied[x] : 0;
      if (visible && length < CELLS) frame[cellX(food)] |= 1 << cellY(food);
    }

    return {
      reset: newGame,
      next: function (frame) {
        if (state === PLAYING) {
          step();
          if (state === PLAYING) { draw(frame, true); return 4; }
        }
        if (state === FLASHING) {
          if (countdown !== 0) { countdown--; draw(frame, (countdown & 1) !== 0); return 5; }
          state = BLANK;
          draw(frame, false);
          return 24;
        }
        newGame();
        draw(frame, true);
        return 4;
      }
    };
  })();

  /* ================================================================ sand.c */
  var sand = (function () {
    var FILLING = 0, HOLDING = 1, DRAINING = 2, EMPTY = 3, GRAINS = 46;
    var grid = zeros(W), state, timer, dropped, spout, parity = 0;

    function sandAt(x, y) { return (grid[x] >> y) & 1; }
    function isFree(x, y) { return x >= 0 && x < W && !sandAt(x, y); }
    function move(x, y, tx, ty) { grid[x] &= ~(1 << y); grid[tx] |= 1 << ty; }

    function settle(floorOpen) {
      var moved = false, x, y, i, side;
      parity ^= 1;
      if (floorOpen) {
        for (x = 0; x < W; x++) {
          if (sandAt(x, H - 1) && (rngNext() & 0x300) !== 0) { grid[x] &= ~(1 << (H - 1)); moved = true; }
        }
      }
      for (y = H - 2; y >= 0; y--) {
        for (i = 0; i < W; i++) {
          x = parity ? i : W - 1 - i;
          if (!sandAt(x, y)) continue;
          if (isFree(x, y + 1)) { move(x, y, x, y + 1); moved = true; continue; }
          side = (rngNext() & 0x100) ? 1 : -1;
          if (isFree(x + side, y + 1)) { move(x, y, x + side, y + 1); moved = true; }
          else if (isFree(x - side, y + 1)) { move(x, y, x - side, y + 1); moved = true; }
        }
      }
      return moved;
    }

    function newPile() { state = FILLING; timer = 0; dropped = 0; spout = rngBelow(W); }

    return {
      reset: function () { grid = zeros(W); newPile(); },
      next: function (frame) {
        var x;
        if (state === FILLING) {
          var moved = settle(false), spawned = false;
          if (timer !== 0) timer--;
          else if (dropped < GRAINS && isFree(spout, 0)) {
            grid[spout] |= 1;
            dropped++;
            spawned = true;
            timer = 2;
            var next = spout + rngBelow(3) - 1;
            if (next >= 0 && next < W) spout = next;
          }
          if (!moved && !spawned && timer === 0) { state = HOLDING; timer = 13; }
        } else if (state === HOLDING) {
          if (--timer === 0) state = DRAINING;
        } else if (state === DRAINING) {
          settle(true);
          if (grid.every(function (c) { return c === 0; })) { state = EMPTY; timer = 8; }
        } else if (--timer === 0) newPile();
        for (x = 0; x < W; x++) frame[x] = grid[x];
        return 2;
      }
    };
  })();

  /* ================================================================ fireworks.c */
  var fireworks = (function () {
    var WAITING = 0, RISING = 1, BURST = 2, UNIT = 64;
    var RING = [[26, 0], [23, 13], [13, 23], [0, 26], [-13, 23], [-23, 13], [-26, 0], [-23, -13], [-13, -23], [0, -26], [13, -23], [23, -13]];
    var shells = [{ sparks: [] }, { sparks: [] }];

    function int(x) { return x < 0 ? Math.ceil(x) : Math.floor(x); }   // C division rounds toward zero
    function plot(frame, col, row) { if (col >= 0 && col < W && row >= 0 && row < H) frame[col] |= 1 << row; }

    function burst(s) {
      var speed = 22 + rngBelow(15);
      s.sparks = RING.map(function (v) {
        return { x: s.col * UNIT, y: s.row * UNIT, vx: int(v[0] * speed / 32), vy: int(v[1] * speed / 32), life: 9 + rngBelow(9) };
      });
      s.state = BURST;
    }

    function shellFrame(s, frame) {
      if (s.state === WAITING) {
        if (s.timer !== 0) { s.timer--; return; }
        s.col = 1 + rngBelow(W - 2);
        s.apex = 1 + rngBelow(3);
        s.row = H;
        s.timer = 0;
        s.state = RISING;
      }
      if (s.state === RISING) {
        if (s.timer === 0) {
          s.timer = 2;
          s.row--;
          if (s.row === s.apex) { burst(s); plot(frame, s.col, s.row); return; }
        }
        s.timer--;
        plot(frame, s.col, s.row);
        plot(frame, s.col, s.row + 1);
        return;
      }
      var alive = 0;
      s.sparks.forEach(function (p) {
        if (p.life === 0) return;
        p.life--;
        p.x += p.vx;
        p.y += p.vy;
        p.vx = p.vx - int(p.vx / 8);
        p.vy = p.vy - int(p.vy / 8) + 2;
        alive++;
        if (p.life < 4 && (p.life & 1)) return;   // twinkle before going out
        if (p.x >= -UNIT / 2 && p.y >= -UNIT / 2) plot(frame, int((p.x + UNIT / 2) / UNIT), int((p.y + UNIT / 2) / UNIT));
      });
      if (alive === 0) { s.timer = 3 + rngBelow(14); s.state = WAITING; }
    }

    return {
      reset: function () { shells.forEach(function (s, i) { s.state = WAITING; s.timer = i * 14; }); },
      next: function (frame) {
        for (var c = 0; c < W; c++) frame[c] = 0;
        shells.forEach(function (s) { shellFrame(s, frame); });
        return 2;
      }
    };
  })();

  var PATTERNS = [name, snake, sand, fireworks];   // in pad order, left to right
  var api = { patterns: PATTERNS, stir: rngStir };
  if (typeof document === "undefined") return api;

  /* ================================================================ the page */
  var NAMES = ["Name", "Snake", "Sand", "Fireworks"];
  var ABOUT = [
    "My name, scrolling. This is also what plays when the card powers up.",
    "Snake that plays itself. It has a 2% chance of turning too late at a wall, so games end the way a person’s would.",
    "Grains fall and pile up into a slope, then the floor gives way.",
    "Rockets climb and burst. Every one is random."
  ];
  // LED centers and pad pairs in mm from the card's top left corner, from the board file
  var LED_X = 37.5, LED_Y = 12.99, PITCH = 4;

  function build(root) {
    var card = root.querySelector("[data-card]");
    var status = root.querySelector("[data-card-status]");
    var meter = root.querySelector("[data-card-meter]");
    var pause = root.querySelector("[data-card-pause]");
    var pads = root.querySelectorAll("[data-pad]");
    var picks = root.querySelectorAll("[data-pick]");
    var svg = card.querySelector("svg");
    var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    var leds = [], frame = zeros(W), current = 0, playing = !still, visible = true, raf = 0, due = 0, last = -1;
    for (var c = 0; c < W; c++) {
      for (var r = 0; r < H; r++) {
        var g = document.createElementNS("http://www.w3.org/2000/svg", "use");
        g.setAttribute("href", "#card-led");
        g.setAttribute("x", LED_X + c * PITCH);
        g.setAttribute("y", LED_Y + r * PITCH);
        g.setAttribute("class", "card-led");
        svg.appendChild(g);
        leds.push(g);
      }
    }

    function show() {
      var lit = 0, i, on;
      for (i = 0; i < CELLS; i++) {
        on = (frame[i >> 3] >> (i & 7)) & 1;
        lit += on;
        leds[i].setAttribute("class", on ? "card-led is-lit" : "card-led");
      }
      // One LED is on at a time, so the more that are lit, the dimmer each one looks
      svg.style.setProperty("--glow", (lit ? Math.max(0.6, Math.min(1, 1.08 - lit * 0.0085)) : 1).toFixed(3));
      if (lit !== last) {
        last = lit;
        meter.textContent = lit === 0 ? "0 LEDs in this frame" :
          lit === 1 ? "1 LED in this frame, on all of the time" :
          lit + " LEDs in this frame, each on 1/" + lit + " of the time";
      }
    }

    function advance() { return PATTERNS[current].next(frame) * TICK_MS; }

    function tick(now) {
      raf = 0;
      if (!playing || !visible || document.hidden) return;
      if (now - due > 500) due = now;                      // back from a hidden tab
      var changed = false;
      while (now >= due) { due += advance(); changed = true; }
      if (changed) show();
      raf = requestAnimationFrame(tick);
    }
    function run() { if (!raf && playing && visible) raf = requestAnimationFrame(tick); }

    function setPlaying(on) {
      playing = on;
      pause.textContent = on ? "Pause" : "Play";
      run();
    }

    function mark() {
      for (var i = 0; i < 4; i++) {
        pads[i].setAttribute("aria-pressed", String(i === current));
        picks[i].setAttribute("aria-pressed", String(i === current));
      }
    }

    function select(i) {
      // The firmware ignores the pad of the pattern that is already playing
      if (i === current) {
        status.textContent = NAMES[i] + " is already playing, so the card ignores this pad and carries on.";
      } else {
        current = i;
        rngStir(Math.floor(performance.now() * 1000) >>> 0);  // the moment of the touch is the only random thing the card has
        PATTERNS[i].reset();
        status.textContent = ABOUT[i];
        mark();
        due = performance.now() + advance();
        show();
      }
      if (!playing) setPlaying(true);
    }

    function short(i) {
      pads[i].classList.remove("is-shorted");
      void pads[i].offsetWidth;                            // restart the coin
      pads[i].classList.add("is-shorted");
      select(i);
    }

    for (var p = 0; p < 4; p++) {
      (function (i) {
        pads[i].addEventListener("click", function () { short(i); });
        picks[i].addEventListener("click", function () { short(i); });
        pads[i].addEventListener("animationend", function () { pads[i].classList.remove("is-shorted"); });
      })(p);
    }
    pause.addEventListener("click", function () { setPlaying(!playing); });

    PATTERNS[0].reset();
    // Start with the first letters already on the card instead of a blank matrix
    for (var k = 0; k < 9; k++) advance();
    show();
    mark();
    status.textContent = ABOUT[0];
    root.hidden = false;
    setPlaying(playing);

    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (e) { visible = e[e.length - 1].isIntersecting; run(); }).observe(card);
    }
    document.addEventListener("visibilitychange", run);
  }

  var root = document.querySelector("[data-card-demo]");
  if (root) build(root);
  return api;
})();
if (typeof module !== "undefined") module.exports = BusinessCard;
