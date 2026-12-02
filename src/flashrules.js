// FlashGames rules for Cadence: the modifiers, where the day's run starts and with what kit, how modifiers change the
// phrases, and the score. No DOM here, so tools/test-flash.mjs runs it in node; src/flash.js joins it to the game.
import { WEAPONS, ENEMIES, STAT_ORDER, BASE_STAT } from './data.js';
import { ZONES, LAST_ZONE } from './zones.js';
import { parsePhrase, survivable } from './combat.js';

/** The modifiers. flash.json is written from this list (node tools/test-flash.mjs --write; the test checks they match).
 *  Keep ids stable once live: old days' plans refer to them. */
export const FLASH_MODS = [
  { id: 'glass', name: 'Glass Edge', text: 'Any hit kills you. Your power strikes kill anything, and end a warden\'s phase in one blow.', excludes: ['onelife', 'perfect', 'vamp'] },
  { id: 'onelife', name: 'Last Dance', text: 'One life: fall once and the run is over.', excludes: ['glass'] },
  { id: 'turbo', name: 'Allegro', text: 'The whole game runs 40% faster: you, every enemy and every warden.', excludes: ['accel'] },
  { id: 'accel', name: 'Accelerando', text: 'The tempo climbs with the clock: by the end everything runs 60% faster.', excludes: ['turbo'] },
  { id: 'sight', name: 'Sight Reading', text: 'No pips and no flying blades: read each strike from the colour of the blade as it winds up.', excludes: ['mono'] },
  { id: 'mono', name: 'Colourless', text: 'Every pip and every blade is white: you see when a strike lands, not what it is. Block, or read the swing.', excludes: ['sight', 'monotone', 'noguard'] },
  { id: 'monotone', name: 'One Note', text: 'Every enemy and warden throws one kind of strike all run, picked by the day.', excludes: ['mono'] },
  { id: 'noguard', name: 'No Guard', text: 'You can\'t block. Duck, jump and step through everything.', excludes: ['mono'] },
  { id: 'perfect', name: 'Perfectionist', text: 'Only perfect answers count: an early or late one lets half the strike through.', excludes: ['glass'] },
  { id: 'echo', name: 'Echo Chamber', text: 'Every enemy strike comes twice, its echo half a beat behind.', excludes: ['warden'] },
  { id: 'swarm', name: 'Crowd Control', text: 'Twice the enemies: each one brings a twin.', excludes: ['warden'] },
  { id: 'clones', name: 'Clone Army', text: 'Every enemy is the same kind, picked by the day.', excludes: ['warden'] },
  { id: 'deep', name: 'Deep End', text: 'Enemies and wardens fight as if three zones further on, and score like it.' },
  { id: 'vamp', name: 'Bloodthirst', text: 'No flasks. Every power strike heals a fifth of your health.', excludes: ['glass'] },
  { id: 'coda', name: 'Coda', text: 'Everything you score in the last fifth of the run counts triple.' },
  { id: 'warden', name: 'Warden Rush', text: 'Only wardens: start at a warden\'s door, and each one you beat sends you straight to the next.', excludes: ['echo', 'swarm', 'clones'] },
];
export const MOD_BY_ID = Object.fromEntries(FLASH_MODS.map((m) => [m.id, m]));

/* ---------- the score ---------- */
export const PTS = { brk: 50, phase: 300, warden: 2000, wardenPerZone: 500, zone: 1000, perSecond: 20 };
/** Rhythm: perfect answers count 2, good ones 1; every RHYTHM_STEP of them in a row is one step up, to ×RHYTHM_MAX. */
export const RHYTHM_STEP = 12, RHYTHM_MAX = 5;

export function flashJson() {
  return {
    v: 1,
    id: 'cadence',
    name: 'Cadence',
    tagline: 'A neon 2D souls-like where every enemy fights to its own rhythm',
    goal: 'Start in the day\'s zone with the day\'s sword and fight on, through its warden and into the next zone, as far as you can before time runs out. Fall and you rise at your last beacon.',
    scoring: `Each enemy beaten scores its echoes, each poise break ${PTS.brk} and each warden phase ${PTS.phase}, all times your rhythm: ×1 to ×${RHYTHM_MAX}, a step up for every ${RHYTHM_STEP / 2} perfect answers in a row (good ones count half), back to ×1 when you are hit. Each warden beaten ${num(PTS.warden)} + ${PTS.wardenPerZone} × its zone, each new zone ${num(PTS.zone)}. Beat the Conductor: +${PTS.perSecond} per second left.`,
    maxScore: 5000000,
    pick: [2, 3],
    modifiers: FLASH_MODS,
  };
}
const num = (n) => Math.round(n).toLocaleString('en-US');

/** The run's score as it builds. `frac` is how far through the run (0..1), for Coda. */
export class RunScore {
  constructor(o = {}) {
    this.coda = !!o.coda;
    this.total = 0; this.streak = 0; this.best = 1;
    this.kills = 0; this.breaks = 0; this.phases = 0; this.wardens = 0; this.zones = 0; this.deaths = 0; this.bonus = 0;
  }
  get rhythm() { return Math.min(RHYTHM_MAX, 1 + Math.floor(this.streak / RHYTHM_STEP)); }
  /** 0..1 of the way to the next step of rhythm (1 at the top). */
  get toNext() { return this.rhythm >= RHYTHM_MAX ? 1 : (this.streak % RHYTHM_STEP) / RHYTHM_STEP; }
  codaOn(frac) { return this.coda && frac >= 0.8; }
  gain(points, styled, frac) {
    const n = Math.round(points * (styled ? this.rhythm : 1) * (this.codaOn(frac) ? 3 : 1));
    this.total += n;
    return n;
  }
  /** An answer to a strike: 'perfect', 'good' or 'miss' (a hit). */
  answer(result) {
    if (result === 'miss') this.streak = 0;
    else if (result === 'perfect') this.streak += 2;
    else if (result === 'good') this.streak += 1;
    this.best = Math.max(this.best, this.rhythm);
  }
  kill(echoes, frac) { this.kills++; return this.gain(echoes, true, frac); }
  brk(frac) { this.breaks++; return this.gain(PTS.brk, true, frac); }
  phase(frac) { this.phases++; return this.gain(PTS.phase, true, frac); }
  warden(zone, frac) { this.wardens++; return this.gain(PTS.warden + PTS.wardenPerZone * zone, false, frac); }
  zone(frac) { this.zones++; return this.gain(PTS.zone, false, frac); }
  died() { this.deaths++; this.streak = 0; }
  won(secsLeft, frac) { this.bonus = this.gain(PTS.perSecond * Math.max(0, Math.floor(secsLeft)), false, frac); return this.bonus; }
  /** The line under the score: "Zone 4 · 23 foes · 31 breaks · 1 warden · 2 deaths". */
  detail(zone) {
    const s = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
    return [`Zone ${zone}`, s(this.kills, 'foe'), s(this.breaks, 'break'), s(this.wardens, 'warden')].concat(this.deaths ? [s(this.deaths, 'death')] : []).join(' · ');
  }
}

/* ---------- the day's start ---------- */
/** The zone the run starts in, from the seed: early enough that a long run has room to cross a few zones. */
export function startZone(rng, limit) {
  const top = limit >= 600 ? 9 : 11;
  return 1 + Math.floor(rng() * top);
}

/** The swords you would have by the start of zone z: the four of the Verdant Circuit and one from each warden before. */
export function swordsAt(z) {
  const out = ['arming', 'monolith', 'fangs', 'nightedge'];
  for (const zz of ZONES) if (zz.id < z) out.push(zz.boss.reward);
  return out;
}

/** Three builds; each takes the newest sword of its weight. w: how its level points are shared out. */
export const BUILDS = [
  { id: 'knight', name: 'Knight', weight: 'Medium', w: { vit: 3, guard: 2, str: 2.5, fin: 2.5, focus: 0 } },
  { id: 'brute', name: 'Brute', weight: 'Heavy', w: { vit: 3.5, guard: 2, str: 4.5, fin: 0, focus: 0 } },
  { id: 'duelist', name: 'Duelist', weight: 'Light', w: { vit: 2.5, guard: 0, str: 0, fin: 4.5, focus: 3 } },
];

/**
 * The day's character for a run starting in zone z: about the level, sword and reforging a player would have there.
 * rng: a seeded random function. mods: { has(id) }.
 */
export function kit(z, rng, mods) {
  const build = BUILDS[Math.floor(rng() * BUILDS.length)];
  const i = z - 1, points = 4 * i, level = 1 + points;
  // share the points by weight, largest remainders first
  const tot = STAT_ORDER.reduce((a, k) => a + build.w[k], 0);
  const raw = STAT_ORDER.map((k) => ({ k, v: (points * build.w[k]) / tot }));
  const stats = {};
  let left = points;
  for (const r of raw) { stats[r.k] = BASE_STAT + Math.floor(r.v); left -= Math.floor(r.v); }
  raw.sort((a, b) => (b.v % 1) - (a.v % 1));
  for (let j = 0; j < left; j++) stats[raw[j % raw.length].k]++;
  // the newest sword of the build's weight: each warden's blade beats the one before it in its class
  const sword = swordsAt(z).filter((id) => WEAPONS[id].weight === build.weight).pop();
  const up = Math.min(5, Math.floor(i / 2));
  const flasks = mods && mods.has('vamp') ? 0 : Math.min(4, 2 + Math.floor(i / 5));
  return { build, level, stats, sword, up, flasks };
}

/** Clone Army: the day's enemy, from every kind there is. */
export const cloneType = (rng) => { const keys = Object.keys(ENEMIES); return keys[Math.floor(rng() * keys.length)]; };
/** One Note: the day's strike. Without a guard, sweeps can't always be answered alone, so it's a slash or a slam. */
export const strikeType = (rng, noGuard) => { const t = noGuard ? ['slash', 'slam'] : ['slash', 'sweep', 'slam']; return t[Math.floor(rng() * t.length)]; };
const LETTER_OF = { slash: 'R', sweep: 'Y', slam: 'P' };

/**
 * A phrase as the day's modifiers play it. who: 'enemy' (a phrase in the side view), 'counter' or 'warden'.
 * o: { strike: One Note's type or null, echo: bool, beat }.
 * One Note turns every strike into the day's; Echo Chamber gives every enemy strike on the beat an echo half a beat
 * behind ("RY" -> "RrYy"), unless that can't be answered, when it keeps the phrase as it was.
 */
export function phraseFor(s, who, o) {
  let out = s;
  if (o.strike) { const L = LETTER_OF[o.strike]; out = out.replace(/[RYP]/g, L).replace(/[ryp]/g, L.toLowerCase()); }
  if (o.echo && who === 'enemy') {
    const e = out.replace(/[RYP]/g, (c) => c + c.toLowerCase());
    if (survivable(parsePhrase(e, o.beat || 0.42).map((x) => ({ type: x.type, time: x.dt })))) out = e;
  }
  return out;
}

/** Deep End: a warden with the numbers and phases of the one three zones on (past the Conductor, harder still). */
export function deepBoss(z) {
  const d = z + 3, src = ZONES[Math.min(LAST_ZONE, d) - 1].boss, k = 1 + 0.1 * Math.max(0, d - LAST_ZONE);
  return { hp: Math.round(src.hp * k), poise: Math.round(src.poise * k), dmg: Math.round(src.dmg * k), slamDmg: Math.round(src.slamDmg * k), phases: src.phases, leads: src.leads };
}

/** Allegro and Accelerando: how fast the game runs, `frac` of the way through the run. */
export function timeScale(has, frac) {
  if (has('turbo')) return 1.4;
  if (has('accel')) return 1 + 0.6 * Math.max(0, Math.min(1, frac));
  return 1;
}
