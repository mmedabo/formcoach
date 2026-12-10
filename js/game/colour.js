// ============================================================================
//  Colour tools for the game tracker (pure, no DOM, Node-testable).
//  Works on RGBA pixel arrays from a small copy of the video frame.
//    · findBallBlobs: a ball finder that needs no training. It looks for small,
//      round, MOVING blobs in volleyball panel colours (yellow, blue). The idea
//      comes from padel systems that pair a detector with colour + motion.
//    · colourSignature / similarity: a shirt-colour fingerprint per player,
//      so the tracker keeps names on the right people when they cross or
//      switch sides.
// ============================================================================

export function rgbToHsv(r, g, b){
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if(d){
    if(mx === r) h = ((g - b) / d) % 6;
    else if(mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if(h < 0) h += 360;
  }
  return [h, mx ? d / mx : 0, mx / 255];
}

// Beach balls are yellow + blue (+ white). White alone matches sand glare and
// sky, so only the coloured panels seed a blob; the closing step joins them.
const BALL_COLOURS = [
  { h:[38, 72],   s:0.40, v:0.45 },     // yellow
  { h:[190, 245], s:0.40, v:0.25 },     // blue
];
const isBallColour = (r, g, b) => {
  const [h, s, v] = rgbToHsv(r, g, b);
  return BALL_COLOURS.some(c => h >= c.h[0] && h <= c.h[1] && s >= c.s && v >= c.v);
};
const MOTION = 28;          // grey-level change that counts as motion

// cur, prev, prev2: RGBA arrays (w×h) of this frame and the 2 before it.
// exclude: boxes [{x,y,w,h}] to skip (players' legs).
// Returns [{ x, y, r, score }] in the same pixel units, best first.
export function findBallBlobs(cur, prev, w, h, { prev2 = null, exclude = [] } = {}){
  // Only pixels that are ball-coloured AND moving count. A still blue sky or a
  // blue court then never joins the ball, and a ball at rest is not in play.
  // 3-frame difference: a pixel must differ from BOTH earlier frames, so the
  // spot the ball just left (sky showing again) is not taken for the ball.
  if(!prev) return [];
  const n = w * h, mask = new Uint8Array(n);
  const grey = (a, p) => (a[p] + a[p+1] + a[p+2]) / 3;
  for(let i = 0, p = 0; i < n; i++, p += 4){
    const g = grey(cur, p);
    if(Math.abs(g - grey(prev, p)) <= MOTION) continue;
    if(prev2 && Math.abs(g - grey(prev2, p)) <= MOTION) continue;
    if(isBallColour(cur[p], cur[p+1], cur[p+2])) mask[i] = 1;
  }
  // 2 px square dilation joins the yellow and blue panels across the white panels
  const dilate = src => {
    const d = new Uint8Array(n);
    for(let y = 0; y < h; y++) for(let x = 0; x < w; x++){
      if(!src[y * w + x]) continue;
      for(let dy = -1; dy <= 1; dy++) for(let dx = -1; dx <= 1; dx++){
        const xx = x + dx, yy = y + dy;
        if(xx >= 0 && xx < w && yy >= 0 && yy < h) d[yy * w + xx] = 1;
      }
    }
    return d;
  };
  const joined = dilate(dilate(mask));
  const minR = Math.max(1.5, 0.004 * h), maxR = 0.05 * h;    // ball diameter 0.8–10 % of frame height
  const seen = new Uint8Array(n), out = [];
  for(let s = 0; s < n; s++){
    if(!joined[s] || seen[s]) continue;
    let area = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
    const stack = [s]; seen[s] = 1;
    while(stack.length){
      const i = stack.pop(), x = i % w, y = (i - x) / w;
      if(mask[i]){                                            // measure real moving colour pixels, not the padding
        area++;
        if(x < x0) x0 = x; if(x > x1) x1 = x; if(y < y0) y0 = y; if(y > y1) y1 = y;
      }
      for(const j of [i-1, i+1, i-w, i+w]){
        if(j < 0 || j >= n || seen[j] || !joined[j]) continue;
        if((j === i-1 && x === 0) || (j === i+1 && x === w-1)) continue;
        seen[j] = 1; stack.push(j);
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1, r = (bw + bh) / 4;
    if(r < minR || r > maxR) continue;                        // not ball-sized
    if(Math.max(bw, bh) / Math.min(bw, bh) > 2) continue;     // not round
    const fill = area / (bw * bh);
    if(fill < 0.25) continue;                                 // white panels are not in the mask
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;            // box centre: white panels are not in the mask
    if(exclude.some(b => cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h)) continue;
    out.push({ x:cx, y:cy, r, score: Math.min(0.9, 0.4 + 0.5 * fill) });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 5);
}

// ---- Shirt-colour signature ---------------------------------------------------
// 16 hue×saturation bins + 2 grey bins (dark, light), from the torso part of a
// player's box (20–50 % down, middle 60 % across). Normalized to sum 1.
const BINS = 18;
export function colourSignature(rgba, w, h, box){
  const hist = new Float32Array(BINS);
  const xa = Math.max(0, Math.floor(box.x + 0.2 * box.w)), xb = Math.min(w, Math.ceil(box.x + 0.8 * box.w));
  const ya = Math.max(0, Math.floor(box.y + 0.2 * box.h)), yb = Math.min(h, Math.ceil(box.y + 0.5 * box.h));
  let total = 0;
  for(let y = ya; y < yb; y++) for(let x = xa; x < xb; x++){
    const p = (y * w + x) * 4, [hu, s, v] = rgbToHsv(rgba[p], rgba[p+1], rgba[p+2]);
    const bin = s < 0.25 ? 16 + (v > 0.5 ? 1 : 0) : Math.min(7, Math.floor(hu / 45)) * 2 + (s > 0.6 ? 1 : 0);
    hist[bin]++; total++;
  }
  if(!total) return null;
  for(let i = 0; i < BINS; i++) hist[i] /= total;
  return hist;
}
// Bhattacharyya coefficient: 1 = same colours, 0 = no overlap.
export function similarity(a, b){
  if(!a || !b) return null;
  let s = 0;
  for(let i = 0; i < a.length; i++) s += Math.sqrt(a[i] * b[i]);
  return s;
}

// ---- Camera motion -------------------------------------------------------------
// Share of background pixels (outside the players' boxes) that changed since the
// last frame. A tripod: a few % (wind, waves). A panning phone: most of them.
// A scene cut: nearly all. Samples every 2nd pixel in each direction.
export function backgroundChange(cur, prev, w, h, exclude = []){
  if(!prev) return 0;
  let changed = 0, total = 0;
  for(let y = 0; y < h; y += 2) for(let x = 0; x < w; x += 2){
    if(exclude.some(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h)) continue;
    const p = (y * w + x) * 4;
    const d = Math.abs(cur[p] + cur[p+1] + cur[p+2] - prev[p] - prev[p+1] - prev[p+2]) / 3;
    total++; if(d > 18) changed++;
  }
  return total ? changed / total : 0;
}
