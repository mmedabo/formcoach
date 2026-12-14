// ============================================================================
//  Game tracking — pure logic for the live game overlay (no DOM, Node-testable).
//  Court homography from 4 tapped corners, a 4-player tracker on the court
//  plane (helped by shirt colours), teams by net side, per-player movement
//  stats (distance, speed, stamina, coverage heatmap), and a ball tracker
//  (rallies + touches).
// ============================================================================

export const COURT_W = 16, COURT_H = 8;          // default: beach court, metres (sports.js has the others)
export const MAX_PLAYERS = 4;                    // beach 2v2
const BEACH = { w:COURT_W, h:COURT_H };

const SMOOTH = 0.35;            // EMA weight of the newest foot position
const MATCH_M = 1.5;            // max jump (m) to keep the same player between frames
const STEP_M = 0.3;             // movement smaller than this is pose jitter, not running
const MAX_SPEED = 7.5;          // m/s; faster than this on sand is a tracking jump, not running
// Stamina is our own estimate from movement only. It is not a physiological measure.
const DRAIN = v => 0.1 * v + 0.15 * v * v;      // points per second at speed v (m/s)
const RECOVER = 0.08;           // points per second while standing
const REST_S = 1;               // seconds without a step before recovery starts
const APPEAR_W = 3;             // metres of extra cost for a fully different shirt colour
const SIG_SMOOTH = 0.1;         // EMA weight of the newest shirt-colour signature
const TEAM_SAMPLES = 30;        // frames on court before a team is fixed
export const HEAT_W = 32, HEAT_H = 16;   // coverage grid: 0.5 m cells

// ---- Homography -------------------------------------------------------------
// 3×3 matrix (row-major, 9 numbers) that maps the 4 src points onto the 4 dst
// points. Returns null if the points are degenerate (e.g. 3 on one line).
export function homography(src, dst){
  const A = [], b = [];
  for(let i = 0; i < 4; i++){
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u*x, -u*y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v*x, -v*y]); b.push(v);
  }
  const h = solve(A, b);
  return h && [...h, 1];
}
function solve(A, b){                            // Gauss-Jordan, partial pivoting
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for(let c = 0; c < n; c++){
    let p = c;
    for(let r = c + 1; r < n; r++) if(Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if(Math.abs(M[p][c]) < 1e-9) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for(let r = 0; r < n; r++){
      if(r === c) continue;
      const f = M[r][c] / M[c][c];
      for(let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}
export function project(H, x, y){
  const w = H[6]*x + H[7]*y + H[8];
  return [(H[0]*x + H[1]*y + H[2]) / w, (H[3]*x + H[4]*y + H[5]) / w];
}
// Like project(), but null for a point at or behind the camera's horizon
// (w ≤ 0), where the result flips to the wrong side of the image.
export function projectSafe(H, x, y){
  return H[6]*x + H[7]*y + H[8] > 1e-9 ? project(H, x, y) : null;
}
// Corners are tapped near-left, near-right, far-right, far-left.
export const courtCorners = (c = BEACH) => [[0, 0], [c.w, 0], [c.w, c.h], [0, c.h]];
export const COURT_CORNERS = courtCorners();
export const onCourt = ([x, y], margin = 1, c = BEACH) =>
  x > -margin && x < c.w + margin && y > -margin && y < c.h + margin;

// ---- Tracker ----------------------------------------------------------------
// update(feet, t): feet = on-court foot points in metres, t = time in seconds.
// Each player keeps a fixed slot (0..3) so names stay on the same person. When
// all 4 slots are taken, a new detection goes to the unseen player with the
// closest shirt colour (and position). Teams: the 2 players who start on the
// near-left half are team A, the other 2 team B. Teams then follow the players,
// so they survive side switches.
const simOf = (a, b) => { if(!a || !b) return null; let s = 0; for(let i = 0; i < a.length; i++) s += Math.sqrt(a[i] * b[i]); return s; };
// court = { w, h } in metres, maxPlayers = 2 or 4 (sports.js).
export function createTracker({ court = BEACH, maxPlayers = MAX_PLAYERS } = {}){
  let players = [];

  function newPlayer(pos, t){
    return { slot:players.length, pos, seen:t, anchor:pos, anchorT:t, dist:0, stamina:100, touches:0, visible:true,
      speed:0, maxSpeed:0, sig:null, team:null, sumX:0, n:0, heat:new Float32Array(HEAT_W * HEAT_H) };
  }
  let frozen = false;               // camera moving: keep identities, count no movement
  function move(p, f, t){
    if(frozen) return jump(p, f, t);
    const dt = t - p.seen;
    p.pos = [p.pos[0] + SMOOTH*(f[0] - p.pos[0]), p.pos[1] + SMOOTH*(f[1] - p.pos[1])];
    const d = Math.hypot(p.pos[0] - p.anchor[0], p.pos[1] - p.anchor[1]);
    if(d >= STEP_M){
      const span = t - p.anchorT, v = span > 0 ? d / span : Infinity;
      if(v <= MAX_SPEED){ p.dist += d; p.stamina -= DRAIN(v) * span; p.speed = v; p.maxSpeed = Math.max(p.maxSpeed, v); }
      p.anchor = p.pos; p.anchorT = t;
    } else if(t - p.anchorT > REST_S && dt > 0){
      p.stamina += RECOVER * dt; p.speed = 0;
    }
    p.stamina = Math.max(0, Math.min(100, p.stamina));
    p.seen = t; p.visible = true;
  }
  function jump(p, f, t){                        // re-acquired far away: no distance counted
    p.pos = f; p.anchor = f; p.anchorT = t; p.seen = t; p.visible = true; p.speed = 0;
  }
  function observe(p, sig){                      // per visible frame: colour, side, coverage
    if(sig) p.sig = p.sig ? p.sig.map((v, i) => v + SIG_SMOOTH * (sig[i] - v)) : Float32Array.from(sig);
    if(frozen) return;
    p.sumX += p.pos[0]; p.n++;
    const gx = Math.floor(p.pos[0] / court.w * HEAT_W), gy = Math.floor(p.pos[1] / court.h * HEAT_H);
    if(gx >= 0 && gx < HEAT_W && gy >= 0 && gy < HEAT_H) p.heat[gy * HEAT_W + gx]++;
  }
  function assignTeams(){
    if(players.every(p => p.team)) return;
    const ready = players.filter(p => p.n >= TEAM_SAMPLES);
    if(players.length === maxPlayers && ready.length === maxPlayers){
      [...players].sort((a, b) => a.sumX / a.n - b.sumX / b.n).forEach((p, i) => { p.team = i < maxPlayers / 2 ? "A" : "B"; });
    } else if(players.length < maxPlayers){                 // singles or practice: by side
      ready.forEach(p => { if(!p.team) p.team = p.sumX / p.n < court.w / 2 ? "A" : "B"; });
    }
  }

  return {
    get players(){ return players; },
    reset(){ players = []; },
    resetStats(){ players.forEach(p => { p.dist = 0; p.stamina = 100; p.touches = 0; p.maxSpeed = 0; p.heat.fill(0); }); },
    // feet: on-court foot points (m); sigs: shirt signatures in the same order (optional).
    // opts.frozen: the camera is moving, so court positions are not true. Names
    // are kept (shirt colours), but distance, speed, stamina, coverage and teams are not updated.
    update(feet, t, sigs = [], opts = {}){
      frozen = !!opts.frozen;
      players.forEach(p => { p.visible = false; });
      const pairs = [];
      players.forEach((p, pi) => feet.forEach((f, fi) => {
        const d = Math.hypot(f[0] - p.pos[0], f[1] - p.pos[1]);
        if(d >= MATCH_M + 2 * (t - p.seen)) return;                  // radius grows while unseen
        const sim = simOf(p.sig, sigs[fi]);
        // the longer a player is unseen, the less position says and the more the shirt colour does
        pairs.push([d + (sim == null ? 0 : (APPEAR_W + 3 * (t - p.seen)) * (1 - sim)), pi, fi]);
      }));
      pairs.sort((a, b) => a[0] - b[0]);
      const left = new Set(feet.keys()), got = new Map();
      for(const [, pi, fi] of pairs){
        if(players[pi].visible || !left.has(fi)) continue;
        const p = players[pi], far = Math.hypot(feet[fi][0] - p.pos[0], feet[fi][1] - p.pos[1]) > MATCH_M;
        (far ? jump : move)(p, feet[fi], t);          // re-found far away: snap, don't smooth or count distance
        left.delete(fi); got.set(p, fi);
      }
      for(const fi of left){
        if(players.length < maxPlayers){ const p = newPlayer(feet[fi], t); players.push(p); got.set(p, fi); continue; }
        let best = null, bd = Infinity;
        for(const p of players){
          if(p.visible) continue;
          const sim = simOf(p.sig, sigs[fi]);
          const cost = Math.hypot(feet[fi][0] - p.pos[0], feet[fi][1] - p.pos[1]) / 5 + (sim == null ? 0 : 2 * (1 - sim));
          if(cost < bd){ bd = cost; best = p; }
        }
        if(best){ jump(best, feet[fi], t); got.set(best, fi); }
      }
      for(const [p, fi] of got) observe(p, sigs[fi]);
      if(!frozen) assignTeams();
      return players;
    }
  };
}

// ---- Jump detector (one per player, image space) -------------------------------
// update(feetY, boxH, t): feetY = bottom of the player's box in pixels (image y
// grows downward), boxH = box height. Airborne = feet more than JUMP_UP of a
// body height above the standing level. On landing it returns the air time and
// the jump height from it (h = g·T²/8), which needs no camera scale.
const JUMP_UP = 0.1, JUMP_DOWN = 0.05, AIR_MIN_S = 0.15, AIR_MAX_S = 1.2, G = 9.81;
export function createJumpDetector(){
  let ground = null, air = null;                 // standing feet level; take-off time
  return {
    reset(){ ground = null; air = null; },
    update(feetY, boxH, t){
      if(ground == null){ ground = feetY; return null; }
      const up = (ground - feetY) / boxH;
      if(air == null){
        if(up > JUMP_UP){ air = t; return null; }
        ground += 0.2 * (feetY - ground);        // follows the player walking toward / away from the camera
        return null;
      }
      if(up > JUMP_DOWN) return null;              // still in the air
      const T = t - air; air = null;
      if(T < AIR_MIN_S || T > AIR_MAX_S) return null;   // a box glitch, not a jump
      return { airTime:T, heightCm: Math.round(G * T * T / 8 * 100) };
    },
  };
}

// ---- Ball tracker ------------------------------------------------------------
// update(dets, t): dets = [{ x, y, score }] ball centres in pixels, t = seconds.
// It follows one ball, ends a rally after RALLY_GAP_S without the ball (the rule
// in analysis/segment_rallies.py), and marks a touch where the path changes in a
// way gravity cannot cause: falling → rising, a sideways reversal, or a sudden
// speed-up (a spike). A slow arc over the top is NOT a touch. A detection that
// stays still (a white hat, a ball resting on the sand) is not a ball in play:
// its spot is ignored for STATIC_IGNORE_S.
const RALLY_GAP_S = 1.5, MIN_RALLY_S = 1, TOUCH_MIN_GAP_S = 0.3, TRAIL_S = 1;
const STATIC_S = 0.5, STATIC_IGNORE_S = 5;
export function createBallTracker({ scale = 720 } = {}){        // scale = frame height in px
  const vmin = 0.15 * scale;                                    // px/s below which motion is noise
  let pts = [], lastSeen = -Infinity, rallyStart = null, rallies = 0, touches = 0, lastTouchT = -Infinity;
  let ignored = [], rallyId = 0, log = [];                      // still objects; finished rallies

  function endRally(){
    if(rallyStart != null && lastSeen - rallyStart >= MIN_RALLY_S){
      const last = pts[pts.length - 1];              // where the ball was last seen: the landing spot
      rallies++; log.push({ id:rallyId, start:rallyStart, end:lastSeen, touches, last: last ? { x:last.x, y:last.y } : null });
    }
    rallyStart = null; touches = 0; pts = [];
  }
  function pick(dets, t){
    ignored = ignored.filter(s => s.until > t);
    dets = dets.filter(d => !ignored.some(s => Math.hypot(d.x - s.x, d.y - s.y) < 0.04 * scale));
    if(!dets.length) return null;
    const last = pts[pts.length - 1];
    if(!last || t - lastSeen > 0.5) return dets.reduce((a, b) => b.score > a.score ? b : a);
    const prev = pts[pts.length - 2], dt = t - last.t;
    const px = prev ? last.x + (last.x - prev.x) / Math.max(last.t - prev.t, 1e-3) * dt : last.x;
    const py = prev ? last.y + (last.y - prev.y) / Math.max(last.t - prev.t, 1e-3) * dt : last.y;
    const gate = 0.25 * scale + 1.5 * scale * dt;               // grows while the ball is unseen
    let best = null, bd = gate;
    for(const d of dets){ const e = Math.hypot(d.x - px, d.y - py); if(e < bd){ bd = e; best = d; } }
    return best;
  }
  function touchAt(){
    if(pts.length < 5) return null;
    const [a, , m, , b] = pts.slice(-5);
    const v1 = { x:(m.x - a.x) / (m.t - a.t || 1e-3), y:(m.y - a.y) / (m.t - a.t || 1e-3) };
    const v2 = { x:(b.x - m.x) / (b.t - m.t || 1e-3), y:(b.y - m.y) / (b.t - m.t || 1e-3) };
    const s1 = Math.hypot(v1.x, v1.y), s2 = Math.hypot(v2.x, v2.y);
    const fallToRise = v1.y > vmin && v2.y < -vmin;             // image y grows downward
    const sideFlip = v1.x * v2.x < 0 && Math.abs(v1.x) > vmin && Math.abs(v2.x) > vmin;
    const speedUp = s2 > 2 * s1 && s2 > 3 * vmin;
    if(!(fallToRise || sideFlip || speedUp) || m.t - lastTouchT <= TOUCH_MIN_GAP_S) return null;
    return { x:m.x, y:m.y, t:m.t, vIn:v1, vOut:v2, first: touches === 0 };   // velocities in px/s
  }

  return {
    reset(){ pts = []; lastSeen = -Infinity; rallyStart = null; rallies = 0; touches = 0; lastTouchT = -Infinity; rallyId = 0; log = []; },
    cut(){ if(pts.length || rallyStart != null) endRally(); },     // scene cut / camera moving: close the rally
    update(dets, t){
      if(pts.length && t - lastSeen > RALLY_GAP_S) endRally();
      const b = pick(dets, t);
      let touch = null;
      if(b){
        if(rallyStart == null){ rallyStart = t; rallyId++; }
        pts.push({ x:b.x, y:b.y, t }); lastSeen = t;
        while(pts.length > 2 && t - pts[0].t > TRAIL_S) pts.shift();
        const old = pts.filter(p => t - p.t >= STATIC_S);
        if(old.length && pts.every(p => Math.hypot(p.x - b.x, p.y - b.y) < 0.03 * scale)){
          ignored.push({ x:b.x, y:b.y, until:t + STATIC_IGNORE_S });   // still for 0.5 s: not in play
          // the ball in play before this still part may already have made a rally: count it
          const stillSince = Math.min(...pts.map(p => p.t));
          if(rallyStart != null && stillSince - rallyStart >= MIN_RALLY_S){ lastSeen = stillSince; endRally(); }
          pts = []; rallyStart = null; touches = 0;
          return { ball:null, touch:null };
        }
        touch = touchAt();
        if(touch){ touches++; lastTouchT = touch.t; }
      }
      return { ball: b ? { x:b.x, y:b.y } : null, touch };
    },
    get state(){
      // a rally counts once it has lasted MIN_RALLY_S, so a still false detection never shows as one
      return { rallies, active: rallyStart != null && lastSeen - rallyStart >= MIN_RALLY_S, touches, trail: pts, rallyId, log };
    },
  };
}
