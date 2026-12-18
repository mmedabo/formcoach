// ============================================================================
//  Saved records, in this browser (localStorage, the same hub the Track page
//  reads). Lists: "results" (form reports) and "games" (game sessions).
//  A record with the id of a saved one replaces it, so a game can save again
//  as the coach grades. Each list keeps its newest MAX records.
// ============================================================================

const KEY = "bv_training_hub_v1", MAX = 200;

export function readHub(){
  try{ const s = JSON.parse(localStorage.getItem(KEY)); return s && typeof s === "object" ? s : {}; }catch(e){ return {}; }
}
export function localDate(d = new Date()){        // the date on the user's clock, not UTC
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function saveRecord(list, rec){
  const s = readHub(), a = Array.isArray(s[list]) ? s[list] : [];
  const i = a.findIndex(x => x.id === rec.id);
  const full = { date: localDate(), savedAt: new Date().toISOString(), ...rec };
  if(i >= 0) a[i] = { ...full, date: a[i].date }; else a.push(full);
  s[list] = a.slice(-MAX);
  try{ localStorage.setItem(KEY, JSON.stringify(s)); return true; }catch(e){ return false; }
}
export const records = list => { const a = readHub()[list]; return Array.isArray(a) ? a : []; };
