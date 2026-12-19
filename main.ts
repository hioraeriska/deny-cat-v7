// The Tail Did It — one-frame picture: a cat on a giant keyboard, both
// front paws raised in denial, while its tail presses a glowing ENTER
// and the screen shows the gibberish already sent to the boss.
// Pure stdlib rasterizer (2x supersampled) + hand-rolled PNG encoder.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const S = 2; // supersample factor
const W = 1024 * S, H = 1024 * S;
const buf = new Uint8Array(W * H * 3);

type C = [number, number, number];
const mix = (a: C, b: C, t: number): C =>
  [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function px(x: number, y: number, c: C, alpha = 1) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  if (alpha >= 1) { buf[i] = c[0]; buf[i + 1] = c[1]; buf[i + 2] = c[2]; }
  else {
    buf[i] += (c[0] - buf[i]) * alpha;
    buf[i + 1] += (c[1] - buf[i + 1]) * alpha;
    buf[i + 2] += (c[2] - buf[i + 2]) * alpha;
  }
}
// coordinates below are in 1024-space; helpers scale by S
function ellipse(cx: number, cy: number, rx: number, ry: number, c: C, alpha = 1, rot = 0) {
  const cs = Math.cos(rot), sn = Math.sin(rot);
  const R = Math.max(rx, ry) * S;
  const x0 = Math.floor(cx * S - R), x1 = Math.ceil(cx * S + R);
  const y0 = Math.floor(cy * S - R), y1 = Math.ceil(cy * S + R);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const dx = x / S - cx, dy = y / S - cy;
    const u = (dx * cs + dy * sn) / rx, v = (-dx * sn + dy * cs) / ry;
    if (u * u + v * v <= 1) px(x, y, c, alpha);
  }
}
function poly(pts: [number, number][], c: C, alpha = 1) {
  let mnx = 1e9, mxx = -1e9, mny = 1e9, mxy = -1e9;
  for (const p of pts) { mnx = Math.min(mnx, p[0]); mxx = Math.max(mxx, p[0]); mny = Math.min(mny, p[1]); mxy = Math.max(mxy, p[1]); }
  for (let y = Math.floor(mny * S); y <= mxy * S; y++)
    for (let x = Math.floor(mnx * S); x <= mxx * S; x++) {
      const X = x / S, Y = y / S; let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > Y) !== (yj > Y) && X < ((xj - xi) * (Y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) px(x, y, c, alpha);
    }
}
function rrect(x: number, y: number, w: number, h: number, r: number, c: C, alpha = 1) {
  for (let yy = Math.floor(y * S); yy <= (y + h) * S; yy++)
    for (let xx = Math.floor(x * S); xx <= (x + w) * S; xx++) {
      const X = xx / S, Y = yy / S;
      const qx = Math.max(x + r - X, 0, X - (x + w - r));
      const qy = Math.max(y + r - Y, 0, Y - (y + h - r));
      if (qx * qx + qy * qy <= r * r) px(xx, yy, c, alpha);
    }
}
function capsule(x1: number, y1: number, x2: number, y2: number, r: number, c: C, alpha = 1) {
  const mnx = Math.min(x1, x2) - r, mxx = Math.max(x1, x2) + r;
  const mny = Math.min(y1, y2) - r, mxy = Math.max(y1, y2) + r;
  const dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy || 1;
  for (let y = Math.floor(mny * S); y <= mxy * S; y++)
    for (let x = Math.floor(mnx * S); x <= mxx * S; x++) {
      const X = x / S, Y = y / S;
      let t = ((X - x1) * dx + (Y - y1) * dy) / L2; t = Math.max(0, Math.min(1, t));
      const ex = X - (x1 + dx * t), ey = Y - (y1 + dy * t);
      if (ex * ex + ey * ey <= r * r) px(x, y, c, alpha);
    }
}
function bez(p0: [number, number], p1: [number, number], p2: [number, number], r0: number, r1: number, c: C, alpha = 1) {
  let prev = p0;
  for (let i = 1; i <= 40; i++) {
    const t = i / 40, u = 1 - t;
    const p: [number, number] = [
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]];
    capsule(prev[0], prev[1], p[0], p[1], r0 + (r1 - r0) * t, c, alpha);
    prev = p;
  }
}

// ---- tiny 5x7 bitmap font (rows top->bottom, '#' = ink) ----
const FONT: Record<string, string[]> = {
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  B: ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
  C: [".####", "#....", "#....", "#....", "#....", "#....", ".####"],
  D: ["###..", "#..#.", "#...#", "#...#", "#...#", "#..#.", "###.."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  F: ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
  G: [".####", "#....", "#....", "#.###", "#...#", "#...#", ".###."],
  H: ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  I: [".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."],
  J: ["..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."],
  K: ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  Q: [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
  T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  U: ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  V: ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
  W: ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"],
  X: ["#...#", ".#.#.", "..#..", "..#..", "..#..", ".#.#.", "#...#"],
  Y: ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
  Z: ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
  "0": [".###.", "#..##", "#.#.#", "##..#", "#...#", "#...#", ".###."],
  "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
  "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
  "3": ["#####", "...#.", "..#..", "...#.", "....#", "#...#", ".###."],
  "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
  "5": ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
  "6": [".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."],
  "7": ["#####", "....#", "...#.", "..#..", "..#..", "..#..", "..#.."],
  "8": [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
  "9": [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
  "!": ["..#..", "..#..", "..#..", "..#..", "..#..", ".....", "..#.."],
  ";": [".....", "..#..", "..#..", ".....", "..#..", "..#..", ".#..."],
  "[": [".###.", ".#...", ".#...", ".#...", ".#...", ".#...", ".###."],
  "]": [".###.", "...#.", "...#.", "...#.", "...#.", "...#.", ".###."],
  "/": ["....#", "....#", "...#.", "..#..", ".#...", "#....", "#...."],
  "-": [".....", ".....", ".....", "#####", ".....", ".....", "....."],
  " ": [".....", ".....", ".....", ".....", ".....", ".....", "....."],
};
function text(str: string, cx: number, cy: number, scale: number, c: C, alpha = 1) {
  const w = str.length * 6 * scale - scale;
  let x = cx - w / 2;
  for (const ch of str.toUpperCase()) {
    const g = FONT[ch] || FONT[" "];
    for (let r = 0; r < 7; r++) for (let col = 0; col < 5; col++)
      if (g[r][col] === "#")
        rrect(x + col * scale, cy - 3.5 * scale + r * scale, scale * 1.02, scale * 1.02, scale * 0.3, c, alpha);
    x += 6 * scale;
  }
}
const textW = (str: string, scale: number) => str.length * 6 * scale - scale;

// ---- palette ----
const INK: C = [43, 30, 46];
const FUR: C = [244, 150, 62], FUR_D: C = [205, 105, 38], FUR_L: C = [255, 196, 116];
const CREAM: C = [255, 238, 205], PINK: C = [250, 140, 160], PINK_D: C = [225, 95, 125];

// ---- background: warm wall + glow behind screen ----
for (let y = 0; y < H; y++) {
  const t = y / H;
  const c = mix([86, 58, 92], [52, 36, 66], t);
  for (let x = 0; x < W; x++) px(x, y, c);
}
ellipse(512, 300, 560, 330, [140, 110, 150], 0.35);
ellipse(512, 250, 430, 260, [175, 150, 175], 0.30);
// hanging sticky notes on wall
for (const [x, y, c, rot] of [
  [52, 120, [255, 214, 90], -0.12], [905, 96, [140, 230, 190], 0.1],
  [935, 205, [255, 170, 190], -0.08], [38, 240, [160, 205, 255], 0.14],
] as [number, number, C, number][]) {
  poly([[x, y], [x + 74, y + rot * 74], [x + 74 - rot * 74, y + 78], [x - rot * 74, y + 78]], c);
  for (let i = 0; i < 3; i++)
    capsule(x + 12, y + 20 + i * 18, x + 58, y + 20 + i * 18 + rot * 40, 3.5, INK, 0.45);
}

// ---- monitor with gibberish screen ----
rrect(96, 36, 832, 402, 26, [30, 26, 40]);
rrect(116, 56, 792, 362, 16, [16, 74, 82]);
for (let y = 56; y < 418; y++) { // screen glow gradient
  const c = mix([30, 130, 138], [14, 66, 84], (y - 56) / 362);
  for (let x = 116; x < 908; x++) px(Math.round(x * S), Math.round(y * S), c, 0.55);
}
rrect(116, 56, 792, 362, 16, [120, 230, 220], 0.10);
const GLOW: C = [170, 255, 235], GLOW2: C = [110, 220, 205];
// red sent banner across the TOP of the screen: fully legible above the cat
rrect(128, 72, 642, 96, 14, [214, 44, 58]);
rrect(128, 72, 642, 40, 14, [255, 140, 140], 0.35);
text("SENT TO BOSS", 448, 120, 8.4, [255, 244, 230]);
ellipse(852, 120, 64, 64, [255, 214, 90]);
ellipse(852, 120, 64, 64, [255, 240, 180], 0.35);
text("47", 852, 106, 9, [120, 60, 10]);
text("MSGS", 852, 152, 3.6, [120, 60, 10]);
text("ASDFJKL; QWERTY", 400, 216, 6.4, GLOW);
text("ZZXCVBNM ASDFGH", 400, 276, 6.4, GLOW2);
text("QWERTY ASDF", 292, 336, 5.6, GLOW);
text("ASDFGHJKL", 762, 336, 5.6, GLOW2);
ellipse(512, 452, 26, 8, [30, 26, 40]); // monitor chin dot area

// ---- cat body (sitting, behind keyboard front edge) ----
ellipse(512, 780, 315, 235, FUR);
ellipse(512, 800, 210, 180, CREAM, 0.85);
ellipse(300, 760, 90, 170, FUR_D, 0.35);
ellipse(724, 760, 90, 170, FUR_D, 0.35);
for (let i = 0; i < 4; i++) { // belly stripes peeking
  capsule(360 + i * 8, 700 + i * 34, 430, 712 + i * 34, 7, FUR_D, 0.5);
  capsule(664 - i * 8, 700 + i * 34, 594, 712 + i * 34, 7, FUR_D, 0.5);
}
// raised arms (denial pose)
capsule(340, 740, 150, 590, 64, FUR);
capsule(684, 740, 874, 590, 64, FUR);
capsule(340, 740, 150, 590, 64, FUR_D, 0.18);
capsule(684, 740, 874, 590, 64, FUR_D, 0.18);
capsule(255, 620, 215, 560, 10, FUR_D, 0.55);
capsule(769, 620, 809, 560, 10, FUR_D, 0.55);

// ---- ears ----
poly([[268, 400], [300, 205], [452, 320]], FUR);
poly([[756, 400], [724, 205], [572, 320]], FUR);
poly([[300, 372], [322, 248], [420, 324]], PINK);
poly([[724, 372], [702, 248], [604, 324]], PINK);
poly([[268, 400], [300, 205], [330, 250], [310, 385]], FUR_D, 0.35);
poly([[756, 400], [724, 205], [694, 250], [714, 385]], FUR_D, 0.35);

// ---- head ----
ellipse(512, 488, 290, 222, FUR);
ellipse(512, 442, 290, 185, FUR_L, 0.35);
ellipse(266, 530, 66, 140, FUR_D, 0.28);
ellipse(758, 530, 66, 140, FUR_D, 0.28);
// forehead + cheek tabby stripes
for (const [x, y1, y2] of [[420, 300, 368], [512, 288, 360], [604, 300, 368]] as [number, number, number][])
  capsule(x, y1, x, y2, 11, FUR_D, 0.75);
capsule(466, 292, 466, 352, 8, FUR_D, 0.6);
capsule(558, 292, 558, 352, 8, FUR_D, 0.6);
capsule(240, 540, 330, 560, 9, FUR_D, 0.6);
capsule(248, 600, 332, 606, 9, FUR_D, 0.6);
capsule(784, 540, 694, 560, 9, FUR_D, 0.6);
capsule(776, 600, 692, 606, 9, FUR_D, 0.6);
// rim light
bez([270, 380], [330, 285], [470, 282], 7, 5, [255, 226, 170], 0.8);
bez([754, 380], [694, 285], [554, 282], 7, 5, [255, 226, 170], 0.8);

// muzzle + nose + whistling mouth
ellipse(512, 595, 150, 92, CREAM);
ellipse(448, 610, 74, 58, [255, 246, 226]);
ellipse(576, 610, 74, 58, [255, 246, 226]);
poly([[478, 558], [546, 558], [512, 592]], PINK_D);
capsule(512, 592, 512, 610, 5, INK, 0.7);
ellipse(512, 640, 17, 21, [120, 50, 55]); // small "o" of innocence
ellipse(512, 640, 17, 21, INK, 0.25);
capsule(470, 624, 492, 632, 5, INK, 0.55);
capsule(554, 624, 532, 632, 5, INK, 0.55);
// whiskers
for (const s of [-1, 1]) for (let i = 0; i < 3; i++)
  capsule(512 + s * 70, 585 + i * 20, 512 + s * (300 + i * 18), 555 + i * 42, 4, [255, 250, 240], 0.85);

// ---- eyes: huge, side-eye glance away from the crime ----
for (const s of [-1, 1]) {
  const ex = 512 + s * 128, ey = 472;
  ellipse(ex, ey, 72, 80, [255, 252, 244]);
  ellipse(ex, ey, 72, 80, INK, 0.12);
  ellipse(ex - 26, ey + 6, 40, 52, [64, 160, 92]); // iris shifted left
  ellipse(ex - 30, ey + 6, 17, 38, INK);
  ellipse(ex - 42, ey - 16, 11, 14, [255, 255, 255]);
  ellipse(ex - 14, ey + 26, 6, 7, [255, 255, 255], 0.9);
  // heavy innocent upper lid
  ellipse(ex, ey - 72, 74, 30, FUR);
  capsule(ex - 68, ey - 50, ex + 68, ey - 54, 6, INK, 0.6);
}
// asymmetric raised brows (denial!)
bez([318, 372], [384, 330], [452, 364], 10, 8, FUR_D, 0.9);
bez([572, 388], [640, 360], [706, 390], 10, 8, FUR_D, 0.9);
// sweat drop of guilt
ellipse(742, 404, 15, 22, [150, 220, 255]);
poly([[728, 398], [756, 398], [742, 366]], [150, 220, 255]);
ellipse(736, 398, 5, 8, [255, 255, 255], 0.9);

// ---- raised front paws, palms out to viewer ----
for (const s of [-1, 1]) {
  const pxc = 512 + s * 378, pyc = 518;
  ellipse(pxc, pyc, 84, 98, FUR, 1, s * 0.16);
  ellipse(pxc, pyc, 84, 98, FUR_L, 0.30, s * 0.16);
  ellipse(pxc, pyc + 26, 40, 34, PINK); // main pad
  for (let i = -1; i <= 1; i++)
    ellipse(pxc + i * 44, pyc - 52 - (i === 0 ? 12 : 0), 19, 25, PINK);
  ellipse(pxc - s * 66, pyc - 6, 16, 22, PINK);
  ellipse(pxc, pyc + 26, 40, 34, PINK_D, 0.25);
}

// ---- giant keyboard foreground (cat sits ON it) ----
poly([[28, 1024], [118, 694], [906, 694], [996, 1024]], [44, 38, 58]);
poly([[28, 1024], [118, 694], [906, 694], [996, 1024]], [120, 110, 160], 0.18);
capsule(118, 694, 906, 694, 7, [170, 160, 210], 0.8);
ellipse(512, 712, 330, 26, INK, 0.35); // cat shadow on keys

function key(x: number, y: number, w: number, h: number, label: string,
             face: C = [238, 234, 248], ink: C = [70, 62, 96], glow = 0) {
  if (glow > 0) ellipse(x + w / 2, y + h / 2, w * 0.85, h * 0.95, [90, 255, 150], 0.35 * glow);
  rrect(x, y + h * 0.16, w, h * 0.84, 12, mix(face, INK, 0.45)); // key side
  rrect(x, y, w, h * 0.84, 12, face); // key top
  rrect(x + 5, y + 4, w - 10, h * 0.34, 9, [255, 255, 255], 0.45);
  if (label) text(label, x + w / 2, y + h * 0.44, Math.min(h * 0.085, (w * 0.8) / (label.length * 6)), ink);
}
function row(y: number, h: number, labels: string[], x0: number, x1: number) {
  const n = labels.length, gap = 10, w = (x1 - x0 - gap * (n - 1)) / n;
  labels.forEach((lb, i) => key(x0 + i * (w + gap), y, w, h, lb));
}
row(716, 58, ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"], 148, 876);
row(786, 66, ["A", "S", "D", "F", "G", "H", "J", "K"], 124, 656);
// ENTER: glowing green, depressed — the tail is on it (drawn after tail base)
key(682, 792, 206, 62, "", [86, 230, 140], [18, 80, 44], 1);
text("ENTER", 752, 820, 5.6, [18, 80, 44]);
row(864, 74, ["Z", "X", "C", "V", "B", "N", "M"], 108, 716);
key(730, 864, 172, 74, "SHIFT", [214, 206, 238]);
// bottom row: spacebar center
key(88, 950, 128, 62, "CTRL", [214, 206, 238]);
key(230, 950, 470, 62, "", [244, 240, 252]);
key(714, 950, 128, 62, "ALT", [214, 206, 238]);
key(856, 950, 96, 62, "DEL", [255, 205, 205]);

// ---- hind paw planted on the spacebar ----
capsule(380, 884, 416, 948, 46, FUR);
ellipse(432, 966, 96, 40, FUR);
ellipse(432, 958, 96, 34, FUR_L, 0.35);
for (let i = -1; i <= 1; i++) ellipse(430 + i * 52, 930, 24, 20, CREAM);
capsule(392, 900, 448, 906, 8, FUR_D, 0.6);

// ---- tail curling around to press ENTER (the twist) ----
bez([706, 726], [978, 648], [872, 796], 36, 26, FUR);
bez([706, 726], [978, 648], [872, 796], 36, 26, FUR_D, 0.15);
// tail rings
capsule(905, 700, 940, 738, 9, FUR_D, 0.8);
capsule(928, 742, 952, 780, 9, FUR_D, 0.8);
capsule(898, 776, 918, 806, 8, FUR_D, 0.8);
// tail tip squashing the ENTER key
ellipse(852, 812, 52, 34, FUR, 1, -0.5);
ellipse(852, 804, 52, 30, FUR_L, 0.4, -0.5);
ellipse(852, 828, 58, 16, [60, 255, 140], 0.45);
// motion arcs + flying loose keycaps
bez([700, 700], [790, 648], [880, 664], 5, 4, [255, 240, 200], 0.8);
bez([150, 660], [230, 612], [320, 628], 5, 4, [255, 240, 200], 0.7);
for (const [x, y, lb, rot] of [[120, 620, "!", -0.4], [905, 600, "?", 0.35], [70, 760, "K", 0.3]] as [number, number, string, number][]) {
  ellipse(x, y, 34, 30, [238, 234, 248], 1, rot);
  text(lb === "?" ? "7" : lb, x, y, 7, [70, 62, 96]);
}

// ---- spilled mug + mouse props ----
ellipse(96, 972, 86, 26, [120, 70, 40], 0.55); // coffee spill
rrect(28, 884, 92, 78, 14, [230, 80, 90]);
rrect(28, 884, 92, 26, 12, [255, 150, 150], 0.6);
ellipse(74, 890, 40, 12, [110, 62, 34]);
bez([118, 902], [162, 908], [160, 934], 9, 9, [230, 80, 90]);
bez([160, 934], [158, 954], [120, 952], 9, 9, [230, 80, 90]);
ellipse(966, 902, 38, 52, [90, 84, 120]);
capsule(966, 860, 966, 902, 4, INK, 0.5);
bez([966, 860], [920, 820], [900, 850], 4, 3, INK, 0.6);

// vignette
for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) {
  const dx = x / W - 0.5, dy = y / H - 0.5;
  const d = Math.max(0, Math.sqrt(dx * dx + dy * dy) - 0.52);
  if (d > 0) { px(x, y, [20, 12, 30], Math.min(0.5, d * 1.1)); px(x + 1, y, [20, 12, 30], Math.min(0.5, d * 1.1)); px(x, y + 1, [20, 12, 30], Math.min(0.5, d * 1.1)); px(x + 1, y + 1, [20, 12, 30], Math.min(0.5, d * 1.1)); }
}

// ---- downscale 2x + PNG encode (stdlib only) ----
const OW = 1024, OH = 1024;
const raw = Buffer.alloc(OH * (1 + OW * 3));
for (let y = 0; y < OH; y++) {
  raw[y * (1 + OW * 3)] = 0;
  for (let x = 0; x < OW; x++) {
    for (let ch = 0; ch < 3; ch++) {
      let sum = 0;
      for (let dy = 0; dy < S; dy++) for (let dx = 0; dx < S; dx++)
        sum += buf[((y * S + dy) * W + x * S + dx) * 3 + ch];
      raw[y * (1 + OW * 3) + 1 + x * 3 + ch] = Math.round(sum / (S * S));
    }
  }
}
const crcTable = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c;
}
function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(OW, 0); ihdr.writeUInt32BE(OH, 4);
ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);
const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "entry.png"), png);
console.log(`entry.png ${OW}x${OH} ${png.length} bytes`);
