// FlashGames mode. Opened with ?flash=… (src/flash-run.js reads it; the rules are the FlashGames repo's
// docs/PROTOCOL.md), the game skips the title and never reads or writes the save: the run is a throwaway character,
// the day's kit, standing at the first beacon of the day's zone. You fight on through its warden and into the next
// zone until FlashGames' clock runs out. Fall and you rise at the last beacon you reached, the enemies you beat still
// beaten, your rhythm back to ×1 (Last Dance ends the run instead). src/flashrules.js holds the rules and the score;
// this file joins them to the game: main.js, world.js and boss.js call game.flash where a run differs.
import { WEAPONS, ATTACKS, ENEMIES, maxHP } from './data.js';
import { zoneById, buildZone, foeDef, LAST_ZONE } from './zones.js';
import { RULES } from './combat.js';
import { T } from './level.js';
import { audioInit, stopMusic, muffle } from './audio.js';
import { MOD_BY_ID, RunScore, startZone, kit, cloneType, strikeType, phraseFor, deepBoss, timeScale } from './flashrules.js';

const FR = window.FlashRun;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => Math.round(n).toLocaleString('en-US');
const WHITE = Object.fromEntries(Object.entries(ATTACKS).map(([k, a]) => [k, { ...a, color: '#ffffff', rgb: '255,255,255' }]));

/** The antechamber's beacon: the last one before the arena door. */
function anteBeacon(L) { return L.beacons.filter((b) => b.x < L.bossDoor.x).sort((a, b) => b.x - a.x)[0] || L.beacons[L.beacons.length - 1]; }

/** Runs the game as a FlashGames run (main.js calls this instead of showing the title). */
export function startFlash(game) {
  const has = (id) => FR.has(id);
  const mods = FR.mods.map((id) => MOD_BY_ID[id]).filter(Boolean);
  const limitMs = FR.limit * 1000;
  const frac = () => Math.min(1, FR.elapsed() / limitMs);
  const z0 = startZone(FR.rng('zone'), FR.limit);
  const K = kit(z0, FR.rng('kit'), { has });
  const clone = has('clones') ? cloneType(FR.rng('clones')) : null;
  const strike = has('monotone') ? strikeType(FR.rng('monotone'), has('noguard')) : null;
  const score = new RunScore({ coda: has('coda') });
  const slain = new Set();
  const anteOf = new Map();   // zone -> its antechamber beacon id (Warden Rush)
  let maxZone = z0, ended = false, going = false;
  RULES.noBlock = has('noguard');

  // the throwaway character: in memory only (main.js's persist() does nothing in a run)
  const s = game.save;
  Object.assign(s, {
    stats: K.stats, echoes: 0, upgrades: { [K.sword]: K.up }, equipped: K.sword, flasks: K.flasks, flasksMax: K.flasks,
    taken: [], gates: [], bosses: Array.from({ length: z0 - 1 }, (_, i) => i + 1), shade: null, hints: true, hintsRetired: true, deaths: 0, kills: 0,
  });

  const report = () => { if (FR.running() && !ended) FR.score(score.total, score.detail(maxZone)); };
  const scene = () => (game.scene === 'boss' ? game.boss : game.world);

  /* ---------- what world.js, boss.js and main.js ask ---------- */
  const F = {
    mods, score, has,
    get ended() { return ended; },
    /** a zone's level as the day's modifiers set it out (a fresh copy each time a zone is built) */
    level(L, zn) {
      const zid = zn.id;
      if (has('warden')) L.enemies = [];
      if (clone) for (const d of L.enemies) d.type = clone;
      if (has('swarm')) L.enemies = L.enemies.flatMap((d) => { const t = twin(L, d); return t ? [d, t] : [d]; });
      if (has('deep')) for (const d of L.enemies) d.def = foeDef(d.type, zid + 3);
      if (has('vamp')) for (const it of L.items) if (it.kind === 'flask' && !s.taken.includes(it.id)) s.taken.push(it.id);
      anteOf.set(zid, anteBeacon(L).id);
    },
    slain: (zid, id) => slain.has(zid + ':' + id),
    /** a phrase as the day's modifiers play it (One Note, Echo Chamber) */
    phrase: (ph, who, beat) => phraseFor(ph, who, { strike, echo: has('echo'), beat }),
    /** a strike's colours as drawn (Colourless makes them white) */
    look: (type) => (has('mono') ? WHITE[type] : ATTACKS[type]),
    /** damage you take (Glass Edge: any hit kills) */
    damage: (dmg, hp) => (has('glass') ? Math.max(dmg, hp + 1) : dmg),
    /** a power strike lands: its damage (Glass Edge: it kills, or ends the phase), and Bloodthirst's heal */
    powerStrike(dmg, hp) {
      if (has('vamp')) {
        const mh = maxHP(s.stats);
        if (game.scene === 'boss' && game.boss) game.boss.pHP = Math.min(mh, game.boss.pHP + mh * 0.2);
        else if (game.world) game.world.p.hp = Math.min(mh, game.world.p.hp + mh * 0.2);
      }
      return has('glass') ? Math.max(dmg, hp + 1) : dmg;
    },
    /** the zone a warden duel is fought in (Deep End: with a warden three zones on) */
    bossZone: (zn) => (has('deep') ? { ...zn, boss: { ...zn.boss, ...deepBoss(zn.id) } } : zn),
    /** how fast the game runs (Allegro, Accelerando) */
    scale: () => (going && !ended ? timeScale(has, frac()) : 1),
    on(ev, x) {
      if (ended) return;
      const f = frac();
      if (ev === 'answer') score.answer(x);
      else if (ev === 'break') score.brk(f);
      else if (ev === 'kill') { slain.add(game.world.zone.id + ':' + x.d.id); score.kill(x.def.echoes, f); }
      else if (ev === 'phase') score.phase(f);
      else if (ev === 'warden') {
        score.warden(x.id, f);
        if (x.id >= LAST_ZONE) { score.won(FR.timeLeft() / 1000, f); finish('won'); return; }
      } else if (ev === 'died') {
        score.died();
        if (has('onelife')) { finish('dead'); return; }
      } else if (ev === 'cleared') cleared(x);
      else if (ev === 'zone') enterZone(x);
      report();
      draw();
    },
    /** every frame: the beacons you pass, the score chip */
    frame() {
      if (ended || !going) return;
      const w = game.scene === 'world' && game.world;
      if (w && w.p && !w.p.dead && !w.cut) {
        // passing a beacon kindles it and makes it where you rise: a speedrun shouldn't have to stop and rest
        for (const b of w.L.beacons) if (Math.abs(w.p.x - b.x) < 60 && Math.abs(w.p.y - b.y) < 50 && s.beacon !== b.id) { s.beacon = b.id; w.kindle(b); }
      }
      draw();
    },
  };
  game.flash = F;

  /** Crowd Control: a twin a step behind (or ahead), where there is floor for it. */
  function twin(L, d) {
    const tile = (x, y) => { const c = Math.floor(x / T), r = Math.floor(y / T); return c < 0 || c >= L.cols || r < 0 ? 1 : r >= L.rows ? 0 : L.tiles[r * L.cols + c]; };
    const fits = (x) => [x - 10, x, x + 10].every((xx) => tile(xx, d.y - 4) === 0 && tile(xx, d.y - 40) === 0 && tile(xx, d.y + 4) !== 0);
    for (const dx of [-44, 44]) if (fits(d.x + dx)) return { ...d, id: d.id + 't', x: d.x + dx, ...(d.ambush ? { ambush: d.ambush + dx } : {}) };
    return null;
  }

  /** Walked through into a new zone (or sent on by Warden Rush). */
  function enterZone(zid) {
    const w = game.world, b = has('warden') ? w.L.beacons.find((x) => x.id === anteOf.get(zid)) : w.L.beacons[0];
    if (b) { s.beacon = b.id; if (!s.lit.includes(b.id)) s.lit.push(b.id); }
    if (zid > maxZone) { maxZone = zid; score.zone(frac()); }
  }

  /** A warden is down and the duel is over: on through its far door, or (Warden Rush) straight to the next one. */
  function cleared(zn) {
    const w = game.world;
    w.showBanner('SECTOR CLEARED', zn.id < LAST_ZONE ? 'The way on to ' + zoneById(zn.id + 1).name + ' is open' : '', '#ffffff', 2.6);
    if (has('warden') && zn.id < LAST_ZONE) setTimeout(() => { if (!ended && game.scene === 'world') game.changeZone(zn.id + 1, anteBeacon(buildZone(zn.id + 1)).id); }, 1600);
  }

  /** The run is over: 'time' (FlashGames' clock), 'won' (the Conductor fell) or 'dead' (Last Dance). */
  function finish(reason) {
    if (ended) return;
    ended = true;
    game.frozen = true; game.paused = false; game.menus.hide(); muffle(false);
    const sc = scene(); if (sc) { sc.shake = 0; sc.banner = null; sc.grade = null; }   // the final card says it all
    stopMusic();
    const detail = score.detail(maxZone);
    FR.over(score.total, detail, reason);
    draw();
    showFinal(reason, detail);
  }
  FR.onEnd(() => finish('time'));

  /* ---------- on screen ---------- */
  const stage = document.getElementById('stage');
  const layer = document.createElement('div');
  layer.className = 'flash-layer';
  stage.insertBefore(layer, document.getElementById('title'));   // under the pause and beacon menus
  const chip = document.createElement('div');
  chip.className = 'flash-chip';
  chip.innerHTML = '<div class="fc-score">0</div><div class="fc-rhythm"><b>×1</b><i><u></u></i><span class="fc-coda">CODA ×3</span></div>'
    + `<div class="fc-mods">${mods.map((m) => `<span title="${esc(m.text)}">${esc(m.name)}</span>`).join('')}</div>`;
  layer.appendChild(chip);
  const elScore = chip.querySelector('.fc-score'), elR = chip.querySelector('.fc-rhythm b'), elBar = chip.querySelector('.fc-rhythm u'), elCoda = chip.querySelector('.fc-coda');
  let shown = { total: -1, r: -1, k: -1, coda: null };
  function draw() {
    const r = score.rhythm, k = Math.round(score.toNext * 20), coda = score.codaOn(frac()) && !ended;
    if (score.total !== shown.total) { elScore.textContent = num(score.total); if (shown.total >= 0) { chip.classList.remove('gain'); void chip.offsetWidth; chip.classList.add('gain'); } }
    if (r !== shown.r) { elR.textContent = '×' + r; chip.dataset.r = r; }
    if (k !== shown.k) elBar.style.width = k * 5 + '%';
    if (coda !== shown.coda) elCoda.style.display = coda ? '' : 'none';
    shown = { total: score.total, r, k, coda };
  }

  const sw = WEAPONS[K.sword], zn0 = zoneById(z0);
  function intro() {
    const extra = [];
    if (clone) extra.push(`Every enemy is a <b>${esc(ENEMIES[clone].name)}</b>`);
    if (strike) extra.push(`Every strike is a <b class="c-${strike}">${strike}</b>`);
    const el = document.createElement('div');
    el.className = 'flash-intro';
    el.innerHTML = `<div class="fi-card">
      <div class="fi-k">FLASHGAMES · ZONE ${z0} OF ${LAST_ZONE}</div>
      <div class="fi-t">${esc(has('warden') ? zn0.boss.short : zn0.name)}</div>
      <div class="fi-v">Level ${K.level} ${esc(K.build.name)} · <b>${esc(sw.name)}${K.up ? ' +' + K.up : ''}</b> ${esc(sw.cls)} · ${K.flasks ? K.flasks + ' flask' + (K.flasks === 1 ? '' : 's') : 'no flasks'}</div>
      ${extra.length ? `<div class="fi-x">${extra.join(' · ')}</div>` : ''}
      <div class="fi-mods">${mods.map((m) => `<div><b>${esc(m.name)}</b> ${esc(m.text)}</div>`).join('') || '<div>No modifiers today.</div>'}</div>
    </div>`;
    layer.appendChild(el);
    return el;
  }
  function showFinal(reason, detail) {
    layer.querySelector('.flash-intro')?.remove();
    const title = reason === 'won' ? 'THE CIRCUIT IS YOURS' : reason === 'dead' ? 'RUN OVER' : "TIME'S UP";
    const sub = reason === 'won' ? `The Conductor falls · +${num(score.bonus)} for the time left` : reason === 'dead' ? 'Last Dance: one fall ends the run' : 'The dance stops where it stood';
    const row = (k, v) => `<div><span>${k}</span><b>${v}</b></div>`;
    const el = document.createElement('div');
    el.className = 'flash-final';
    el.innerHTML = `<div class="ff-card">
      <div class="ff-t">${title}</div>
      <div class="ff-s">${esc(sub)}</div>
      <div class="ff-score">${num(score.total)}</div>
      <div class="ff-d">${esc(detail)}</div>
      <div class="ff-rows">${row('Zones', z0 === maxZone ? z0 : z0 + ' → ' + maxZone)}${row('Foes beaten', score.kills)}${row('Poise breaks', score.breaks)}${row('Wardens', score.wardens)}${row('Best rhythm', '×' + score.best)}${row('Deaths', score.deaths)}</div>
      <div class="ff-mods">${mods.map((m) => `<span title="${esc(m.text)}">${esc(m.name)}</span>`).join('')}</div>
    </div>`;
    layer.appendChild(el);
  }

  /* ---------- go ---------- */
  audioInit();   // FlashGames' iframe may play sound; if not yet, the first key starts it
  window.addEventListener('keydown', () => audioInit(), { once: true, capture: true });
  if (has('warden')) s.beacon = anteBeacon(buildZone(z0)).id;
  else s.beacon = buildZone(z0).beacons[0].id;
  s.lit = [s.beacon];
  game.frozen = true;
  game.enterWorld();
  game.world.areaName = { s: zn0.name, t0: 0.3 };
  draw();
  const card = intro();
  window.__flash = F;   // (for testing in the browser console)
  FR.ready().then(() => {
    if (ended) return;
    going = true;
    game.frozen = false;
    card.classList.add('out');
    setTimeout(() => card.remove(), 900);
    report();
  });
}
