// ============================================================================
//  Share — turns an analysed clip (analyzeVideoFile result) into things people
//  post or send, made on the device:
//    · makeCoachVideo: the clip with the skeleton drawn on (green = good rep,
//      red = a rep that failed a check), live joint angles, and a dark panel:
//      exercise, rep, live speed, a score per rep, one tip. 1080 × 1350.
//    · makeReportImage: a one-page coach report (PNG, 1080 × 1350): name, date,
//      average score, rep table, speed per rep, 3 frames with the lines drawn,
//      2 strong points, 1 main fix, 3 drills. No medical claims.
//    · shareOrSave: the phone's share sheet when it can take files, else a download.
// ============================================================================

import { bodyHeightUnits } from "../coach/reps.js";
import { angleAt } from "../coach/form.js";

const W = 1080, H = 1350, PANEL = 360;
const C = { bg:"#0a0a0a", panel:"#121316", ink:"#f5f5f0", muted:"#8a8a86", accent:"#ff5c00", good:"#7cf5a0", bad:"#ff5a5a", line:"#2a2a2a" };
const BONES = [[11,12],[11,13],[13,15],[12,14],[14,16],[11,23],[12,24],[23,24],[23,25],[25,27],[24,26],[26,28]];
const FONT = (w, px) => `${w} ${px}px Inter, system-ui, -apple-system, sans-serif`;
const vis = (lm, i) => lm[i] && (lm[i].visibility ?? 1) > 0.5;
const repAt = (r, t) => (r.segs || []).findIndex(s => t >= s.start && t <= s.end);
const fmtDate = () => new Date().toLocaleDateString(undefined, { year:"numeric", month:"short", day:"numeric" });

function nearestFrame(track, t){
  if(!track.length) return null;
  let lo = 0, hi = track.length - 1;
  while(hi - lo > 1){ const mid = (lo + hi) >> 1; if(track[mid].t < t) lo = mid; else hi = mid; }
  return Math.abs(track[lo].t - t) < Math.abs(track[hi].t - t) ? track[lo] : track[hi];
}
// Contain-fit a video into a box; returns the drawn rect.
function fit(vw, vh, bx, by, bw, bh){
  const s = Math.min(bw / vw, bh / vh), w = vw * s, h = vh * s;
  return { x:bx + (bw - w) / 2, y:by + (bh - h) / 2, w, h };
}
function drawSkeleton(ctx, lm, rect, colour, angles = true){
  const P = i => [rect.x + lm[i].x * rect.w, rect.y + lm[i].y * rect.h];
  ctx.save(); ctx.lineCap = "round"; ctx.strokeStyle = colour; ctx.lineWidth = Math.max(3, rect.w / 180);
  ctx.shadowColor = "rgba(0,0,0,.6)"; ctx.shadowBlur = 6;
  for(const [a, b] of BONES){ if(!vis(lm, a) || !vis(lm, b)) continue; ctx.beginPath(); ctx.moveTo(...P(a)); ctx.lineTo(...P(b)); ctx.stroke(); }
  ctx.fillStyle = "#fff";
  for(const i of [11,12,13,14,15,16,23,24,25,26,27,28]) if(vis(lm, i)){ ctx.beginPath(); ctx.arc(...P(i), Math.max(4, rect.w / 160), 0, Math.PI * 2); ctx.fill(); }
  if(angles){                                        // live angle at knees and elbows
    ctx.font = FONT(700, Math.max(18, rect.w / 32)); ctx.shadowBlur = 0;
    for(const [a, b, c] of [[23,25,27],[24,26,28],[11,13,15],[12,14,16]]){
      if(!vis(lm, a) || !vis(lm, b) || !vis(lm, c)) continue;
      const v = angleAt(lm, a, b, c); if(v == null) continue;
      const [x, y] = P(b), txt = `${Math.round(v)}°`, tw = ctx.measureText(txt).width;
      ctx.fillStyle = "rgba(10,10,10,.75)"; ctx.fillRect(x + 10, y - 16, tw + 12, 30);
      ctx.fillStyle = colour; ctx.fillText(txt, x + 16, y + 7);
    }
  }
  ctx.restore();
}
function brandFooter(ctx, y){
  ctx.fillStyle = C.muted; ctx.font = FONT(600, 20); ctx.textAlign = "left";
  ctx.fillText("FORMCOACH · on-device form analysis", 48, y);
  ctx.textAlign = "right"; ctx.fillText("Guidance only — not medical advice", W - 48, y); ctx.textAlign = "left";
}
function wrap(ctx, text, x, y, maxW, lh){
  let line = "";
  for(const word of String(text).split(" ")){
    const tryLine = line ? line + " " + word : word;
    if(ctx.measureText(tryLine).width > maxW && line){ ctx.fillText(line, x, y); y += lh; line = word; } else line = tryLine;
  }
  if(line) ctx.fillText(line, x, y);
  return y + lh;
}
const repScores = r => r.numbers ? r.numbers.reps.map(x => x.score) : (r.verdicts || []).map(v => v.match ?? (v.good ? 100 : 40));
const mainTip = r => (r.numbers && r.numbers.fix) || (r.fixes && r.fixes[0] && r.fixes[0].msg) || (r.corrections[0] && r.corrections[0].msg) || "Clean work — keep the same form on every rep.";

// Live speed of the rep's key point at time t, m/s (needs the height) or null.
function speedAt(r, t){
  const n = r.numbers; if(!n || !n.heightCm) return null;
  const bu = n.bodyUnits || bodyHeightUnits(r.track); if(!bu) return null;
  const a = nearestFrame(r.track, t - 0.1), b = nearestFrame(r.track, t + 0.1);
  if(!a || !b || b.t === a.t) return null;
  const y = f => r.exerciseId === "pushup" ? (f.lm[11].y + f.lm[12].y) / 2 : (f.lm[23].y + f.lm[24].y) / 2;
  return { v: Math.abs(y(b) - y(a)) / (b.t - a.t) * n.heightCm / bu / 100, up: y(b) < y(a) };
}

function drawPanel(ctx, r, t){
  const top = H - PANEL, scores = repScores(r), i = repAt(r, t);
  ctx.fillStyle = C.panel; ctx.fillRect(0, top, W, PANEL);
  ctx.fillStyle = C.accent; ctx.fillRect(0, top, W, 4);
  ctx.fillStyle = C.ink; ctx.font = FONT(800, 46); ctx.fillText(r.label.toUpperCase(), 48, top + 70);
  ctx.fillStyle = C.muted; ctx.font = FONT(600, 24);
  ctx.fillText(i >= 0 ? `rep ${i + 1} of ${scores.length}` : `${scores.length} reps`, 48, top + 106);
  const sp = speedAt(r, t);                         // live speed, right side
  ctx.textAlign = "right";
  if(sp){ ctx.fillStyle = C.ink; ctx.font = FONT(800, 64); ctx.fillText(sp.v.toFixed(2), W - 120, top + 84);
    ctx.font = FONT(600, 22); ctx.fillStyle = C.muted; ctx.fillText(`m/s ${sp.v > 0.05 ? (sp.up ? "▲ up" : "▼ down") : ""}`, W - 48, top + 112); }
  else if(r.numbers && r.numbers.avgScore != null){ ctx.fillStyle = C.accent; ctx.font = FONT(800, 64); ctx.fillText(`${r.numbers.avgScore}`, W - 120, top + 84);
    ctx.font = FONT(600, 22); ctx.fillStyle = C.muted; ctx.fillText("/100 avg", W - 48, top + 112); }
  ctx.textAlign = "left";
  // a chip per rep: score, the current rep outlined
  const chipW = Math.min(150, (W - 96 - 12 * (scores.length - 1)) / Math.max(1, scores.length));
  scores.forEach((s, k) => {
    const x = 48 + k * (chipW + 12), y = top + 140, col = s == null ? C.muted : s >= 75 ? C.good : C.bad;
    ctx.fillStyle = "#1c1d21"; ctx.fillRect(x, y, chipW, 70);
    if(k === i){ ctx.strokeStyle = C.accent; ctx.lineWidth = 3; ctx.strokeRect(x + 1.5, y + 1.5, chipW - 3, 67); }
    ctx.fillStyle = C.muted; ctx.font = FONT(600, 18); ctx.fillText(`rep ${k + 1}`, x + 12, y + 26);
    ctx.fillStyle = col; ctx.font = FONT(800, 30); ctx.fillText(s == null ? "—" : String(s), x + 12, y + 60);
  });
  ctx.fillStyle = C.ink; ctx.font = FONT(600, 26);
  wrap(ctx, `Tip: ${mainTip(r)}`, 48, top + 260, W - 96, 34);
  brandFooter(ctx, H - 22);
}

const pickMime = () => ["video/mp4;codecs=avc1", "video/mp4", "video/webm;codecs=vp9", "video/webm"]
  .find(m => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || "";

// Plays the clip once and records the drawn canvas. Returns { blob, ext }.
export async function makeCoachVideo(r, videoUrl, { onProgress } = {}){
  const mime = pickMime();
  if(!mime) throw new Error("This browser can't record video.");
  const v = document.createElement("video");
  v.src = videoUrl; v.muted = true; v.playsInline = true; v.preload = "auto";
  await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error("Couldn't read the clip.")); });
  const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  const rect = fit(v.videoWidth, v.videoHeight, 0, 0, W, H - PANEL);
  const rec = new MediaRecorder(canvas.captureStream(30), { mimeType:mime, videoBitsPerSecond:6e6 });
  const chunks = []; rec.ondataavailable = e => { if(e.data.size) chunks.push(e.data); };
  const done = new Promise(res => { rec.onstop = res; });
  const frame = () => {
    const t = v.currentTime;
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H - PANEL);
    ctx.drawImage(v, rect.x, rect.y, rect.w, rect.h);
    const f = nearestFrame(r.track, t), i = repAt(r, t), s = i >= 0 ? repScores(r)[i] : null;
    if(f && Math.abs(f.t - t) < 0.2) drawSkeleton(ctx, f.lm, rect, s == null ? C.ink : s >= 75 ? C.good : C.bad);
    drawPanel(ctx, r, t);
    if(onProgress && v.duration) onProgress(Math.min(1, t / v.duration));
  };
  const loop = () => { if(v.ended) return; frame(); v.requestVideoFrameCallback ? v.requestVideoFrameCallback(loop) : requestAnimationFrame(loop); };
  frame(); rec.start(250);
  await v.play(); loop();
  await new Promise(res => { v.onended = res; });
  frame(); rec.stop(); await done;
  return { blob: new Blob(chunks, { type: mime.split(";")[0] }), ext: mime.startsWith("video/mp4") ? "mp4" : "webm" };
}

// Seeks the clip to t and draws that frame + skeleton into a box.
async function drawStill(ctx, v, r, t, box){
  await new Promise(res => { v.onseeked = res; v.currentTime = Math.min(t, v.duration - 0.01); });
  const rect = fit(v.videoWidth, v.videoHeight, box.x, box.y, box.w, box.h);
  ctx.fillStyle = "#000"; ctx.fillRect(box.x, box.y, box.w, box.h);
  ctx.drawImage(v, rect.x, rect.y, rect.w, rect.h);
  const f = nearestFrame(r.track, t), i = repAt(r, t), s = i >= 0 ? repScores(r)[i] : null;
  if(f) drawSkeleton(ctx, f.lm, rect, s == null ? C.ink : s >= 75 ? C.good : C.bad, false);
}

export async function makeReportImage(r, videoUrl, { name = "" } = {}){
  const canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d"), n = r.numbers, scores = repScores(r);
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  // header
  ctx.fillStyle = C.accent; ctx.font = FONT(700, 22); ctx.fillText("FORMCOACH · COACH REPORT", 48, 64);
  ctx.fillStyle = C.ink; ctx.font = FONT(800, 54); ctx.fillText(name || "Athlete", 48, 130);
  ctx.fillStyle = C.muted; ctx.font = FONT(600, 26); ctx.fillText(`${r.label} · ${fmtDate()} · ${scores.length} reps`, 48, 172);
  const avg = n && n.avgScore != null ? n.avgScore : r.match ? r.match.score : r.score;
  ctx.textAlign = "right"; ctx.fillStyle = C.accent; ctx.font = FONT(800, 110); ctx.fillText(avg == null ? "—" : String(avg), W - 48, 150);
  ctx.fillStyle = C.muted; ctx.font = FONT(600, 22); ctx.fillText("average score / 100", W - 48, 184); ctx.textAlign = "left";
  // rep table
  let y = 240;
  const cols = n ? [["Rep", 48], ["Score", 140], ["Bottom°", 270], ["Top°", 410], [n.heightCm ? "Range cm" : "Range %", 530], [n.heightCm ? "Peak m/s" : "Time s", 700], ["Lean°", 880]]
                 : [["Rep", 48], ["Score", 200], ["Result", 380]];
  ctx.fillStyle = C.muted; ctx.font = FONT(700, 20); cols.forEach(([h, x]) => ctx.fillText(h.toUpperCase(), x, y));
  ctx.strokeStyle = C.line; ctx.beginPath(); ctx.moveTo(48, y + 12); ctx.lineTo(W - 48, y + 12); ctx.stroke();
  ctx.font = FONT(600, 26);
  const rows = n ? n.reps.slice(0, 8).map(x => [x.rep, x.score, x.bottomAngle, x.topAngle, n.heightCm ? x.romCm : x.romBody, n.heightCm ? x.peakMs : x.time, x.lean])
                 : (r.verdicts || []).slice(0, 8).map((v, k) => [k + 1, scores[k], v.good ? "clean" : "fix"]);
  rows.forEach(row => { y += 40; row.forEach((val, c) => {
    ctx.fillStyle = c === 1 ? (val >= 75 ? C.good : C.bad) : C.ink;
    ctx.fillText(val == null ? "—" : String(val), cols[c][1], y);
  }); });
  if(n && n.speedLoss != null){ y += 40; ctx.fillStyle = C.muted; ctx.fillText(`Speed lost from first to last rep: ${n.speedLoss}%`, 48, y); }
  // speed per rep (bars)
  if(n && n.reps.length > 1){
    y += 30; const max = Math.max(...n.reps.map(x => x.peakRel)) || 1, bw = Math.min(80, (W - 96) / n.reps.length - 10);
    n.reps.slice(0, 12).forEach((x, k) => { const h = 70 * x.peakRel / max; ctx.fillStyle = C.accent; ctx.fillRect(48 + k * (bw + 10), y + 70 - h, bw, h); });
    ctx.fillStyle = C.muted; ctx.font = FONT(600, 18); ctx.fillText("peak speed per rep", 48, y + 96); y += 110;
  } else y += 20;
  // 3 frames with the lines drawn: first rep, the worst rep, the last rep (at their key moment)
  const keyT = (r.segs && r.segs.length) ? r.segs.map(s => s.bottom) : (r.verdicts || []).map(v => v.t).filter(t => t != null);
  if(keyT.length && videoUrl){
    const worst = scores.indexOf(Math.min(...scores.filter(s => s != null)));
    const picks = [...new Set([0, worst < 0 ? 0 : worst, keyT.length - 1])].slice(0, 3);
    const v = document.createElement("video"); v.src = videoUrl; v.muted = true; v.playsInline = true; v.preload = "auto";
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = rej; });
    const fw = (W - 96 - 20 * (picks.length - 1)) / picks.length, fh = 300;
    for(let k = 0; k < picks.length; k++){
      await drawStill(ctx, v, r, keyT[picks[k]], { x:48 + k * (fw + 20), y, w:fw, h:fh });
      ctx.fillStyle = C.ink; ctx.font = FONT(600, 20); ctx.fillText(`rep ${picks[k] + 1}`, 48 + k * (fw + 20), y + fh + 28);
    }
    y += fh + 84;
  }
  // strong points, main fix, drills
  ctx.font = FONT(700, 22); ctx.fillStyle = C.good; ctx.fillText("STRONG POINTS", 48, y); y += 34;
  ctx.font = FONT(500, 24); ctx.fillStyle = C.ink;
  const strong = n ? n.strong : (r.strengths || []).slice(0, 2).map(s => s.msg);
  for(const s of (strong.length ? strong : ["Keep filming — strong points appear once reps pass their checks."]).slice(0, 2)) y = wrap(ctx, `• ${s}`, 48, y, W - 96, 30);
  y += 8; ctx.font = FONT(700, 22); ctx.fillStyle = C.accent; ctx.fillText("MAIN FIX", 48, y); y += 34;
  ctx.font = FONT(500, 24); ctx.fillStyle = C.ink; y = wrap(ctx, mainTip(r), 48, y, W - 96, 30);
  if(n && n.drills && n.drills.length){
    y += 8; ctx.font = FONT(700, 22); ctx.fillStyle = C.accent; ctx.fillText("DRILLS FOR NEXT WEEK", 48, y); y += 34;
    ctx.font = FONT(500, 24); ctx.fillStyle = C.ink;
    for(const d of n.drills) y = wrap(ctx, `• ${d}`, 48, y, W - 96, 30);
  }
  brandFooter(ctx, H - 28);
  return new Promise(res => canvas.toBlob(res, "image/png"));
}

// The phone's share sheet when it accepts files; otherwise a download.
export async function shareOrSave(blob, filename, title){
  const file = new File([blob], filename, { type: blob.type });
  if(navigator.canShare && navigator.canShare({ files:[file] })){
    try{ await navigator.share({ files:[file], title }); return "shared"; }
    catch(e){ if(e && e.name === "AbortError") return "cancelled"; }
  }
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return "saved";
}
