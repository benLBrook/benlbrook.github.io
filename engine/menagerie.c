// menagerie.c: the living part of the page. Freestanding C, no libc, no allocator.
//
// Lenia (Bert Chan, 2018) is Conway's Game of Life made smooth: cells hold 0..1,
// neighbours are weighted by a ring-shaped kernel, and the rule is a bell curve.
// Every creature owns a 64x64 window of cells that rides on one shared lattice,
// so each species can keep its own kernel while neighbours still disturb each other.
// Conway's Life itself runs on the same lattice, one byte per cell.
//
// Build: engine/build.sh   (clang --target=wasm32, then link.py)

typedef float v4 __attribute__((vector_size(16)));
typedef float u4 __attribute__((vector_size(16), aligned(4)));   // unaligned load/store
typedef unsigned char u8;
#define LD(p) ((v4)*(const u4 *)(p))
#define ST(p, v) (*(u4 *)(p) = (v))
#define V(x) ((v4){(x), (x), (x), (x)})
#ifdef __wasm__
#define EXPORT __attribute__((visibility("default")))
#define MEM ((u8 *)1024)
#else
#define EXPORT
static u8 MEM_[1 << 23] __attribute__((aligned(64)));
#define MEM MEM_
#endif

enum {
  W = 64, H = 16, S = W + 2 * H,          // window, halo, padded side
  NC = 28, NK = 8, KMAX = 200,            // creatures, species, quarter-kernel entries
  GWMAX = 520, GHMAX = 420                // largest lattice
};

// ---- fixed memory map ------------------------------------------------------------
typedef struct { int R, n; float mu, sigma, dt, pad[3]; float w[KMAX]; u8 j[KMAX], i[KMAX]; } Species;
typedef struct {
  int kind, ox, oy;                       // species, lattice position of the window's corner
  float cx, cy, mass;                     // centre of mass in window cells, total mass
  float hx, hy, lean;                     // heading, how hard it leans into a turn
  float fx, fy;                           // sub-cell drift, only used for drawing
  int x0, y0, x1, y1;                     // bounding box of living cells
  int alive, pad;
} Creature;

#define SPECIES  ((Species *)(MEM))                                 // 8 * 1.3 KB
#define CREATURE ((Creature *)(MEM + 0x4000))
#define PATTERN  ((float *)(MEM + 0x5000))                          // 64x64 seed written by JS
#define CELLS(c) ((float *)(MEM + 0x10000 + (c) * (W * W * 4)))     // 28 * 16 KB
#define PADDED   ((float *)(MEM + 0x80000))
#define FOLD     ((float *)(MEM + 0x8a000))
#define SIZE     ((int *)(MEM + 0x8c000))                           // lattice width, height
#define FIELD    ((float *)(MEM + 0x90000))                         // density of the whole lattice
#define HEAT     ((float *)(MEM + 0x170000))
#define VEIL     ((float *)(MEM + 0x250000))                        // 1 = open fog, less behind words
#define LIFE     ((u8 *)(MEM + 0x330000))
#define LIFE2    ((u8 *)(MEM + 0x370000))
#define AGE      ((u8 *)(MEM + 0x3b0000))
#define GLOW     ((u8 *)(MEM + 0x3f0000))
#define PIXELS   ((u8 *)(MEM + 0x430000))                           // RGBA, uploaded as a texture
#define CLOSE    ((float *)(MEM + 0x510000))                        // how much of FIELD the veil leaves alone

static inline float absf(float x) { return x < 0 ? -x : x; }
static inline float maxf(float a, float b) { return a > b ? a : b; }
static inline float minf(float a, float b) { return a < b ? a : b; }
static inline int maxi(int a, int b) { return a > b ? a : b; }
static inline int mini(int a, int b) { return a < b ? a : b; }
static inline v4 vmax(v4 a, v4 b) { return (v4)(((a > b) & (__typeof__(a > b))a) | (~(a > b) & (__typeof__(a > b))b)); }
static inline v4 vmin(v4 a, v4 b) { return (v4)(((a < b) & (__typeof__(a < b))a) | (~(a < b) & (__typeof__(a < b))b)); }
static float expneg(float x) { float e = maxf(0, 1 - x / 1024); for (int k = 0; k < 10; k++) e *= e; return e; }

EXPORT void *species_at(int k) { return &SPECIES[k]; }
EXPORT void *creature_at(int c) { return &CREATURE[c]; }
EXPORT void *cells_at(int c) { return CELLS(c); }
EXPORT void *pattern(void) { return PATTERN; }
EXPORT void *veil(void) { return VEIL; }
EXPORT void *life(void) { return LIFE; }
EXPORT void *pixels(void) { return PIXELS; }

// ---- species -----------------------------------------------------------------------
// The kernel is radially symmetric, so one quarter of it is enough.
EXPORT void define(int k, int R, int rings, float b0, float b1, float b2, float mu, float sigma, float dt) {
  Species *s = &SPECIES[k];
  float sum = 0;
  s->R = R; s->mu = mu; s->sigma = sigma; s->dt = dt; s->n = 0;
  for (int j = 0; j <= R; j++)
    for (int i = 0; i <= R; i++) {
      float d = __builtin_sqrtf((float)(i * i + j * j)) / R;
      if (d >= 1 || d == 0) continue;
      float q = d * rings;
      int ring = mini((int)q, rings - 1);
      float f = (q - ring - .5f) / .15f, w = (ring == 0 ? b0 : ring == 1 ? b1 : b2) * expneg(f * f / 2);
      if (w < 1e-3f) continue;
      sum += w * (i ? 2 : 1) * (j ? 2 : 1);
      s->w[s->n] = i ? w : w / 2;             // i = 0 is folded onto itself below
      s->j[s->n] = j; s->i[s->n++] = i;
    }
  for (int n = 0; n < s->n; n++) s->w[n] /= sum;
}

// Place a w*h seed from PATTERN, turned by (c, s), with its middle on lattice point (x, y).
EXPORT void hatch(int id, int kind, int w, int h, float x, float y, float c, float s) {
  Creature *a = &CREATURE[id];
  float *A = CELLS(id);
  a->kind = kind; a->alive = 1; a->lean = 0; a->fx = a->fy = 0;
  a->ox = (int)__builtin_floorf(x) - W / 2; a->oy = (int)__builtin_floorf(y) - W / 2;
  a->x0 = a->y0 = W; a->x1 = a->y1 = -1; a->mass = 0;
  float mx = 0, my = 0;
  for (int r = 0; r < W; r++)
    for (int q = 0; q < W; q++) {
      float dx = q - W / 2, dy = r - W / 2;
      float px = c * dx + s * dy + (w - 1) * .5f, py = -s * dx + c * dy + (h - 1) * .5f, v = 0;
      float gx = __builtin_floorf(px), gy = __builtin_floorf(py);
      int ix = (int)gx, iy = (int)gy;
      for (int j = 0; j < 2; j++)
        for (int i = 0; i < 2; i++) {
          int X = ix + i, Y = iy + j;
          if (X >= 0 && Y >= 0 && X < w && Y < h) v += PATTERN[Y * w + X] * (i ? px - gx : 1 - px + gx) * (j ? py - gy : 1 - py + gy);
        }
      if (v < .004f) v = 0;
      A[r * W + q] = v;
      if (v > 0) { a->x0 = mini(a->x0, q); a->x1 = maxi(a->x1, q); a->y0 = mini(a->y0, r); a->y1 = maxi(a->y1, r); }
      a->mass += v; mx += v * q; my += v * r;
    }
  if (a->mass > 0) { a->cx = mx / a->mass; a->cy = my / a->mass; }
}

// Keep the creature in the middle of its window by moving the window under it.
static void recentre(Creature *a, float *A) {
  int dx = (int)__builtin_rintf(a->cx - W / 2), dy = (int)__builtin_rintf(a->cy - W / 2);
  if (!dx && !dy) return;
  int ys = dy > 0 ? 0 : W - 1, yd = dy > 0 ? 1 : -1, xs = dx > 0 ? 0 : W - 1, xd = dx > 0 ? 1 : -1;
  for (int r = 0, y = ys; r < W; r++, y += yd)
    for (int q = 0, x = xs; q < W; q++, x += xd) {
      int Y = y + dy, X = x + dx;
      A[y * W + x] = (Y >= 0 && Y < W && X >= 0 && X < W) ? A[Y * W + X] : 0;
    }
  a->ox += dx; a->oy += dy; a->cx -= dx; a->cy -= dy;
  a->x0 = maxi(0, a->x0 - dx); a->x1 = mini(W - 1, a->x1 - dx);
  a->y0 = maxi(0, a->y0 - dy); a->y1 = mini(W - 1, a->y1 - dy);
}

// One Lenia step for one creature. `touch` is how strongly the others are felt.
EXPORT void step(int id, float touch) {
  Creature *a = &CREATURE[id];
  if (!a->alive) return;
  const Species *s = &SPECIES[a->kind];
  float *A = CELLS(id);
  const int R = s->R;
  if (a->x1 < a->x0 || a->y1 < a->y0) { a->alive = 0; a->mass = 0; return; }
  const int y0 = maxi(0, a->y0 - R), y1 = mini(W - 1, a->y1 + R);
  const int x0 = maxi(0, a->x0 - R) & ~3, x1 = mini(W - 1, a->x1 + R) | 3;

  for (int i = 0; i < S * S; i += 4) ST(PADDED + i, V(0));
  for (int y = a->y0; y <= a->y1; y++)
    for (int x = 0; x < W; x += 4) ST(PADDED + (y + H) * S + H + x, LD(A + y * W + x));
  if (touch != 0)
    for (int o = 0; o < NC; o++) {
      const Creature *b = &CREATURE[o];
      if (o == id || !b->alive) continue;
      int dx = b->ox - a->ox, dy = b->oy - a->oy;
      if (dx <= -W || dx >= W || dy <= -W || dy >= W) continue;
      const float *B = CELLS(o);
      for (int y = maxi(b->y0, -dy); y <= mini(b->y1, W - 1 - dy); y++)
        for (int x = maxi(b->x0, -dx); x <= mini(b->x1, W - 1 - dx); x++)
          PADDED[(y + dy + H) * S + H + x + dx] += touch * B[y * W + x];
    }

  // growth centre tilts sideways across the body: that is how a creature steers
  const float i2 = 1 / (2 * s->sigma * s->sigma) / 32, lean = a->lean / R;
  const v4 lim = V(1.2f * absf(a->lean)), dt = V(s->dt), one = V(1), zero = V(0);
  float mass = 0, mx = 0, my = 0;
  int nx0 = W, nx1 = -1, ny0 = W, ny1 = -1;
  const int lo = x0 - R, hi = x1 + R + 4;
  for (int y = y0; y <= y1; y++) {
    for (int j = 0; j <= R; j++) {           // fold the rows above and below
      const float *p = PADDED + (y + H + j) * S + H, *q = PADDED + (y + H - j) * S + H;
      float *f = FOLD + j * S + H;
      if (j) for (int x = lo; x < hi; x += 4) ST(f + x, LD(p + x) + LD(q + x));
      else for (int x = lo; x < hi; x += 4) ST(f + x, LD(p + x));
    }
    v4 rowmass = zero, rowmx = zero, any = zero;
    for (int x = x0; x <= x1; x += 4) {
      v4 u = zero;
      for (int n = 0; n < s->n; n++) {       // fold left onto right, then weigh
        const float *f = FOLD + s->j[n] * S + H + x;
        u += V(s->w[n]) * (LD(f + s->i[n]) + LD(f - s->i[n]));
      }
      v4 xs = {x, x + 1, x + 2, x + 3};
      v4 tilt = vmin(lim, vmax(-lim, V(lean) * (V((y - a->cy) * a->hx) - (xs - V(a->cx)) * V(a->hy))));
      v4 d = u - V(s->mu) - tilt, e = vmax(zero, one - d * d * V(i2));
      e *= e; e *= e; e *= e; e *= e; e *= e; // (1 - x/32)^32 stands in for exp(-x)
      v4 v = vmin(one, vmax(zero, LD(A + y * W + x) + dt * (e + e - one)));
      ST(A + y * W + x, v);
      rowmass += v; rowmx += v * xs; any = vmax(any, v);
    }
    float m = rowmass[0] + rowmass[1] + rowmass[2] + rowmass[3];
    if (m > 1e-4f) {
      mass += m; my += m * y; mx += rowmx[0] + rowmx[1] + rowmx[2] + rowmx[3];
      ny0 = mini(ny0, y); ny1 = y;
      const float *row = A + y * W;
      int l = x0, r = x1; while (l < r && row[l] <= 0) l++; while (r > l && row[r] <= 0) r--;
      nx0 = mini(nx0, l); nx1 = maxi(nx1, r);
    }
  }
  a->mass = mass; a->x0 = nx0; a->x1 = nx1; a->y0 = ny0; a->y1 = ny1;
  if (mass < 1) { a->alive = 0; return; }
  a->cx = mx / mass; a->cy = my / mass;
  recentre(a, A);
}

EXPORT void release(int id) { CREATURE[id].alive = 0; }

// ---- the lattice: Conway's Life and drawing ------------------------------------------
EXPORT void lattice(int w, int h) {
  SIZE[0] = mini(w, GWMAX); SIZE[1] = mini(h, GHMAX);
  for (int i = 0; i < GWMAX * GHMAX; i++) { LIFE[i] = LIFE2[i] = AGE[i] = GLOW[i] = 0; VEIL[i] = 1; }
}

// B3/S23. Cells that sit still for `rest` generations are retired so the page stays clean.
// AGE counts up while a cell lives. Once it is retired, AGE counts down and nothing is born there:
// otherwise the rest of a still life would bring the cell straight back.
EXPORT int generation(int rest) {
  const int GW = SIZE[0], GH = SIZE[1];
  int alive = 0;
  for (int y = 1; y < GH - 1; y++) {
    const u8 *m = LIFE + y * GW, *u = m - GW, *d = m + GW;
    for (int x = 1; x < GW - 1; x++) {
      int n = u[x - 1] + u[x] + u[x + 1] + m[x - 1] + m[x + 1] + d[x - 1] + d[x] + d[x + 1];
      int k = y * GW + x, age = AGE[k], v = m[x] ? n == 2 || n == 3 : n == 3 && !age;
      if (m[x]) { age = v ? age + 1 : 0; if (age > rest) { v = 0; age = rest; } }
      else if (age) age--;
      AGE[k] = age; LIFE2[k] = v; alive += v;
    }
  }
  for (int i = 0; i < GW * GH; i++) LIFE[i] = LIFE2[i];
  return alive;
}

EXPORT void wipe(void) {
  const int n = SIZE[0] * SIZE[1];
  for (int i = 0; i < n; i += 4) { ST(FIELD + i, V(0)); ST(HEAT + i, V(0)); ST(CLOSE + i, V(0)); }
}

// Add a creature to the picture. `amp` fades it in and out, `heat` pushes it toward the accent,
// and one that is `close` is not dimmed by the veil.
EXPORT void draw(int id, float amp, float heat, float close) {
  const Creature *a = &CREATURE[id];
  if (!a->alive) return;
  const float *A = CELLS(id);
  const int GW = SIZE[0], GH = SIZE[1];
  for (int y = a->y0; y <= a->y1 + 1; y++) {
    int Y = y + a->oy; if (Y < 0 || Y >= GH) continue;
    for (int x = a->x0; x <= a->x1 + 1; x++) {
      int X = x + a->ox; if (X < 0 || X >= GW) continue;
      float p = y < W && x < W ? A[y * W + x] : 0, q = y < W && x ? A[y * W + x - 1] : 0;
      float r = y && x < W ? A[(y - 1) * W + x] : 0, t = y && x ? A[(y - 1) * W + x - 1] : 0;
      float v = amp * ((1 - a->fy) * ((1 - a->fx) * p + a->fx * q) + a->fy * ((1 - a->fx) * r + a->fx * t));
      int k = Y * GW + X;
      FIELD[k] += v; HEAT[k] += v * heat; CLOSE[k] += v * close;
      if (v > .12f) LIFE[k] = 0;             // creatures graze on Life
    }
  }
}

// One pixel for each cell: the size of its dot, its heat, its Life, and how clearly it is seen.
EXPORT void develop(void) {
  const int n = SIZE[0] * SIZE[1];
  for (int k = 0; k < n; k++) {
    float v = FIELD[k], one = v > 1e-3f ? 1 / v : 0, e = VEIL[k];
    int g = LIFE[k] ? 255 : GLOW[k] * 11 >> 4;
    GLOW[k] = g;
    PIXELS[4 * k] = (int)(minf(v, 1) * 255);
    PIXELS[4 * k + 1] = (int)(minf(HEAT[k] * one, 1) * 255);
    PIXELS[4 * k + 2] = g;
    PIXELS[4 * k + 3] = (int)((e + (1 - e) * minf(CLOSE[k] * one, 1)) * 255);
  }
}
