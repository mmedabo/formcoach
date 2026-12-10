// Game analytics tests: colour ball finder, shirt colours, teams, speed,
// coverage, shot classification. Run: node tests/game.test.mjs
import assert from "node:assert/strict";
import { findBallBlobs, colourSignature, similarity } from "../js/game/colour.js";
import { createTracker, createBallTracker, HEAT_W } from "../js/game/track.js";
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
