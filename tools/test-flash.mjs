// The FlashGames mode's rules (src/flashrules.js): flash.json matches the modifier list, every day's start and kit is
// valid, every modifier's phrases can still be answered, and the score only goes up.
//   node tools/test-flash.mjs           (part of npm test)
//   node tools/test-flash.mjs --write   rewrites flash.json from src/flashrules.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLASH_MODS, flashJson, RunScore, startZone, kit, swordsAt, BUILDS, cloneType, strikeType, phraseFor, deepBoss, timeScale, RHYTHM_STEP, RHYTHM_MAX } from '../src/flashrules.js';
import { Conductor, RULES, parsePhrase, survivable } from '../src/combat.js';
import { ENEMIES, WEAPONS, MIN_GAP, levelOf } from '../src/data.js';
import { ZONES, foeDef } from '../src/zones.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let fails = 0;
const fail = (msg) => { fails++; if (fails <= 20) console.error('FAIL ' + msg); };
const ok = (c, msg) => { if (!c) fail(msg); };
/** the FlashRun SDK's seeded stream (mulberry32), so the days here are the days in the game */
const rngOf = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

// flash.json is written from the list
const file = path.join(root, 'flash.json'), want = JSON.stringify(flashJson(), null, 2) + '\n';
if (process.argv.includes('--write')) { fs.writeFileSync(file, want); console.log('wrote flash.json'); }
ok(fs.existsSync(file) && fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') === want, 'flash.json is not what src/flashrules.js says: run node tools/test-flash.mjs --write');
const J = flashJson();
ok(J.v === 1 && J.id === 'cadence' && J.pick[0] === 2 && J.pick[1] === 3 && J.maxScore > 0, 'flash.json header');
for (const k of ['goal', 'scoring']) ok(!/15|minute/i.test(J[k]), k + ' names a run length: ' + J[k]);
ok(FLASH_MODS.length >= 12 && FLASH_MODS.length <= 16, FLASH_MODS.length + ' modifiers');
const ids = new Set(FLASH_MODS.map((m) => m.id));
ok(ids.size === FLASH_MODS.length, 'modifier ids repeat');
for (const m of FLASH_MODS) {
  ok(/^[a-z]+$/.test(m.id) && m.name && m.text && m.text.length < 140, 'modifier ' + m.id);
  for (const x of m.excludes || []) {
    ok(ids.has(x), m.id + ' excludes unknown ' + x);
    ok((FLASH_MODS.find((o) => o.id === x).excludes || []).includes(m.id), m.id + ' excludes ' + x + ' but not the other way round');
  }
}
// the SDK is copied in unchanged (checked when the FlashGames repo sits beside this one)
const sdk = path.join(root, '..', 'FlashGames', 'sdk', 'flash-run.js');
if (fs.existsSync(sdk)) ok(fs.readFileSync(sdk, 'utf8') === fs.readFileSync(path.join(root, 'src', 'flash-run.js'), 'utf8'), 'src/flash-run.js differs from FlashGames sdk/flash-run.js');

// the day's start: the zone and the kit
for (const limit of [900, 300, 60]) {
  const top = limit >= 600 ? 9 : 11, seen = new Set();
  for (let seed = 1; seed < 3000; seed++) { const z = startZone(rngOf(seed), limit); ok(z >= 1 && z <= top, `start zone ${z} for ${limit} s`); seen.add(z); }
  ok(seen.size === top, `${limit} s runs start in only ${seen.size} zones`);
  ok(startZone(rngOf(42), limit) === startZone(rngOf(42), limit), 'start zone not the same for the same seed');
}
const has = (list) => (id) => list.includes(id);
for (const z of ZONES.map((x) => x.id)) {
  const builds = new Set();
  for (let seed = 1; seed < 200; seed++) {
    const K = kit(z, rngOf(seed), { has: has([]) });
    builds.add(K.build.id);
    ok(WEAPONS[K.sword] && swordsAt(z).includes(K.sword) && WEAPONS[K.sword].weight === K.build.weight, `zone ${z}: sword ${K.sword} for a ${K.build.name}`);
    ok(levelOf(K.stats) === K.level && K.level === 1 + 4 * (z - 1), `zone ${z}: level ${K.level} vs stats ${JSON.stringify(K.stats)}`);
    ok(K.up >= 0 && K.up <= 5 && K.flasks >= 2 && K.flasks <= 4, `zone ${z}: +${K.up}, ${K.flasks} flasks`);
    ok(kit(z, rngOf(seed), { has: has(['vamp']) }).flasks === 0, 'Bloodthirst still has flasks');
  }
  ok(builds.size === BUILDS.length, `zone ${z}: only ${[...builds]}`);
  const D = deepBoss(z), B = ZONES[z - 1].boss;
  ok(D.hp >= B.hp && D.poise >= B.poise && D.dmg >= B.dmg && D.phases.length >= 3 && D.leads.length === D.phases.length, `zone ${z}: Deep End warden`);
}
for (let seed = 1; seed < 100; seed++) {
  ok(ENEMIES[cloneType(rngOf(seed))], 'clone type');
  ok(['slash', 'slam'].includes(strikeType(rngOf(seed), true)), 'One Note with No Guard picked a sweep');
}

// every phrase, as each modifier plays it, can be answered: alone, and when the conductor fits it beside another
const LET = { slash: /[YPyp]/, sweep: /[RPrp]/, slam: /[RYry]/ };
const bossPhrases = ZONES.flatMap((z) => z.boss.phases.flatMap((p) => p.phrases.map((s) => [s, p.beat])));
const deepTypes = (z) => Object.keys(ENEMIES).map((t) => foeDef(t, z));
let planned = 0;
for (const noBlock of [false, true]) {
  RULES.noBlock = noBlock;
  for (const strike of [null, 'slash', 'sweep', 'slam']) {
    if (noBlock && strike === 'sweep') continue;   // strikeType never picks it then
    for (const echo of [false, true]) {
      const o = (beat) => ({ strike, echo, beat });
      const label = `${noBlock ? 'No Guard ' : ''}${strike ? 'One Note ' + strike + ' ' : ''}${echo ? 'Echo Chamber' : ''}`;
      for (const zz of [1, 6, 12, 15]) {
        for (const def of deepTypes(zz)) {
          for (const ph of def.phrases) {
            const s = phraseFor(ph, 'enemy', o(def.beat));
            if (strike) ok(!LET[strike].test(s), `${label}: ${ph} -> ${s}`);
            if (echo && !strike) ok(s === ph || s.replace(/[ryp]/g, '').length === ph.replace(/[ryp]/g, '').length, `${label}: ${ph} -> ${s}`);
            const c = new Conductor(), notes = c.plan({}, s, def.beat, 1, 0, { maxShift: 0.6 });
            ok(notes, `${label}: zone ${zz} ${def.name} can't play ${s}`);
            if (notes) { planned++; ok(survivable(notes.map((n) => ({ type: n.type, time: n.time }))), `${label}: ${s} planned unanswerable`); }
          }
        }
      }
      for (const [ph, beat] of bossPhrases) {
        const s = phraseFor(ph, 'warden', o(beat));
        ok(s.length === ph.length, `${label}: a warden's phrase grew: ${ph} -> ${s}`);
        const notes = new Conductor().plan({}, s, beat, 1, 0, { maxShift: 0.6 });
        ok(notes, `${label}: a warden can't play ${s}`);
        if (notes) planned++;
      }
      // two attackers at once: whatever the conductor agrees to stays answerable, with no two strikes too close
      const r = rngOf(7 + (noBlock ? 100 : 0) + (echo ? 10 : 0));
      const pickOf = (a) => a[Math.floor(r() * a.length)];
      for (let round = 0; round < 300; round++) {
        const c = new Conductor(), A = { a: 1 }, B = { b: 1 };
        const da = pickOf(deepTypes(pickOf([1, 12]))), db = pickOf(deepTypes(pickOf([1, 12])));
        const short = (d) => { const f = d.phrases.filter((x) => x.replace(/-/g, '').length <= 2); return f.length ? f : d.phrases; };   // as world.js picks with two on
        let t = 0;
        for (let k = 0; k < 6; k++) {
          c.plan(A, phraseFor(pickOf(short(da)), 'enemy', o(da.beat)), da.beat, t + 1.5, t, { maxShift: 1.4 });
          c.plan(B, phraseFor(pickOf(short(db)), 'enemy', o(db.beat)), db.beat, t + 1.5 + r(), t, { maxShift: 1.4 });
          t += 1 + r();
        }
        const all = [...c.notes].sort((x, y) => x.time - y.time);
        for (let i = 1; i < all.length; i++) ok(all[i].time - all[i - 1].time >= MIN_GAP - 1e-6, `${label}: two strikes ${(all[i].time - all[i - 1].time).toFixed(3)} s apart`);
        ok(survivable(all.map((n) => ({ type: n.type, time: n.time }))), `${label}: two attackers' strikes can't all be answered`);
      }
    }
  }
}
RULES.noBlock = false;
// No Guard knows a block is gone: two fast sweeps need one
RULES.noBlock = true;
ok(!survivable(parsePhrase('Yy', 0.5).map((x) => ({ type: x.type, time: x.dt }))), 'No Guard: two fast sweeps answered without a block');
ok(survivable(parsePhrase('RrPp', 0.5).map((x) => ({ type: x.type, time: x.dt }))), 'No Guard: slashes and slams can be ducked and stepped');
RULES.noBlock = false;
ok(survivable(parsePhrase('Yy', 0.5).map((x) => ({ type: x.type, time: x.dt }))), 'jump then block two fast sweeps');
ok(phraseFor('RY', 'counter', { echo: true }) === 'RY' && phraseFor('RY', 'warden', { echo: true }) === 'RY' && phraseFor('RY', 'enemy', { echo: true, beat: 0.5 }) === 'RrYy', 'Echo Chamber: only enemies echo');
ok(phraseFor('RyP-p', 'warden', { strike: 'slam' }) === 'PpP-p', 'One Note keeps the rhythm');

// the score: rhythm steps, Coda, and it never goes down
{
  const S = new RunScore();
  ok(S.rhythm === 1, 'rhythm starts at ×1');
  for (let i = 0; i < RHYTHM_STEP / 2; i++) S.answer('perfect');
  ok(S.rhythm === 2, `${RHYTHM_STEP / 2} perfect answers: ×${S.rhythm}`);
  for (let i = 0; i < RHYTHM_STEP; i++) S.answer('good');
  ok(S.rhythm === 3, `then ${RHYTHM_STEP} good ones: ×${S.rhythm}`);
  for (let i = 0; i < 200; i++) S.answer('perfect');
  ok(S.rhythm === RHYTHM_MAX && S.toNext === 1, 'rhythm tops out');
  ok(S.kill(100, 0.1) === 100 * RHYTHM_MAX, 'a kill at the top rhythm');
  S.answer('miss');
  ok(S.rhythm === 1 && S.best === RHYTHM_MAX, 'a hit resets the rhythm, the best is kept');
  ok(S.brk(0.5) === 50 && S.phase(0.5) === 300 && S.warden(3, 0.5) === 3500 && S.zone(0.5) === 1000, 'points');
  for (let i = 0; i < 30; i++) S.answer('perfect');
  ok(S.warden(3, 0.5) === 3500 && S.zone(0.5) === 1000, 'progress is not multiplied by rhythm');
  S.died();
  ok(S.rhythm === 1 && S.deaths === 1, 'a death resets the rhythm');
  ok(S.won(123.7, 0.9) === 2460, 'time bonus');
  const C = new RunScore({ coda: true });
  ok(C.brk(0.79) === 50 && C.brk(0.8) === 150 && C.zone(0.95) === 3000, 'Coda triples the last fifth');
  const R = new RunScore({ coda: true }), r = rngOf(3);
  let last = 0;
  for (let i = 0; i < 5000; i++) {
    const k = r(), f = i / 5000;
    if (k < 0.5) R.answer(['perfect', 'good', 'miss'][Math.floor(r() * 3)]);
    else if (k < 0.7) R.brk(f); else if (k < 0.85) R.kill(Math.round(r() * 900), f); else if (k < 0.9) R.phase(f);
    else if (k < 0.93) R.warden(1 + Math.floor(r() * 12), f); else if (k < 0.96) R.zone(f); else R.died();
    ok(R.total >= last && Number.isInteger(R.total), 'the score went down or is not whole');
    last = R.total;
  }
  ok(R.total < J.maxScore, 'a busy run passes maxScore');
  ok(R.detail(12).length <= 120 && R.detail(4).startsWith('Zone 4 · '), 'detail: ' + R.detail(12));
}
ok(timeScale(has(['turbo']), 0.5) === 1.4 && timeScale(has([]), 0.5) === 1, 'Allegro');
ok(timeScale(has(['accel']), 0) === 1 && Math.abs(timeScale(has(['accel']), 1) - 1.6) < 1e-9 && timeScale(has(['accel']), 2) === timeScale(has(['accel']), 1), 'Accelerando follows the clock');

if (fails) { console.log(fails + ' failures'); process.exitCode = 1; } else console.log(`flash: ok (${FLASH_MODS.length} modifiers, ${planned} phrases planned)`);
