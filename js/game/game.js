// ============================================================================
//  Game Tracker — live beach-volleyball analytics (lazy-loaded module).
//  A camera (or a recorded clip) feeds a MediaPipe person detector. Tracking
//  starts at once, in SCREEN MODE: rings, tags, ball, touches and shots, from
//  image positions. Tapping the 4 court corners (any time, optional) adds
//  COURT MODE: each player's feet (bottom of the box) are mapped onto the
//  court for team (net side at the start, then kept by shirt colour),
//  distance, speed and a coverage heatmap; people off the court
//  (referee, spectators) are skipped. If the camera moves, the mapping no
//  longer fits, so it is cleared until the user calibrates again.
//  Ball: a trained model when models/models.json names one (analysis/ball/),
//  the generic COCO "sports ball" class, and a colour + motion finder that
//  needs no training (colour.js). Each touch is credited to the nearest
//  player and named (serve, pass, dig, set, attack, block — shots.js), with
//  beach touch-rule flags (4th touch, double contact); pose on a crop of that
//  player grades the shot against the form model (form.js). Jumps per player
//  (count, height from air time) work in both modes.
//  Review & grade (review.js): for a loaded clip, every detected touch is
//  logged; the coach steps through them, grades 0–3, taps who won each rally
//  → per-player ranking, 2v2 serve targeting and side-out %, CSV export.
//  Landing chart: where each rally's ball was last seen, on the court map.
//  mountGame(container) builds the UI; unmountGame() stops the camera.
// ============================================================================

import { createPersonDetector, createBallDetector, createImageLandmarker, getReference } from "../coach/coach.js";
import { compareToReference } from "../coach/form.js";
import { PALETTE as COLORS } from "../court/mapping.js";
import { homography, project, projectSafe, createTracker, createJumpDetector, createBallTracker, onCourt, courtCorners, HEAT_W, HEAT_H } from "./track.js";
import { findBallBlobs, colourSignature, cameraMotion } from "./colour.js";
import { classifyTouch, armShape, createRallyLog, touchFault, SHOTS, SHOT_LABEL, FORM_MODEL, FAULT_LABEL,
  classifyRacketHit, strokeSide, racketFault, RACKET_SHOTS, RACKET_LABEL } from "./shots.js";
import { GAME_SPORTS, gameSport } from "./sports.js";
import { createReview, ranking, serveReceive, toCsv, GRADE_HELP } from "./review.js";
import { saveRecord } from "../store.js";
import { keepAwake } from "../wake.js";

const CORNER_NAMES = ["near-left", "near-right", "far-right", "far-left"];
const RING_M = 0.6;                 // ring radius on the sand, metres
const SMALL_W = 320;                // width of the small frame copy for colour work
const TEAM_COLOUR = { A:"#ff5c00", B:"#5c8cff" };
// Small, distant players often score only 0.25–0.4. The court-boundary filter
// removes people off the court, so a low cut-off is safe on court.
const PERSON_MIN = 0.25;
// Camera motion (colour.js cameraMotion: a global shift of the background).
// The court mapping is only valid for a still camera, so while it moves the
// ball touches and shots pause and a calibration is cleared. MOVING_RUN frames
// in a row before we call it moving; STILL_RUN frames to call it still again.
const MOVING_RUN = 3, STILL_RUN = 15;

let detector = null, ballDetector, poseImg, ball = createBallTracker(), flashes = [], labels = [];
let stream = null, clipUrl = null, rafId = null, running = false;
let H = null, Hinv = null, taps = null, names = [], lastPanel = 0;
let small = null, smallCtx = null, prevPix = null, prevPix2 = null, kSmall = 1, crop = null, cropCtx = null;
let rallyId = 0, flow = [];         // flow: [{ id, A, B, shots:[] }] per rally
let clipT0 = 0, lastCT = 0;         // clip time across loops (see gameTime)
let camMoving = false, movingRun = 0, stillRun = 0, warnedMoving = false;
const rings = new Map();            // slot → smoothed ring on screen { x, y, rx, ry }
// The sport (sports.js): court size and lines, players, ball colours, shot rules.
const SPORT_KEY = "fc_game_sport";
let SPORT = GAME_SPORTS.volleyball;
const racket = () => SPORT.kind === "racket";
let tracker = createTracker({ court:SPORT.court, maxPlayers:SPORT.maxPlayers });
const rally = createRallyLog();
const review = createReview();
let reviewing = null;               // { kind, list, i } while the coach reviews; analysis pauses
let landings = [], landSeen = 0;    // { c:[x, y] court metres, team } where rallies ended
// finished: the clip ended, or the live game was stopped and its recording is
// loaded. Tracking is over (the stats are final); only review runs.
let finished = false, gameId = null, lastSave = 0, resumeAt = null;
// A live game is recorded so that the coach can review its touches after Stop.
const REC_MAX_S = 600, REC_BPS = 1500000;   // 10 minutes at 1.5 Mbit/s is about 110 MB in memory
let rec = null, recChunks = [], recMime = "", recT0 = 0, recTimer = null;
const els = {};
const ID = id => document.getElementById(id);

function badge(text, live){ els.gameBadgeText.textContent = text; els.gameBadge.classList.toggle("live", !!live); }
function setCue(type, msg){ els.gameCue.className = `form-cue ${type}`; els.gameCue.textContent = msg; }
const nameOf = p => names[p.slot] || `P${p.slot + 1}`;
const teamOf = p => p.team || (H ? (p.pos[0] < SPORT.court.net ? "A" : "B") : "?");   // "?": teams need the court

// ---- Source (camera or clip) ----------------------------------------------
async function startSource(file){
  stopSource();
  try{
    els.startCam.disabled = true;
    badge("Loading model…", false); setCue("info", "Loading the player detection model…");
    if(!detector) detector = await createPersonDetector();
    if(ballDetector === undefined) ballDetector = await createBallDetector();   // null = not shipped
    if(poseImg === undefined) poseImg = await createImageLandmarker().catch(() => null);   // shot grading is optional
    const v = els.gameVideo;
    if(file){
      clipUrl = URL.createObjectURL(file);
      v.src = clipUrl; v.loop = false;            // one pass: a looping clip would count its stats again
    } else {
      badge("Requesting camera…", false);
      stream = await navigator.mediaDevices.getUserMedia({ video:{ facingMode:"environment", width:{ideal:1920}, height:{ideal:1080} }, audio:false });
      v.srcObject = stream;
    }
    await v.play();
    if(!v.isConnected){ stopSource(); return; }  // user left the page while loading
    els.gameCanvas.width = v.videoWidth; els.gameCanvas.height = v.videoHeight;
    els.gameStage.style.aspectRatio = `${v.videoWidth} / ${v.videoHeight}`;
    small = document.createElement("canvas");
    small.width = SMALL_W; small.height = Math.round(SMALL_W * v.videoHeight / v.videoWidth);
    smallCtx = small.getContext("2d", { willReadFrequently:true }); kSmall = v.videoWidth / SMALL_W; prevPix = prevPix2 = null;
    crop = document.createElement("canvas"); cropCtx = crop.getContext("2d");
    els.gameEmpty.style.display = "none";
    [els.stopCam, els.calibrate, els.resetStats].forEach(b => b.disabled = false);
    running = true; finished = false; gameId = "g" + Date.now(); lastSave = performance.now(); keepAwake(true);
    H = Hinv = null; tracker.reset(); resetGame();
    if(stream) startRec();
    review.reset(); endReviewUi();   // a new clip: new touches to review
    ball = createBallTracker({ scale:v.videoHeight });
    liveBadge();
    setCue("info", "Tracking players and the ball. Tap Calibrate court any time to add court stats: teams, distance, speed and the heatmap."
      + (rec ? " The game is recorded on this device: tap Stop, then Review, to grade the touches." : ""));
    loop();
  }catch(err){
    console.error("Game source error", err);
    setCue("warn", err && err.name === "NotAllowedError"
      ? "Camera permission denied. Enable it for this site and try again."
      : "Could not start the video or load the model. Check your connection and try again.");
    stopSource();
  }
}
// ---- Live recording, for review after the game --------------------------------
function startRec(){
  recMime = ["video/mp4", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]
    .find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || "";
  recChunks = [];
  if(!recMime) return;
  try{
    rec = new MediaRecorder(stream, { mimeType: recMime, videoBitsPerSecond: REC_BPS });
    rec.ondataavailable = e => { if(e.data && e.data.size) recChunks.push(e.data); };
    rec.onstart = () => { recT0 = performance.now() / 1000; };   // touch times are counted from here
    rec.start(1000);
    recTimer = setTimeout(() => { endRec(); setCue("info", `The recording stopped at its ${REC_MAX_S / 60}-minute limit. Tracking goes on, but later touches cannot be reviewed.`); }, REC_MAX_S * 1000);
  }catch(e){ console.warn("recording unavailable", e); rec = null; }
}
function endRec(done){                             // done() runs when the last chunk is in
  clearTimeout(recTimer); recTimer = null;
  const r = rec; rec = null;
  if(r && r.state !== "inactive"){ r.onstop = () => done && done(); r.stop(); } else if(done) done();
}
// Stop a live game: load its recording as the clip, so Review can jump to each touch.
function stopLive(){
  if(!stream || !recChunks.length || !review.events.length){ stopSource(); return; }
  saveGame();
  endRec(() => {
    const v = els.gameVideo;
    if(!v || !v.isConnected || !recChunks.length) return;
    stream.getTracks().forEach(t => t.stop()); stream = null; v.srcObject = null;
    clipUrl = URL.createObjectURL(new Blob(recChunks, { type: recMime })); recChunks = [];
    v.loop = false; v.src = clipUrl;
    v.addEventListener("loadedmetadata", () => {     // a fresh recording can report no length until it is scanned once
      if(v.duration === Infinity){ v.currentTime = 1e9; v.addEventListener("timeupdate", () => { v.currentTime = 0; }, { once:true }); }
    }, { once:true });
    finished = true; taps = null;
    [els.calibrate, els.resetStats].forEach(b => b.disabled = true);
    badge("Recorded · review", false);
    setCue("good", "Game stopped and saved. The recording is loaded: tap Review to grade the touches. Tap Stop again to close it.");
    renderReview();
  });
}
// Save this game (stats, grades, point winners) on this device. Saved again as it changes.
function saveGame(){
  const ps = tracker.players, bs = ball.state, nm = slot => nameOf({ slot });
  const touches = ps.reduce((n, p) => n + p.touches, 0), graded = review.events.filter(e => e.grade != null).length;
  const rallies = bs.rallies + (bs.active ? 1 : 0);
  if(!gameId || (!touches && !graded && !rallies)) return;
  const r1 = v => +v.toFixed(1);
  saveRecord("games", { id: gameId, sport: SPORT.name, source: clipUrl && !recMime ? "clip" : "camera", rallies, touches, graded,
    players: ps.map(p => ({ name: nameOf(p), team: p.team || null, touches: p.touches, shots: p.shots || {}, jumps: p.jumps || 0,
      maxJumpCm: p.maxJumpCm || null, moveM: r1(p.dist), maxKmh: r1(p.maxSpeed * 3.6) })),
    ranking: ranking(review.list("all"), nm).rows.map(x => ({ name: x.name, team: x.team, grades: x.grades, avg: x.avg })),
    serveReceive: racket() ? [] : serveReceive(review.events, review.winners, nm),
    points: [...review.winners.values()].reduce((o, w) => { o[w]++; return o; }, { A:0, B:0 }) });
}
function stopSource(){
  if(running) saveGame();
  endRec(); recChunks = []; recMime = ""; finished = false; keepAwake(false);
  running = false; taps = null; endReviewUi();
  if(rafId) cancelAnimationFrame(rafId);
  if(stream){ stream.getTracks().forEach(t => t.stop()); stream = null; }
  const v = els.gameVideo;
  if(v){ v.pause(); v.srcObject = null; v.removeAttribute("src"); v.load(); }
  if(clipUrl){ URL.revokeObjectURL(clipUrl); clipUrl = null; }
  if(els.gameCanvas){
    els.gameCanvas.getContext("2d").clearRect(0, 0, els.gameCanvas.width, els.gameCanvas.height);
    els.gameEmpty.style.display = "";
    els.startCam.disabled = false;
    [els.stopCam, els.calibrate, els.resetStats].forEach(b => b.disabled = true);
    badge("Camera off", false);
  }
}
function resetGame(){
  ball.reset(); rally.reset(); rallyId = 0; flow = []; flashes = []; labels = []; clipT0 = 0; lastCT = 0;
  landings = []; landSeen = 0;
  camMoving = false; movingRun = stillRun = 0; warnedMoving = false; rings.clear();
}
// Time for speeds and rallies. A clip uses its own time, so a slow device that
// skips frames still measures true speeds; a looping clip keeps counting up.
// A live camera uses the wall clock.
function gameTime(v, now){
  if(!clipUrl) return now / 1000;
  if(v.currentTime < lastCT) clipT0 += lastCT - v.currentTime + 1 / 30;
  lastCT = v.currentTime;
  return clipT0 + v.currentTime;
}

// ---- Calibration: tap the 4 court corners ----------------------------------
function startCalibration(){
  taps = []; prevPix = prevPix2 = null;            // no frame comparison across the tapping pause
  if(clipUrl) els.gameVideo.pause();             // tap on a still frame; the clip plays on after the 4th tap
  setCue("info", `Tap ${SPORT.cornersHint}. Corner 1 of 4: ${CORNER_NAMES[0]} (the near sideline is the one closest to the camera). Pick a moment when the court is in view.`);
}
function onTap(e){
  if(!taps) return;
  const r = els.gameCanvas.getBoundingClientRect();
  taps.push([(e.clientX - r.left) * els.gameCanvas.width / r.width, (e.clientY - r.top) * els.gameCanvas.height / r.height]);
  if(taps.length < 4){ setCue("info", `Tap corner ${taps.length + 1} of 4: ${CORNER_NAMES[taps.length]}.`); return; }
  const h = homography(taps, courtCorners(SPORT.court));
  if(!h){ taps = []; setCue("warn", "Those 4 points do not form a court. Tap again, starting near-left."); return; }
  H = h; Hinv = homography(courtCorners(SPORT.court), taps); taps = null;
  camMoving = false; movingRun = stillRun = 0; rings.clear(); prevPix = prevPix2 = null;
  tracker.reset(); liveBadge();                                 // screen-mode positions do not carry over to court metres
  if(clipUrl) els.gameVideo.play();
  setCue("good", "Court set. Court stats are on. If the camera moves, they pause until you calibrate again.");
}

// ---- Main loop ---------------------------------------------------------------
function loop(){
  if(!running) return;
  const v = els.gameVideo, c = els.gameCanvas, ctx = c.getContext("2d");
  if(v.readyState >= 2){
    ctx.clearRect(0, 0, c.width, c.height);
    const s = c.width / (c.clientWidth || c.width);   // sizes below are in on-screen CSS px
    if(taps) drawTaps(ctx, s);
    else if(reviewing) drawReview(ctx, v, s);
    else if(finished){ /* stats are final: nothing to track */ }
    else {
      const now = performance.now(), t = gameTime(v, now);
      smallCtx.drawImage(v, 0, 0, small.width, small.height);
      const pix = smallCtx.getImageData(0, 0, small.width, small.height).data;
      const toSmall = b => ({ x:b.originX / kSmall, y:b.originY / kSmall, w:b.width / kSmall, h:b.height / kSmall });

      const res = detector.detectForVideo(v, now);
      const cat = d => d.categories[0];
      // court mode: everyone on the court; screen mode: the 4 clearest people
      const people = H
        ? res.detections.filter(d => cat(d).categoryName === "person" && cat(d).score >= PERSON_MIN)
            .map(d => person(d.boundingBox, v)).filter(p => onCourt(p.court, 1, SPORT.court))
        : res.detections.filter(d => cat(d).categoryName === "person" && cat(d).score >= 0.4)
            .sort((a, b) => cat(b).score * b.boundingBox.height - cat(a).score * a.boundingBox.height)
            .slice(0, 4).map(d => person(d.boundingBox, v));
      const sigs = people.map(p => colourSignature(pix, small.width, small.height, toSmall(p.box)));
      updateCamera(cameraMotion(pix, prevPix, small.width, small.height, people.map(p => toSmall(p.box))).state);
      const players = tracker.update(people.map(p => p.court), t, sigs, { frozen: camMoving || !H });

      // ball: model detections + the colour/motion finder (players' legs excluded)
      const modelBalls = (ballDetector ? ballDetector.detectForVideo(v, now).detections
        : res.detections.filter(d => cat(d).categoryName === "sports ball"))
        .map(d => { const bb = d.boundingBox; return { x:bb.originX + bb.width / 2, y:bb.originY + bb.height / 2, score:cat(d).score }; });
      const legs = people.map(p => { const b = toSmall(p.box); return { x:b.x, y:b.y + 0.45 * b.h, w:b.w, h:0.55 * b.h }; });
      const colourBalls = camMoving ? [] : findBallBlobs(pix, prevPix, small.width, small.height, { prev2:prevPix2, exclude:legs, colours:SPORT.ball.colours, minR:SPORT.ball.minR })
        .map(bl => ({ x:bl.x * kSmall, y:bl.y * kSmall, score:bl.score * 0.8 }))
        .filter(cb => !modelBalls.some(m => Math.hypot(m.x - cb.x, m.y - cb.y) < 0.03 * v.videoHeight));
      prevPix2 = prevPix; prevPix = pix;
      const b = ball.update(camMoving ? [] : modelBalls.concat(colourBalls), t);   // a panning camera moves the ball in the image too
      const log = ball.state.log;                   // landing chart: where finished rallies' balls were last seen
      for(; landSeen < log.length; landSeen++){
        const e = log[landSeen];
        if(e.last && H && !camMoving){ const c = project(H, e.last.x, e.last.y); if(onCourt(c, 3, SPORT.court)) landings.push({ c, team: rally.last ? rally.last.team : "?" }); }
      }

      const seen = players.filter(p => p.visible).map(p => ({ p, det:nearest(people, p.pos) })).filter(x => x.det);
      for(const { p, det:{ box } } of seen){        // jumps: feet leaving the ground in the image (needs a still camera)
        p.jd = p.jd || createJumpDetector();
        if(camMoving){ p.jd.reset(); continue; }
        const j = p.jd.update(box.originY + box.height, box.height, t);
        if(j){ p.jumps = (p.jumps || 0) + 1; p.maxJumpCm = Math.max(p.maxJumpCm || 0, j.heightCm); }
      }
      if(b.touch) onTouch(v, seen, b.touch, t);
      if(H && !camMoving) drawCourt(ctx, s);
      for(const { p, det } of seen) drawRing(ctx, p, det.box, s);
      for(const { p, det } of seen) drawTag(ctx, p, det.head, t, s);
      drawBall(ctx, b.ball, t, s);
      if(now - lastPanel > 250){ lastPanel = now; renderPanel(players); }   // panel refresh: wall clock
      if(now - lastSave > 10000){ lastSave = now; saveGame(); }             // a closed tab loses 10 s at most
    }
  }
  rafId = requestAnimationFrame(loop);
}
const liveBadge = () => badge(H ? "Live · court mode" : "Live · screen mode", true);
function updateCamera(state){
  if(state === "same") return;                     // a repeated frame: no information
  if(state === "cut"){ ball.cut(); rally.reset(); }          // an edit cut: the rally is over
  movingRun = state === "moving" ? movingRun + 1 : 0;
  stillRun = state === "still" ? stillRun + 1 : 0;
  if(!camMoving && movingRun >= MOVING_RUN){
    camMoving = true; ball.cut();
    badge("Camera moving", false);
    if(H){                                         // the taps no longer match the court
      H = Hinv = null;
      setCue("warn", "The camera moved, so the court calibration no longer fits and was cleared. Players, ball and shots go on. Tap Calibrate court again when the camera is still.");
    } else if(!warnedMoving){
      setCue("info", "The camera is moving. Ball touches and shots pause until it is still. For court stats, film from a tripod at the sideline.");
    }
    warnedMoving = true;
  } else if(camMoving && stillRun >= STILL_RUN){
    camMoving = false; liveBadge();
  }
}
// Feet = bottom-centre of the box; head = top-centre. Court mode maps the feet
// to court metres; screen mode uses image position, in units of 1/10 of the
// frame height (about metre-sized steps, so the tracker's gates still fit).
function person(b, v){
  const x = b.originX + b.width / 2, fy = b.originY + b.height;
  const court = H ? project(H, x, fy) : [x / v.videoHeight * 10, fy / v.videoHeight * 10];
  return { court, head:{ x, y:b.originY }, box:b };
}
function nearest(people, pos){
  let best = null, bd = 1.5;
  for(const q of people){ const d = Math.hypot(q.court[0] - pos[0], q.court[1] - pos[1]); if(d < bd){ bd = d; best = q; } }
  return best;
}

// ---- A ball touch: who, which shot, how good ---------------------------------
// The touch goes to the player whose box is closest to the ball (within half a
// body height). The shot comes from the rally order + pose (shots.js); its form
// is graded against the model rep for that skill (form.js).
function onTouch(v, seen, at, t){
  flashes.push({ ...at, until:t + 0.6 });
  let shooter = null, bd = Infinity;
  for(const x of seen){
    const b = x.det.box;
    const dx = Math.max(b.originX - at.x, 0, at.x - (b.originX + b.width));
    const dy = Math.max(b.originY - at.y, 0, at.y - (b.originY + b.height));
    const d = Math.hypot(dx, dy);
    if(d < bd && d < 0.5 * b.height){ bd = d; shooter = x; }
  }
  const id = ball.state.rallyId;
  if(id !== rallyId){ rallyId = id; rally.reset(); flow.push({ id, A:0, B:0, "?":0, shots:[] }); if(flow.length > 30) flow.shift(); }
  // Racket sports: a fall-then-rise turn low down (in the lowest 35 % of the
  // nearest player's height) is the ball bouncing off the court, not a hit.
  const low = shooter && at.vIn.y > 0 && at.vOut.y < 0 && at.y > shooter.det.box.originY + 0.65 * shooter.det.box.height;
  if(!shooter || (racket() && low)){                // no player at the ball, or a bounce at their feet
    if(racket()) rally.bounce();
    return;
  }
  const { p, det } = shooter, team = teamOf(p);
  const lm = cropPose(v, det.box);                  // null unless the pose is clear enough to use
  let shot, fault;
  if(racket()){
    const ballX = lm && lm.crop ? (at.x - lm.crop.x) / lm.crop.w : null;
    shot = classifyRacketHit({ first: !rally.last, shape: armShape(lm), side: strokeSide(lm, ballX), bounced: rally.bouncedSinceLast });
    fault = racketFault(rally, team);
  } else {
    shot = classifyTouch({ first: at.first, teamTouch: rally.teamTouch(team), x: p.pos[0], shape: armShape(lm),
      vIn: at.vIn, vOut: at.vOut, prev: rally.last, team });
    fault = touchFault(rally, team, p.slot);        // checked before this touch joins the rally
  }
  rally.add({ team, type:shot.type, t, slot:p.slot, fault });
  // review log (clips only: review needs to seek). A looping clip passes the
  // same moment again: skip a touch already logged at that clip time.
  // A live game: the time in its recording.
  const ct = clipUrl ? at.t - clipT0 : rec ? at.t - recT0 : -1;
  if(ct >= 0 && !review.events.some(e => Math.abs(e.t - ct) < 0.3)){
    const b = det.box;
    review.add({ t:ct, rally:id, slot:p.slot, team, type:shot.type, box:{ originX:b.originX, originY:b.originY, width:b.width, height:b.height } });
  }
  p.touches++;
  p.shots = p.shots || {}; p.shots[shot.type] = (p.shots[shot.type] || 0) + 1;
  const cur = flow[flow.length - 1]; if(cur){ cur[team]++; cur.shots.push(shot.type); if(fault) cur.fault = true; }
  let grade = null;
  const model = FORM_MODEL[shot.type];
  if(lm && model){
    const { ref } = getReference(model);
    grade = ref && compareToReference(lm, ref);
    if(grade){ (p.form = p.form || []).push(grade.score); p.lastFix = grade.fixes[0] ? grade.fixes[0].text : null; }
  }
  labels = labels.filter(l => l.slot !== p.slot);
  labels.push({ slot:p.slot, text: (racket() ? RACKET_LABEL : SHOT_LABEL)[shot.type] + (grade ? ` · ${grade.score}%` : "") + (fault ? ` · ${FAULT_LABEL[fault]}` : ""),
    fault: !!fault, until:t + 1.5 });
}
// Pose on a crop of one player: full-court players are too small for whole-frame pose.
function cropPose(v, b){
  if(!poseImg) return null;
  const pad = 0.15, x = Math.max(0, b.originX - pad * b.width), y = Math.max(0, b.originY - pad * b.height);
  const w = Math.min(v.videoWidth - x, b.width * (1 + 2 * pad)), h = Math.min(v.videoHeight - y, b.height * (1 + 2 * pad));
  if(h < 110) return null;                         // too few pixels for a pose worth grading
  crop.height = 256; crop.width = Math.max(1, Math.round(w * 256 / h));
  cropCtx.drawImage(v, x, y, w, h, 0, 0, crop.width, crop.height);
  try{
    const lm = poseImg.detect(crop).landmarks?.[0];
    // grade only a clear pose: the key joints must be seen well, not guessed
    const key = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26];
    if(lm && key.reduce((a, i) => a + (lm[i].visibility ?? 0), 0) / key.length >= 0.6){
      lm.aspect = crop.width / crop.height; lm.crop = { x, y, w, h };   // crop rect in video pixels (forehand / backhand)
      return lm;
    }
  }catch(e){ console.warn("pose on crop failed", e); }
  return null;
}

// ---- Drawing -----------------------------------------------------------------
function drawTaps(ctx, s){
  ctx.save(); ctx.fillStyle = "#ff5c00"; ctx.strokeStyle = "#ff5c00"; ctx.lineWidth = 2 * s;
  ctx.font = `600 ${16 * s}px ui-monospace, monospace`;
  taps.forEach(([x, y], i) => {
    ctx.beginPath(); ctx.arc(x, y, 7 * s, 0, Math.PI * 2); ctx.fill();
    ctx.fillText(String(i + 1), x + 10 * s, y - 10 * s);
    if(i){ ctx.beginPath(); ctx.moveTo(...taps[i - 1]); ctx.lineTo(x, y); ctx.stroke(); }
  });
  ctx.restore();
}
function drawCourt(ctx, s){                       // faint outline + net line confirm the calibration
  const pts = courtCorners(SPORT.court).map(([x, y]) => projectSafe(Hinv, x, y));
  const n0 = projectSafe(Hinv, SPORT.court.net, 0), n1 = projectSafe(Hinv, SPORT.court.net, SPORT.court.h);
  if(pts.some(q => !q) || !n0 || !n1) return;     // part of the court behind the camera: don't draw garbage
  ctx.save(); ctx.strokeStyle = "rgba(255,255,255,.35)"; ctx.lineWidth = 1.5 * s;
  ctx.beginPath();
  pts.forEach(([px, py], i) => i ? ctx.lineTo(px, py) : ctx.moveTo(px, py));
  ctx.closePath(); ctx.stroke();
  ctx.setLineDash([8 * s, 8 * s]); ctx.beginPath(); ctx.moveTo(...n0); ctx.lineTo(...n1); ctx.stroke();
  ctx.restore();
}
function drawBall(ctx, at, t, s){
  const { trail } = ball.state;
  ctx.save(); ctx.lineCap = "round";
  const maxGap = 0.12 * ctx.canvas.height;
  for(let i = 1; i < trail.length; i++){                     // fading trail, newest brightest
    if(Math.hypot(trail[i].x - trail[i - 1].x, trail[i].y - trail[i - 1].y) > maxGap) continue;   // no jumps across the screen
    ctx.strokeStyle = `rgba(255,255,255,${0.15 + 0.6 * i / trail.length})`; ctx.lineWidth = 3 * s;
    ctx.beginPath(); ctx.moveTo(trail[i - 1].x, trail[i - 1].y); ctx.lineTo(trail[i].x, trail[i].y); ctx.stroke();
  }
  if(at){                                                     // lock-on marker
    ctx.strokeStyle = "#ff5c00"; ctx.lineWidth = 2.5 * s; ctx.shadowColor = "#ff5c00"; ctx.shadowBlur = 10 * s;
    ctx.beginPath(); ctx.arc(at.x, at.y, 14 * s, 0, Math.PI * 2); ctx.stroke();
    for(const [dx, dy] of [[1,1],[1,-1],[-1,1],[-1,-1]]){
      ctx.beginPath(); ctx.moveTo(at.x + dx * 18 * s, at.y + dy * 10 * s); ctx.lineTo(at.x + dx * 18 * s, at.y + dy * 18 * s);
      ctx.lineTo(at.x + dx * 10 * s, at.y + dy * 18 * s); ctx.stroke();
    }
  }
  flashes = flashes.filter(f => f.until > t);
  for(const f of flashes){                                    // touch burst
    const k = (f.until - t) / 0.6;
    ctx.globalAlpha = k; ctx.strokeStyle = "#fff"; ctx.lineWidth = 2 * s;
    ctx.beginPath(); ctx.arc(f.x, f.y, (30 - 18 * k) * s, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
}
// Ring under the player, drawn on screen: centred on the feet in the image and
// sized from the player's own height, so it always sits under the player, even
// when the court mapping is off. The court mapping (when the camera is still)
// only sets how flat the ellipse is. Smoothed per player against jitter.
function ringFlatness(p){
  if(camMoving || !Hinv) return 0.3;
  const c = projectSafe(Hinv, p.pos[0], p.pos[1]);
  const ex = projectSafe(Hinv, p.pos[0] + RING_M, p.pos[1]), ey = projectSafe(Hinv, p.pos[0], p.pos[1] + RING_M);
  if(!c || !ex || !ey) return 0.3;
  const w = Math.hypot(ex[0] - c[0], ex[1] - c[1]), h = Math.abs(ey[1] - c[1]) + Math.abs(ex[1] - c[1]);
  return w > 0 ? Math.min(0.55, Math.max(0.18, h / w)) : 0.3;
}
function drawRing(ctx, p, box, s){
  const target = { x:box.originX + box.width / 2, y:box.originY + box.height, rx:0.33 * box.height };
  target.ry = target.rx * ringFlatness(p);
  let r = rings.get(p.slot);
  if(!r || Math.hypot(r.x - target.x, r.y - target.y) > box.height){ r = { ...target }; rings.set(p.slot, r); }
  else for(const k of ["x", "y", "rx", "ry"]) r[k] += 0.4 * (target[k] - r[k]);
  const col = COLORS[p.slot % COLORS.length];
  ctx.save(); ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = 12 * s;
  ctx.lineWidth = 3 * s; ctx.beginPath(); ctx.ellipse(r.x, r.y, r.rx, r.ry, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.globalAlpha = 0.5; ctx.lineWidth = 1.5 * s;
  ctx.beginPath(); ctx.ellipse(r.x, r.y, r.rx * 0.62, r.ry * 0.62, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
}
function drawTag(ctx, p, head, t, s){
  const col = COLORS[p.slot % COLORS.length], team = p.team ? `${p.team} · ` : "";
  const name = team + nameOf(p), sta = p.jumps ? `↑${p.jumps}` : "";
  ctx.save();
  const f = 13 * s; ctx.font = `600 ${f}px Inter, system-ui, sans-serif`;
  const w = ctx.measureText(name).width + ctx.measureText(sta).width + 30 * s, h = f + 16 * s;
  const x = head.x - w / 2, y = head.y - h - 18 * s;
  ctx.fillStyle = "rgba(12,13,17,.78)"; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = col; ctx.fillRect(x, y + h - 3 * s, w, 3 * s);
  ctx.fillStyle = "#fff"; ctx.textBaseline = "middle"; ctx.fillText(name, x + 8 * s, y + h / 2 - 1 * s);
  ctx.fillStyle = col; ctx.textAlign = "right"; ctx.fillText(sta, x + w - 8 * s, y + h / 2 - 1 * s);
  ctx.beginPath(); ctx.moveTo(head.x - 6 * s, y + h); ctx.lineTo(head.x + 6 * s, y + h); ctx.lineTo(head.x, y + h + 8 * s); ctx.fill();
  const label = labels.find(l => l.slot === p.slot && l.until > t);   // the shot just played
  if(label){
    ctx.textAlign = "center"; ctx.font = `700 ${12 * s}px Inter, system-ui, sans-serif`;
    const lw = ctx.measureText(label.text).width + 14 * s;
    ctx.fillStyle = label.fault ? "#f5c14f" : "#ff5c00"; ctx.fillRect(head.x - lw / 2, y - 22 * s, lw, 18 * s);
    ctx.fillStyle = "#0a0a0a"; ctx.fillText(label.text.toUpperCase(), head.x, y - 13 * s);
  }
  ctx.restore();
}
const kmh = v => (v * 3.6).toFixed(1);
function renderPanel(players){
  const sorted = [...players].sort((a, b) => a.slot - b.slot);
  els.gamePlayers.innerHTML = sorted.length ? sorted.map(p => {
    const col = COLORS[p.slot % COLORS.length];
    const [list, label] = racket() ? [RACKET_SHOTS, RACKET_LABEL] : [SHOTS, SHOT_LABEL];
    const shots = list.filter(k => p.shots && p.shots[k]).map(k => `${label[k]} ${p.shots[k]}`).join(" · ");
    const big = racket() ? ["Hits", p.touches] : ["Jumps", p.jumps || 0];   // racket: footwork + hits; beach: jump load
    const form = p.form && p.form.length ? Math.round(p.form.reduce((a, b) => a + b, 0) / p.form.length) : null;
    return `<div class="game-player${p.visible ? "" : " lost"}" style="--pc:${col}">
      <div class="gp-top"><b>${escapeHtml(nameOf(p))}</b>${p.team ? `<span class="gp-team" style="--tc:${TEAM_COLOUR[p.team]}">Team ${p.team}</span>` : ""}
        <span class="micro">${big[0]}</span><strong>${big[1]}</strong></div>
      <div class="gp-foot micro">${racket() ? "" : `<span>Max jump ${p.maxJumpCm ? `≈ ${p.maxJumpCm} cm` : "—"}</span><span>Touches ${p.touches}</span>`}
        ${H || p.dist ? `<span>Move ${p.dist.toFixed(1)} m</span><span>${kmh(p.speed)} km/h · max ${kmh(p.maxSpeed)}</span>` : ""}</div>
      ${shots ? `<div class="gp-shots micro">${shots}</div>` : ""}
      ${form != null ? `<div class="gp-form"><b>Form ${form}%</b>${p.lastFix ? ` · ${escapeHtml(p.lastFix)}` : ""}</div>` : ""}</div>`;
  }).join("") : `<div class="empty-state">No players on the court yet.</div>`;
  const bs = ball.state;
  const n = bs.rallies + (bs.active ? 1 : 0);
  const last = rally.last;
  const poss = !last || last.team === "?" ? "" : racket()
    ? ` · last: Team ${last.team} ${RACKET_LABEL[last.type].toLowerCase()}${rally.bouncedSinceLast ? ", bounced" : ""}`
    : ` · Team ${last.team} touch <b>${rally.teamTouch(last.team) - 1}</b> of 3`;
  const faults = rally.touches.filter(x => x.fault).map(x => FAULT_LABEL[x.fault]);
  const unit = racket() ? ["hit", "hits"] : ["touch", "touches"], hits = racket() ? rally.touches.length : bs.touches;
  els.gameRally.innerHTML = `<b>${n}</b> ${n === 1 ? "rally" : "rallies"} · <b>${hits}</b> ${hits === 1 ? unit[0] : unit[1]} this rally${poss}
    ${faults.length ? `<span class="gp-fault">Possible fault: ${faults.join(", ")}</span>` : ""}
    <span class="micro">Ball: ${ballDetector ? "trained model" : "colour + motion finder and generic detector"}${poseImg ? " · shots graded with pose" : ""}</span>`;
  drawMap(players);
  drawFlow();
  if(!reviewing) renderReview();
}
const escapeHtml = s => s.replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch]));
function fitCanvas(c, aspect){
  const dpr = window.devicePixelRatio || 1, cw = c.clientWidth;
  if(!cw) return null;
  const ch = Math.round(cw * aspect);
  if(c.width !== Math.round(cw * dpr)){ c.width = Math.round(cw * dpr); c.height = Math.round(ch * dpr); c.style.height = ch + "px"; }
  return dpr;
}
// Top-down court; near sideline at the bottom. Under the dots: each team's coverage heatmap.
function drawMap(players){
  const { w:CW, h:CH, net:NET, lines } = SPORT.court;
  const c = els.gameMap, dpr = fitCanvas(c, (CH + 2) / (CW + 2));
  if(!dpr) return;
  const ctx = c.getContext("2d"), k = c.width / (CW + 2);
  const m = (x, y) => [(x + 1) * k, (CH + 1 - y) * k];
  ctx.clearRect(0, 0, c.width, c.height);
  if(!H){                                          // screen mode: no court positions to show
    ctx.strokeStyle = "rgba(255,255,255,.25)"; ctx.lineWidth = dpr; ctx.strokeRect(...m(0, CH), CW * k, CH * k);
    ctx.fillStyle = "rgba(255,255,255,.55)"; ctx.font = `${11 * dpr}px Inter, sans-serif`; ctx.textAlign = "center";
    ctx.fillText("Calibrate court to see positions and coverage", c.width / 2, c.height / 2);
    return;
  }
  for(const team of ["A", "B"]){
    const heat = new Float32Array(HEAT_W * HEAT_H);
    players.filter(p => p.team === team).forEach(p => p.heat.forEach((v, i) => { heat[i] += v; }));
    const max = Math.max(...heat);
    if(!max) continue;
    ctx.fillStyle = TEAM_COLOUR[team];
    const cw = CW / HEAT_W * k, chh = CH / HEAT_H * k;
    for(let gy = 0; gy < HEAT_H; gy++) for(let gx = 0; gx < HEAT_W; gx++){
      const v = heat[gy * HEAT_W + gx]; if(!v) continue;
      ctx.globalAlpha = 0.08 + 0.5 * v / max;
      const [x, y] = m(gx * CW / HEAT_W, (gy + 1) * CH / HEAT_H);
      ctx.fillRect(x, y, cw + 0.5, chh + 0.5);
    }
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = "rgba(255,255,255,.5)"; ctx.lineWidth = dpr;
  ctx.strokeRect(...m(0, CH), CW * k, CH * k);
  ctx.beginPath(); for(const [x1, y1, x2, y2] of lines){ ctx.moveTo(...m(x1, y1)); ctx.lineTo(...m(x2, y2)); } ctx.stroke();   // sport lines
  ctx.setLineDash([4 * dpr, 4 * dpr]); ctx.beginPath(); ctx.moveTo(...m(NET, 0)); ctx.lineTo(...m(NET, CH)); ctx.stroke(); ctx.setLineDash([]);
  for(const L of landings){                         // where rallies ended: a ring in the last hitter's team colour
    const [x, y] = m(Math.max(-1, Math.min(CW + 1, L.c[0])), Math.max(-1, Math.min(CH + 1, L.c[1])));
    ctx.strokeStyle = TEAM_COLOUR[L.team] || "#fff"; ctx.lineWidth = 2 * dpr;
    ctx.beginPath(); ctx.arc(x, y, 4 * dpr, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.lineWidth = dpr;
  for(const p of players){
    const [x, y] = m(Math.max(0, Math.min(CW, p.pos[0])), Math.max(0, Math.min(CH, p.pos[1])));
    ctx.globalAlpha = p.visible ? 1 : 0.35;
    ctx.fillStyle = COLORS[p.slot % COLORS.length]; ctx.beginPath(); ctx.arc(x, y, 5 * dpr, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#fff"; ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
// Match flow: one column per rally, team A touches up, team B down.
function drawFlow(){
  const c = els.gameFlow, dpr = fitCanvas(c, 0.28);
  if(!dpr) return;
  const ctx = c.getContext("2d"), W = c.width, Hh = c.height, mid = Hh / 2;
  ctx.clearRect(0, 0, W, Hh);
  ctx.strokeStyle = "rgba(255,255,255,.25)"; ctx.lineWidth = dpr;
  ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(W, mid); ctx.stroke();
  if(!flow.length){ ctx.fillStyle = "rgba(255,255,255,.45)"; ctx.font = `${11 * dpr}px Inter, sans-serif`; ctx.textAlign = "center"; ctx.fillText("Rallies appear here", W / 2, mid - 6 * dpr); return; }
  const n = 16, bw = W / n, max = Math.max(3, ...flow.map(r => Math.max(r.A, r.B)));
  flow.slice(-n).forEach((r, i) => {
    const x = i * bw + bw * 0.2, w = bw * 0.6;
    ctx.fillStyle = TEAM_COLOUR.A; ctx.fillRect(x, mid - (mid - 4 * dpr) * r.A / max, w, (mid - 4 * dpr) * r.A / max);
    ctx.fillStyle = TEAM_COLOUR.B; ctx.fillRect(x, mid, w, (mid - 4 * dpr) * r.B / max);
  });
}

// ---- Mount / unmount ---------------------------------------------------------
function gameHTML(){
  return `
  <div class="page-hero">
    <div><p class="eyebrow"><span class="dot"></span> Computer vision · Game analytics</p><h2>Game Tracker</h2>
    <p>Pick the sport, then start the camera or load a clip: players and the ball are tracked at once, and each touch is named — beach volleyball: serve, pass, dig, set, attack, block; tennis and padel: serve, forehand, backhand, volley, overhead. For teams, distance, speed and the coverage heatmap, put the camera on a tripod and tap <b>Calibrate court</b>. All on-device; nothing leaves your browser.</p></div>
    <span class="route-chip">Live game analytics</span>
  </div>
  <div class="game-layout">
    <div class="panel">
      <div class="stage game-stage" id="gameStage">
        <video id="gameVideo" playsinline muted></video>
        <canvas id="gameCanvas"></canvas>
        <div class="stage-badge" id="gameBadge"><span class="dot"></span><span id="gameBadgeText">Camera off</span></div>
        <div class="stage-empty" id="gameEmpty"><b>Set up the camera</b>Put the phone on a tripod at the sideline, high enough to see the full court. Then start the camera or load a clip.</div>
      </div>
      <div class="form-cue info" id="gameCue" style="margin-top:14px">Start the camera or load a clip to begin.</div>
      <div class="game-review">
        <p class="micro">Review &amp; grade · coach</p>
        <div class="rv-bar"><select id="rvKind"></select>
          <button type="button" class="coach-btn small" id="rvStart" disabled>Review</button>
          <button type="button" class="coach-btn small" id="rvCsv" disabled>Export CSV</button></div>
        <div id="rvBody"><p class="micro">Every touch is logged here for you to grade: load a clip, or stop a live game.</p></div>
      </div>
      <label class="game-names">Sport
        <select id="gameSport">${Object.values(GAME_SPORTS).map(sp => `<option value="${sp.id}">${sp.name}</option>`).join("")}</select></label>
      <div class="coach-controls">
        <button type="button" class="coach-btn primary" id="startCam">Start camera</button>
        <label class="coach-btn" for="gameFile">Load clip</label>
        <input type="file" id="gameFile" accept="video/*" hidden>
        <button type="button" class="coach-btn" id="calibrate" disabled>Calibrate court</button>
        <button type="button" class="coach-btn" id="resetStats" disabled>Reset stats</button>
        <button type="button" class="coach-btn" id="stopCam" disabled>Stop</button>
      </div>
      <label class="game-names">Player names, in the order they appear
        <input type="text" id="gameNames" placeholder="Ana, Bo, Cy, Dee" autocomplete="off"></label>
    </div>
    <div class="panel">
      <p class="micro">Court map · coverage heatmap <span class="team-key"><i style="--tc:${TEAM_COLOUR.A}"></i>A <i style="--tc:${TEAM_COLOUR.B}"></i>B</span></p>
      <canvas class="game-map" id="gameMap"></canvas>
      <div class="game-rally" id="gameRally"></div>
      <p class="micro" id="gameFlowLabel">Rally length · touches per team (A up, B down)</p>
      <canvas class="game-flow" id="gameFlow"></canvas>
      <div class="game-players" id="gamePlayers"><div class="empty-state">No players on the court yet.</div></div>
      <p class="coach-note" id="gameNote"></p>
    </div>
  </div>`;
}
export function mountGame(container){
  container.innerHTML = gameHTML();
  container.classList.add("page");
  ["gameStage","gameVideo","gameCanvas","gameBadge","gameBadgeText","gameEmpty","gameCue","startCam","gameFile","calibrate","resetStats","stopCam","gameNames","gameMap","gameRally","gameFlow","gamePlayers","gameSport","gameFlowLabel","gameNote","rvKind","rvStart","rvCsv","rvBody"].forEach(id => els[id] = ID(id));
  running = false; H = Hinv = null; taps = null; names = [];
  let saved = null; try{ saved = localStorage.getItem(SPORT_KEY); }catch(e){}   // remember the last sport (convenience)
  setSport(saved || "volleyball");
  els.gameSport.addEventListener("change", () => {
    setSport(els.gameSport.value);
    try{ localStorage.setItem(SPORT_KEY, SPORT.id); }catch(e){}
    if(running) setCue("info", `${SPORT.name}: tracking restarted. To calibrate, tap ${SPORT.cornersHint}.`);
  });
  els.startCam.addEventListener("click", () => startSource(null));
  els.gameFile.addEventListener("change", () => { const f = els.gameFile.files[0]; els.gameFile.value = ""; if(f) startSource(f); });
  els.calibrate.addEventListener("click", startCalibration);
  els.resetStats.addEventListener("click", () => {
    saveGame(); gameId = "g" + Date.now();          // the stats so far stay saved as their own game
    tracker.resetStats(); resetGame();
    tracker.players.forEach(p => { p.shots = {}; p.form = []; p.lastFix = null; p.jumps = 0; p.maxJumpCm = 0; if(p.jd) p.jd.reset(); });
    renderPanel(tracker.players);
  });
  els.stopCam.addEventListener("click", () => finished || !stream ? stopSource() : stopLive());
  els.gameVideo.addEventListener("ended", onClipEnd);
  els.gameCanvas.addEventListener("click", onTap);
  els.gameNames.addEventListener("input", () => { names = els.gameNames.value.split(",").map(n => n.trim()); renderPanel(tracker.players); });
  els.rvStart.addEventListener("click", () => reviewing ? stopReview() : startReview());
  els.rvCsv.addEventListener("click", exportReview);
  els.rvKind.addEventListener("change", () => { if(reviewing) startReview(); else renderReview(); });
  els.rvBody.addEventListener("click", onReviewClick);
  document.addEventListener("keydown", onReviewKey);
  drawMap([]); drawFlow();
}
// Switch sport: new court, players and rules. Tracking starts fresh.
function setSport(id){
  if(running){ saveGame(); gameId = "g" + Date.now(); }
  SPORT = gameSport(id);
  els.gameSport.value = SPORT.id;
  tracker = createTracker({ court:SPORT.court, maxPlayers:SPORT.maxPlayers });
  H = Hinv = null; taps = null; resetGame();          // the old calibration was for another court
  review.reset(); endReviewUi();
  els.rvKind.innerHTML = (racket()
    ? [["serve", "Serves"], ["forehand", "Forehands"], ["backhand", "Backhands"], ["volley", "Volleys"], ["overhead", "Overheads"], ["all", "All touches"]]
    : [["pass", "Serve receive (passes)"], ["set", "Sets"], ["attack", "Attacks"], ["serve", "Serves"], ["all", "All touches"]])
    .map(([k, l]) => `<option value="${k}">${l}</option>`).join("");
  if(running && clipUrl) els.gameVideo.play();
  els.gameFlowLabel.textContent = racket() ? "Rally length · hits per team (A up, B down)" : "Rally length · touches per team (A up, B down)";
  els.gameNote.textContent = "Court stats need a calibrated, still camera. Teams: the players who start on the left half of the court map are team A. "
    + (racket()
      ? "Shots: the first hit is the serve; a wrist above the head is an overhead; no bounce since the last hit is a volley; else forehand or backhand from the side of the body (assumes right-handed players). A bounce is a ball direction change with no player near it."
      : "Shot names come from the rally order (serve, then 1-2-3 per team) and, when the player is clear enough, their arm position. Touch-rule flags (4th touch, double contact) are possible faults for review, not calls. Jump height is estimated from air time.");
  renderPanel(tracker.players);
}
export function unmountGame(){ document.removeEventListener("keydown", onReviewKey); stopSource(); reviewing = null; }

// ---- Review & grade ------------------------------------------------------------
const KIND_WORD = { pass:"pass", set:"set", attack:"attack", serve:"serve", all:"touch", forehand:"forehand",
  backhand:"backhand", volley:"volley", overhead:"overhead" };
const SEG_BEFORE = 2, SEG_AFTER = 1.5;           // the clip loops this window around the touch
// The clip reached its end: one pass is done and the stats are final.
function onClipEnd(){
  if(!running || !clipUrl || reviewing || finished) return;
  finished = true; taps = null; renderPanel(tracker.players); saveGame();
  [els.calibrate, els.resetStats].forEach(b => b.disabled = true);   // tracking is over
  badge("Clip finished", false);
  setCue("good", "The clip finished and the game is saved. The stats are final. Tap Review to grade the touches, or load the clip again to track it again.");
}
function startReview(){
  const kind = els.rvKind.value, list = review.list(kind);
  if(!clipUrl || !list.length){ setCue("info", clipUrl ? "No touches of that kind yet. Let the clip play first." : "Tap Stop first: the recording of the live game then loads for review."); return; }
  if(!reviewing) resumeAt = finished ? null : els.gameVideo.currentTime;   // tracking goes on from here later
  reviewing = { kind, list, i: Math.max(0, list.findIndex(e => e.grade == null)) };
  els.rvStart.textContent = finished ? "Close review" : "Back to tracking";
  els.gameCue.hidden = true;                       // room for the grade buttons under the video
  goToTouch();
  if(window.matchMedia("(max-width:980px)").matches) els.gameStage.scrollIntoView({ block:"start", behavior:"smooth" });
}
function endReviewUi(){ reviewing = null; if(els.rvStart){ els.rvStart.textContent = "Review"; els.gameCue.hidden = false; } }
function stopReview(){
  endReviewUi();
  const v = els.gameVideo;
  if(finished){ v.pause(); setCue("info", "Review closed. The grades are saved. Tap Review to go on."); }
  else { if(resumeAt != null) v.currentTime = resumeAt; v.play().catch(() => {}); setCue("info", "Back to tracking. Touches keep being logged."); }
  saveGame(); renderReview();
}
function goToTouch(){
  const e = reviewing.list[reviewing.i], v = els.gameVideo;
  v.currentTime = Math.max(0, e.t - SEG_BEFORE); v.play().catch(() => {});
  renderReview();
}
function drawReview(ctx, v, s){
  const e = reviewing.list[reviewing.i];
  if(v.ended || v.currentTime > e.t + SEG_AFTER || v.currentTime < e.t - SEG_BEFORE - 0.5){
    v.currentTime = Math.max(0, e.t - SEG_BEFORE); if(v.paused) v.play().catch(() => {});
  }
  const b = e.box, col = TEAM_COLOUR[e.team] || "#c6ff4f", x = b.originX + b.width / 2, y = b.originY + b.height;
  const near = Math.abs(v.currentTime - e.t) < 0.4;   // the moment of the touch: brighter
  ctx.save(); ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = (near ? 18 : 8) * s; ctx.lineWidth = (near ? 4 : 2.5) * s;
  ctx.beginPath(); ctx.ellipse(x, y, 0.4 * b.height, 0.12 * b.height, 0, 0, Math.PI * 2); ctx.stroke();
  const label = `${nameOf({ slot:e.slot })}${e.team !== "?" ? ` · Team ${e.team}` : ""}`;
  ctx.font = `700 ${14 * s}px Inter, system-ui, sans-serif`; const w = ctx.measureText(label).width + 18 * s;
  ctx.shadowBlur = 0; ctx.fillStyle = "rgba(10,10,10,.82)"; ctx.fillRect(x - w / 2, b.originY - 34 * s, w, 24 * s);
  ctx.fillStyle = col; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(label, x, b.originY - 22 * s);
  ctx.restore();
}
const pct = v => v == null ? "—" : `${Math.round(v * 100)}%`;
function renderReview(){
  const kind = els.rvKind.value, list = review.list(kind), nm = slot => nameOf({ slot });
  els.rvStart.disabled = !clipUrl || (!list.length && !reviewing);
  els.rvCsv.disabled = !review.events.some(e => e.grade != null) && !review.winners.size;
  if(!list.length && !reviewing){
    els.rvBody.innerHTML = `<p class="micro">${clipUrl ? `${review.events.length} touches logged · none of this kind yet.` : stream ? `${review.events.length} touches logged. Tap Stop to review them on the recording.` : "Every touch is logged here for you to grade: load a clip, or stop a live game."}</p>`;
    return;
  }
  const r = ranking(list, nm), help = GRADE_HELP[kind] || GRADE_HELP.any;
  let head = stream ? `<p class="micro">Tap Stop to review these touches on the recording.</p>` : "";
  if(reviewing){
    const e = reviewing.list[reviewing.i], w = review.winner(e.rally);
    head = `<div class="rv-now"><b>Rate this ${KIND_WORD[kind]}</b><span>${reviewing.i + 1} / ${reviewing.list.length} · ${escapeHtml(nm(e.slot))} · ${(racket() ? RACKET_LABEL : SHOT_LABEL)[e.type] || e.type} · ${e.t.toFixed(1)} s</span></div>
      <div class="rv-grades">${help.map((h, g) => `<button type="button" data-grade="${g}" class="${e.grade === g ? "on" : ""}" title="${escapeHtml(h)}"><b>${g}</b><span>${escapeHtml(h)}</span></button>`).join("")}</div>
      <div class="rv-win">Point won by <button type="button" data-win="A" class="${w === "A" ? "on" : ""}">Team A</button><button type="button" data-win="B" class="${w === "B" ? "on" : ""}">Team B</button>
        <span class="rv-nav"><button type="button" data-nav="-1">◀</button><button type="button" data-nav="1">▶</button></span></div>`;
  }
  const rows = r.rows.map(x => `<tr${reviewing && x.slot === reviewing.list[reviewing.i].slot ? ' class="me"' : ""}><td>${x.rank ?? "—"}</td><td>${escapeHtml(x.name)}</td><td>${x.team}</td>
    <td>${x.grades.map(g => `<i class="g${g}">${g}</i>`).join("") || "—"}</td><td>${x.avg == null ? "—" : x.avg.toFixed(2)}</td></tr>`).join("");
  let sr = "";
  if(kind === "pass"){                               // 2v2 serve receive: targeting + side-out
    sr = serveReceive(review.events, review.winners, nm).map(T => `<p class="rv-sr"><b>Team ${T.team}</b> received ${T.received} · side-out ${pct(T.sideOut)}${T.decided < T.received ? ` (${T.decided} with a result)` : ""}<br>${
      T.players.map(P => `${escapeHtml(P.name)}: served at ${pct(P.share)} · side-out ${pct(P.sideOut)}`).join(" · ")}</p>`).join("");
  }
  els.rvBody.innerHTML = `${head}
    <p class="rv-avg">Average <b>${r.teamAvg == null ? "—" : r.teamAvg.toFixed(2)}</b> <span class="micro">${r.graded} of ${r.total} graded</span></p>
    <table class="rv-table"><thead><tr><th>Rank</th><th>Player</th><th>Team</th><th>Grades</th><th>Avg</th></tr></thead><tbody>${rows}</tbody></table>${sr}`;
}
function onReviewClick(ev){
  if(!reviewing) return;
  const btn = ev.target.closest("button"); if(!btn) return;
  const e = reviewing.list[reviewing.i];
  if(btn.dataset.grade != null){ setGrade(+btn.dataset.grade); return; }
  if(btn.dataset.win){ review.setWinner(e.rally, review.winner(e.rally) === btn.dataset.win ? null : btn.dataset.win); saveGame(); renderReview(); return; }
  if(btn.dataset.nav) step(+btn.dataset.nav);
}
function setGrade(g){
  const e = reviewing.list[reviewing.i];
  review.grade(e.id, g); saveGame(); renderReview();
  if(reviewing.i < reviewing.list.length - 1) setTimeout(() => { if(reviewing) step(1); }, 450);   // on to the next touch
}
function step(d){
  const i = reviewing.i + d;
  if(i < 0 || i >= reviewing.list.length) return;
  reviewing.i = i; goToTouch();
}
function onReviewKey(ev){
  if(!reviewing || /input|select|textarea/i.test(ev.target.tagName)) return;
  if(/^[0-3]$/.test(ev.key)){ setGrade(+ev.key); ev.preventDefault(); }
  else if(ev.key === "ArrowRight"){ step(1); ev.preventDefault(); }
  else if(ev.key === "ArrowLeft"){ step(-1); ev.preventDefault(); }
}
function exportReview(){
  const kind = els.rvKind.value, csv = toCsv(review.list(kind), slot => nameOf({ slot }), kind, review.winners);
  const url = URL.createObjectURL(new Blob([csv], { type:"text/csv" })), a = document.createElement("a");
  a.href = url; a.download = `formcoach-review-${kind}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
}
