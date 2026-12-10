// ============================================================================
//  Game Tracker sports — everything that differs between beach volleyball,
//  tennis and padel in the game analytics. Court sizes are official (metres;
//  x along the length, net across the middle; y across the width).
//    court.lines: extra lines for the court map, as [x1, y1, x2, y2].
//    ball: colours that seed the colour + motion ball finder (colour.js),
//          and the smallest ball radius worth looking for (fraction of frame height).
//    kind: "volleyball" (3 touches per side, jumps) or "racket" (one hit per
//          side, bounces, forehand / backhand / volley / overhead).
// ============================================================================

const YELLOW = { h:[38, 72], s:0.40, v:0.45 }, BLUE = { h:[190, 245], s:0.40, v:0.25 };
const OPTIC_YELLOW = { h:[52, 95], s:0.40, v:0.45 };       // fluorescent tennis / padel ball

const tennisLines = (() => {                               // doubles court 23.77 × 10.97
  const net = 23.77 / 2, alley = 1.37, svc = 6.40;
  return [
    [0, alley, 23.77, alley], [0, 10.97 - alley, 23.77, 10.97 - alley],     // singles sidelines
    [net - svc, alley, net - svc, 10.97 - alley], [net + svc, alley, net + svc, 10.97 - alley],   // service lines
    [net - svc, 10.97 / 2, net + svc, 10.97 / 2],                            // centre service line
  ];
})();
const padelLines = [                                       // 20 × 10, service lines 6.95 m from the net
  [10 - 6.95, 0, 10 - 6.95, 10], [10 + 6.95, 0, 10 + 6.95, 10],
  [10 - 6.95, 5, 10 + 6.95, 5],
];

export const GAME_SPORTS = {
  volleyball: {
    id:"volleyball", name:"Beach volleyball", kind:"volleyball",
    court:{ w:16, h:8, net:8, lines:[] }, maxPlayers:4,
    ball:{ colours:[YELLOW, BLUE], minR:0.004 },
    cornersHint:"the outer corners of the sand court",
  },
  tennis: {
    id:"tennis", name:"Tennis", kind:"racket",
    court:{ w:23.77, h:10.97, net:23.77 / 2, lines:tennisLines }, maxPlayers:4,
    ball:{ colours:[OPTIC_YELLOW], minR:0.002 },
    cornersHint:"the corners of the doubles court (outer lines)",
  },
  padel: {
    id:"padel", name:"Padel", kind:"racket",
    court:{ w:20, h:10, net:10, lines:padelLines }, maxPlayers:4,
    ball:{ colours:[OPTIC_YELLOW], minR:0.002 },
    cornersHint:"the inside corners where the floor meets the glass",
  },
};
export const gameSport = id => GAME_SPORTS[id] || GAME_SPORTS.volleyball;
