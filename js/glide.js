// Autoflygning: en rejäl skroll/swipe → boomerangen flyger själv till nästa stopp i lagom tempo.
// Långsam skroll scrubbar fritt som vanligt och stannar där man släpper.
// Farten mäts på själva scrollpositionen, så samma regel gäller hjul, trackpad, touch och tangenter.
//
// Under flygningen låses sidan (overflow: hidden), så gestens efterglid inte drar vidare.
// Då kommer inga scroll-händelser, så nya gester läses direkt från hjul, finger och tangenter:
// en ny gest i samma riktning lägger till ett stopp till, motsatt riktning vänder mot förra stoppet.
// Låset släpps när hjulet/fingret har vilat (`quiet`) efter landningen.
import { SETTINGS } from './settings.js';
import { clamp } from './util.js';

const KEYS = { ArrowDown: 1, PageDown: 1, ' ': 1, ArrowUp: -1, PageUp: -1 };

// tl: tidslinjen, anchorUs: stoppens u (stigande), rawU(): scrollen i skärmhöjder (ej klämd),
// scrollToRaw(u): skrolla dit direkt, blocked(): true när något annat styr scrollen
export function createGlide({ tl, anchorUs, rawU, scrollToRaw, blocked }) {
  const html = document.documentElement;
  let samples = []; // senaste scrollpositionerna [{ t, u }], för att mäta farten
  let pending = null; // mål som ska starta i nästa bildruta (då vet vi bildens läge och fart)
  let fly = null; // pågående flygning
  let x = rawU(); // bildens senaste läge (u)
  let locked = false, lastInput = 0;

  // pågående hjul- och fingergest. used = gesten har redan gett en flygning
  const wheel = { t: 0, a: 0, low: 0, falling: false, sum: 0, used: false };
  const touch = { y: 0, samples: [], used: false };

  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('wheel', onWheel, { passive: true });
  addEventListener('touchstart', onTouchStart, { passive: true });
  addEventListener('touchmove', onTouchMove, { passive: true });
  addEventListener('keydown', onKey);

  // ------------------------------------------------ fri scroll: mät farten
  function onScroll() {
    if (fly || pending !== null || locked || blocked()) { samples = []; return; }
    const G = SETTINGS.glide, now = performance.now(), u = rawU();
    samples.push({ t: now, u });
    while (samples.length > 2 && now - samples[0].t > G.window * 1000) samples.shift();
    const first = samples[0], dt = (now - first.t) / 1000;
    if (dt < 0.016) return; // för kort tid för en pålitlig fart
    const v = (u - first.u) / dt;
    if (Math.abs(v) < G.flickSpeed) return; // långsamt: vanlig scrub
    // utgå från var gesten började, så en snabb gest inte hinner förbi stoppet den borde landa på
    const target = nextAnchor(first.u, Math.sign(v));
    if (target !== null) { pending = target; lock(); }
  }

  // ------------------------------------------------ låst: läs gesterna direkt
  // Hjul: trackpadens efterglid är en lång rad allt mindre steg. En ny gest syns som en paus,
  // eller som att stegen plötsligt växer igen efter att ha minskat.
  function onWheel(e) {
    const G = SETTINGS.glide, now = performance.now();
    const a = Math.abs(e.deltaY);
    const fresh = now - wheel.t > G.gap * 1000 || (wheel.falling && a > wheel.low * G.rise && a > G.minDelta);
    if (fresh) Object.assign(wheel, { low: a, falling: false, sum: 0, used: false });
    else if (a < wheel.a) { wheel.falling = true; wheel.low = Math.min(wheel.low, a); }
    wheel.t = now; wheel.a = a;
    lastInput = now;
    if (!locked || wheel.used || blocked()) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1; // rader/sidor → px
    wheel.sum += (e.deltaY * unit) / innerHeight;
    if (Math.abs(wheel.sum) < G.stackDistance) return;
    wheel.used = true;
    push(Math.sign(wheel.sum));
  }

  function onTouchStart(e) {
    lastInput = performance.now();
    touch.y = e.touches[0].clientY;
    touch.samples = [];
    touch.used = false;
  }

  function onTouchMove(e) {
    const G = SETTINGS.glide, now = performance.now();
    lastInput = now;
    if (!locked || touch.used || blocked()) return;
    touch.samples.push({ t: now, y: e.touches[0].clientY });
    while (touch.samples.length > 2 && now - touch.samples[0].t > G.window * 1000) touch.samples.shift();
    const first = touch.samples[0], last = touch.samples[touch.samples.length - 1], dt = (now - first.t) / 1000;
    if (dt < 0.016) return;
    const v = (first.y - last.y) / innerHeight / dt; // fingret uppåt = skroll nedåt
    if (Math.abs(v) < G.flickSpeed) return;
    touch.used = true;
    push(Math.sign(v));
  }

  // Tangenter: varje nedtryckning (inte autorepetition) är en gest
  function onKey(e) {
    lastInput = performance.now();
    const dir = KEYS[e.key] && (e.key === ' ' && e.shiftKey ? -1 : KEYS[e.key]);
    if (!locked || !dir || blocked() || e.repeat || e.target.closest?.('input, textarea, select, button, [contenteditable], dialog')) return;
    e.preventDefault();
    push(dir);
  }

  // Ny gest under låset: samma riktning = ett stopp längre, annars nästa stopp från där bilden är nu.
  // Ett stopp längre går bara när flygningen bromsar in (`stackFrom`), så man inte råkar hoppa över
  // ett stopp med gestens början. Gesten är förbrukad ändå, så dess efterglid inte stackar senare.
  function push(dir) {
    const goal = pending ?? fly?.p1;
    const ahead = goal !== undefined && Math.sign(goal - x) === dir;
    const progress = fly ? (performance.now() - fly.t0) / (fly.dur * 1000) : 0;
    if (ahead && (pending !== null || progress < SETTINGS.glide.stackFrom)) return;
    const target = nextAnchor(ahead ? goal : x, dir);
    if (target !== null) pending = target;
  }

  function nextAnchor(origin, dir) {
    const E = SETTINGS.glide.margin;
    if (origin > tl.total + 1) return null; // längre ner i #info: vanlig skroll
    if (dir > 0) return anchorUs.find(a => a > origin + E) ?? null; // förbi slutbilden: vanlig skroll till #info
    for (let i = anchorUs.length - 1; i >= 0; i--) if (anchorUs[i] < origin - E) return anchorUs[i];
    return null;
  }

  // "Flygtid" w: som u, men hållen vid stoppen väger bara `holdWeight`. Där står bilden still, så annars
  // börjar autoflygningen med en paus och landar med en till. Scrollens längder ändras inte,
  // så långsam skroll har kvar sin zon vid stoppen.
  const weight = s => (s.type === 'hold' ? SETTINGS.glide.holdWeight : 1);
  const weightAt = u => weight(tl.segs.find(s => u < s.start + s.len) ?? tl.segs[tl.segs.length - 1]);
  function toW(u) {
    let w = Math.min(0, u) + Math.max(0, u - tl.total);
    for (const s of tl.segs) w += clamp(u - s.start, 0, s.len) * weight(s);
    return w;
  }
  function toU(w) {
    if (w < 0) return w;
    for (const s of tl.segs) {
      const k = weight(s), len = s.len * k;
      if (w <= len) return s.start + (k ? w / k : 0);
      w -= len;
    }
    return tl.total + w;
  }

  // Tempo efter sträckan i flygtid, men inflygningen och tillbakaflygningen får alltid minst `skyMin`
  function duration(from, to) {
    const G = SETTINGS.glide, lo = Math.min(from, to), hi = Math.max(from, to);
    const sky = tl.segs.some(s => (s.type === 'return' || (s.type === 'flight' && s.from < 0)) && s.start < hi && s.start + s.len > lo);
    return clamp(Math.abs(toW(to) - toW(from)) * G.secondsPerScreen, sky ? G.skyMin : G.min, G.max);
  }

  // Snäppet (långsam skroll) stängs av medan vi styr scrollen, annars drar snäpp-punkterna i den
  function lock() {
    locked = true;
    wheel.used = touch.used = true; // gesten som startade flygningen är förbrukad
    html.style.overflow = 'hidden';
    html.style.scrollSnapType = 'none';
  }

  function unlock() {
    locked = false;
    samples = [];
    html.style.overflow = '';
    html.style.scrollSnapType = '';
  }

  // Anropas i varje bildruta från main.js. Styr fjädern direkt under flygningen. Ger true medan den flyger.
  function step(now, spring) {
    x = spring.x;
    if (pending !== null) {
      // kurvan räknas i flygtid (w), målet sparas i u
      const p1 = pending, dur = duration(spring.x, p1), w0 = toW(spring.x), w1 = toW(p1);
      // startfart = bildens fart, så det inte hackar när en gest tar över eller vänder (då bromsar den mjukt
      // och svänger om). Taket gör att den aldrig skjuter förbi målet och bara backar en liten bit.
      const d = Math.abs(w1 - w0), dir = Math.sign(w1 - w0), back = SETTINGS.glide.turnBack;
      const m0 = dir * clamp(dir * spring.v * weightAt(spring.x) * dur, -back * d, d);
      fly = { w0, w1, p1, m0, dur, t0: now };
      pending = null;
    }
    if (!fly) {
      if (locked && now - lastInput > SETTINGS.glide.quiet * 1000) unlock();
      return false;
    }
    // Hermite-kurva: startar i bildens fart, landar mjukt med fart 0
    const { w0, w1, m0, dur } = fly, t = clamp((now - fly.t0) / (dur * 1000));
    const t2 = t * t, t3 = t2 * t;
    const w = (2 * t3 - 3 * t2 + 1) * w0 + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * w1;
    const vw = ((6 * t2 - 6 * t) * w0 + (3 * t2 - 4 * t + 1) * m0 + (6 * t - 6 * t2) * w1) / dur;
    spring.x = t >= 1 ? fly.p1 : toU(w); // exakt på stoppet när den landar
    spring.v = vw / (weightAt(spring.x) || 1);
    x = spring.x;
    scrollToRaw(x);
    if (t >= 1) { fly = null; spring.v = 0; lastInput = Math.max(lastInput, now); }
    return true;
  }

  return {
    step,
    // flyg till ett visst u (platslistan)
    to(u) { pending = u; lock(); },
    // något annat tar över scrollen (t.ex. "Hoppa till info" eller reducerad rörelse)
    cancel() { if (fly || pending !== null || locked) { fly = null; pending = null; unlock(); } },
  };
}
