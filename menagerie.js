// The living part of the page: creatures that are numbers.
//
// n mod 8 decides a number's body. When two meet they multiply, and the page asks
// Fermat's question of the product n: is a^(n-1) = 1 (mod n)? Composites fail and break
// back into primes. Carmichael numbers are composite and pass, so they stay in disguise.
//
// The bodies are Lenia, a continuous relative of Conway's Life, stepped in WebAssembly
// (engine/menagerie.c). creatures.js holds the compiled engine and the species.
{
const { sin, cos, atan2, hypot, min, max, abs, round, floor, ceil, sign, random, PI } = Math;
const clamp = (x, lo, hi) => max(lo, min(hi, x));
const $ = s => document.querySelector(s);

// ---- arithmetic ----------------------------------------------------------------------
const factor = n => {
  const f = [];
  for (let p = 2; p * p <= n; p += p > 2 ? 2 : 1) while (n % p === 0) { f.push(p); n /= p; }
  if (n > 1) f.push(n);
  return f;
};
const power = (a, e, m) => {                                  // a^e mod m
  let r = 1n, b = BigInt(a);
  m = BigInt(m);
  for (e = BigInt(e); e; e >>= 1n) { if (e & 1n) r = r * b % m; b = b * b % m; }
  return Number(r);
};
// Korselt, 1899: n is squarefree, and p - 1 divides n - 1 for every prime p dividing n.
const isCarmichael = (n, f = factor(n)) =>
  f.length > 2 && new Set(f).size === f.length && f.every(p => (n - 1) % (p - 1) === 0);
// The smallest prime base that gives n away, and what it leaves. Every composite has one,
// except the Carmichael numbers.
const witness = n => {
  for (let a = 2; a < n; a++) {
    const left = n % a && factor(a).length === 1 && power(a, n - 1, n);
    if (left > 1) return [a, left];
  }
};
const IMPOSTORS = [561, 1105, 1729, 2465, 2821, 6601, 8911, 10585, 15841, 29341];
const PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47];
const bodyOf = n => n === 2 ? 0 : { 1: 1, 3: 2, 5: 3, 7: 4 }[n % 8];

// ---- words ---------------------------------------------------------------------------
const raised = n => [...String(n)].map(d => '⁰¹²³⁴⁵⁶⁷⁸⁹'[d]).join('');
const product = f => [...new Set(f)].map(p => { const k = f.filter(q => q === p).length; return k > 1 ? p + raised(k) : p; }).join(' × ');
const caught = n => { const [a, left] = witness(n); return `${a}${raised(n - 1)} leaves ${left} when divided by ${n}. A prime would leave 1.`; };
const broken = (n, f) => `${n} = ${product(f)}. ${caught(n)}`;
const unmasked = (n, f) => `${n} = ${product(f)}. It passes Fermat’s test, yet it is composite: a Carmichael number.`;

// ---- start ---------------------------------------------------------------------------
const gl = $('#field').getContext('webgl', { antialias: false });
if (gl && window.WebAssembly) WebAssembly.instantiate(Uint8Array.from(atob(WASM), c => c.charCodeAt(0)))
  .then(({ instance }) => live(instance.exports))
  .catch(e => console.warn('The creatures could not start; the page is complete without them.', e));

const live = E => {
const F = new Float32Array(E.memory.buffer), I = new Int32Array(E.memory.buffer), B = new Uint8Array(E.memory.buffer);
// fields of the engine's Creature struct, in words
const OX = 1, OY = 2, CX = 3, CY = 4, MASS = 5, HX = 6, HY = 7, LEAN = 8, FX = 9, FY = 10, X1 = 13, Y1 = 14, ALIVE = 15;
const SLOTS = 28, at = Array.from({ length: SLOTS }, (_, i) => E.creature_at(i) >> 2);
const DIGIT = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
SPECIES.forEach((s, k) => {
  E.define(k, s.R, s.count, ...s.rings, s.mu, s.sigma, 1 / s.T);
  s.cells = Float32Array.from(s.seed, c => DIGIT.indexOf(c) / 63);
  s.reach = s.side / 2;
});

let time = 0;
const all = [], pods = [], crumbs = [], kept = [];

// ---- the lattice: one dot per cell, fixed to the window ----------------------------------
const canvas = $('#field'), tags = $('#tags');
let dpr, pitch, GW, GH, seen = -1, reefs = [], pen, veil, waterline = 0;

const compile = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); return s; };
let uSize, uPitch, uHigh, uLine;
const light = () => {                                        // everything WebGL needs to hold
const program = gl.createProgram();
gl.attachShader(program, compile(gl.VERTEX_SHADER, 'attribute vec2 a; void main() { gl_Position = vec4(a, 0., 1.); }'));
gl.attachShader(program, compile(gl.FRAGMENT_SHADER, `
precision highp float;
uniform sampler2D cells; uniform vec2 size; uniform float pitch, high, line;
const vec3 INK = vec3(.078, .082, .118), FOG = vec3(.894, .925, .992), RED = vec3(.722, .196, .165), LIT = vec3(1., .416, .333);
void main() {
  vec2 p = vec2(gl_FragCoord.x, high - gl_FragCoord.y), c = floor(p / pitch) + .5;
  vec4 v = texture2D(cells, c / size);
  vec2 q = abs(p - c * pitch);
  float r = .53 * pitch * sqrt(v.r), s = .43 * pitch * v.b;
  float disc = step(.012, v.r) * smoothstep(r + .6, r - .6, length(q));     // Lenia: round, any size
  float tile = step(.02, v.b) * smoothstep(s + .5, s - .5, max(q.x, q.y));  // Life: square, on or off
  float a = max(disc, tile);
  vec3 ink = p.y < line ? mix(INK, RED, v.g) : mix(FOG, LIT, v.g);          // ink on fog, fog on ink
  gl_FragColor = vec4(ink * a, a);
}`));
gl.linkProgram(program); gl.useProgram(program);
[uSize, uPitch, uHigh, uLine] = ['size', 'pitch', 'high', 'line'].map(n => gl.getUniformLocation(program, n));
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
const corner = gl.getAttribLocation(program, 'a');
gl.enableVertexAttribArray(corner); gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
for (const k of ['TEXTURE_MIN_FILTER', 'TEXTURE_MAG_FILTER']) gl.texParameteri(gl.TEXTURE_2D, gl[k], gl.NEAREST);
for (const k of ['TEXTURE_WRAP_S', 'TEXTURE_WRAP_T']) gl.texParameteri(gl.TEXTURE_2D, gl[k], gl.CLAMP_TO_EDGE);
};
light();
// A phone may take the graphics context away while the page is in the background.
canvas.addEventListener('webglcontextlost', e => e.preventDefault());
canvas.addEventListener('webglcontextrestored', () => { light(); canvas.width = 0; resize(); });

const resize = () => {
  const w = canvas.clientWidth, h = canvas.clientHeight, d = min(devicePixelRatio || 1, 2);
  if (canvas.width !== round(w * d) || canvas.height !== round(h * d)) {
    dpr = d;
    const size = max(w < 700 ? 4 : clamp(w / 285, 4.4, 7), w / 515, h / 415);
    pitch = ceil(size * dpr) / dpr;                           // whole device pixels keep the dots even
    canvas.width = round(w * dpr); canvas.height = round(h * dpr);
    GW = ceil(w / pitch) + 1; GH = ceil(h / pitch) + 1;
    E.lattice(GW, GH);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uSize, GW, GH); gl.uniform1f(uPitch, pitch * dpr); gl.uniform1f(uHigh, canvas.height);
    document.documentElement.style.setProperty('--cell', pitch + 'px');
  }
  const box = e => { const r = e.getBoundingClientRect(); return { x0: r.left, x1: r.right, y0: r.top + scrollY, y1: r.bottom + scrollY }; };
  places.reefs = [...document.querySelectorAll('.reef')].map(box);
  places.captions = [...document.querySelectorAll('.tank :is(b, small)')].map(box);
  places.pen = box($('.tanks'));
  places.berths = [...document.querySelectorAll('.tank i')].map(box);
  places.line = box($('main')).y0;
  seen = -1;
};
const places = {};                                            // in document pixels, measured on resize

// Words are reefs. Creatures steer round them, and fade where they cannot.
const survey = () => {
  if (seen === scrollY) return false;
  seen = scrollY;
  const cells = r => ({ x0: r.x0 / pitch, x1: r.x1 / pitch, y0: (r.y0 - seen) / pitch, y1: (r.y1 - seen) / pitch });
  const near = r => r.y1 > -20 && r.y0 < GH + 20;
  const words = places.reefs.map(cells).filter(near);
  waterline = places.line - seen;
  document.documentElement.classList.toggle('deep', 2 * waterline < innerHeight);
  $('meta[name=theme-color]').content = waterline > 0 ? '#e4ecfd' : '#14151e';                  // a phone's status bar follows
  pen = cells(places.pen);
  reefs = [...words, pen].filter(near);
  veil = F.subarray(E.veil() >> 2, (E.veil() >> 2) + GW * GH).fill(1);
  for (const r of [...words, ...places.captions.map(cells)])
    for (let y = max(0, floor(r.y0 - 4)); y < min(GH, r.y1 + 4); y++)
      for (let x = max(0, floor(r.x0 - 4)); x < min(GW, r.x1 + 4); x++) {
        const k = y * GW + x;
        veil[k] = min(veil[k], clamp(.08 + away(r, x, y) / 4, 0, 1));
      }
  places.berths.map(cells).forEach((r, i) => {
    const c = kept[i];
    c.x = (r.x0 + r.x1) / 2; c.y = (r.y0 + r.y1) / 2; c.near = near(r);
    moor(c);
  });
  return true;
};
const away = (r, x, y) => hypot(max(r.x0 - x, x - r.x1, 0), max(r.y0 - y, y - r.y1, 0));
const way = (r, x, y, m) => {                                 // the shortest way off a reef, for anything within m of it
  const gap = [x - r.x0 + m, r.x1 + m - x, y - r.y0 + m, r.y1 + m - y], g = min(...gap);
  return g > 0 ? [[-1, 0], [1, 0], [0, -1], [0, 1]][gap.indexOf(g)] : [0, 0];
};

// ---- creatures ---------------------------------------------------------------------------
const tagged = () => tags.appendChild(document.createElement('span'));
const grow = (c, angle) => {                                  // place the species' seed, facing `angle`
  const s = SPECIES[c.kind];
  F.set(s.cells, E.pattern() >> 2);
  E.hatch(c.id, c.kind, s.side, s.side, c.x, c.y, cos(angle - s.heading), sin(angle - s.heading));
  c.hx = cos(angle); c.hy = sin(angle);
};
const hatch = (n, x, y, angle, f = [n]) => {
  const taken = new Set([...all, ...kept].map(c => c.id));
  const id = at.findIndex((_, i) => !taken.has(i));
  if (id < 0) return;
  const c = { id, n, f, kind: bodyOf(n), x, y, amp: 0, goal: 1, heat: 0, hot: false, pod: null, dash: 0,
    ready: time + 240 + random() * 240, phase: random() * 99, tag: tagged(), right: 12, low: 12 };
  c.tag.textContent = n;
  grow(c, angle); all.push(c);
  return c;
};
const bury = c => { E.release(c.id); c.tag.remove(); all.splice(all.indexOf(c), 1); };

const hand = { x: 0, y: 0, until: 0 };
const steer = c => {
  const s = SPECIES[c.kind], p = at[c.id];
  const w = .9 * sin(time * .011 + c.phase) + .5 * sin(time * .027 + c.phase * 2);
  let dx = c.hx * cos(w) - c.hy * sin(w), dy = c.hy * cos(w) + c.hx * sin(w);                 // wander
  const pull = (x, y, k) => { const d = hypot(x, y) || 1; dx += x / d * k; dy += y / d * k; };

  if (c.pod) {                                                // bound: circle the pod's centre
    const q = c.pod, n = q.members.length, a = time * .04 + q.members.indexOf(c) * 2 * PI / n, r = 4 + 2.5 * n;
    const x = q.x + r * cos(a) - c.x, y = q.y + r * sin(a) - c.y, k = min(.09, 1.1 / (hypot(x, y) || 1));
    F[p + FX] += x * k; F[p + FY] += y * k;
    dx = -sin(a); dy = cos(a);
  } else {
    for (const r of reefs) {
      const ahead = way(r, c.x + c.hx * 22, c.y + c.hy * 22, s.reach), here = way(r, c.x, c.y, s.reach);
      dx += 3 * (ahead[0] + here[0]); dy += 3 * (ahead[1] + here[1]);
      F[p + FX] += .6 * here[0]; F[p + FY] += .6 * here[1];                                   // a current runs off the words
    }
    if (hand.until > time) {
      const x = hand.x / pitch - c.x, y = hand.y / pitch - c.y, d = hypot(x, y);
      if (d < 85) d > 20 ? pull(x, y, 1.7) : pull(-y, x, 1.7);                                // curious, then circling
    }
    for (const m of crumbs) if (hypot(m.x - c.x, m.y - c.y) < 70) pull(m.x - c.x, m.y - c.y, .9);
    for (const q of pods) if (IMPOSTORS.includes(q.n * c.n)) pull(q.x - c.x, q.y - c.y, 2);   // an impostor in the making
    for (const o of all) {
      const x = o.x - c.x, y = o.y - c.y, d = hypot(x, y);
      if (o === c || !o.goal || d > 90) continue;
      if (time > c.ready && time > o.ready) pull(x, y, .8); else if (d < 30) pull(-x, -y, .9);
    }
  }
  // It turns by leaning: its growth rule tilts a little to one side of the body.
  const cross = c.hx * dy - c.hy * dx, dot = c.hx * dx + c.hy * dy, d = hypot(dx, dy) || 1;
  F[p + HX] = c.hx; F[p + HY] = c.hy;
  F[p + LEAN] = s.lean * s.sigma * (dot > 0 ? clamp(1.6 * cross / d, -1, 1) : sign(cross));
  if (!s.lean && !c.pod) {                                    // the 2 spins on the spot, so it rides a current
    c.hx += .02 * dx / d; c.hy += .02 * dy / d;
    const l = hypot(c.hx, c.hy); c.hx /= l; c.hy /= l;
    F[p + FX] += c.hx * .34; F[p + FY] += c.hy * .34;
  }
};

const step = (c, touch) => {                                  // one step of Lenia, and the new heading
  const s = SPECIES[c.kind], p = at[c.id];
  const x = I[p + OX] + F[p + CX], y = I[p + OY] + F[p + CY];
  E.step(c.id, touch);
  if (s.lean) {
    c.hx = .86 * c.hx + .14 * (I[p + OX] + F[p + CX] - x); c.hy = .86 * c.hy + .14 * (I[p + OY] + F[p + CY] - y);
    const l = hypot(c.hx, c.hy) || 1; c.hx /= l; c.hy /= l;
  }
  // A hard knock can starve a creature or make it boil over. Then it regrows from its seed.
  const mass = F[p + MASS] / s.mass;
  if (!I[p + ALIVE] || mass < .45 || mass > 1.9) { grow(c, atan2(c.hy, c.hx)); c.amp = .1; }
};
const swim = c => {
  const p = at[c.id], m = SPECIES[c.kind].reach + 3;
  step(c, c.amp > .9 ? -.05 : 0);
  if (c.dash > time) step(c, 0);
  const ix = floor(F[p + FX]), iy = floor(F[p + FY]);         // whole cells of drift move the window
  F[p + FX] -= ix; F[p + FY] -= iy; I[p + OX] += ix; I[p + OY] += iy;
  c.x = I[p + OX] + F[p + CX] + F[p + FX]; c.y = I[p + OY] + F[p + CY] + F[p + FY];
  if (!c.pod) {                                               // opposite edges of the window are joined
    const sx = c.x < -m ? GW + 2 * m : c.x > GW + m ? -GW - 2 * m : 0;
    const sy = c.y < -m ? GH + 2 * m : c.y > GH + m ? -GH - 2 * m : 0;
    I[p + OX] += sx; I[p + OY] += sy; c.x += sx; c.y += sy;
  }
  c.right += .08 * (I[p + OX] + I[p + X1] - c.x - c.right); c.low += .08 * (I[p + OY] + I[p + Y1] - c.y - c.low);   // its label's corner
  c.amp += clamp(c.goal - c.amp, -.06, .045);
  c.heat += ((c.hot ? 1 : 0) - c.heat) * .12;
};

// ---- meeting, multiplying, falling apart ----------------------------------------------------
const bind = (x, y, hx, hy) => { const p = { members: [], n: 1, x, y, hx, hy, born: time, tag: tagged() }; pods.push(p); return p; };
const join = (p, c) => {
  c.pod = p; p.members.push(c); p.n *= c.n;
  p.born = max(p.born, time - 70); p.tag.textContent = p.members.map(m => m.n).join(' × ');
};
const dissolve = p => { pods.splice(pods.indexOf(p), 1); p.tag.remove(); for (const c of p.members) c.pod = null; };

const meet = () => {
  for (const a of all) for (const b of all) {
    const q = b.pod, fated = q && IMPOSTORS.includes(q.n * a.n);
    if (a === b || a.pod || !a.goal || !b.goal || a.n * (q ? q.n : b.n) > 1e12) continue;
    if (!fated && (time < a.ready || time < b.ready)) continue;
    if (hypot(a.x - b.x, a.y - b.y) > .6 * (SPECIES[a.kind].reach + SPECIES[b.kind].reach)) continue;
    if (!q) { const p = bind((a.x + b.x) / 2, (a.y + b.y) / 2, a.hx + b.hx, a.hy + b.hy); join(p, a); join(p, b); }
    else if (fated || (q.members.length < 3 && time - q.born < 60)) join(q, a);
    else continue;
    break;
  }
};
const tend = p => {
  const l = hypot(p.hx, p.hy) || 1, age = time - p.born;
  p.x += .22 * p.hx / l; p.y += .22 * p.hy / l;
  if (p.x < 22) p.hx = 1; if (p.x > GW - 22) p.hx = -1; if (p.y < 22) p.hy = 1; if (p.y > GH - 22) p.hy = -1;
  for (const r of reefs) { const [i, j] = way(r, p.x, p.y, 12); p.x += .25 * i; p.y += .25 * j; }
  if (age === 80) p.tag.textContent = p.n;
  if (age > 180) isCarmichael(p.n) ? disguise(p) : scatter(p);
};
const part = (c, angle, rest) => { c.ready = time + rest + random() * 300; c.dash = time + 40; grow(c, angle); };
const scatter = p => {                                        // failed the test: back to primes
  dissolve(p); spill(p.n, p.x + 10, p.y + 10);
  const a = random() * 2 * PI;
  p.members.forEach((c, i) => part(c, a + i * 2 * PI / p.members.length, 420));
};
const disguise = p => {                                       // passed it: from now on it looks like a prime
  dissolve(p); for (const c of p.members) c.goal = 0;
  hatch(p.n, p.x, p.y, atan2(p.hy, p.hx), p.members.flatMap(c => c.f).sort((a, b) => a - b));
};
const split = c => {
  c.goal = 0; spill(c.n, c.x + 10, c.y + 10);
  const a = atan2(c.hy, c.hx);
  c.f.forEach((q, i) => { const d = hatch(q, c.x, c.y, a + (i + .5) * 2 * PI / c.f.length); if (d) d.ready = time + 600, d.dash = time + 40; });
};

// Every eight seconds the tide evens things out. Twins and crowds leave one at a time; if every
// impostor has been found out another slips in, and if it is too quiet a prime does.
const tide = () => {
  const free = all.filter(c => c.goal && !c.pod && c.f.length === 1), here = all.map(c => c.n);
  const twin = free.find(c => here.indexOf(c.n) !== here.lastIndexOf(c.n));
  const some = list => list[floor(random() * list.length)];
  const enter = n => { const left = random() < .5; hatch(n, left ? -12 : GW + 12, GH * random(), left ? 0 : PI, factor(n)); };
  if (twin || all.length > home) { const c = twin || free[0]; if (c) c.goal = 0; }
  else if (!all.some(c => c.f.length > 1)) enter(some(IMPOSTORS));
  else if (all.length < home) enter(some(PRIMES.filter(p => !here.includes(p))));
};

// ---- Conway's Life: a broken number's digits are let loose as cells ----------------------------
const GLYPH = ['75557', '26227', '71747', '71717', '55711', '74717', '74757', '71122', '75757', '75717'];
const cell = (x, y) => { if (x > 1 && y > 1 && x < GW - 2 && y < GH - 2) B[E.life() + round(y) * GW + round(x)] = 1; };
const glider = (x, y, i, j) => [[0, -1], [1, 0], [-1, 1], [0, 1], [1, 1]].forEach(([u, v]) => cell(x + u * i, y + v * j));
const SPACESHIP = [[1, 0], [4, 0], [0, 1], [0, 2], [4, 2], [0, 3], [1, 3], [2, 3], [3, 3]];
const stray = (x = 0) => {                                    // now and then something crosses the page
  const i = random() < .5 ? 1 : -1, j = random() < .5 ? 1 : -1, y = floor(GH * (.5 - .45 * j * random()));
  x = floor(8 + x * (GW - 16)); if (i < 0) x = GW - x;
  if (random() < .4) for (const [u, v] of SPACESHIP) cell(x - i * u, y + v); else glider(x, y, i, j);
};
const spill = (n, x, y) => {
  const s = String(n), left = x - 2 * s.length;
  [...s].forEach((d, i) => [...GLYPH[d]].forEach((row, r) => [4, 2, 1].forEach((bit, k) => row & bit && cell(left + 4 * i + k, y - 2 + r))));
  glider(left - 7, y - 7, -1, -1); glider(x + 2 * s.length + 7, y + 7, 1, 1);
  crumbs.push({ x, y, until: time + 200 });
};

// ---- enclosures: one live animal of each kind, swimming on the spot ------------------------------
document.querySelectorAll('.tank').forEach((tank, i) => {
  const next = tank.dataset.release.split(' ').map(Number);
  const c = { id: SLOTS - 1 - i, kind: bodyOf(next[0]), x: 0, y: 0, hx: 0, hy: -1, amp: 1, heat: +(i === 5) };
  grow(c, -PI / 2); kept.push(c);
  tank.addEventListener('click', () => {
    const n = next.shift(); next.push(n); report(n);
    const d = release(n, c.x, c.y); if (d) d.leaving = true;
    settle();
  });
});
const keep = c => {
  if (!c.near) return;
  const s = SPECIES[c.kind], p = at[c.id];
  F[p + HX] = c.hx; F[p + HY] = c.hy; F[p + LEAN] = s.lean * s.sigma * clamp(-1.6 * c.hx, -1, 1);     // face upstream
  step(c, 0); c.amp = min(1, c.amp + .045);
  moor(c);
};
const moor = c => {
  const p = at[c.id], x = c.x - F[p + CX], y = c.y - F[p + CY];
  I[p + OX] = floor(x); I[p + OY] = floor(y); F[p + FX] = x - floor(x); F[p + FY] = y - floor(y);
};
// A free creature drops out of sight among the enclosures, unless it is just leaving one.
const shown = c => {
  const open = min(1, away(pen, c.x, c.y) / 14);
  if (open === 1) c.leaving = false;
  return c.leaving ? 1 : open;
};

// ---- visitors ------------------------------------------------------------------------------------
const say = $('#say'), verdict = $('#verdict');
const report = n => {
  const f = factor(n);
  verdict.textContent = n === 0 ? '0 is divisible by everything, so it stays here.'
    : n === 1 ? '1 is a unit. It has no prime factors, so there is nothing to hatch.'
    : f.length === 1 ? `${n} is prime, and loose.`
    : isCarmichael(n, f) ? `${unmasked(n, f)} It goes out dressed as a prime.`
    : broken(n, f);
};
const release = (n, x = GW / 2, y = GH / 2) => {
  const f = factor(n), free = all.filter(c => c.goal);
  if (!f.length) return;
  free.slice(0, max(0, free.length + min(f.length, 7) - 18)).forEach(c => { if (!c.pod) c.goal = 0; });   // the oldest make room
  if (f.length === 1 || isCarmichael(n, f)) return hatch(n, x, y, -PI / 2, f);
  const p = bind(x, y, 0, -1);
  f.slice(0, 7).forEach((q, i) => { const c = hatch(q, x + 5 * cos(i), y + 5 * sin(i), i); if (c) join(p, c); });
  p.n = n; p.tag.textContent = n;
};
const poke = c => {                                           // and what there is to say about it
  if (c.pod) {
    const { n } = c.pod, f = factor(n);
    scatter(c.pod);
    return isCarmichael(n, f) ? unmasked(n, f) : broken(n, f);
  }
  if (c.f.length === 1) { c.dash = time + 60; return `${c.n} is prime. There is nothing to split.`; }
  if (!c.hot) { c.hot = true; c.burst = time + 66; c.tag.textContent = `${c.n} = ${product(c.f)}`; }
  return unmasked(c.n, c.f);
};
const under = (px, py, slack) => {                            // the creature at this point of the window
  const far = c => hypot(c.x - px / pitch, c.y - py / pitch) / max(SPECIES[c.kind].reach, 24 / pitch);
  return all.filter(c => c.goal && far(c) < slack).sort((a, b) => far(a) - far(b))[0];
};
const tell = (text, y) => {                                   // in whichever of the two places is nearer the tap
  const off = e => { const r = e.getBoundingClientRect(); return abs((r.top + r.bottom) / 2 - y); };
  (off(say) < off(verdict) ? say : verdict).textContent = text;
};
addEventListener('pointermove', e => { hand.x = e.clientX; hand.y = e.clientY; hand.until = time + 150; }, { passive: true });
// Listening on the sections, not the window, is what makes iOS send taps on plain text and pictures.
for (const part of document.querySelectorAll('header, main')) part.addEventListener('click', e => {
  if (e.target.closest('a, button, input, label') || String(getSelection())) return;
  const c = under(e.clientX, e.clientY, 1.3), x = floor(e.clientX / pitch), y = floor(e.clientY / pitch);
  if (!c) for (const [i, j] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) glider(x + 4 * i, y + 4 * j, i, j);
  tell(c ? poke(c) : 'Those are gliders, from Conway’s Game of Life.', e.clientY);
  settle();
});
const number = $('#number');
number.addEventListener('input', () => { number.value = number.value.replace(/\D/g, ''); });
$('#release').addEventListener('submit', e => {
  e.preventDefault();
  const n = Number(number.value || number.placeholder), r = e.target.getBoundingClientRect();
  report(n); release(n, (r.left + r.right) / 2 / pitch, r.top / pitch - 12);
  if (matchMedia('(pointer: coarse)').matches) number.blur(); else number.select();      // blurring puts a phone's keyboard away
  settle();
});

// ---- the loop --------------------------------------------------------------------------------------
const tick = () => {
  time++;
  all.forEach(steer); all.forEach(swim); kept.forEach(keep);
  meet(); [...pods].forEach(tend);
  all.filter(c => c.goal && c.burst <= time).forEach(split);
  all.filter(c => !c.goal && c.amp <= 0).forEach(bury);
  while (crumbs.length && crumbs[0].until < time) crumbs.shift();
  if (time % 2) E.generation(60);
  if (time % 300 === 0) stray();
  if (time % 480 === 0) tide();
};
const shade = (x, y) => veil[clamp(floor(y), 0, GH - 1) * GW + clamp(floor(x), 0, GW - 1)];
const label = (tag, x, y, hot, amp) => {
  const wide = tag.textContent.length * 8 / pitch;
  tag.style.transform = `translate(${(x * pitch).toFixed(1)}px, ${(y * pitch).toFixed(1)}px)`;
  tag.style.opacity = amp * min(shade(x, y), shade(x + wide / 2, y + 1), shade(x + wide, y + 2));       // never over words
  tag.className = (y * pitch > waterline ? 'deep ' : '') + (hot ? 'hot' : '');
};
const hang = (tag, x, low, hot, amp) => {                     // a sum is wide: it hangs under the middle, inside the window
  const wide = tag.textContent.length * 8 / pitch;
  label(tag, clamp(x - wide / 2, 1, GW - wide - 2), min(GH - 4, low + 1), hot, amp);
};
const paint = () => {
  E.wipe();
  for (const c of all) {
    const amp = c.amp * shown(c);
    E.draw(c.id, amp, c.heat);
    if (c.hot) hang(c.tag, c.x, c.y + c.low, true, amp); else label(c.tag, c.x + c.right * .88, c.y + c.low * .88, false, c.pod ? 0 : amp);
  }
  for (const p of pods) hang(p.tag, p.x, max(...p.members.map(c => c.y + c.low)), false, shown(p));
  document.body.style.cursor = hand.until > time && under(hand.x, hand.y, 1) ? 'pointer' : '';
  for (const c of kept) if (c.near) E.draw(c.id, c.amp, c.heat);
  E.develop();
  gl.uniform1f(uLine, waterline * dpr);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, GW, GH, 0, gl.RGBA, gl.UNSIGNED_BYTE, B.subarray(E.pixels(), E.pixels() + GW * GH * 4));
  gl.drawArrays(gl.TRIANGLES, 0, 3);
};

let running = true, last = 0, owed = 0;
const frame = now => {
  requestAnimationFrame(frame);
  owed = min(owed + now - last, 50); last = now;
  let moved = survey();                                       // the page scrolled or changed shape
  while (running && owed > 12) { tick(); owed -= 1000 / 60; moved = true; }
  if (moved) paint();
};
// While paused, a visitor's tap still plays out, but as a single new picture.
const settle = () => { if (!running) { for (let i = 0; i < 45; i++) tick(); paint(); } };
const pause = $('#pause');
const run = on => { running = on; pause.textContent = on ? 'Pause the creatures' : 'Let the creatures swim'; };
pause.addEventListener('click', () => run(!running));

document.body.classList.add('alive');
resize(); survey();
const cast = [561, 7, 13, 2, 5, 17, 11, 19, 3, 23, 29], home = clamp(round(GW * GH / 4600), 6, cast.length);
cast.slice(0, home).forEach(n => {
  let x, y, tries = 0;
  const crowded = () => reefs.some(r => x > r.x0 - 15 && x < r.x1 + 15 && y > r.y0 - 15 && y < r.y1 + 15) || all.some(c => hypot(c.x - x, c.y - y) < 34);
  do { x = GW * (.06 + .88 * random()); y = GH * (.08 + .84 * random()); } while (crowded() && ++tries < 80);
  hatch(n, x, y, random() * 2 * PI, factor(n));
});
for (let i = 0; i < 4; i++) stray(random());
for (let i = 0; i < 40; i++) tick();
run(!matchMedia('(prefers-reduced-motion: reduce)').matches);
paint();
say.textContent = 'Those are numbers. Tap one.'; say.setAttribute('role', 'status');

addEventListener('resize', resize);
new ResizeObserver(resize).observe(document.body);          // words changed, or the typeface arrived
requestAnimationFrame(t => { last = t; frame(t); });

window.menagerie = { release, all, pods, engine: E, get lattice() { return [GW, GH, pitch]; } };   // a toy for the console
};
}
