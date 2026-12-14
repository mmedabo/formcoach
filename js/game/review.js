// ============================================================================
//  Review & grade — coach-in-the-loop grading of detected touches (pure, no DOM).
//  The Game screen logs every touch it detects (time in the clip, player, shot).
//  The coach then steps through them and gives each a grade on the usual
//  volleyball 0–3 scale (0 = error, 1 = poor, 2 = good, 3 = perfect). This
//  module filters the touches, keeps the grades, ranks the players, and writes
//  a CSV. Detection finds the moments; the coach's eye decides the quality.
//  Built for beach 2v2: the coach also taps who won each rally, which gives
//  side-out % (the receiving team wins the rally) per team and per receiver,
//  and the serve targeting (which of the 2 receivers the server picked).
// ============================================================================

export const GRADE_HELP = {
  pass:   ["Ace / error", "Poor: no options", "Good: some options", "Perfect: all options"],
  serve:  ["Error", "Easy for them", "Pressure", "Ace / no options"],
  set:    ["Error", "Poor: hard to hit", "Good: hittable", "Perfect: hitter's choice"],
  attack: ["Error / blocked", "Kept in play", "Forced a poor pass", "Kill"],
  any:    ["0", "1", "2", "3"],
};
// Which detected shot types belong to a review kind (pass covers dig too).
const KIND_TYPES = { pass:["pass", "dig"], serve:["serve"], set:["set"], attack:["attack"],
  forehand:["forehand"], backhand:["backhand"], volley:["volley"], overhead:["overhead"] };
export const typesOf = kind => KIND_TYPES[kind] || null;   // null = every touch

export function createReview(){
  let events = [];                    // { id, t, rally, slot, team, type, box, grade }
  const winners = new Map();          // rally id → "A" | "B" (tapped by the coach)
  return {
    reset(){ events = []; winners.clear(); },
    setWinner(rally, team){ if(team) winners.set(rally, team); else winners.delete(rally); },
    winner(rally){ return winners.get(rally) || null; },
    get winners(){ return winners; },
    get events(){ return events; },
    add(e){ events.push({ ...e, id:events.length + 1, grade:null }); },
    // the touches to grade for a kind, in time order
    list(kind){ const ty = typesOf(kind); return events.filter(e => !ty || ty.includes(e.type)).sort((a, b) => a.t - b.t); },
    grade(id, g){ const e = events.find(x => x.id === id); if(e) e.grade = g; },
  };
}

// Ranking: per player, their grades in order, the average (graded touches only),
// best average first; ties: more grades first. Team average over all grades.
export function ranking(list, nameOf){
  const by = new Map();
  for(const e of list){
    if(!by.has(e.slot)) by.set(e.slot, { slot:e.slot, name:nameOf(e.slot), team:e.team, grades:[] });
    if(e.grade != null) by.get(e.slot).grades.push(e.grade);
  }
  const rows = [...by.values()].map(r => ({ ...r, avg: r.grades.length ? r.grades.reduce((a, b) => a + b, 0) / r.grades.length : null }));
  rows.sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1) || b.grades.length - a.grades.length);
  let rank = 0, prev = null;
  rows.forEach((r, i) => { if(r.avg !== prev){ rank = i + 1; prev = r.avg; } r.rank = r.avg == null ? null : rank; });
  const all = list.filter(e => e.grade != null).map(e => e.grade);
  return { rows, teamAvg: all.length ? all.reduce((a, b) => a + b, 0) / all.length : null, graded: all.length, total: list.length };
}

export function toCsv(list, nameOf, kind, winners = null){
  const esc = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
  const rows = [["touch", "time_s", "rally", "player", "team", "shot", "grade_0_3", "rally_won_by", "review"]];
  list.forEach((e, i) => rows.push([i + 1, e.t.toFixed(2), e.rally ?? "", nameOf(e.slot), e.team, e.type, e.grade ?? "", winners ? winners.get(e.rally) || "" : "", kind]));
  return rows.map(r => r.map(esc).join(",")).join("\n");
}

// Serve receive in 2v2. A pass (team touch 1 after a serve) shows which player
// the server targeted. Per receiving team: how often each player received.
// Side-out: in a rally the team receives, did it win the point? Per team and
// per receiver, over the rallies with a result tapped by the coach.
export function serveReceive(events, winners, nameOf){
  const passes = events.filter(e => e.type === "pass");
  const byTeam = {};
  for(const e of passes){
    const T = byTeam[e.team] = byTeam[e.team] || { team:e.team, received:0, won:0, decided:0, players:new Map() };
    T.received++;
    const P = T.players.get(e.slot) || { slot:e.slot, name:nameOf(e.slot), received:0, won:0, decided:0 };
    P.received++;
    const w = winners.get(e.rally);
    if(w){ T.decided++; P.decided++; if(w === e.team){ T.won++; P.won++; } }
    T.players.set(e.slot, P);
  }
  return Object.values(byTeam).sort((a, b) => a.team.localeCompare(b.team)).map(T => ({
    team:T.team, received:T.received,
    sideOut: T.decided ? T.won / T.decided : null, decided:T.decided,
    players:[...T.players.values()].map(P => ({ ...P, share:P.received / T.received, sideOut: P.decided ? P.won / P.decided : null }))
      .sort((a, b) => b.received - a.received),
  }));
}
