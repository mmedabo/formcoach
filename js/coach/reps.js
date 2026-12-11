// ============================================================================
//  Rep numbers — per-rep measurements and a 0–100 score from a clip's pose track
//  (pure, no DOM, Node-testable). For workout reps (squat, push-up, lunge, bridge).
//    · Real units from the athlete's height: standing height is estimated from
//      limb lengths (torso + thigh + shin ≈ 79 % of height), which works standing
//      or lying (a head-to-ankle distance does not, e.g. in a push-up).
//    · Per rep: range of motion, peak and average speed on the way up
//      (concentric), rep time, joint angle at the bottom and the top, back lean.
//    · Speed loss from the first to the last rep, in percent (fatigue).
//    · Score: the share of simple checks with clear numbers that the rep passes;
//      the 2 checks passed most are the strong points, the one failed most the fix,
//      and up to 3 drills for the next week (standard exercises, as suggestions).
//  Thresholds are common coaching guidelines, not medical advice.
// ============================================================================

import { angleAt, torsoLen, FEATURES } from "./form.js";

const CHAIN_OF_HEIGHT = 0.79;        // torso + thigh + shin, as a share of standing height
const SIDES = [{ hip:23, knee:25, ankle:27, sh:11, el:13, wr:15 }, { hip:24, knee:26, ankle:28, sh:12, el:14, wr:16 }];
const vis = (lm, i) => lm[i] && (lm[i].visibility ?? 1) > 0.5;
const k = lm => lm.aspect || 1;
const d2 = (lm, a, b) => Math.hypot((lm[a].x - lm[b].x) * k(lm), lm[a].y - lm[b].y);
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };

// Standing height in frame-height units, from the clip (median over frames).
export function bodyHeightUnits(track){
  const chains = [];
  for(const { lm } of track){
    const t = torsoLen(lm);
    for(const S of SIDES){
      if(t && vis(lm, S.hip) && vis(lm, S.knee) && vis(lm, S.ankle)) chains.push(t + d2(lm, S.hip, S.knee) + d2(lm, S.knee, S.ankle));
    }
  }
  const c = median(chains);
  return c ? c / CHAIN_OF_HEIGHT : null;
}

// The point whose height shows the rep, and the joint whose angle grades it.
const keyY = {
  hip:      lm => (lm[23].y + lm[24].y) / 2,
  shoulder: lm => (lm[11].y + lm[12].y) / 2,
};
const sideAngle = (lm, a, b, c) => {              // clearer side
  const got = SIDES.filter(S => vis(lm, S[a]) && vis(lm, S[b]) && vis(lm, S[c]))
    .map(S => ({ v: angleAt(lm, S[a], S[b], S[c]), w: lm[S[a]].visibility + lm[S[b]].visibility + lm[S[c]].visibility }));
  return got.length ? got.reduce((x, y) => y.w > x.w ? y : x).v : null;
};
const lean = lm => FEATURES.trunkLean.get(lm);
const bodyLine = lm => sideAngle(lm, "sh", "hip", "ankle");

// Checks: { name, value(m) → number, pass(v) → bool, fix } per exercise.
// minTravel: the key point must move at least this % of body height, or the
// "rep" was pose jitter, not a rep (repNumbers also checks smoothness and jumps).
// chain: the two segments around the graded joint as a share of height (thigh +
// shin, or upper arm + forearm). The key point must drop at least 40 % of what
// the joint's bend implies, else the angle came from pose noise.
// m = the rep's measurements (angles at bottom/top, lean, times …).
export const REP_SPECS = {
  squat: {
    point:"hip", joint:["hip", "knee", "ankle"], upFirst:false, minTravel:4, chain:0.49,
    checks:[
      { name:"Depth: knee ≤ 100° at the bottom", value:m => m.bottomAngle, pass:v => v <= 100, unit:"°", fix:"Sit deeper — aim for thighs near parallel.", drill:"Goblet squat to a box at knee height, 3 × 8" },
      { name:"Full lockout: knee ≥ 160° at the top", value:m => m.topAngle, pass:v => v >= 160, unit:"°", fix:"Stand all the way up between reps.", drill:"Squat with a 1-second pause standing tall, 3 × 8" },
      { name:"Chest up: back lean ≤ 45°", value:m => m.lean, pass:v => v <= 45, unit:"°", fix:"Keep your chest up — less forward lean at the bottom.", drill:"Goblet squat, elbows inside the knees, 3 × 10" },
      { name:"Controlled descent ≥ 0.8 s", value:m => m.downTime, pass:v => v >= 0.8, unit:" s", fix:"Lower more slowly — about one second down.", drill:"Tempo squat, 3 seconds down, 3 × 6" },
    ],
  },
  pushup: {
    point:"shoulder", joint:["sh", "el", "wr"], upFirst:false, minTravel:4, chain:0.33,
    checks:[
      { name:"Depth: elbow ≤ 95° at the bottom", value:m => m.bottomAngle, pass:v => v <= 95, unit:"°", fix:"Lower further — chest toward the floor.", drill:"Push-ups to a yoga block under the chest, 3 × 8" },
      { name:"Lockout: elbow ≥ 155° at the top", value:m => m.topAngle, pass:v => v >= 155, unit:"°", fix:"Push all the way up — straight arms at the top.", drill:"Plank push-ups (hold 1 s at the top), 3 × 10" },
      { name:"Straight body: line ≥ 160° at the bottom", value:m => m.bodyLine, pass:v => v >= 160, unit:"°", fix:"Brace your core — no sagging or piking hips.", drill:"Front plank, 3 × 30 s" },
      { name:"Controlled descent ≥ 0.6 s", value:m => m.downTime, pass:v => v >= 0.6, unit:" s", fix:"Lower with control instead of dropping.", drill:"Eccentric push-ups, 3 seconds down, 3 × 5" },
    ],
  },
  lunge: {
    point:"hip", joint:["hip", "knee", "ankle"], upFirst:false, minTravel:4, chain:0.49,
    checks:[
      { name:"Depth: knee ≤ 105° at the bottom", value:m => m.bottomAngle, pass:v => v <= 105, unit:"°", fix:"Sink lower — front thigh toward parallel.", drill:"Split-squat hold at the bottom, 3 × 20 s each side" },
      { name:"Full lockout: knee ≥ 160° at the top", value:m => m.topAngle, pass:v => v >= 160, unit:"°", fix:"Stand tall between reps.", drill:"Reverse lunge with a pause standing, 3 × 8 each side" },
      { name:"Upright torso: lean ≤ 30°", value:m => m.lean, pass:v => v <= 30, unit:"°", fix:"Keep your torso upright over your hips.", drill:"Split squat facing a wall, 3 × 8 each side" },
      { name:"Controlled descent ≥ 0.6 s", value:m => m.downTime, pass:v => v >= 0.6, unit:" s", fix:"Lower slowly into the lunge.", drill:"Tempo lunge, 3 seconds down, 3 × 6 each side" },
    ],
  },
  bridge: {
    point:"hip", joint:["sh", "hip", "knee"], upFirst:true, minTravel:4,
    checks:[
      { name:"Lockout: hip ≥ 165° at the top", value:m => m.topAngle, pass:v => v >= 165, unit:"°", fix:"Squeeze your glutes to full hip extension.", drill:"Glute bridge with a 2-second squeeze, 3 × 12" },
      { name:"Full range: hip ≤ 140° at the start", value:m => m.bottomAngle, pass:v => v <= 140, unit:"°", fix:"Lower your hips all the way between reps.", drill:"Glute bridge touching the floor every rep, 3 × 10" },
      { name:"Controlled lowering ≥ 0.6 s", value:m => m.downTime, pass:v => v >= 0.6, unit:" s", fix:"Lower your hips slowly.", drill:"Tempo bridge, 3 seconds down, 3 × 8" },
    ],
  },
};

// track: [{ t, lm }]; segs: [{ start, bottom, end }] per rep (the rep's extreme
// frame is "bottom"; for a bridge it is the top). heightCm optional.
export function repNumbers(track, segs, exerciseId, heightCm = null){
  const spec = REP_SPECS[exerciseId];
  if(!spec || !segs.length) return null;
  const bodyU = bodyHeightUnits(track);
  const cmPerUnit = bodyU && heightCm ? heightCm / bodyU : null;      // null: no real units
  const at = t => track.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a);
  const yOf = keyY[spec.point];
  const ang = lm => sideAngle(lm, ...spec.joint);

  const reps = segs.map((s, i) => {
    const frames = track.filter(f => f.t >= s.start && f.t <= s.end);
    const bottom = at(s.bottom), top = at(s.upFirst ? s.start : s.end);
    const ys = frames.map(f => yOf(f.lm));
    const rom = ys.length ? Math.max(...ys) - Math.min(...ys) : 0;
    // A real rep: enough travel, and no jump between frames (the pose model
    // switching to another person in the frame looks like a sudden jump).
    const xOf = lm => spec.point === "hip" ? (lm[23].x + lm[24].x) / 2 * k(lm) : (lm[11].x + lm[12].x) / 2 * k(lm);
    let jump = 0;
    for(let j = 1; j < frames.length; j++)
      jump = Math.max(jump, Math.hypot(xOf(frames[j].lm) - xOf(frames[j - 1].lm), yOf(frames[j].lm) - yOf(frames[j - 1].lm)));
    // Smooth: a rep goes down once and up once, so its path is about 2 × its
    // range; pose noise goes back and forth, so its path is many times its range.
    let path = 0;
    for(let j = 1; j < ys.length; j++) path += Math.abs(ys[j] - ys[j - 1]);
    const smooth = path > 0 ? 2 * rom / path : 1;
    // Consistent: a bend from θtop to θbottom lowers the key point by about
    // chain·(cos tilt_top − cos tilt_bottom), tilt = (180° − θ) / 2 per segment.
    const tb = ang(bottom.lm), tt = ang(top.lm), tilt = th => (180 - th) / 2 * Math.PI / 180;
    const expected = spec.chain && tb != null && tt != null ? spec.chain * (Math.cos(tilt(tt)) - Math.cos(tilt(tb))) : 0;
    const consistent = !bodyU || rom / bodyU >= 0.4 * expected;
    const real = !bodyU || (rom / bodyU * 100 >= spec.minTravel && jump < 0.15 * bodyU && smooth >= 0.45 && consistent);
    // concentric (the effort up): bottom → end; for a bridge start → top
    const [c0, c1] = spec.upFirst ? [s.start, s.bottom] : [s.bottom, s.end];
    const conc = frames.filter(f => f.t >= c0 && f.t <= c1);
    let peak = 0;
    for(let j = 2; j < conc.length; j++){                 // 2-frame step against jitter
      const v = Math.abs(yOf(conc[j].lm) - yOf(conc[j - 2].lm)) / (conc[j].t - conc[j - 2].t || 1e-3);
      if(v > peak) peak = v;
    }
    const concTime = c1 - c0, avg = concTime > 0 && conc.length ? Math.abs(yOf(conc[conc.length - 1].lm) - yOf(conc[0].lm)) / concTime : 0;
    const m = {
      bottomAngle: ang(bottom.lm), topAngle: ang(top.lm), lean: lean(bottom.lm), bodyLine: bodyLine(bottom.lm),
      downTime: spec.upFirst ? s.end - s.bottom : s.bottom - s.start, time: s.end - s.start,
    };
    const checks = spec.checks.map(c => { const v = c.value(m); return { name:c.name, value: v == null ? null : +v.toFixed(1), unit:c.unit, pass: v != null && c.pass(v), fix:c.fix }; });
    const scored = checks.filter(c => c.value != null);
    const toCm = u => cmPerUnit ? +(u * cmPerUnit).toFixed(1) : null;
    return {
      rep: i + 1, score: scored.length ? Math.round(100 * scored.filter(c => c.pass).length / scored.length) : null,
      romCm: toCm(rom), peakMs: cmPerUnit ? +(toCm(peak) / 100).toFixed(2) : null, avgMs: cmPerUnit ? +(toCm(avg) / 100).toFixed(2) : null,
      romBody: bodyU ? +(rom / bodyU * 100).toFixed(1) : null,   // % of body height (no height needed)
      peakRel: peak, time: +m.time.toFixed(2),
      bottomAngle: m.bottomAngle == null ? null : Math.round(m.bottomAngle), topAngle: m.topAngle == null ? null : Math.round(m.topAngle),
      lean: m.lean == null ? null : Math.round(m.lean), checks, real,
    };
  });
  const first = reps[0].peakRel, last = reps[reps.length - 1].peakRel;
  const speedLoss = reps.length > 1 && first > 0 ? Math.round((first - last) / first * 100) : null;
  // 2 strong points (passed most), 1 fix (failed most)
  const tallyBy = pass => spec.checks.map((c, i) => ({ name:c.name, fix:c.fix, drill:c.drill, n: reps.filter(r => r.checks[i].value != null && r.checks[i].pass === pass).length }));
  const strong = tallyBy(true).filter(x => x.n).sort((a, b) => b.n - a.n).slice(0, 2).map(x => x.name);
  const failed = tallyBy(false).filter(x => x.n).sort((a, b) => b.n - a.n), worst = failed[0];
  // drills for next week: for the checks failed most; if none failed, keep the standard ones
  const drills = (failed.length ? failed : spec.checks.map(c => ({ drill:c.drill }))).slice(0, 3)
    .map(x => x.drill || spec.checks.find(c => c.fix === x.fix).drill);
  const scores = reps.filter(r => r.score != null).map(r => r.score);
  return {
    reps, speedLoss, strong, fix: worst ? worst.fix : null, drills, heightCm: cmPerUnit ? heightCm : null, bodyUnits: bodyU,
    avgScore: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    checks: spec.checks.map(c => c.name),
  };
}
