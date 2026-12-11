// ============================================================================
//  Offline analyzer — grades a recorded / uploaded clip with the SAME exercise
//  criteria the live Form Coach uses (EXERCISES from coach.js), so results stay
//  consistent. It seek-samples the video through the pose landmarker (faster and
//  more deterministic than real-time playback), repairs left/right label flips
//  over the whole clip, smooths it (form.js), and replays the live rep / skill
//  state machine. Each rep is also scored against the model rep (form match).
//    analyzeVideoFile(file, exerciseId, onProgress, { heightCm }) -> summary object
//  Workout reps also get rep numbers (reps.js): range, speed, angles, score.
// ============================================================================

import { EXERCISES, metrics, createLandmarker, getReference } from "./coach.js";
import { createSmoother, fixSideFlips, compareToReference, featuresOf, spikeTimeline } from "./form.js";
import { repNumbers } from "./reps.js";

const SAMPLE_FPS = 15;              // frames we grade per second of video
const seekTo = (v, t) => new Promise(res => {
  const done = () => { v.removeEventListener("seeked", done); res(); };
  v.addEventListener("seeked", done);
  v.currentTime = Math.min(t, (v.duration || 0) - 0.001);
});

// One grading step for rep-type exercises — mirrors coach.js processPose/countRep.
function gradeRepFrame(ex, lm, S, t){
  const a = ex.measure(lm);
  if(a == null) return null;
  const idx = ex.phases.findIndex(p => p.test(a));
  if(idx >= 0) S.phasesSeen.add(idx);
  const mark = () => { S.extreme = a; S.extremeLm = lm; S.extremeT = t; };   // remember the key (extreme) frame
  // rep start = the last frame at rest before the effort (top of a squat, bottom of a bridge)
  if(S.stage !== "effort" && (ex.startHigh ? a > ex.up : a < ex.down)) S.restT = t;
  if(ex.startHigh){
    if(a < ex.down){ if(S.stage !== "effort"){ S.stage = "effort"; mark(); } else if(a < S.extreme) mark(); }
    else if(a > ex.up && S.stage === "effort"){ S.stage = "rest"; return finishRep(ex, S, t); }
  } else {
    if(a > ex.up){ if(S.stage !== "effort"){ S.stage = "effort"; mark(); } else if(a > S.extreme) mark(); }
    else if(a < ex.down && S.stage === "effort"){ S.stage = "rest"; return finishRep(ex, S, t); }
  }
  return null;
}
function finishRep(ex, S, t){
  const v = ex.formCheck(S.extremeLm, S.extreme);
  const seg = { start: S.restT ?? S.extremeT, bottom: S.extremeT, end: t };
  S.restT = t;
  return { good:v.type==="good", msg:v.msg, type:v.type, focus:v.focus||null, target:v.target??null, lm:S.extremeLm, t:S.extremeT, seg };
}

// One grading step for skill-type exercises — mirrors coach.js processSkill.
function gradeSkillFrame(ex, lm, S, t){
  const m = metrics(lm);
  ex.criteria.forEach((c, i) => { if(c.test(m, S)) S.critPass[i]++; });
  const v = ex.detect(m, S);               // detect() mutates S, same as live skillState
  return v ? { good:v.good, msg:v.msg, type:v.good?"good":"warn", focus:v.focus||null, target:v.target??null, lm:v.lm||lm, t } : null;
}

function tally(list){
  const map = new Map();
  for(const msg of list) map.set(msg, (map.get(msg) || 0) + 1);
  return [...map.entries()].sort((a, b) => b[1] - a[1]).map(([msg, count]) => ({ msg, count }));
}

// options.heightCm: the athlete's height, for rep numbers in cm and m/s.
export async function analyzeVideoFile(file, exerciseId, onProgress, { heightCm = null } = {}){
  const ex = EXERCISES[exerciseId];
  if(!ex) throw new Error("Unknown exercise: " + exerciseId);
  const isSkill = ex.type === "skill";

  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.src = url; video.muted = true; video.playsInline = true; video.preload = "auto";
  try{
    await new Promise((res, rej) => {
      video.addEventListener("loadedmetadata", res, { once:true });
      video.addEventListener("error", () => rej(new Error("Couldn't read that video file.")), { once:true });
    });
    const duration = video.duration;
    if(!isFinite(duration) || duration <= 0) throw new Error("That clip has no readable duration.");

    const landmarker = await createLandmarker();
    const S = isSkill
      ? { critPass: ex.criteria.map(() => 0) }
      : { stage:"rest", extreme:null, phasesSeen:new Set() };

    const verdicts = [], track = [], faults = [], segs = [];
    let framesWithPose = 0, framesTotal = 0, ts = 0;
    const step = 1 / SAMPLE_FPS, aspect = (video.videoWidth / video.videoHeight) || 1;

    // Pass 1: pose for every sampled frame.
    const raw = [];
    for(let t = 0; t < duration; t += step){
      await seekTo(video, t);
      framesTotal++;
      const res = landmarker.detectForVideo(video, (ts += 1000 / SAMPLE_FPS));
      if(res.landmarks && res.landmarks.length){
        const lm = res.landmarks[0];
        lm.aspect = aspect;                  // form.js geometry needs the frame aspect
        raw.push({ t, lm });
      }
      if(onProgress) onProgress(Math.min(0.95, t / duration));
    }
    landmarker.close && landmarker.close();

    // Pass 2: repair left/right label flips over the whole clip, smooth, grade.
    const flipsFixed = fixSideFlips(raw.map(f => f.lm));
    const smoother = createSmoother(5), { ref, custom } = getReference(exerciseId);
    for(const { t, lm: rawLm } of raw){
      framesWithPose++;
      const lm = smoother.push(rawLm);
      track.push({ t, lm });                 // for the synced skeleton overlay on the clip
      const v = isSkill ? gradeSkillFrame(ex, lm, S, t) : gradeRepFrame(ex, lm, S, t);
      if(v){
        const rep = verdicts.length + 1;
        if(v.seg) segs.push(v.seg);
        const cmp = ref && v.lm ? compareToReference(v.lm, ref) : null;
        verdicts.push({ rep, good: v.type === "good", msg: v.msg, type: v.type, t: v.t,
          match: cmp ? cmp.score : null, fixes: cmp ? cmp.fixes.map(f => f.text) : [],
          features: ref && v.lm ? featuresOf(v.lm, ref) : null });
        if(!v.good && v.focus && v.lm)       // a fixable fault with a key frame to show
          faults.push({ rep, t:v.t, focus:v.focus, target:v.target, msg:v.msg, lm:v.lm, exerciseId });
      }
    }
    if(onProgress) onProgress(1);

    // Workout reps: drop "reps" that were not real (too little travel, or the
    // pose jumped to another person), then measure the real ones.
    let numbers = null, dropped = 0;
    if(!isSkill && segs.length === verdicts.length){
      const first = repNumbers(track, segs, exerciseId, heightCm);
      const keep = first ? first.reps.map(x => x.real) : verdicts.map(() => true);
      dropped = keep.filter(k => !k).length;
      if(dropped){
        const kept = verdicts.filter((v, i) => keep[i]), renum = new Map(kept.map((v, i) => [v.rep, i + 1]));
        faults.splice(0, faults.length, ...faults.filter(f => renum.has(f.rep)).map(f => ({ ...f, rep: renum.get(f.rep) })));
        verdicts.splice(0, verdicts.length, ...kept.map(v => ({ ...v, rep: renum.get(v.rep) })));
        segs.splice(0, segs.length, ...segs.filter((s, i) => keep[i]));
      }
      numbers = segs.length ? repNumbers(track, segs, exerciseId, heightCm) : null;
    }
    const reps = verdicts.length;
    const good = verdicts.filter(v => v.good).length;
    const corrections = tally(verdicts.filter(v => !v.good).map(v => v.msg));
    const strengths   = tally(verdicts.filter(v =>  v.good).map(v => v.msg));

    // form match vs the model rep, and the fixes that came up most often
    const matched = verdicts.filter(v => v.match != null);
    const match = matched.length ? { score: Math.round(matched.reduce((s, v) => s + v.match, 0) / matched.length), custom } : null;
    const fixes = tally(verdicts.flatMap(v => v.fixes));
    const best = matched.length ? matched.reduce((a, b) => b.match > a.match ? b : a) : null;
    const jumps = exerciseId === "spike" ? spikeTimeline(track).map(({ contactLm, ...j }) => j) : [];


    const checkpoints = isSkill
      ? ex.criteria.map((c, i) => ({ name: c.name, met: framesWithPose > 0 && S.critPass[i] / framesWithPose > 0.25 }))
      : ex.phases.map((p, i) => ({ name: p.name, met: S.phasesSeen.has(i) }));

    return {
      exerciseId, label: ex.label, kind: ex.type, reps, good,
      score: reps ? Math.round((good / reps) * 100) : null,
      verdicts, corrections, strengths, checkpoints, faults, track,
      match, fixes, jumps, flipsFixed, bestFeatures: best ? best.features : null, numbers, segs, dropped,
      poseCoverage: framesTotal ? framesWithPose / framesTotal : 0,
      videoUrl: url,              // caller owns this; revoke when the screen tears down
      durationSec: Math.round(duration),
      hint: ex.hint || null,
    };
  }catch(err){
    URL.revokeObjectURL(url);
    throw err;
  }
}
