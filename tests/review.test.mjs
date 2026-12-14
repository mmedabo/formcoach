// Review & grade tests. Run: node tests/review.test.mjs
import assert from "node:assert/strict";
import { createReview, ranking, toCsv, typesOf, serveReceive } from "../js/game/review.js";

const rv = createReview(), names = ["#11", "#8", "#3"], nameOf = s => names[s];
// touches in the order detected (not time order on purpose)
rv.add({ t:12.0, slot:1, team:"A", type:"pass" });
rv.add({ t:3.0,  slot:0, team:"A", type:"pass" });
rv.add({ t:5.5,  slot:2, team:"A", type:"dig" });
rv.add({ t:6.0,  slot:1, team:"A", type:"set" });
rv.add({ t:20.0, slot:0, team:"A", type:"pass" });
rv.add({ t:22.0, slot:2, team:"A", type:"pass" });

const passes = rv.list("pass");
assert.deepEqual(passes.map(e => e.t), [3, 5.5, 12, 20, 22], "passes and digs, in time order");
assert.equal(rv.list("set").length, 1); assert.equal(rv.list("all").length, 6); assert.equal(typesOf("all"), null);

// grades as in the RallyScope example: #11 3,3 · #8 2,3 · #3 1,3
const g = { 3:3, 20:3, 12:2, 5.5:1, 22:3 };
passes.forEach(e => rv.grade(e.id, g[e.t]));
rv.grade(rv.list("set")[0].id, 2);              // a set grade must not leak into the pass ranking
const extra = { t:30, slot:1, team:"A", type:"pass" }; rv.add(extra);
rv.grade(rv.list("pass").at(-1).id, 3);

const r = ranking(rv.list("pass"), nameOf);
assert.deepEqual(r.rows.map(x => [x.name, x.grades.join(""), x.avg && +x.avg.toFixed(2), x.rank]),
  [["#11", "33", 3, 1], ["#8", "23", 2.5, 2], ["#3", "13", 2, 3]]);
assert.equal(r.teamAvg, 2.5); assert.equal(r.graded, 6); assert.equal(r.total, 6);

// ungraded players rank last with no rank number; ties share a rank
const r2 = ranking([{ slot:0, team:"A", grade:2 }, { slot:1, team:"A", grade:2 }, { slot:2, team:"B", grade:null }], nameOf);
assert.deepEqual(r2.rows.map(x => [x.name, x.rank]), [["#11", 1], ["#8", 1], ["#3", null]]);

const csv = toCsv(rv.list("pass"), nameOf, "pass").split("\n");
assert.equal(csv[0], "touch,time_s,rally,player,team,shot,grade_0_3,rally_won_by,review");
assert.equal(csv[1], "1,3.00,,#11,A,pass,3,,pass");
assert.equal(csv.length, 7);
console.log("review.js: all tests passed");

// 2v2 serve receive: team B serves 10 times at team A (Ana slot 0, Bo slot 1).
{
  const rv = createReview(), nm = s => ["Ana", "Bo", "Cy", "Dee"][s];
  const recv = [0, 0, 0, 1, 0, 0, 1, 0, 0, 1];                 // Ana receives 7, Bo 3
  const won  = ["A", "A", "B", "A", "A", "B", "B", "A", "A", null];   // last rally: no result tapped
  recv.forEach((slot, i) => { rv.add({ t:i * 10, rally:i + 1, slot, team:"A", type:"pass" }); rv.setWinner(i + 1, won[i]); });
  rv.add({ t:5, rally:1, slot:2, team:"B", type:"serve" });
  const [A] = serveReceive(rv.events, rv.winners, nm);
  assert.equal(A.team, "A"); assert.equal(A.received, 10);
  assert.equal(A.decided, 9); assert.ok(Math.abs(A.sideOut - 6 / 9) < 1e-9, "side-out 6 of 9 decided");
  const [ana, bo] = A.players;
  assert.deepEqual([ana.name, ana.received, +ana.share.toFixed(2)], ["Ana", 7, 0.7], "served at Ana 70 %");
  assert.ok(Math.abs(ana.sideOut - 5 / 7) < 1e-9);
  assert.deepEqual([bo.name, bo.received, bo.decided], ["Bo", 3, 2]);
  assert.equal(bo.sideOut, 0.5);
  rv.setWinner(10, "A"); assert.equal(serveReceive(rv.events, rv.winners, nm)[0].decided, 10);
}
console.log("review.js: 2v2 serve-receive checks passed");
