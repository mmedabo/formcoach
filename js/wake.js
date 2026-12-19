// Keep the phone screen on while the camera or a clip runs (Screen Wake Lock).
// The browser drops the lock when the page is hidden, so it is taken again
// when the page comes back. Browsers without the API: no effect.
let want = false, lock = null;

async function take(){
  if(!want || lock || !("wakeLock" in navigator) || document.visibilityState !== "visible") return;
  try{
    lock = await navigator.wakeLock.request("screen");
    lock.addEventListener("release", () => { lock = null; });
    if(!want) release();
  }catch(e){ lock = null; }                       // e.g. low battery: carry on without it
}
function release(){ if(lock){ lock.release().catch(() => {}); lock = null; } }

export function keepAwake(on){ want = on; if(on) take(); else release(); }
document.addEventListener("visibilitychange", take);
