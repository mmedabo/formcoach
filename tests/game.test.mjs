// Game analytics tests: colour ball finder, shirt colours, teams, speed,
// coverage, shot classification. Run: node tests/game.test.mjs
import assert from "node:assert/strict";
import { findBallBlobs, colourSignature, similarity, cameraMotion } from "../js/game/colour.js";
import { createTracker, createBallTracker, HEAT_W, homography, projectSafe, COURT_CORNERS } from "../js/game/track.js";
import { classifyTouch, armShape, createRallyLog } from "../js/game/shots.js";

// ---- synthetic frames -----------------------------------------------------
const W = 160, H = 120;
function frame(fill = [200, 180, 140]){                // sand-coloured background
  const a = new Uint8ClampedArray(W * H * 4);
  for(let i = 0; i < W * H; i++) a.set([...fill, 255], i * 4);
  return a;
}
function disc(a, cx, cy, r, colourAt){
  for(let y = Math.floor(cy - r); y <= cy + r; y++) for(let x = Math.floor(cx - r); x <= cx + r; x++){
    if(x < 0 || y < 0 || x >= W || y >= H || (x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
    a.set([...colourAt(x, y), 255], (y * W + x) * 4);
  }
}
const volleyball = (x, y) => (Math.floor((x + y) / 3) % 3 === 0 ? [30, 70, 200] : Math.floor((x + y) / 3) % 3 === 1 ? [240, 210, 30] : [245, 245, 245]);
const rect = (a, x0, y0, w, h, c) => { for(let y = y0; y < y0 + h; y++) for(let x = x0; x < x0 + w; x++) a.set([...c, 255], (y * W + x) * 4); };

// 1. A moving volleyball is found; the same ball standing still is not.
{
  const prev = frame(), cur = frame();
  disc(prev, 60, 40, 5, volleyball); disc(cur, 70, 44, 5, volleyball);
  const hits = findBallBlobs(cur, prev, W, H);
  assert.equal(hits.length, 1);
  assert.ok(Math.abs(hits[0].x - 70) < 2 && Math.abs(hits[0].y - 44) < 2, JSON.stringify(hits[0]));
  const still = frame(); disc(still, 70, 44, 5, volleyball);
  assert.equal(findBallBlobs(still, cur, W, H).length, 0, "a still ball is not in play");
}
// 2. Wrong size / shape / colour are rejected: a yellow shirt, a yellow stripe, a grey disc.
{
  const prev = frame(), cur = frame();
  rect(cur, 20, 20, 30, 40, [240, 210, 30]);                    // shirt-sized yellow block (moving: new)
  rect(cur, 90, 80, 40, 3, [240, 210, 30]);                     // thin stripe
  disc(cur, 130, 30, 5, () => [120, 120, 120]);                 // grey, not ball colours
  assert.equal(findBallBlobs(cur, prev, W, H).length, 0);
}
// 3. Excluded boxes (players' legs) are skipped.
{
  const prev = frame(), cur = frame();
  disc(cur, 70, 44, 5, volleyball);
  assert.equal(findBallBlobs(cur, prev, W, H, { exclude:[{ x:60, y:30, w:20, h:30 }] }).length, 0);
}
// 4. Shirt signatures: same shirt ≈ 1, different colours low.
{
  const img = frame();
  rect(img, 10, 10, 20, 60, [200, 30, 30]); rect(img, 50, 10, 20, 60, [205, 35, 28]); rect(img, 90, 10, 20, 60, [30, 60, 200]);
  const red1 = colourSignature(img, W, H, { x:10, y:10, w:20, h:60 });
  const red2 = colourSignature(img, W, H, { x:50, y:10, w:20, h:60 });
  const blue = colourSignature(img, W, H, { x:90, y:10, w:20, h:60 });
  assert.ok(similarity(red1, red2) > 0.95 && similarity(red1, blue) < 0.2);
}

// 5. Shirt colours keep names right when two players cross while unseen.
{
  const tr = createTracker();
  const red = Float32Array.from({ length:18 }, (_, i) => i === 0 ? 1 : 0), blue = Float32Array.from({ length:18 }, (_, i) => i === 10 ? 1 : 0);
  const grey = Float32Array.from({ length:18 }, (_, i) => i === 16 ? 1 : 0), white = Float32Array.from({ length:18 }, (_, i) => i === 17 ? 1 : 0);
  const pos = [[3, 2], [4, 6], [12, 3], [13, 6]], sigs = [red, blue, grey, white];
  for(let f = 0; f < 40; f++) tr.update(pos, f / 30, sigs);
  const redSlot = tr.players.find(p => p.sig[0] > 0.9).slot;
  // red and blue both vanish for 2 s, then come back on each other's spots
  for(let f = 0; f < 60; f++) tr.update([pos[2], pos[3]], 40 / 30 + f / 30, [grey, white]);
  for(let f = 0; f < 20; f++) tr.update([pos[1], pos[0], pos[2], pos[3]], 3.5 + f / 30, [red, blue, grey, white]);
  const atRedNow = tr.players.reduce((a, b) => Math.hypot(b.pos[0] - 4, b.pos[1] - 6) < Math.hypot(a.pos[0] - 4, a.pos[1] - 6) ? b : a);
  assert.equal(atRedNow.slot, redSlot, "the red shirt keeps its name");
  // teams: the two near-left starters are A
  const teamOf = slot => tr.players.find(p => p.slot === slot).team;
  assert.equal(teamOf(redSlot), "A");
  assert.deepEqual(tr.players.map(p => p.team).sort(), ["A", "A", "B", "B"]);
}
// 6. Speed and coverage: running at 4 m/s shows ~4 m/s; the heat grid fills along the path.
{
  const tr = createTracker();
  for(let f = 0; f < 60; f++) tr.update([[2 + 4 * f / 30, 4]], f / 30);
  const p = tr.players[0];
  assert.ok(p.maxSpeed > 3.3 && p.maxSpeed < 4.8, `max speed ${p.maxSpeed}`);
  const row = Math.floor(4 / 8 * 16), cells = [...p.heat.slice(row * HEAT_W, (row + 1) * HEAT_W)].filter(v => v > 0).length;
  assert.ok(cells >= 14, `cells covered ${cells}`);
}
// 7. Ball touches carry velocities and mark the serve.
{
  const bt = createBallTracker({ scale:720 });
  const touches = [];
  for(let f = 0; f < 60; f++){
    const t = f / 30, p = t < 1 ? { x:400, y:100 + 500 * t } : { x:400 + 200 * (t - 1), y:600 - 700 * (t - 1) };
    const r = bt.update([{ ...p, score:0.8 }], t); if(r.touch) touches.push(r.touch);
  }
  assert.equal(touches.length, 1);
  assert.ok(touches[0].vIn.y > 0 && touches[0].vOut.y < 0 && touches[0].first === true);
}

// ---- Shot classification --------------------------------------------------
{
  const pose = (wl, wr, gap = 0.05) => {                       // wrist heights vs head (y=0.2) and shoulders (y=0.3)
    const lm = Array.from({ length:33 }, () => ({ x:0.5, y:0.5, visibility:0.9 }));
    lm[0] = { x:0.5, y:0.2, visibility:0.9 }; lm[11] = { x:0.42, y:0.3, visibility:0.9 }; lm[12] = { x:0.58, y:0.3, visibility:0.9 };
    lm[15] = { x:0.5 - gap, y:wl, visibility:0.9 }; lm[16] = { x:0.5 + gap, y:wr, visibility:0.9 }; lm.aspect = 1;
    return lm;
  };
  assert.equal(armShape(pose(0.1, 0.1)), "both-high");
  assert.equal(armShape(pose(0.1, 0.5)), "one-high");
  assert.equal(armShape(pose(0.55, 0.55, 0.02)), "platform");

  const up = { x:50, y:-600 }, down = { x:300, y:900 }, slow = { x:100, y:200 };
  const C = (o) => classifyTouch({ first:false, teamTouch:1, x:4, shape:null, vIn:slow, vOut:up, prev:null, team:"A", ...o });
  assert.equal(C({ first:true }).type, "serve");
  assert.equal(C({}).type, "pass");
  assert.equal(C({ prev:{ type:"attack", team:"B" } }).type, "dig");
  assert.equal(C({ teamTouch:2 }).type, "set");
  assert.equal(C({ teamTouch:3 }).type, "attack");
  assert.equal(C({ x:8.5, prev:{ type:"attack", team:"B" } }).type, "block");
  // pose overrides the order
  assert.deepEqual(C({ teamTouch:1, shape:"both-high", vOut:up }), { type:"set", by:"pose" });
  assert.equal(C({ teamTouch:2, shape:"one-high", vOut:down }).type, "attack");
  assert.equal(C({ teamTouch:3, shape:"platform" }).type, "pass");

  // a whole rally: serve (B) → pass, set, attack (A) → dig (B)
  const log = createRallyLog(), seq = [];
  for(const [team, shape, vOut] of [["B", null, up], ["A", null, up], ["A", null, up], ["A", null, down], ["B", null, up]]){
    const type = classifyTouch({ first: !log.last, teamTouch: log.teamTouch(team), x:4, shape, vIn:slow, vOut, prev: log.last, team }).type;
    log.add({ team, type }); seq.push(type);
  }
  assert.deepEqual(seq, ["serve", "pass", "set", "attack", "dig"]);
}
console.log("game analytics: all tests passed");
// 8. A ball flying in front of a still blue sky is found (the sky is not moving, so it never joins the ball).
{
  const sky = [60, 120, 220], prev2 = frame(sky), prev = frame(sky), cur = frame(sky);
  disc(prev2, 48, 36, 5, volleyball); disc(prev, 60, 40, 5, volleyball); disc(cur, 72, 44, 5, volleyball);
  const hits = findBallBlobs(cur, prev, W, H, { prev2 });
  assert.equal(hits.length, 1, "ball in front of blue sky");
  assert.ok(Math.abs(hits[0].x - 72) < 2.5 && Math.abs(hits[0].y - 44) < 2.5, JSON.stringify(hits[0]));
}
console.log("game analytics: blue-sky check passed");

// 9. Camera motion: still with local motion (leaves, a player, exposure) vs a pan vs a cut.
{
  const textured = (shift, gain = 0) => { const a = new Uint8ClampedArray(W * H * 4);
    for(let y = 0; y < H; y++) for(let x = 0; x < W; x++){ const v = 40 + gain + (Math.imul((x + shift) * 73856093 ^ y * 19349663, 2654435761) >>> 24) % 180; a.set([v, v, v, 255], (y * W + x) * 4); } return a; };   // random-like texture
  const bg0 = textured(0);
  const local = textured(0);                                     // a player and swaying "leaves" change, the rest is still
  rect(local, 60, 30, 20, 50, [250, 20, 20]);
  for(let y = 5; y < 25; y++) for(let x = 100; x < 140; x++){ const v = (x * y * 7) % 256; local.set([v, v, v, 255], (y * W + x) * 4); }
  assert.equal(cameraMotion(local, bg0, W, H, [{ x:58, y:28, w:24, h:54 }]).state, "still", "local motion only");
  assert.notEqual(cameraMotion(textured(0, 30), bg0, W, H).state, "moving", "auto exposure is not motion");
  const pan = cameraMotion(textured(4), bg0, W, H);
  assert.equal(pan.state, "moving", "panning camera"); assert.equal(Math.abs(pan.dx), 4);
  assert.equal(cameraMotion(frame([10, 10, 10]).map((v, i) => i % 4 === 3 ? 255 : (i * 7919) % 256), bg0, W, H).state, "cut", "scene cut");
}
// 10. Frozen mode (camera moving): names kept, no distance, speed or coverage counted.
{
  const tr = createTracker();
  for(let f = 0; f < 30; f++) tr.update([[3, 2]], f / 30);
  const p = tr.players[0], heat = p.heat.reduce((a, b) => a + b, 0);
  for(let f = 0; f < 30; f++) tr.update([[3 + 0.3 * f, 2]], 1 + f / 30, [], { frozen:true });   // panning: fake 9 m/s
  assert.equal(tr.players.length, 1); assert.equal(p.dist, 0); assert.equal(p.maxSpeed, 0);
  assert.equal(p.heat.reduce((a, b) => a + b, 0), heat);
}
// 11. A court point behind the camera is not drawn (projectSafe → null).
{
  const taps = [[100, 700], [900, 700], [560, 420], [440, 420]];          // a low camera: far line near the horizon
  const Hinv = homography(COURT_CORNERS, taps);
  assert.ok(projectSafe(Hinv, 8, 4));
  assert.ok(projectSafe(Hinv, 8, 40), "far beyond the court still approaches the horizon");
  assert.equal(projectSafe(Hinv, 8, -5), null, "behind the camera: would flip across the image");
}
console.log("game analytics: camera-motion checks passed");

// 12. Beach touch rules: 4th touch, double contact, a blocker may play again.
{
  const { touchFault, createRallyLog: mk } = await import("../js/game/shots.js");
  const log = mk();
  log.add({ team:"A", slot:0, type:"pass" }); log.add({ team:"A", slot:1, type:"set" }); log.add({ team:"A", slot:0, type:"attack" });
  assert.equal(touchFault(log, "A", 1), "four");
  const log2 = mk(); log2.add({ team:"B", slot:2, type:"pass" });
  assert.equal(touchFault(log2, "B", 2), "double");
  assert.equal(touchFault(log2, "B", 3), null);
  const log3 = mk(); log3.add({ team:"A", slot:0, type:"attack" }); log3.add({ team:"B", slot:2, type:"block" });
  assert.equal(touchFault(log3, "B", 2), null, "the blocker may play the next ball");
  assert.equal(touchFault(log3, "?", 2), null, "no teams without calibration");
}
// 13. Jump detector: 0.6 s in the air ≈ 44 cm; walking toward the camera is not a jump.
{
  const { createJumpDetector } = await import("../js/game/track.js");
  const jd = createJumpDetector(), boxH = 200, out = [];
  for(let f = 0; f < 90; f++){
    const t = f / 30, inAir = t >= 1 && t < 1.6;
    const lift = inAir ? 120 * Math.sin(Math.PI * (t - 1) / 0.6) : 0;
    const r = jd.update(500 - lift, boxH, t); if(r) out.push(r);
  }
  assert.equal(out.length, 1);
  assert.ok(out[0].heightCm > 30 && out[0].heightCm <= 45, JSON.stringify(out[0]));
  const walk = createJumpDetector(); let jumps = 0;
  for(let f = 0; f < 90; f++) if(walk.update(500 + 2 * f, 200 + f, f / 30)) jumps++;   // walking toward the camera: feet go down the image
  assert.equal(jumps, 0);
}
console.log("game analytics: volleyball rules + jump checks passed");
// 14. A repeated frame is "same", not "still" (it must not break a run of "moving").
{
  const f = frame(); for(let i = 0; i < f.length; i += 4){ const v = (i * 13) % 251; f[i] = f[i+1] = f[i+2] = v; }
  assert.equal(cameraMotion(f, f.slice(), W, H).state, "same");
}
console.log("game analytics: repeated-frame check passed");

// 15. Racket sports: serve, overhead, volley, forehand / backhand, two hits on one side.
{
  const { classifyRacketHit, strokeSide, racketFault, createRallyLog: mk } = await import("../js/game/shots.js");
  const body = (leftX, rightX) => { const lm = Array.from({ length:33 }, () => ({ x:0.5, y:0.5, visibility:0.9 }));
    lm[11] = { x:leftX, y:0.3, visibility:0.9 }; lm[12] = { x:rightX, y:0.3, visibility:0.9 }; return lm; };
  const away = body(0.4, 0.6), facing = body(0.6, 0.4);        // back to the camera / facing the camera
  assert.equal(strokeSide(away, 0.8), "forehand");             // right-hander, ball on their right
  assert.equal(strokeSide(away, 0.2), "backhand");
  assert.equal(strokeSide(facing, 0.8), "backhand");           // facing us: image right is their left
  assert.equal(strokeSide(away, 0.8, true), "backhand");       // left-hander
  assert.equal(strokeSide(away, 0.51), null);                  // in front of the body: unclear
  assert.equal(classifyRacketHit({ first:true }).type, "serve");
  assert.equal(classifyRacketHit({ shape:"one-high", bounced:true }).type, "overhead");
  assert.equal(classifyRacketHit({ bounced:false, side:"forehand" }).type, "volley");
  assert.equal(classifyRacketHit({ bounced:true, side:"backhand" }).type, "backhand");
  assert.equal(classifyRacketHit({ bounced:true }).type, "groundstroke");
  const log = mk(); log.add({ team:"A", slot:0, type:"serve" });
  assert.equal(log.bouncedSinceLast, false); log.bounce(); assert.equal(log.bouncedSinceLast, true);
  assert.equal(racketFault(log, "A"), "twice"); assert.equal(racketFault(log, "B"), null);
  log.add({ team:"B", slot:2, type:"forehand" }); assert.equal(log.bouncedSinceLast, false, "a hit clears the bounce");
}
// 16. Tennis court: the tracker and on-court filter use the sport's size.
{
  const { GAME_SPORTS } = await import("../js/game/sports.js");
  const { onCourt, courtCorners } = await import("../js/game/track.js");
  const t = GAME_SPORTS.tennis;
  assert.ok(onCourt([20, 9], 1, t.court) && !onCourt([20, 9]), "20 m is on a tennis court, not a beach court");
  assert.deepEqual(courtCorners(t.court)[2], [23.77, 10.97]);
  const tr = createTracker({ court:t.court, maxPlayers:2 });
  for(let f = 0; f < 40; f++) tr.update([[3, 5], [20, 5]], f / 30);
  assert.deepEqual(tr.players.map(p => p.team).sort(), ["A", "B"], "singles: one player per side");
}
console.log("game analytics: tennis / padel checks passed");
// 17. A rally that ends with the ball standing still (picked up, resting) still counts.
{
  const bt = createBallTracker({ scale:720 });
  for(let f = 0; f < 60; f++){ const t = f / 30; bt.update([{ x:300 + 100 * t, y:300 + 40 * Math.sin(3 * t), score:0.8 }], t); }   // 2 s in play
  for(let f = 60; f < 90; f++) bt.update([{ x:500, y:300, score:0.8 }], f / 30);                                              // then still
  for(let f = 90; f < 150; f++) bt.update([], f / 30);
  assert.equal(bt.state.rallies, 1, "the rally before the still part counts");
}
console.log("game analytics: still-ending rally check passed");
// 18. A finished rally remembers where the ball was last seen (the landing spot).
{
  const bt = createBallTracker({ scale:720 });
  for(let f = 0; f < 45; f++){ const t = f / 30; bt.update([{ x:200 + 200 * t, y:300 + 100 * t, score:0.8 }], t); }
  for(let f = 45; f < 120; f++) bt.update([], f / 30);
  const L = bt.state.log[0].last;
  assert.ok(Math.abs(L.x - (200 + 200 * 44 / 30)) < 1 && Math.abs(L.y - (300 + 100 * 44 / 30)) < 1, JSON.stringify(L));
}
console.log("game analytics: landing-spot check passed");
