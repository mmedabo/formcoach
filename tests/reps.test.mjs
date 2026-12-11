// Rep numbers tests. Run: node tests/reps.test.mjs
import assert from "node:assert/strict";
import { repNumbers, bodyHeightUnits } from "../js/coach/reps.js";

// Side-view squatter: knee angle θ (deg), back lean γ (deg). Thigh = shin = 0.2,
// torso 0.25 (frame-height units), on a square frame.
function squatter(theta, gamma = 10){
  const lm = Array.from({ length:33 }, () => ({ x:0.5, y:0.5, visibility:0.95 }));
  const a = (180 - theta) / 2 * Math.PI / 180, g = gamma * Math.PI / 180;
  const ankle = { x:0.5, y:0.9 };
  const knee = { x:ankle.x + 0.2 * Math.sin(a), y:ankle.y - 0.2 * Math.cos(a) };
  const hip = { x:knee.x - 0.2 * Math.sin(a), y:knee.y - 0.2 * Math.cos(a) };
  const sh = { x:hip.x + 0.25 * Math.sin(g), y:hip.y - 0.25 * Math.cos(g) };
  for(const [i, p] of [[27, ankle], [28, ankle], [25, knee], [26, knee], [23, hip], [24, hip], [11, sh], [12, sh]]) lm[i] = { ...p, visibility:0.95 };
  lm[0] = { x:sh.x, y:sh.y - 0.1, visibility:0.95 };
  lm.aspect = 1;
  return lm;
}
// One rep: down for `down` s to θmin, up for `up` s; returns frames + segment.
function rep(t0, thetaMin, down, up, lean = 20, fps = 30){
  const frames = [], n = Math.round((down + up) * fps);
  for(let f = 0; f <= n; f++){
    const t = f / fps, k = t <= down ? t / down : 1 - (t - down) / up;
    const theta = 175 - (175 - thetaMin) * Math.sin(k * Math.PI / 2);
    frames.push({ t:t0 + t, lm:squatter(theta, 10 + (lean - 10) * k) });
  }
  return { frames, seg:{ start:t0, bottom:t0 + down, end:t0 + down + up } };
}
const r1 = rep(0, 90, 1, 1), r2 = rep(2.5, 120, 1, 1), r3 = rep(5, 90, 1, 2, 55);
const track = [...r1.frames, ...r2.frames, ...r3.frames];

// body height: (0.25 + 0.2 + 0.2) / 0.79
assert.ok(Math.abs(bodyHeightUnits(track) - 0.65 / 0.79) < 0.01);

const out = repNumbers(track, [r1.seg, r2.seg, r3.seg], "squat", 180);
const [a, b, c] = out.reps;
assert.equal(a.score, 100, JSON.stringify(a.checks));
assert.ok(Math.abs(a.bottomAngle - 90) <= 2 && a.topAngle >= 173, `${a.bottomAngle} / ${a.topAngle}`);
// hip drops 0.4·(cos 2.5° − cos 45°) ≈ 0.117 units → × 180 / 0.823 ≈ 25.6 cm
assert.ok(Math.abs(a.romCm - 25.6) < 1.5, `rom ${a.romCm} cm`);
assert.ok(a.peakMs > 0.2 && a.peakMs < 0.6, `peak ${a.peakMs} m/s`);
assert.equal(b.score, 75, "shallow rep fails the depth check");
assert.equal(b.checks[0].pass, false);
assert.equal(c.checks[2].pass, false, "55° lean fails chest up");
assert.ok(out.speedLoss > 30 && out.speedLoss < 65, `speed loss ${out.speedLoss}%`);
assert.equal(out.fix, "Sit deeper — aim for thighs near parallel.");   // failed once, ties broken by check order
assert.ok(out.strong.includes("Full lockout: knee ≥ 160° at the top"));
assert.equal(out.avgScore, Math.round((100 + 75 + 75) / 3));

// without a height: no cm or m/s, but % of body height still
const noH = repNumbers(track, [r1.seg], "squat");
assert.equal(noH.reps[0].romCm, null);
assert.ok(noH.reps[0].romBody > 10);
assert.equal(repNumbers(track, [r1.seg], "spike"), null, "skills have no rep numbers");
console.log("reps.js: all tests passed");
assert.equal(out.drills.length, 2, "one drill per failed check");
assert.equal(out.drills[0], "Goblet squat to a box at knee height, 3 × 8");
assert.equal(repNumbers(track, [r1.seg], "squat").drills.length, 3, "nothing failed: 3 standard drills");
console.log("reps.js: drill checks passed");
// Phantom reps: too little travel, or a jump to another person, is not a real rep.
{
  assert.equal(out.reps.every(x => x.real), true, "the 3 test reps are real");
  const tiny = rep(8, 168, 1, 1);                                  // knee only 175° → 168°: jitter
  assert.equal(repNumbers(tiny.frames, [tiny.seg], "squat").reps[0].real, false, "too little travel");
  const sw = rep(11, 90, 1, 1);                                    // a real-looking rep, but mid-rep the pose jumps across the frame
  sw.frames.forEach((f, i) => { if(i > 25 && i < 35) f.lm.forEach(p => { p.x += 0.4; }); });
  assert.equal(repNumbers(sw.frames, [sw.seg], "squat").reps[0].real, false, "jump to another person");
}
console.log("reps.js: phantom-rep checks passed");
// Pose noise on a person standing still: enough "travel", but back and forth — not a rep.
{
  const frames = [];
  for(let f = 0; f <= 30; f++) frames.push({ t:20 + f / 15, lm: squatter(175 - (f % 2 ? 60 : 0) * (f % 4 === 1 ? 1 : 0.6)) });   // jumps up and down every frame
  assert.equal(repNumbers(frames, [{ start:20, bottom:21, end:22 }], "squat").reps[0].real, false, "noise is not a rep");
}
console.log("reps.js: noise check passed");
// Angle noise: the knee "bends" to 50° but the hips barely move — not a real rep.
{
  const frames = [];
  for(let f = 0; f <= 30; f++){
    const lm = squatter(175), k = Math.sin(Math.PI * f / 30);
    for(const i of [23, 24, 11, 12, 0]) lm[i] = { ...lm[i], y: lm[i].y + 0.05 * k };          // hips drop only 0.05 (6 %)
    lm[25] = lm[26] = { x: 0.5 + 0.35 * k, y: (lm[23].y + 0.9) / 2, visibility:0.95 };        // but the knee point swings out: ~60°
    frames.push({ t:30 + f / 15, lm });
  }
  const x = repNumbers(frames, [{ start:30, bottom:31, end:32 }], "squat").reps[0];
  assert.ok(x.bottomAngle < 75, `bottom ${x.bottomAngle}`);
  assert.equal(x.real, false, "bend without the matching hip drop");
}
console.log("reps.js: consistency check passed");
