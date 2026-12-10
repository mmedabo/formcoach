// ============================================================================
//  Beach-volleyball shot classifier (pure, no DOM, Node-testable).
//  At each ball touch it names the shot: serve, pass, dig, set, attack, block.
//    1. Game structure: the first touch of a rally is the serve; a team then
//       plays 1 → pass (or dig after an attack), 2 → set, 3 → attack.
//    2. Pose of the touching player, when we have one, overrides the order:
//       both hands high + ball going up = set; one hand high + ball driven
//       down or faster = attack; hands low together = pass/dig; at the net
//       right after the other team's attack = block.
//  The shot type then picks the form model (form.js) for coaching:
//  set → set, pass/dig → receive, attack → spike.
// ============================================================================

export const SHOTS = ["serve", "pass", "dig", "set", "attack", "block"];
export const SHOT_LABEL = { serve:"Serve", pass:"Pass", dig:"Dig", set:"Set", attack:"Attack", block:"Block" };
export const FORM_MODEL = { set:"set", pass:"receive", dig:"receive", attack:"spike" };
const NET_M = 1.2;                    // within this distance of the net line = at the net

const vis = (lm, i) => lm && lm[i] && (lm[i].visibility ?? 1) > 0.5;
// Arm shape from pose landmarks (image y grows downward).
export function armShape(lm){
  if(!lm || !vis(lm, 0) || !vis(lm, 11) || !vis(lm, 12)) return null;
  const headY = lm[0].y, shY = (lm[11].y + lm[12].y) / 2;
  const w = [15, 16].filter(i => vis(lm, i)).map(i => lm[i]);
  if(!w.length) return null;
  const high = w.filter(p => p.y < headY).length;
  const low = w.filter(p => p.y > shY).length;
  const together = w.length === 2 && Math.abs(w[0].x - w[1].x) * (lm.aspect || 1) < 0.6 * Math.abs(lm[11].x - lm[12].x) * (lm.aspect || 1) + 0.02;
  if(high === 2) return "both-high";
  if(high === 1) return "one-high";
  if(low === w.length && together) return "platform";
  return null;
}

// t: { first, teamTouch (1,2,3…), x (court metres along the length), shape
//      (armShape or null), vIn, vOut (ball px/s), prev (last shot in the rally
//      { type, team } or null), team }
export function classifyTouch(t){
  const { first, teamTouch, x, shape, vIn, vOut, prev, team } = t;
  if(first) return { type:"serve", by:"order" };
  const afterAttack = prev && prev.type === "attack" && prev.team !== team;
  const atNet = x != null && Math.abs(x - 8) < NET_M;
  if(atNet && afterAttack && teamTouch === 1 && shape !== "platform") return { type:"block", by: shape ? "pose" : "order" };
  const receive = afterAttack ? "dig" : "pass";
  if(shape){
    const sIn = Math.hypot(vIn.x, vIn.y), sOut = Math.hypot(vOut.x, vOut.y);
    if(shape === "one-high" && (vOut.y > 0 || sOut > 1.5 * sIn)) return { type:"attack", by:"pose" };
    if(shape === "both-high" && vOut.y < 0) return { type:"set", by:"pose" };
    if(shape === "platform") return { type:receive, by:"pose" };
  }
  if(teamTouch === 1) return { type:receive, by:"order" };
  if(teamTouch === 2) return { type:"set", by:"order" };
  return { type:"attack", by:"order" };
}

// Rally bookkeeping: which touch of its team this is, and the last shot.
export function createRallyLog(){
  let touches = [];
  return {
    reset(){ touches = []; },
    get touches(){ return touches; },
    teamTouch(team){
      let n = 1;
      for(let i = touches.length - 1; i >= 0 && touches[i].team === team; i--) n++;
      return n;
    },
    get last(){ return touches[touches.length - 1] || null; },
    add(entry){ touches.push(entry); },
  };
}

// Beach-volleyball touch rules, checked before a touch is added to the rally:
//   · a team has 3 hits; the block counts as one of them (beach rules), so a
//     4th touch by one team is a fault;
//   · one player may not touch twice in a row, except after their own block.
// With detection errors these are POSSIBLE faults: shown as flags, not calls.
export function touchFault(log, team, slot){
  if(team === "?") return null;                         // teams need the court calibration
  if(log.teamTouch(team) >= 4) return "four";
  const last = log.last;
  if(last && last.team === team && last.slot === slot && last.type !== "block") return "double";
  return null;
}
export const FAULT_LABEL = { four:"4th touch?", double:"Double contact?" };
