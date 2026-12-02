// main.js — boot, game loop, collisions, wave flow, input.
// One job: turn the modules into a playable game, and stage screenshots on demand.

import { freshState, MOTHS, groveForWave, bossForWave } from './state.js';
import { buildQueue, nextWaveLabel } from './waves.js';
import { spawnEnemy, spawnBoss, stepEnemy } from './enemies.js';
import { freshMoth, stepMoth, fireBolts } from './moth.js';
import { drawScene, loadImages } from './scene.js';
import { buildHud, updateHud, logEvent, showBanner, hideBanner, showGraze } from './hud.js';
import { ensureAudio, setMuted, sfx, startDrone } from './audio.js';
import { stageShot } from './shots.js';

const canvas = document.getElementById('scene');
const ctx = canvas.getContext('2d');
let W = 1280, H = 640;

const params = new URLSearchParams(location.search);
const shot = params.get('shot');

const state = freshState();
state.mothDef = MOTHS[0];
state.spread = 3;
state.groveName = groveForWave(1).name;
state.boss = null; state.bossName = ''; state.bossHp = 0; state.bossMax = 0;
state.bullets = [];

const g = {
  state, images: {}, grove: groveForWave(1), wisp: false,
  moth: freshMoth(W, H), enemies: [], bullets: state.bullets,
  petals: [], floats: [], parts: [],
  banner: null, grazeFlash: false,
};
state.bullets = g.bullets;

const keys = new Set();
let spawnQueue = [];
let spawnT = 0;
let petalT = 6;
let lastTs = 0;
let elapsed = 0;

function resize() {
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = W; canvas.height = H;
}
window.addEventListener('resize', resize);
resize();

/** Start a wave: queue, HUD, grove, banner. */
function startWave(n) {
  state.wave = n;
  state.waveKills = 0; state.waveHitsTaken = 0; state.petalsThisWave = 0;
  const { queue, comp, boss } = buildQueue(n);
  spawnQueue = queue;
  state.waveTotal = comp.total + (boss ? 1 : 0);
  state.waveLeft = state.waveTotal;
  state.waveKills = 0;
  spawnT = 0.8;
  g.grove = groveForWave(n);
  state.groveName = g.grove.name;
  document.getElementById('hud-nextwave').innerHTML = nextWaveLabel(n + 1);
  if (boss) {
    state.boss = boss.name; state.bossName = boss.name;
    state.bossHp = boss.hp; state.bossMax = boss.hp;
    if (state.phase === 'play') showBanner(`BOSS: ${boss.name.toUpperCase()}`, `${boss.hp.toLocaleString()} HP · ${boss.pattern} pattern · fel it for +1,000`, 2600);
    sfx.boss();
  } else if (state.phase === 'play') {
    showBanner(`WAVE ${n}`, `${g.grove.name} · ${state.waveTotal} foes · feed the lantern`, 2000);
  }
  logEvent(state, `<b>WAVE ${n}</b> begins — ${g.grove.name}`);
}

/** Score a kill: combo, points, bestiary, particles, sound. */
function killEnemy(e, idx) {
  state.combo += 1;
  state.comboTimer = 3;
  const pts = e.score + state.combo * 5;
  state.score += pts;
  state.kills += 1; state.waveKills += 1;
  state.waveLeft = Math.max(0, state.waveLeft - 1);
  state.bestiary[e.kind === 'boss' ? 'boss' : e.kind] = (state.bestiary[e.kind === 'boss' ? 'boss' : e.kind] || 0) + 1;
  g.floats.push({ x: e.x, y: e.y - 20, txt: `+${pts}`, color: '#f5c542', life: 1, max: 1 });
  for (let i = 0; i < 8; i++) {
    g.parts.push({ x: e.x, y: e.y, r: 2 + Math.random() * 2, color: e.color || '#ffd76a', life: 0.7, max: 0.7, vx: (Math.random() - 0.5) * 160, vy: (Math.random() - 0.5) * 160 });
  }
  if (e.kind === 'boss') {
    state.score += 1000;
    state.boss = null;
    logEvent(state, `<span class="g">BOSS DOWN</span> — <b>${e.name}</b> felled · <b>+1,000</b>`);
    showBanner('BOSS FELLED', `${e.name} is ash · +1,000 · the grove breathes`, 2400);
    sfx.clear();
  } else {
    logEvent(state, `${e.kind === 'boss' ? 'BOSS' : (e.elite ? 'ELITE ' : '')}${e.kind} down · <b>+${pts}</b>`);
    sfx.down();
  }
  g.enemies.splice(idx, 1);
}

/** Lose a life. `why` is shown in the log and the banner. */
function loseLife(why) {
  if (g.moth.invuln > 0 || state.phase !== 'play') return;
  state.lives -= 1;
  state.combo = 0;
  state.waveHitsTaken += 1;
  state.fuel = 50;
  g.moth.invuln = 2;
  sfx.hurt();
  logEvent(state, `<span class="p">HIT</span> — ${why} · lives left <b>${state.lives}</b>`);
  if (state.lives <= 0) return gameOver(why);
  showBanner('THE LANTERN FLICKERS', `${why} · ${state.lives} ${state.lives === 1 ? 'life' : 'lives'} left`, 1800);
}

/** End the run: fill the game-over screen and show it. */
function gameOver(why) {
  state.phase = 'over';
  state.over = true;
  state.best = Math.max(state.best, state.score);
  document.getElementById('over-score').textContent = state.score.toLocaleString('en-US');
  const acc = state.shots ? Math.round(100 * state.hits / state.shots) : 0;
  const rows = [
    ['Waves reached', `Wave ${state.wave} / 40`],
    ['Foes felled', String(state.kills)],
    ['Grazes', String(state.grazes)],
    ['Moonpetals', `${state.petals} / 12`],
    ['Best combo', `×${state.bestCombo || state.combo}`],
    ['Accuracy', `${acc}% (${state.hits}/${state.shots})`],
    ['Time alive', `${Math.floor(state.time / 60)}:${String(Math.floor(state.time % 60)).padStart(2, '0')}`],
    ['Felled by', why],
  ];
  document.getElementById('over-stats').innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
  document.getElementById('over-waves').innerHTML = state.history.slice(-5).map((h) =>
    `<tr><td>Wave ${h.wave}</td><td>${h.score.toLocaleString('en-US')} · ${h.kills} down · ${h.petals} petals</td></tr>`).join('') || '<tr><td>—</td><td>No waves cleared</td></tr>';
  document.getElementById('over-bestiary').innerHTML =
    `Thornwasps ×${state.bestiary.wasp ?? 0}<br>Sporebats ×${state.bestiary.bat ?? 0}<br>Spore motes ×${state.bestiary.spore ?? 0}<br>Bosses ×${state.bestiary.boss ?? 0} / 8<br><span class="dim">The grove keeps your best: ${state.best.toLocaleString('en-US')}</span>`;
  document.getElementById('over-screen').classList.remove('hidden');
  document.getElementById('banner').classList.add('hidden');
  document.getElementById('stage').classList.add('overlay-mode');
  sfx.over();
  logEvent(state, `<span class="p">GAME OVER</span> — ${why} · final <b>${state.score.toLocaleString('en-US')}</b>`);
}

/** Wave cleared: bonus, history, next wave. */
function waveClear() {
  const bonus = 500 + state.wave * 25;
  state.score += bonus;
  state.history.push({ wave: state.wave, score: state.score, kills: state.waveKills, petals: state.petalsThisWave });
  logEvent(state, `<span class="g">WAVE ${state.wave} CLEARED</span> · bonus <b>+${bonus}</b>`);
  showBanner(`WAVE ${state.wave} CLEARED`, `+${bonus} bonus · ${state.waveKills} down · ${state.petalsThisWave} petals`, 2200);
  sfx.clear();
  startWave(state.wave + 1);
}

/** One simulation step. Runs only while actually playing. */
function update(dt) {
  if (state.phase !== 'play') return;
  state.time += dt;
  // Fuel drains; an empty lantern costs a life.
  state.fuel = Math.max(0, state.fuel - dt * 0.42);
  if (state.fuel <= 0) loseLife('The lantern went dark');

  // Combo decay.
  state.comboTimer -= dt;
  if (state.comboTimer <= 0) state.combo = 0;
  state.bestCombo = Math.max(state.bestCombo || 0, state.combo);

  // Spawning.
  spawnT -= dt;
  if (spawnT <= 0 && spawnQueue.length) {
    spawnT = buildQueue(state.wave).comp.interval;
    const kind = spawnQueue.shift();
    const comp = buildQueue(state.wave).comp;
    if (kind === 'boss') {
      const boss = bossForWave(state.wave);
      g.enemies.push(spawnBoss(boss, W, g.images));
    } else {
      g.enemies.push(spawnEnemy(kind, state.wave, comp, W, H, g.images));
    }
  }

  // Petals drift in.
  petalT -= dt;
  if (petalT <= 0) {
    petalT = 6 + Math.random() * 4;
    g.petals.push({ x: 260 + Math.random() * (W - 520), y: 120, seed: Math.random() * 6 });
  }

  // Moth.
  const ev = stepMoth(g.moth, keys, dt, state, W, H, g.enemies);
  if (ev.dash) { state.dashes += 1; sfx.dash(); }
  if (ev.graze) {
    state.grazes += ev.graze;
    state.combo += ev.graze; state.comboTimer = 3;
    state.score += 25 * ev.graze;
    showGraze(); sfx.graze();
    logEvent(state, `<span class="g">GRAZE +${25 * ev.graze}</span> — close call feeds the combo`);
  }
  const newBolts = fireBolts(g.moth, dt, state);
  if (newBolts.length) { g.bullets.push(...newBolts); sfx.shoot(); }

  // Enemies.
  for (const e of g.enemies) {
    const fired = stepEnemy(e, dt, g.moth, W, H);
    if (fired.length) g.bullets.push(...fired);
    e.flash = Math.max(0, (e.flash || 0) - dt);
  }

  // Bullets move.
  for (let i = g.bullets.length - 1; i >= 0; i--) {
    const b = g.bullets[i];
    b.x += b.vx * dt; b.y += b.vy * dt;
    if (b.x < 220 || b.x > W - 220 || b.y < 40 || b.y > H - 40) g.bullets.splice(i, 1);
  }

  // Bolts vs enemies.
  for (let i = g.bullets.length - 1; i >= 0; i--) {
    const b = g.bullets[i];
    if (b.foe) continue;
    for (let j = g.enemies.length - 1; j >= 0; j--) {
      const e = g.enemies[j];
      if (Math.hypot(b.x - e.x, b.y - e.y) < e.r + b.r) {
        e.hp -= b.dmg; e.flash = 0.25;
        state.hits += 1;
        g.bullets.splice(i, 1);
        sfx.hit();
        if (e.hp <= 0) {
          if (e.kind === 'boss') { state.bossHp = 0; }
          killEnemy(e, j);
        } else if (e.kind === 'boss') {
          state.bossHp = e.hp;
        }
        break;
      }
    }
  }

  // Foe bullets and enemies vs the moth.
  for (let i = g.bullets.length - 1; i >= 0; i--) {
    const b = g.bullets[i];
    if (!b.foe) continue;
    if (Math.hypot(b.x - g.moth.x, b.y - g.moth.y) < g.moth.r + b.r) {
      g.bullets.splice(i, 1);
      loseLife('A thorn spore found the light');
      if (state.phase !== 'play') return;
    }
  }
  for (let j = g.enemies.length - 1; j >= 0; j--) {
    const e = g.enemies[j];
    if (Math.hypot(e.x - g.moth.x, e.y - g.moth.y) < e.r + g.moth.r - 4) {
      killEnemy(e, j);
      loseLife(`A ${e.kind === 'boss' ? e.name : e.kind} touched the lantern`);
      if (state.phase !== 'play') return;
    }
    if (e.y > H + 60) { g.enemies.splice(j, 1); state.waveLeft = Math.max(0, state.waveLeft - 1); }
  }

  // Petals vs the moth.
  for (let i = g.petals.length - 1; i >= 0; i--) {
    const p = g.petals[i];
    p.y += 26 * dt;
    if (Math.hypot(p.x - g.moth.x, p.y - g.moth.y) < 46) {
      g.petals.splice(i, 1);
      state.petals = Math.min(12, state.petals + 1);
      state.petalsThisWave += 1;
      state.fuel = Math.min(100, state.fuel + 12);
      state.score += 100;
      g.floats.push({ x: p.x, y: p.y - 16, txt: '+100', color: '#6ee7ff', life: 1, max: 1 });
      sfx.petal();
      logEvent(state, `Moonpetal gathered · <b>+100</b> · fuel ${Math.round(state.fuel)}%`);
    } else if (p.y > H - 100) g.petals.splice(i, 1);
  }

  // Floats and particles age.
  for (let i = g.floats.length - 1; i >= 0; i--) {
    const f = g.floats[i];
    f.life -= dt * 0.9; f.y -= 24 * dt;
    if (f.life <= 0) g.floats.splice(i, 1);
  }
  for (let i = g.parts.length - 1; i >= 0; i--) {
    const p = g.parts[i];
    p.life -= dt; p.x += (p.vx || 0) * dt; p.y += (p.vy || 0) * dt;
    if (p.life <= 0) g.parts.splice(i, 1);
  }

  // Wave cleared?
  if (!spawnQueue.length && !g.enemies.length && state.phase === 'play') waveClear();
  if (state.wave > 40 && state.phase === 'play') {
    state.score += 5000;
    logEvent(state, `<span class="g">THE GROVE IS RELIT</span> · all 40 waves · <b>+5,000</b>`);
    gameOver('You relit the grove — the run ends in light');
  }
}

/** Render + HUD. */
function frame(ts) {
  const dt = Math.min(0.033, (ts - lastTs) / 1000 || 0.016);
  lastTs = ts;
  elapsed += dt;
  if (!state.paused && !shot) update(dt);
  drawScene(ctx, g, W, H, elapsed);
  updateHud(state, g.moth);
  if (g.banner && elapsed > 0 && !shot) {
    showBanner(g.banner.big, g.banner.sub, 0);
    g.banner = null;
  }
  if (shot && g.banner) {
    showBanner(g.banner.big, g.banner.sub, 0);
    g.banner = null;
  }
  if (g.grazeFlash) { showGraze(); g.grazeFlash = false; }
  requestAnimationFrame(frame);
}

/** Start a run from the title screen. */
function startGame() {
  ensureAudio(); startDrone();
  document.getElementById('stage').classList.remove('overlay-mode');
  document.getElementById('title-screen').classList.add('hidden');
  document.getElementById('over-screen').classList.add('hidden');
  Object.assign(state, freshState(), { phase: 'play', best: state.best });
  state.mothDef = MOTHS[state.mothIndex];
  state.spread = 3;
  state.groveName = groveForWave(1).name;
  state.boss = null; state.bossName = ''; state.bossHp = 0; state.bossMax = 0;
  state.bullets = [];
  g.moth = freshMoth(W, H);
  g.enemies = []; g.bullets = state.bullets; g.petals = []; g.floats = []; g.parts = [];
  g.grove = groveForWave(1);
  g.wisp = state.mothIndex === 7;
  state.log = [];
  logEvent(state, `Run begins — <b>${state.mothDef.name}</b> · ${g.grove.name}`);
  logEvent(state, `Lantern lit at 100% · feed it moonpetals`);
  buildHud(state);
  startWave(1);
}

/** Restart after game over. */
function restart() {
  document.getElementById('over-screen').classList.add('hidden');
  startGame();
}

// ---------- input ----------
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  keys.add(k);
  g.moth.fireHeld = keys.has(' ') || g.moth.fireHeld;
  if (k === ' ' || k === 'enter') {
    ensureAudio(); startDrone();
    if (state.phase === 'title') startGame();
  }
  if (k === 'p' && state.phase === 'play') {
    state.paused = !state.paused;
    showBanner(state.paused ? 'PAUSED' : 'FLY ON', state.paused ? 'Press P to resume' : '', state.paused ? 0 : 1200);
  }
  if (k === 'm') { state.muted = !state.muted; setMuted(state.muted); }
  if (k === 'r' && (state.phase === 'over' || state.phase === 'play')) restart();
  const mothKeys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '='];
  const mi = mothKeys.indexOf(k);
  if (mi >= 0) {
    state.mothIndex = mi;
    state.mothDef = MOTHS[mi];
    g.wisp = mi === 7;
    buildHud(state);
    logEvent(state, `Moth changed — <b>${state.mothDef.name}</b> · ${state.mothDef.perk}`);
  }
});
window.addEventListener('keyup', (e) => {
  keys.delete(e.key.toLowerCase());
  if (!keys.has(' ')) g.moth.fireHeld = false;
});
window.addEventListener('mousedown', (e) => {
  ensureAudio(); startDrone();
  if (state.phase === 'title') { startGame(); return; }
  if (state.phase === 'over') { restart(); return; }
  g.moth.fireHeld = true;
});
window.addEventListener('mouseup', () => { g.moth.fireHeld = false; });
window.addEventListener('mousemove', (e) => {
  g.moth.aimX = e.clientX; g.moth.aimY = e.clientY;
});

// ---------- boot ----------
buildHud(state);
logEvent(state, `Lantern lit at 100% · feed it moonpetals`);
logEvent(state, `<b>WAVE 1</b> approaches — Moonpetal Grove`);
logEvent(state, `Wasp down · <b>+50</b> · combo ×1`);
loadImages({
  'bg-grove.jpg': 'assets/bg-grove.jpg',
  'moth-hero.png': 'assets/moth-hero.png',
  'enemy-wasp.png': 'assets/enemy-wasp.png',
  'enemy-bat.png': 'assets/enemy-bat.png',
  'orb-moonpetal.png': 'assets/orb-moonpetal.png',
  'boss-gloomshroom.png': 'assets/boss-gloomshroom.png',
  'boss-thornqueen.png': 'assets/boss-thornqueen.png',
  'companion-wisp.png': 'assets/companion-wisp.png',
  'powerup-lantern.png': 'assets/powerup-lantern.png',
}).then((imgs) => {
  g.images = imgs;
  if (shot) {
    stageShot(g, shot, W, H);
    buildHud(state);
    if (shot === 'play' || shot === 'boss') {
      document.getElementById('stage').classList.remove('overlay-mode');
      document.getElementById('title-screen').classList.add('hidden');
      document.getElementById('over-screen').classList.add('hidden');
      if (shot === 'boss') {
        document.getElementById('hud-nextwave').innerHTML = nextWaveLabel(11);
        g.moth.x = W * 0.5 - 280; g.moth.y = H * 0.72;
      }
    } else if (shot === 'over') {
      document.getElementById('stage').classList.add('overlay-mode');
      document.getElementById('title-screen').classList.add('hidden');
      document.getElementById('over-screen').classList.remove('hidden');
      document.getElementById('over-score').textContent = state.score.toLocaleString('en-US');
      document.getElementById('over-stats').innerHTML = [
        ['Waves reached', `Wave ${state.wave} / 40`], ['Foes felled', String(state.kills)],
        ['Grazes', String(state.grazes)], ['Moonpetals', `${state.petals} / 12`],
        ['Best combo', '×11'], ['Accuracy', '75% (611/812)'],
        ['Time alive', '10:12'], ['Felled by', 'The Thorn Queen'],
      ].map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
      document.getElementById('over-waves').innerHTML = state.history.map((h) =>
        `<tr><td>Wave ${h.wave}</td><td>${h.score.toLocaleString('en-US')} · ${h.kills} down · ${h.petals} petals</td></tr>`).join('');
      document.getElementById('over-bestiary').innerHTML =
        `Thornwasps ×96<br>Sporebats ×38<br>Spore motes ×9<br>Elites down ×6<br>Bosses ×2 / 8 — Gloomshroom ✓ · Thorn Queen ✗<br>Favorite moth: Ember · 10:12 aloft<br><span class="dim">The grove keeps your best: ${state.best.toLocaleString('en-US')}</span>`;
    }
    updateHud(state, g.moth);
  } else {
    startWave(1);
  }
  requestAnimationFrame(frame);
});
