// Renders the firmware's 23 reference states with screen.template.js (fonts from screen-fonts.json)
// into raw RGBA files for comparison:  node tools/check-screens.js OUT_DIR
const fs = require("fs"), path = require("path");
const src = fs.readFileSync(path.join(__dirname, "screen.template.js"), "utf8")
  .replace("/*FONTS*/null", fs.readFileSync(path.join(__dirname, "screen-fonts.json"), "utf8"));
const m = { exports: {} }; new Function("module", "Buffer", src)(m, Buffer);
const S = m.exports, L = S.Laws, R = S.raw, out = process.argv[2];
const mid = b => L.eqFreqHz(b, 0.5);
const flat = () => ({ LF: { gain: 0, freq: mid("LF"), q: 1, bell: false }, LMF: { gain: 0, freq: mid("LMF"), q: L.eqQ(0.5), bell: true },
                      HMF: { gain: 0, freq: mid("HMF"), q: L.eqQ(0.5), bell: true }, HF: { gain: 0, freq: mid("HF"), q: 1, bell: false } });
// the reference states were set through knob positions: gains as int16, frequencies as uint16
function knobGain(db, shelf) {
  let lo = -1, hi = 1;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (L.eqGainDb(m, shelf) < db) lo = m; else hi = m; }
  const s = Math.round(lo * 32767), p = (s + 32768) / 65535;            // cv_signed_to_p()
  return L.eqGainDb(2 * p - 1, shelf);
}
function knobFreq(band, hz) {
  const r = { LF: [65, 550], LMF: [180, 2500], HMF: [500, 7000], HF: [1500, 13000] }[band];
  const u = Math.round(Math.log(hz / r[0]) / Math.log(r[1] / r[0]) * 65535);
  return L.eqFreqHz(band, u / 65535);
}
const shaped = () => ({ LF: { gain: knobGain(6, true), freq: knobFreq("LF", 100), q: 1, bell: false },
                        LMF: { gain: knobGain(3, false), freq: knobFreq("LMF", 400), q: L.eqQ(32768 / 65535), bell: true },
                        HMF: { gain: knobGain(-4, false), freq: knobFreq("HMF", 3000), q: L.eqQ(32768 / 65535), bell: true },
                        HF: { gain: knobGain(5, true), freq: knobFreq("HF", 8000), q: 1, bell: false } });
const sendP = db => Math.pow(10, (db - 10) / 60);
const base = o => Object.assign({ number: 5, input: 1, phantom: false, phase: false, hpf: false, muted: false, soloed: false,
  titleLit: false, noMaster: false, page: "eq", eqOff: false, compOff: false, sendsOff: false, pan: 0, popup: null,
  bands: shaped(), levels: [0, 0, 0, 0, 0], sendPans: [0, 0], gr: 0, rms: false }, o);
const sends = { page: "sends", levels: [44380, Math.round(sendP(-6) * 65535), Math.round(S.SEND_0DB_X * 65535), Math.round(sendP(5) * 65535), 0], sendPans: [-0.3, 0] };
const pop = (text, rgb, where = "top", sub = null) => ({ popup: { text, rgb: S.bright(rgb), where, sub } });
const STATES = {
  "01_eq_flat": base({ bands: flat() }), "02_eq_shaped": base({}),
  "03_eq_gain_popup": base(pop("+5.00 dB", R.POPUP_EQ)), "04_eq_freq_popup": base(pop("3.00 kHz", R.POPUP_EQ)),
  "05_eq_q_popup": base(pop("Q 1.58", R.POPUP_EQ)),
  "06_mic_48v_phase_hpf": base({ input: 0, phantom: true, phase: true, hpf: true }),
  "07_input_gain_popup": base(pop("+12.50 dB", R.POPUP_INPUT)), "08_eq_off": base({ eqOff: true }),
  "09_pan_popup": base(Object.assign({ pan: -0.3 }, pop("30L", R.POPUP_PAN, "low"))),
  "10_sends": base(sends), "11_sends_level_popup": base(Object.assign({}, sends, pop("-6.00 dB", R.POPUP_SEND))),
  "12_sends_off": base(Object.assign({ sendsOff: true }, sends)),
  "13_comp": base({ page: "comp", gr: 6.3 }), "14_comp_thresh_popup": base(Object.assign({ page: "comp", gr: 6.3 }, pop("-12.0 dBu", R.POPUP_COMP))),
  "15_comp_rms_popup": base(Object.assign({ page: "comp", gr: 2.1, rms: true }, pop("RMS", R.COMP_RMS))),
  "16_comp_off": base({ page: "comp", gr: 0, compOff: true }),
  "17_muted": base({ muted: true }), "18_soloed": base({ soloed: true }), "19_muted_and_soloed": base({ muted: true, soloed: true }),
  "20_selected_flash_on": base({ titleLit: true }), "22_no_master": base({ number: 1, noMaster: true }),
  "23_hiz_no_number": base({ number: 0, input: 2, bands: flat() }),
  "24_no_eq_notice": base(Object.assign({ number: 9 }, sends, pop("NO EQ", 0xFFFFFF, "top", "on this channel"))),
};
for (const [name, st] of Object.entries(STATES)) {
  const px = new Uint32Array(240 * 240); S.render(st, px);
  fs.writeFileSync(path.join(out, name + ".rgba"), Buffer.from(px.buffer));
}
console.log("rendered", Object.keys(STATES).length, "states");
