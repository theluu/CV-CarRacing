// Hand Racer — pseudo-3D racing game controlled by webcam via MediaPipe (AI models running in the browser).
// Hands (Gesture Recognizer): steering = angle of the line between the two palms, gas = fist,
//   brake = open palm, nitro = thumb up.
// Face (Face Landmarker): steering = head tilt, gas = automatic, brake = open mouth, nitro = raise eyebrows.

const MP_VERSION = '1.2.3';
const MP_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + MP_VERSION + '/vision_bundle.mjs';
const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + MP_VERSION + '/wasm';
const TASKS = {
  hand: {
    cls: 'GestureRecognizer', run: 'recognizeForVideo',
    model: 'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task',
    options: { numHands: 2, minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5 },
  },
  face: {
    cls: 'FaceLandmarker', run: 'detectForVideo',
    model: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    options: { numFaces: 1, outputFaceBlendshapes: true, minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5, minTrackingConfidence: 0.5 },
  },
};
// face control: head tilt (degrees) for straight / full lock, blendshape scores that trigger brake / nitro
const FACE = { deadzone: 4, maxDeg: 20, mouth: 0.35, brow: 0.45 };

// ---------------------------------------------------------------- tuning
// deadzone: hand tilt (degrees) below which the car goes straight
// maxDeg:   hand tilt at which steering is at full lock
// autoGas:  car accelerates whenever hands are on the wheel (no fist needed)
const DIFFICULTY = {
  easy:   { cars: 10, centrifugal: 0.12, edgeAssist: 0.8, autoGas: true,  crashKeep: 0.65, offroad: 0.5, deadzone: 5, maxDeg: 26, ai: [0.70, 0.86] },
  normal: { cars: 22, centrifugal: 0.3,  edgeAssist: 0,   autoGas: false, crashKeep: 0,    offroad: 1,   deadzone: 6, maxDeg: 38, ai: [0.82, 0.97] },
  hard:   { cars: 32, centrifugal: 0.38, edgeAssist: 0,   autoGas: false, crashKeep: 0,    offroad: 1.2, deadzone: 6, maxDeg: 38, ai: [0.92, 1.05] },
};
const NUM_SETTINGS = ['racers', 'laps'];
const stored = (k, d) => localStorage.getItem('handracer.' + k) || d;
const settings = {
  difficulty: stored('difficulty', 'easy'),
  view: stored('view', 'cabin'),        // cabin | chase
  control: stored('control', 'hand'),   // hand | face
  vehicle: stored('vehicle', 'sport'),  // sport | f1 | suv | moto
  color: stored('color', '#e63946'),
  theme: stored('theme', 'sunset'),     // sunset | city | desert | snow
  racers: Number(stored('racers', 6)),  // including the player
  laps: Number(stored('laps', 3)),
};
if (settings.vehicle === 'car') settings.vehicle = 'sport';
const diff = () => DIFFICULTY[settings.difficulty] || DIFFICULTY.easy;
let themeReady = false;
function setSetting(key, value) {
  if (NUM_SETTINGS.includes(key)) value = Number(value);
  settings[key] = value;
  localStorage.setItem('handracer.' + key, value);
  document.body.classList.toggle('cabin', settings.view === 'cabin');
  document.body.classList.toggle('face', settings.control === 'face');
  document.body.classList.toggle('moto', settings.vehicle === 'moto');
  document.querySelectorAll('[data-key="' + key + '"] button').forEach((b) => b.classList.toggle('sel', b.dataset.v === String(value)));
  if (key === 'theme' && themeReady) applyTheme();
  if (key === 'vehicle' || key === 'color') updateVehicleCard();
}
const GESTURE_LATCH_MS = 180;   // keep a gesture alive briefly to hide flicker

// ---------------------------------------------------------------- utils
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const easeIn = (a, b, t) => a + (b - a) * t * t;
const easeInOut = (a, b, t) => a + (b - a) * (-Math.cos(t * Math.PI) / 2 + 0.5);
const wrap = (start, inc, max) => { let r = start + inc; while (r >= max) r -= max; while (r < 0) r += max; return r; };
const overlap = (x1, w1, x2, w2, p = 1) => Math.abs(x1 - x2) < ((w1 + w2) / 2) * p;
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const fmt = (t) => { const m = Math.floor(t / 60), s = t - m * 60; return m + ':' + s.toFixed(2).padStart(5, '0'); };
function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => clamp(v + amt, 0, 255);
  return 'rgb(' + c(n >> 16) + ',' + c((n >> 8) & 255) + ',' + c(n & 255) + ')';
}

// ---------------------------------------------------------------- canvas
const canvas = document.getElementById('game');
const mainCtx = canvas.getContext('2d');
let ctx = mainCtx;          // swapped temporarily to draw the garage preview
let W = 0, H = 0, skyGrad = null, vignette = null, nitroVignette = null;
let renderScale = 1;  // lowered automatically if the machine can't keep 60 fps
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * renderScale;
  W = canvas.width = Math.floor(innerWidth * dpr);
  H = canvas.height = Math.floor(innerHeight * dpr);
  skyGrad = ctx.createLinearGradient(0, 0, 0, H * 0.5);
  skyGrad.addColorStop(0, TH.sky[0]);
  skyGrad.addColorStop(0.55, TH.sky[1]);
  skyGrad.addColorStop(1, TH.sky[2]);
  const r0 = Math.min(W, H) * 0.42, r1 = Math.hypot(W, H) * 0.55;
  vignette = ctx.createRadialGradient(W / 2, H / 2, r0, W / 2, H / 2, r1);
  vignette.addColorStop(0, 'rgba(0,0,0,0)');
  vignette.addColorStop(1, TH.night ? 'rgba(0,0,0,0.6)' : 'rgba(0,0,0,0.38)');
  nitroVignette = ctx.createRadialGradient(W / 2, H / 2, r0 * 0.8, W / 2, H / 2, r1);
  nitroVignette.addColorStop(0, 'rgba(76,201,240,0)');
  nitroVignette.addColorStop(1, 'rgba(76,201,240,0.35)');
}
addEventListener('resize', resize);

// ---------------------------------------------------------------- world constants
const SEG_LEN = 200;
const RUMBLE_LEN = 3;
const ROAD_W = 2000;            // half road width, world units
const LANES = 3;
const DRAW_DIST = 300;
const CAM_H = 1000;
const FOV = 100;
const CAM_DEPTH = 1 / Math.tan((FOV / 2) * Math.PI / 180);
const PLAYER_Z = CAM_H * CAM_DEPTH;
const FOG_DENSITY = 5;

const MAX_SPEED = SEG_LEN * 60;
const ACCEL = MAX_SPEED / 5;
const BRAKING = -MAX_SPEED;
const DECEL = -MAX_SPEED / 5;
const OFFROAD_DECEL = -MAX_SPEED / 2;
const OFFROAD_LIMIT = MAX_SPEED / 4;
const CENTRIFUGAL = 0.3;
const NITRO_MULT = 1.35;
const KMH_AT_MAX = 240;

const TOTAL_LAPS = 3;
const CAR_W = 500, CAR_H = 300;
const CAR_HALF = CAR_W / ROAD_W;   // car width in road-offset units
// half: width in road-offset units; accel / lateral / top: multipliers on acceleration, steering and top speed
const VEHICLES = {
  sport: { name: 'Xe thể thao', kind: 'sport', half: CAR_HALF,     accel: 1,    lateral: 1,    top: 1 },
  f1:    { name: 'Xe F1',       kind: 'f1',    half: 520 / ROAD_W, accel: 1.2,  lateral: 1.12, top: 1.08 },
  suv:   { name: 'SUV',         kind: 'suv',   half: 540 / ROAD_W, accel: 0.85, lateral: 0.9,  top: 0.94, tough: true },
  moto:  { name: 'Xe máy',      kind: 'moto',  half: 220 / ROAD_W, accel: 1.3,  lateral: 1.2,  top: 0.97 },
};
const veh = () => VEHICLES[settings.vehicle] || VEHICLES.sport;
const halfOf = (car) => (VEHICLES[car.kind] || VEHICLES.sport).half;

// ---------------------------------------------------------------- themes (terrain)
const THEMES = {
  sunset: {
    name: 'Núi hoàng hôn', sky: ['#24184a', '#a8487a', '#f6a66a'], sun: '#ffd98c', glow: '255,214,140',
    ridge: ['#8b4670', '#5b335e'], fog: '#e9926f', ground: '#2f6140', dust: '190,160,120',
    light: { road: '#5d5663', grass: '#356b43', rumble: '#f1ece4', lane: '#f3e6c4' },
    dark:  { road: '#58515e', grass: '#2f6140', rumble: '#c8423f', lane: null },
    scenery: 'forest', layout: 'mountain', clouds: 'rgba(255,190,190,0.35)',
  },
  city: {
    name: 'Thành phố đêm', sky: ['#05030f', '#1b1145', '#5a2378'], sun: '#f4f1ff', glow: '190,160,255', night: true,
    ridge: ['#24184a', '#160f30'], fog: '#2b1a4a', ground: '#16121e', dust: '120,110,140', skyline: true, stars: true,
    light: { road: '#2d2a36', grass: '#1b1724', rumble: '#ff2d95', lane: '#7ff6ff' },
    dark:  { road: '#29262f', grass: '#181420', rumble: '#24e1ff', lane: null },
    scenery: 'city', layout: 'city',
  },
  desert: {
    name: 'Sa mạc', sky: ['#2f7fd0', '#86c3ee', '#fbe3b3'], sun: '#fff4c8', glow: '255,240,190',
    ridge: ['#d39a6a', '#b8744a'], fog: '#f1d3a4', ground: '#d9ad66', dust: '226,190,130',
    light: { road: '#6e655d', grass: '#e2b872', rumble: '#f4efe6', lane: '#fff2cc' },
    dark:  { road: '#686057', grass: '#d8ab62', rumble: '#d0402b', lane: null },
    scenery: 'desert', layout: 'desert', clouds: 'rgba(255,255,255,0.75)',
  },
  snow: {
    name: 'Đèo tuyết', sky: ['#4f6e9e', '#a9c2e2', '#eef3fa'], sun: '#ffffff', glow: '255,255,255',
    ridge: ['#a9bcd6', '#8299b9'], fog: '#e1e9f4', ground: '#e8eef6', dust: '245,248,255', snow: true,
    light: { road: '#4f5563', grass: '#eef3f8', rumble: '#f4f4f4', lane: '#ffffff' },
    dark:  { road: '#4a505d', grass: '#e1e8f1', rumble: '#d1344a', lane: null },
    scenery: 'snow', layout: 'snow', clouds: 'rgba(255,255,255,0.6)',
  },
};
let TH = THEMES[settings.theme] || THEMES.sunset;
let PAL = {};
function makePalette() {
  PAL = {
    light: TH.light, dark: TH.dark,
    start:  { road: '#f4f4f4', grass: TH.light.grass, rumble: '#f4f4f4', lane: null },
    finish: { road: '#1a1a1a', grass: TH.light.grass, rumble: '#1a1a1a', lane: null },
  };
}

// ---------------------------------------------------------------- track
let segments = [];
let trackLength = 0;

function lastY() { return segments.length ? segments[segments.length - 1].p2.world.y : 0; }
function addSegment(curve, y) {
  const n = segments.length;
  segments.push({
    index: n,
    p1: { world: { y: lastY(), z: n * SEG_LEN }, camera: {}, screen: {} },
    p2: { world: { y, z: (n + 1) * SEG_LEN }, camera: {}, screen: {} },
    curve, sprites: [], cars: [], clip: 0, visible: false,
    color: Math.floor(n / RUMBLE_LEN) % 2 ? 'dark' : 'light',
  });
}
function addRoad(enter, hold, leave, curve, height) {
  const startY = lastY(), endY = startY + height * SEG_LEN, total = enter + hold + leave;
  for (let i = 0; i < enter; i++) addSegment(easeIn(0, curve, i / enter), easeInOut(startY, endY, i / total));
  for (let i = 0; i < hold; i++) addSegment(curve, easeInOut(startY, endY, (enter + i) / total));
  for (let i = 0; i < leave; i++) addSegment(easeInOut(curve, 0, i / leave), easeInOut(startY, endY, (enter + hold + i) / total));
}
const LEN = { S: 25, M: 50, L: 100 };
const CUR = { EASY: 2, MED: 4, HARD: 6 };
const HILL = { LOW: 20, MED: 40, HIGH: 60 };

const LAYOUTS = {
  mountain() {
    addRoad(LEN.M, LEN.M, LEN.M, 0, 0);
    addRoad(LEN.M, LEN.M, LEN.M, CUR.EASY, HILL.LOW);
    addRoad(LEN.S, LEN.S, LEN.S, 0, -HILL.LOW);
    addRoad(LEN.M, LEN.M, LEN.M, -CUR.MED, 0);             // S-bend
    addRoad(LEN.M, LEN.M, LEN.M, CUR.MED, HILL.MED);
    addRoad(LEN.L, LEN.L, LEN.L, 0, -HILL.MED);            // long valley
    addRoad(LEN.M, LEN.L, LEN.M, -CUR.HARD, HILL.LOW);     // hairpin left
    for (let i = 0; i < 4; i++) addRoad(10, 10, 10, 0, i % 2 ? -5 : 5); // bumps
    addRoad(LEN.M, LEN.M, LEN.M, CUR.HARD, 0);             // hairpin right
    addRoad(LEN.L, LEN.M, LEN.L, 0, HILL.HIGH);            // big climb
    addRoad(LEN.M, LEN.M, LEN.M, -CUR.EASY, -HILL.MED);
    addRoad(LEN.M, LEN.M, LEN.M, CUR.MED, 0);
    addRoad(LEN.M, LEN.M, LEN.M, -CUR.MED, -HILL.LOW);
  },
  city() {   // flat blocks with sharp corners
    addRoad(LEN.M, LEN.M, LEN.M, 0, 0);
    addRoad(LEN.S, LEN.M, LEN.S, CUR.HARD, 0);
    addRoad(LEN.M, LEN.M, LEN.M, 0, HILL.LOW);
    addRoad(LEN.S, LEN.M, LEN.S, -CUR.HARD, 0);
    addRoad(LEN.L, LEN.M, LEN.L, 0, -HILL.LOW);
    addRoad(LEN.S, LEN.S, LEN.S, CUR.MED, 0);
    addRoad(LEN.S, LEN.S, LEN.S, -CUR.MED, 0);
    addRoad(LEN.M, LEN.M, LEN.M, 0, 0);
    addRoad(LEN.S, LEN.L, LEN.S, CUR.HARD, HILL.LOW);
    addRoad(LEN.M, LEN.M, LEN.M, -CUR.EASY, 0);
    addRoad(LEN.S, LEN.M, LEN.S, -CUR.HARD, -HILL.LOW);
    addRoad(LEN.L, LEN.M, LEN.L, 0, 0);
    addRoad(LEN.S, LEN.M, LEN.S, CUR.MED, 0);
  },
  desert() { // long straights over big dunes
    addRoad(LEN.M, LEN.M, LEN.M, 0, 0);
    addRoad(LEN.L, LEN.L, LEN.L, 0, HILL.HIGH);
    addRoad(LEN.L, LEN.M, LEN.L, CUR.EASY, -HILL.HIGH);
    for (let i = 0; i < 6; i++) addRoad(15, 15, 15, 0, i % 2 ? -10 : 10);
    addRoad(LEN.M, LEN.M, LEN.M, -CUR.MED, HILL.MED);
    addRoad(LEN.L, LEN.L, LEN.L, 0, -HILL.MED);
    addRoad(LEN.M, LEN.L, LEN.M, CUR.MED, HILL.LOW);
    addRoad(LEN.L, LEN.M, LEN.L, -CUR.EASY, 0);
  },
  snow() {   // winding mountain pass
    addRoad(LEN.M, LEN.M, LEN.M, 0, 0);
    addRoad(LEN.S, LEN.M, LEN.S, -CUR.MED, HILL.MED);
    addRoad(LEN.S, LEN.M, LEN.S, CUR.HARD, HILL.LOW);
    addRoad(LEN.S, LEN.M, LEN.S, -CUR.HARD, HILL.MED);
    addRoad(LEN.M, LEN.S, LEN.M, CUR.MED, -HILL.LOW);
    addRoad(LEN.S, LEN.M, LEN.S, -CUR.MED, HILL.HIGH);
    addRoad(LEN.L, LEN.M, LEN.L, CUR.EASY, -HILL.MED);
    addRoad(LEN.S, LEN.M, LEN.S, -CUR.HARD, 0);
    addRoad(LEN.S, LEN.M, LEN.S, CUR.HARD, -HILL.LOW);
  },
};
let startIdx = 0;
function buildTrack() {
  segments = [];
  (LAYOUTS[TH.layout] || LAYOUTS.mountain)();
  addRoad(LEN.L, LEN.L, LEN.L, 0, -lastY() / SEG_LEN);   // back down to zero
  addRoad(LEN.M, LEN.M, LEN.M, 0, 0);
  startIdx = Math.floor(PLAYER_Z / SEG_LEN);
  segments[startIdx].color = 'start';
  segments[startIdx + 1].color = 'start';
  for (let i = 0; i < RUMBLE_LEN; i++) segments[segments.length - 1 - i].color = 'finish';
  trackLength = segments.length * SEG_LEN;
  addScenery();
  buildMinimap();
}

// minimap: integrate the curves into a 2D path (the course is open, it doesn't need to close)
let mapPts = [];
function buildMinimap() {
  let x = 0, y = 0, hd = 0;
  const pts = [];
  for (let i = 0; i < segments.length; i++) {
    hd += segments[i].curve * 0.0018;
    x += Math.sin(hd); y -= Math.cos(hd);
    if (i % 4 === 0) pts.push([x, y]);
  }
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs), minY = Math.min(...ys);
  const span = Math.max(Math.max(...xs) - minX, Math.max(...ys) - minY) || 1;
  const offX = (1 - (Math.max(...xs) - minX) / span) / 2, offY = (1 - (Math.max(...ys) - minY) / span) / 2;
  mapPts = pts.map(([px, py]) => [offX + (px - minX) / span, offY + (py - minY) / span]);
}
const findSegment = (z) => segments[Math.floor(z / SEG_LEN) % segments.length];

// ---------------------------------------------------------------- scenery sprites
const SPRITE_DEF = {
  pine:     { w: 900,  h: 1500, collide: true },
  snowpine: { w: 900,  h: 1500, collide: true },
  bush:     { w: 700,  h: 380,  collide: false },
  rock:     { w: 600,  h: 420,  collide: true },
  lamp:     { w: 160,  h: 1500, collide: true },
  sign:     { w: 1500, h: 1000, collide: true },
  building: { w: 1800, h: 3600, collide: true },
  cactus:   { w: 420,  h: 1000, collide: true },
  palm:     { w: 900,  h: 1700, collide: true },
  snowman:  { w: 500,  h: 800,  collide: true },
  gantry:   { w: ROAD_W * 2.7, h: 2000, collide: false },
};
const SIGN_TEXT = ['HAND RACER', 'NẮM CHẶT TAY!', '👍 = NITRO', 'MEDIAPIPE', 'XÒE TAY = PHANH'];

function addSprite(n, type, offset, extra = {}) {
  if (n < 0 || n >= segments.length) return;
  const def = SPRITE_DEF[type];
  segments[n].sprites.push({ type, offset, w: def.w, h: def.h, collide: def.collide, ...extra });
}
function addScenery() {
  const sc = TH.scenery;
  const tints = [['#1e4a36', '#29604a'], ['#24503a', '#2f6a4c'], ['#2c4a2e', '#3b6339']];
  const bld = ['#2a2148', '#1f1a3a', '#33285a', '#241d44', '#3b2d63'];
  const neon = ['#ff2d95', '#24e1ff', '#ffd166', '#9b5cff'];
  for (let n = 10; n < segments.length;) {
    const side = Math.random() < 0.5 ? -1 : 1;
    const t = Math.random();
    if (sc === 'city') {
      addSprite(n, 'building', side * rnd(1.55, 3.2), { w: rnd(1300, 2500), h: rnd(2600, 6800), c: pick(bld), neon: pick(neon), seed: Math.floor(rnd(1, 1e6)) });
      if (Math.random() < 0.5) addSprite(n, 'building', -side * rnd(1.55, 3.2), { w: rnd(1300, 2500), h: rnd(2600, 6800), c: pick(bld), neon: pick(neon), seed: Math.floor(rnd(1, 1e6)) });
      n += 3 + Math.floor(Math.random() * 3);
    } else if (sc === 'desert') {
      if (t < 0.5) addSprite(n, 'cactus', side * rnd(1.4, 4), { s: rnd(0.7, 1.4) });
      else if (t < 0.8) addSprite(n, 'rock', side * rnd(1.4, 4), { s: rnd(0.8, 1.8), tint: ['#b8653f', '#d3825a'] });
      else addSprite(n, 'palm', side * rnd(1.5, 3), { s: rnd(0.8, 1.2) });
      n += 4 + Math.floor(Math.random() * 6);
    } else if (sc === 'snow') {
      if (t < 0.65) addSprite(n, 'snowpine', side * rnd(1.5, 4.5), { s: rnd(0.8, 1.4) });
      else if (t < 0.92) addSprite(n, 'rock', side * rnd(1.4, 3), { s: rnd(0.6, 1.3), snowy: true });
      else addSprite(n, 'snowman', side * rnd(1.4, 2.2), { s: rnd(0.8, 1.1) });
      n += 3 + Math.floor(Math.random() * 3);
    } else {
      if (t < 0.6) addSprite(n, 'pine', side * rnd(1.5, 4.5), { tint: pick(tints), s: rnd(0.8, 1.3) });
      else if (t < 0.85) addSprite(n, 'bush', side * rnd(1.3, 3), { s: rnd(0.7, 1.2) });
      else addSprite(n, 'rock', side * rnd(1.4, 3), { s: rnd(0.6, 1.2) });
      n += 3 + Math.floor(Math.random() * 3);
    }
  }
  const lampStep = sc === 'city' ? 20 : 40;
  for (let n = 20; n < segments.length; n += lampStep) {
    addSprite(n, 'lamp', -1.3, { neon: sc === 'city' ? pick(neon) : null });
    addSprite(n, 'lamp', 1.3, { neon: sc === 'city' ? pick(neon) : null });
  }
  [60, 400, 800, 1200, 1600].forEach((n, i) => addSprite(n, 'sign', i % 2 ? 1.9 : -1.9, { text: SIGN_TEXT[i % SIGN_TEXT.length] }));
  for (const seg of segments) for (const s of seg.sprites) if (s.s) { s.w *= s.s; s.h *= s.s; }
  addSprite(startIdx + 3, 'gantry', 0);
}

// ---------------------------------------------------------------- traffic
const CAR_COLORS = ['#3a86ff', '#ffbe0b', '#8338ec', '#06d6a0', '#ef476f', '#f1f1f1', '#ff7b00'];
let cars = [];
function resetCars() {
  cars = [];
  for (const seg of segments) seg.cars = [];
  for (let i = 0; i < diff().cars; i++) {
    const z = Math.floor(rnd(0.08, 1) * segments.length) * SEG_LEN;
    const car = { z, offset: pick([-0.66, 0, 0.66]) + rnd(-0.08, 0.08), speed: MAX_SPEED * rnd(0.22, 0.5), color: pick(CAR_COLORS), brake: false, kind: Math.random() < 0.3 ? 'suv' : 'sedan' };
    car.target = car.offset;
    cars.push(car);
    findSegment(z).cars.push(car);
  }
}
function updateCars(dt) {
  for (const car of cars) {
    const oldSeg = findSegment(car.z);
    // occasionally change lane
    if (Math.random() < dt * 0.08) car.target = pick([-0.66, 0, 0.66]);
    car.offset += clamp(car.target - car.offset, -dt * 0.4, dt * 0.4);
    car.z = wrap(car.z, dt * car.speed, trackLength);
    const newSeg = findSegment(car.z);
    if (oldSeg !== newSeg) {
      oldSeg.cars.splice(oldSeg.cars.indexOf(car), 1);
      newSeg.cars.push(car);
    }
  }
}

// ---------------------------------------------------------------- AI racers
const RACER_NAMES = ['Minh', 'Lan', 'Tuấn', 'Hà', 'Khoa', 'Vy', 'Phong', 'Nhi', 'Bảo'];
const PAINTS = ['#e63946', '#3a86ff', '#ffbe0b', '#8338ec', '#06d6a0', '#ff7b00', '#f1f1f1', '#ff4fa3', '#222831'];
let racers = [];
function resetRacers() {
  for (const r of racers) { const seg = findSegment(r.z); const i = seg.cars.indexOf(r); if (i >= 0) seg.cars.splice(i, 1); }
  racers = [];
  const n = settings.racers - 1;
  const colors = PAINTS.filter((c) => c.toLowerCase() !== settings.color.toLowerCase());
  const kinds = Object.keys(VEHICLES);
  const [lo, hi] = diff().ai;
  const names = [...RACER_NAMES].sort(() => Math.random() - 0.5);
  for (let i = 0; i < n; i++) {
    // grid: two by two in front of the player, who starts at the back
    const row = Math.floor(i / 2) + 1;
    const lane = i % 2 ? 0.42 : -0.42;
    const r = {
      racer: true, name: names[i], color: colors[i % colors.length], kind: kinds[(i + 1) % kinds.length],
      dist: row * SEG_LEN * 5 - (i % 2) * SEG_LEN * 2, offset: lane, target: lane, speed: 0,
      skill: rnd(lo, hi), finished: false, finishTime: 0, pos: 0, brake: false,
    };
    r.z = wrap(PLAYER_Z, r.dist, trackLength);
    racers.push(r);
    findSegment(r.z).cars.push(r);
  }
}
const LANES_X = [-0.66, 0, 0.66];
function updateRacers(dt) {
  const racing = game.state === 'race' || game.state === 'finished';
  const me = playerProgress();
  const pz = wrap(game.position, PLAYER_Z, trackLength);
  for (const r of racers) {
    const oldSeg = findSegment(r.z);
    if (racing) {
      const v = VEHICLES[r.kind];
      let target = MAX_SPEED * r.skill * v.top * (1 - Math.min(0.25, Math.abs(oldSeg.curve) * 0.035));
      // rubber band: keep the pack within reach of the player
      const gap = r.dist - me;
      if (gap > trackLength * 0.12) target *= 0.9;
      else if (gap < -trackLength * 0.12) target *= 1.08;
      if (r.finished) target *= 0.45;
      const acc = ACCEL * v.accel * 0.9;
      r.brake = target < r.speed - 200;
      r.speed += clamp(target - r.speed, -acc * dt * 2, acc * dt);
      // look a few segments ahead and change lane around slower cars (and the player)
      for (let n = 1; n <= 5; n++) {
        const seg = segments[(oldSeg.index + n) % segments.length];
        const blocker = seg.cars.find((c) => c !== r && c.speed < r.speed && Math.abs(c.offset - r.offset) < 0.35);
        const playerThere = findSegment(pz) === seg && game.speed < r.speed && Math.abs(game.playerX - r.offset) < 0.35;
        if (blocker || playerThere) {
          const bx = blocker ? blocker.offset : game.playerX;
          r.target = LANES_X.reduce((best, l) => (Math.abs(l - bx) > Math.abs(best - bx) ? l : best), LANES_X[0]);
          break;
        }
      }
      if (Math.random() < dt * 0.05) r.target = pick(LANES_X) * 0.8;
      r.offset += clamp(r.target - r.offset, -dt * 0.9, dt * 0.9);
      // can't drive through the player from behind
      if (oldSeg === findSegment(pz) && r.speed > game.speed && overlap(r.offset, halfOf(r), game.playerX, veh().half, 0.8)) r.speed = game.speed * 0.95;
      r.dist += r.speed * dt;
      if (!r.finished && r.dist >= settings.laps * trackLength) { r.finished = true; r.finishTime = game.clock; }
    }
    r.z = wrap(PLAYER_Z, r.dist % trackLength, trackLength);
    const newSeg = findSegment(r.z);
    if (oldSeg !== newSeg) {
      const i = oldSeg.cars.indexOf(r);
      if (i >= 0) oldSeg.cars.splice(i, 1);
      newSeg.cars.push(r);
    }
  }
}
function playerProgress() {
  return game.state === 'finished' ? settings.laps * trackLength : (game.lap - 1) * trackLength + game.position;
}
// live order: finished racers by time, then everybody else by distance
function computeStandings() {
  const list = racers.map((r) => ({ name: r.name, color: r.color, prog: r.dist, finished: r.finished, time: r.finishTime, ref: r }));
  list.push({ name: 'Bạn', color: settings.color, prog: playerProgress(), finished: game.state === 'finished', time: game.finishTime, me: true });
  list.sort((a, b) => (a.finished && b.finished ? a.time - b.time : a.finished ? -1 : b.finished ? 1 : b.prog - a.prog));
  list.forEach((s, i) => { if (s.ref) s.ref.pos = i + 1; });
  return list;
}

// ---------------------------------------------------------------- game state
const game = {
  state: 'menu', // menu | ready | countdown | race | finished
  position: 0, speed: 0, playerX: 0, steer: 0,
  lap: 1, lapTime: 0, totalTime: 0, lapTimes: [], clock: 0, finishTime: 0,
  best: 0, place: 0, prevPlace: 0, standings: [], banner: null,
  nitro: 1, usingNitro: false, braking: false, gas: false, paused: false,
  countdown: 0, startHold: 0, shake: 0, flash: 0, punch: 0, fireworks: 0, time: 0, lastBeep: 0,
  bgFar: 0, bgNear: 0, inputMode: 'keyboard', lean: 0,
};
const bestKey = () => 'handracer.best.' + settings.theme;
function resetRace() {
  Object.assign(game, {
    position: 0, speed: 0, playerX: 0, steer: 0, lean: 0, lap: 1, lapTime: 0, totalTime: 0, lapTimes: [], nitro: 1, startHold: 0,
    clock: 0, finishTime: 0, place: 0, prevPlace: 0, standings: [], banner: null, fireworks: 0, punch: 0, paused: false,
    best: Number(localStorage.getItem(bestKey())) || 0,
  });
  resetCars();
  racers = [];
  particles.length = 0;
  ui.results.classList.add('hidden');
}

// ---------------------------------------------------------------- keyboard
const keys = {};
let kbSteer = 0;
addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (e.code === 'KeyM') audio.toggle();
  if (e.code === 'KeyV') setSetting('view', settings.view === 'cabin' ? 'chase' : 'cabin');
  if (e.code === 'KeyB') { const ks = Object.keys(VEHICLES); setSetting('vehicle', ks[(ks.indexOf(settings.vehicle) + 1) % ks.length]); }
  if (e.code === 'Escape' && game.state !== 'menu') togglePause();
  if (e.code === 'Enter' && !game.paused && (game.state === 'ready' || game.state === 'finished')) startCountdown();
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
});
addEventListener('keyup', (e) => { keys[e.code] = false; });

function readControls(dt) {
  const kLeft = keys.ArrowLeft || keys.KeyA, kRight = keys.ArrowRight || keys.KeyD;
  const target = (kRight ? 1 : 0) - (kLeft ? 1 : 0);
  kbSteer += clamp(target - kbSteer, -dt * 6, dt * 6);
  const c = { steer: 0, gas: false, brake: false, nitro: false };
  if (hand.active) Object.assign(c, { steer: hand.steer, gas: hand.gas, brake: hand.brake, nitro: hand.nitro });
  if (kLeft || kRight || Math.abs(kbSteer) > 0.01) c.steer = kbSteer;
  if (keys.ArrowUp || keys.KeyW) c.gas = true;
  if (keys.ArrowDown || keys.KeyS) c.brake = true;
  if (keys.Space) c.nitro = true;
  return c;
}

// ---------------------------------------------------------------- hand tracking
const hand = {
  ready: false, active: false, count: 0, fists: 0,
  steer: 0, angle: 0, wheelDeg: 0, g: ['', ''], gas: false, brake: false, nitro: false,
  gasT: -1e9, brakeT: -1e9, nitroT: -1e9, seenT: -1e9, labels: ['—', '—'],
};
let recognizer = null;           // main-thread fallback only
let worker = null, workerBusy = false, frameId = 0, lastVideoTime = -1;
let HAND_CONNECTIONS = [];
let trackKind = 'hand';          // which vision task is running: hand | face
const FRAME_W = 480, FRAME_H = 360; // frames sent to the recognizer (the model downsizes anyway)
const video = document.getElementById('video');
const overlay = document.getElementById('overlay');
const octx = overlay.getContext('2d');
hand.stats = { mode: '', delegate: '', inferMs: 0, latencyMs: 0, fps: 0, frames: 0, fpsT: 0 };

// One Euro filter: smooths jitter when the hands are still, follows instantly when they move.
class OneEuro {
  constructor(minCutoff = 1.5, beta = 0.05, dCutoff = 1) { Object.assign(this, { minCutoff, beta, dCutoff }); this.reset(); }
  reset() { this.x = null; this.dx = 0; this.t = 0; }
  static alpha(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
  filter(x, t) {
    if (this.x === null) { this.x = x; this.t = t; return x; }
    const dt = Math.max(0.001, (t - this.t) / 1000);
    this.t = t;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * ((x - this.x) / dt - this.dx);
    this.x += OneEuro.alpha(this.minCutoff + this.beta * Math.abs(this.dx), dt) * (x - this.x);
    return this.x;
  }
}
const angleFilter = new OneEuro(1.5, 0.05);

const AI_PREFER = new URLSearchParams(location.search).get('ai') === 'cpu' ? 'CPU' : 'GPU';
function initWorker(prefer = AI_PREFER) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('./vision-worker.js', import.meta.url), { type: 'module' });
    const timer = setTimeout(() => { w.terminate(); reject(new Error('worker timeout')); }, 45000);
    w.onerror = (e) => { clearTimeout(timer); w.terminate(); reject(new Error(e.message || 'worker error')); };
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'ready') {
        clearTimeout(timer);
        HAND_CONNECTIONS = m.connections;
        hand.stats.delegate = m.delegate;
        w.onmessage = onWorkerMessage;
        resolve(w);
      } else if (m.type === 'error') { clearTimeout(timer); w.terminate(); reject(new Error(m.message)); }
    };
    const t = TASKS[trackKind];
    w.postMessage({ type: 'init', kind: trackKind, mpUrl: MP_URL, wasmUrl: WASM_URL, modelUrl: t.model, options: t.options, prefer });
  });
}
function onWorkerMessage(e) {
  const m = e.data;
  if (m.type !== 'result') return;
  workerBusy = false;
  lastResultAt = performance.now();
  const now = lastResultAt;
  hand.stats.inferMs = lerp(hand.stats.inferMs, m.ms, 0.2);
  hand.stats.latencyMs = lerp(hand.stats.latencyMs, now - m.sentAt, 0.2);
  processResult(m, now);
}
function processResult(m, now) {
  if (trackKind === 'face') processFace(m.landmarks[0], m.blend || {}, now);
  else processHands(m.landmarks, m.gestures, now);
}

async function initMainThreadRecognizer() {
  const vision = await import(MP_URL);
  const t = TASKS[trackKind], Task = vision[t.cls];
  const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
  const create = (delegate) => Task.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: t.model, delegate }, runningMode: 'VIDEO', ...t.options,
  });
  try { recognizer = await create('GPU'); hand.stats.delegate = 'GPU'; }
  catch (e) { recognizer = await create('CPU'); hand.stats.delegate = 'CPU'; }
  HAND_CONNECTIONS = Task.HAND_CONNECTIONS || [];
}

// switching between hand and face control: stop the old model and camera before starting the new one
let trackGen = 0;
function stopTracking() {
  trackGen++;
  if (worker) worker.terminate();
  worker = null; recognizer = null; workerBusy = false; lastResultAt = 0; firstSentAt = 0; switchingToCpu = false;
  if (video.srcObject) video.srcObject.getTracks().forEach((t) => t.stop());
  video.srcObject = null;
  hand.ready = false; hand.count = 0; hand.active = false;
  angleFilter.reset();
}

async function initHands(onStatus) {
  trackKind = settings.control;
  onStatus(trackKind === 'face' ? 'Đang tải mô hình nhận diện khuôn mặt…' : 'Đang tải mô hình nhận diện cử chỉ…');
  try {
    worker = await initWorker();
    hand.stats.mode = 'worker';
  } catch (e) {
    console.warn('Worker unavailable, running recognizer on the main thread', e);
    await initMainThreadRecognizer();
    hand.stats.mode = 'main';
  }
  onStatus('Đang mở camera… (hãy cho phép truy cập camera)');
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60 }, facingMode: 'user' }, audio: false,
  });
  video.srcObject = stream;
  await video.play();
  overlay.width = FRAME_W;
  overlay.height = FRAME_H;
  hand.ready = true;
  if (worker && 'requestVideoFrameCallback' in video) {
    const gen = trackGen;
    const onFrame = () => { if (gen !== trackGen) return; sendFrame(); video.requestVideoFrameCallback(onFrame); };
    video.requestVideoFrameCallback(onFrame);
  }
}

// Send the newest camera frame to the worker. Frames that arrive while it is busy are dropped,
// so the result is always about the latest frame (lowest latency) instead of queueing up.
let lastResultAt = 0, firstSentAt = 0, switchingToCpu = false;
function sendFrame() {
  if (!worker || video.readyState < 2) return;
  // watchdog: if the GPU worker never answers (some browsers/drivers), restart it on the CPU
  if (workerBusy) {
    const stuckSince = lastResultAt || firstSentAt;
    if (!switchingToCpu && hand.stats.delegate === 'GPU' && stuckSince && performance.now() - stuckSince > 5000) {
      switchingToCpu = true;
      console.warn('GPU worker not responding, switching to CPU');
      worker.terminate();
      worker = null;
      initWorker('CPU').then((w) => { worker = w; workerBusy = false; lastResultAt = 0; firstSentAt = 0; })
        .catch((e) => console.error('CPU worker failed', e));
    }
    return;
  }
  if (!firstSentAt) firstSentAt = performance.now();
  workerBusy = true;
  const id = ++frameId;
  createImageBitmap(video, { resizeWidth: FRAME_W, resizeHeight: FRAME_H, resizeQuality: 'low' })
    .then((bitmap) => {
      const t = performance.now();
      worker.postMessage({ type: 'frame', bitmap, ts: t, sentAt: t, id }, [bitmap]);
    })
    .catch(() => { workerBusy = false; });
}

// Between AI results (which arrive at camera rate or slower), extrapolate the wheel angle
// from its current velocity. This hides part of the recognition latency.
function predictHands(now) {
  if (trackKind !== 'hand' || !hand.ready || hand.count !== 2 || !hand.filtT) return;
  const ahead = Math.min(0.08, (now - hand.filtT) / 1000 + hand.stats.latencyMs / 2000);
  const v = Math.abs(hand.filtV) < 15 ? 0 : hand.filtV;  // ignore tiny drift
  const a = clamp(hand.filtA + v * ahead, -110, 110);
  hand.steer = steerFromAngle(a);
  hand.wheelDeg = a;
}

// called every animation frame
function updateHands(now) {
  predictHands(now);
  if (!hand.ready || video.readyState < 2 || video.currentTime === lastVideoTime) return;
  if (worker || switchingToCpu) {
    if (!worker) return;
    if (!('requestVideoFrameCallback' in video)) { lastVideoTime = video.currentTime; sendFrame(); }
    return;
  }
  lastVideoTime = video.currentTime;
  const t0 = performance.now();
  const res = recognizer[TASKS[trackKind].run](video, now);
  hand.stats.inferMs = lerp(hand.stats.inferMs, performance.now() - t0, 0.2);
  hand.stats.latencyMs = hand.stats.inferMs;
  if (trackKind === 'face') {
    const blend = {};
    const b = res.faceBlendshapes && res.faceBlendshapes[0];
    if (b) for (const c of b.categories) blend[c.categoryName] = c.score;
    processFace((res.faceLandmarks || [])[0], blend, now);
  } else processHands(res.landmarks, res.gestures.map((g) => (g[0] ? g[0].categoryName : 'None')), now);
}

const GESTURE_LABEL = {
  Closed_Fist: '✊ Nắm', Open_Palm: '🖐 Xòe', Thumb_Up: '👍 Nitro', Thumb_Down: '👎',
  Pointing_Up: '☝️', Victory: '✌️', ILoveYou: '🤟', None: '· · ·',
};
function palmCenter(lm) {
  const ids = [0, 5, 9, 13, 17];
  let x = 0, y = 0;
  for (const i of ids) { x += lm[i].x; y += lm[i].y; }
  return { x: x / ids.length, y: y / ids.length };
}
function steerFromAngle(deg) {
  const m = Math.abs(deg);
  const { deadzone, maxDeg } = diff();
  if (m < deadzone) return 0;
  return Math.sign(deg) * Math.min(1, (m - deadzone) / (maxDeg - deadzone));
}

function tickStats(now) {
  const st = hand.stats;
  st.frames++;
  if (now - st.fpsT > 1000) { st.fps = st.frames * 1000 / (now - st.fpsT); st.frames = 0; st.fpsT = now; }
}

function processFace(lm, blend, now) {
  tickStats(now);
  const vw = video.videoWidth || 640, vh = video.videoHeight || 480;
  hand.count = lm ? 1 : 0;
  if (lm) hand.seenT = now;
  hand.active = now - hand.seenT < 400;
  let eyes = null;
  if (lm) {
    // outer eye corners, mirrored so tilting your head to the right steers right
    eyes = [lm[33], lm[263]].map((p) => ({ mx: 1 - p.x, y: p.y, rawX: p.x })).sort((a, b) => a.mx - b.mx);
    const [L, R] = eyes;
    hand.angle = Math.atan2((R.y - L.y) * vh, (R.mx - L.mx) * vw) * 180 / Math.PI;
    const a = angleFilter.filter(hand.angle, now);
    const m = Math.abs(a);
    hand.steer = m < FACE.deadzone ? 0 : Math.sign(a) * Math.min(1, (m - FACE.deadzone) / (FACE.maxDeg - FACE.deadzone));
    hand.wheelDeg = hand.steer * 100;
    const mouth = blend.jawOpen || 0;
    const brow = Math.max(blend.browInnerUp || 0, ((blend.browOuterUpLeft || 0) + (blend.browOuterUpRight || 0)) / 2);
    if (mouth > FACE.mouth) hand.brakeT = now;
    if (brow > FACE.brow) hand.nitroT = now;
    hand.faceStraight = m < 8 && mouth < FACE.mouth;
  } else {
    hand.steer *= 0.7;
    hand.wheelDeg *= 0.7;
    hand.faceStraight = false;
    angleFilter.reset();
  }
  const alive = !!lm;
  hand.brake = alive && now - hand.brakeT < GESTURE_LATCH_MS;
  hand.nitro = alive && now - hand.nitroT < GESTURE_LATCH_MS;
  hand.gas = alive && !hand.brake;   // face mode: always on the gas unless braking
  hand.g = ['', ''];
  hand.labels = alive ? [hand.brake ? '😮 Phanh' : '🙂 Ga', hand.nitro ? '🤨 Nitro' : '—'] : ['—', '—'];
  drawFaceOverlay(lm, eyes);
}

function drawFaceOverlay(lm, eyes) {
  const w = overlay.width, h = overlay.height;
  octx.clearRect(0, 0, w, h);
  if (!lm) return;
  octx.fillStyle = hand.brake ? '#ff4d4d' : hand.nitro ? '#4cc9f0' : '#ffd166';
  for (let i = 0; i < lm.length; i += 2) octx.fillRect(lm[i].x * w - 1, lm[i].y * h - 1, 2, 2);
  octx.strokeStyle = '#ff8a3d';
  octx.lineWidth = 5;
  octx.beginPath();
  octx.moveTo(eyes[0].rawX * w, eyes[0].y * h);
  octx.lineTo(eyes[1].rawX * w, eyes[1].y * h);
  octx.stroke();
}

function processHands(landmarks, gestureNames, now) {
  tickStats(now);

  const vw = video.videoWidth || 640, vh = video.videoHeight || 480;
  const hands = landmarks.map((lm, i) => {
    const c = palmCenter(lm);
    // mx = mirrored x, so "left" means left on the (mirrored) screen = user's left hand
    return { lm, g: gestureNames[i] || 'None', mx: 1 - c.x, y: c.y, rawX: c.x };
  }).sort((a, b) => a.mx - b.mx);

  hand.count = hands.length;
  if (hands.length) hand.seenT = now;
  hand.active = now - hand.seenT < 400;

  if (hands.length === 2) {
    const [L, R] = hands;
    hand.angle = Math.atan2((R.y - L.y) * vh, (R.mx - L.mx) * vw) * 180 / Math.PI;
    const a = angleFilter.filter(hand.angle, now);
    hand.filtA = a;
    hand.filtV = angleFilter.dx;   // deg/s, used to predict between AI results
    hand.filtT = now;
    hand.steer = steerFromAngle(a);
    hand.wheelDeg = clamp(a, -110, 110);
    hand.twoT = now;
  } else {
    // a hand dropped out: let the wheel return to centre, restart the filter when both are back
    hand.steer *= 0.7;
    hand.wheelDeg *= 0.7;
    if (now - (hand.twoT || 0) > 250) angleFilter.reset();
  }

  const gs = hands.map((h) => h.g);
  const fists = gs.filter((g) => g === 'Closed_Fist').length;
  const palm = gs.includes('Open_Palm');
  const thumb = gs.includes('Thumb_Up');
  hand.fists = fists;
  hand.g = [hands[0] ? hands[0].g : '', hands[1] ? hands[1].g : ''];
  const grip = diff().autoGas ? hands.length > 0 : (fists > 0 || thumb);
  if (grip && !palm) hand.gasT = now;
  if (palm) hand.brakeT = now;
  if (thumb && hands.length === 2) hand.nitroT = now;
  const alive = hands.length > 0;
  hand.gas = alive && now - hand.gasT < GESTURE_LATCH_MS;
  hand.brake = alive && now - hand.brakeT < GESTURE_LATCH_MS;
  hand.nitro = alive && now - hand.nitroT < GESTURE_LATCH_MS;
  hand.labels = [hands[0] ? GESTURE_LABEL[hands[0].g] || hands[0].g : '—', hands[1] ? GESTURE_LABEL[hands[1].g] || hands[1].g : '—'];

  drawOverlay(hands);
}

// overlay (canvas is mirrored by CSS, so draw in raw normalized coordinates)
function drawOverlay(hands) {
  const w = overlay.width, h = overlay.height;
  octx.clearRect(0, 0, w, h);
  octx.lineWidth = 3;
  octx.strokeStyle = '#ffd166';
  for (const hd of hands) {
    octx.beginPath();
    for (const c of HAND_CONNECTIONS) {
      const p = hd.lm[c.start], q = hd.lm[c.end];
      octx.moveTo(p.x * w, p.y * h); octx.lineTo(q.x * w, q.y * h);
    }
    octx.stroke();
    octx.fillStyle = '#ef476f';
    for (const p of hd.lm) { octx.beginPath(); octx.arc(p.x * w, p.y * h, 3, 0, Math.PI * 2); octx.fill(); }
  }
  if (hands.length === 2) {
    octx.strokeStyle = '#ff8a3d';
    octx.lineWidth = 5;
    octx.beginPath();
    octx.moveTo(hands[0].rawX * w, hands[0].y * h);
    octx.lineTo(hands[1].rawX * w, hands[1].y * h);
    octx.stroke();
  }
}

// ---------------------------------------------------------------- audio
const audio = {
  ctx: null, gain: null, osc: null, osc2: null, filter: null, muted: false,
  init() {
    if (this.ctx) return;
    try {
      const ac = this.ctx = new AudioContext();
      this.osc = ac.createOscillator(); this.osc.type = 'sawtooth';
      this.osc2 = ac.createOscillator(); this.osc2.type = 'square';
      this.filter = ac.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.frequency.value = 700;
      this.gain = ac.createGain(); this.gain.gain.value = 0;
      this.osc.connect(this.filter); this.osc2.connect(this.filter);
      this.filter.connect(this.gain); this.gain.connect(ac.destination);
      this.osc.start(); this.osc2.start();
    } catch (e) { console.warn('audio disabled', e); }
  },
  update(speedPct, nitro) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const f = 45 + speedPct * 160 + (nitro ? 30 : 0);
    this.osc.frequency.setTargetAtTime(f, t, 0.06);
    this.osc2.frequency.setTargetAtTime(f * 0.5, t, 0.06);
    this.filter.frequency.setTargetAtTime(500 + speedPct * 1200, t, 0.1);
    this.gain.gain.setTargetAtTime(this.muted || game.paused || game.state === 'menu' ? 0 : 0.035 + speedPct * 0.03, t, 0.1);
  },
  crash() {
    if (!this.ctx || this.muted) return;
    const ac = this.ctx, len = ac.sampleRate * 0.25;
    const buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2;
    const src = ac.createBufferSource(), g = ac.createGain();
    g.gain.value = 0.25; src.buffer = buf; src.connect(g); g.connect(ac.destination); src.start();
  },
  beep(freq, dur = 0.15, type = 'square', vol = 0.1) {
    if (!this.ctx || this.muted) return;
    const ac = this.ctx, o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime;
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(ac.destination); o.start(t); o.stop(t + dur + 0.02);
  },
  boom() {
    if (!this.ctx || this.muted) return;
    const ac = this.ctx, len = ac.sampleRate * 0.5;
    const buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
    const src = ac.createBufferSource(), g = ac.createGain(), f = ac.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 600;
    g.gain.value = 0.18; src.buffer = buf; src.connect(f); f.connect(g); g.connect(ac.destination); src.start();
  },
  fanfare(place) {
    const notes = place === 1 ? [523, 659, 784, 1047, 784, 1047, 1319] : place <= 3 ? [523, 659, 784, 1047] : [392, 349, 330, 262];
    notes.forEach((f, i) => setTimeout(() => this.beep(f, 0.24, 'triangle', 0.14), i * 150));
  },
  toggle() { this.muted = !this.muted; },
};

// ---------------------------------------------------------------- update
// easy: both hands visible and not open; normal: two fists
function startGesture() {
  if (trackKind === 'face') return hand.count === 1 && hand.faceStraight;
  if (hand.count !== 2) return false;
  return diff().autoGas ? !hand.g.includes('Open_Palm') : hand.fists === 2;
}
function startCountdown() {
  resetRace();
  resetRacers();
  game.state = 'countdown';
  game.countdown = 3;
  game.lastBeep = 0;
}

function update(dt) {
  game.time += dt;
  const c = readControls(dt);
  const pSeg = findSegment(game.position + PLAYER_Z);
  const speedPct = game.speed / MAX_SPEED;
  const startPos = game.position;

  if (game.state === 'menu') {
    // attract mode: cruise down the middle of the road
    c.steer = clamp(-game.playerX * 2 + pSeg.curve * 0.15, -1, 1);
    c.gas = game.speed < MAX_SPEED * 0.45; c.brake = false; c.nitro = false;
  } else if (game.state === 'ready') {
    // wait for two fists held for one second
    game.startHold = startGesture() ? game.startHold + dt : Math.max(0, game.startHold - dt * 2);
    if (game.startHold >= 1) startCountdown();
    c.gas = c.brake = c.nitro = false; c.steer = 0;
  } else if (game.state === 'countdown') {
    game.countdown -= dt;
    const n = Math.ceil(game.countdown);
    if (n !== game.lastBeep && n >= 1) { game.lastBeep = n; audio.beep(440, 0.18); }
    if (game.countdown <= 0) { game.state = 'race'; audio.beep(880, 0.5); }
    c.gas = c.brake = c.nitro = false;
  } else if (game.state === 'finished') {
    c.gas = false; c.brake = game.speed > MAX_SPEED * 0.2; c.nitro = false;
    c.steer = clamp(-game.playerX * 2, -1, 1);
    game.startHold = startGesture() ? game.startHold + dt : 0;
    if (game.startHold >= 1.5) startCountdown();
  }

  game.steer = c.steer;
  game.gas = c.gas; game.braking = c.brake;
  game.usingNitro = c.nitro && game.nitro > 0.02 && game.state === 'race';
  if (game.usingNitro) game.nitro = Math.max(0, game.nitro - dt * 0.35);
  else game.nitro = Math.min(1, game.nitro + dt * 0.06);

  // lateral speed: responsive even at low speed so the wheel feels connected to the car
  const v = veh();
  const maxNow = MAX_SPEED * v.top * (game.usingNitro ? NITRO_MULT : 1);
  game.punch += ((game.usingNitro ? 1 : 0) - game.punch) * Math.min(1, dt * 4);
  const dx = game.speed > 1 ? dt * 2 * (0.3 + 0.7 * speedPct) * v.lateral : 0;
  game.lean += (c.steer * Math.min(1, speedPct * 2) - game.lean) * Math.min(1, dt * 6);
  game.playerX += dx * c.steer;
  const d = diff();
  game.playerX -= dx * speedPct * pSeg.curve * d.centrifugal;
  // easy mode: gently push the car back when it drifts to the road edge
  if (d.edgeAssist && Math.abs(game.playerX) > 0.85 && c.steer * Math.sign(game.playerX) < 0.2) {
    game.playerX -= Math.sign(game.playerX) * dt * d.edgeAssist * speedPct;
  }

  if (c.brake) game.speed += BRAKING * dt;
  else if (c.gas || game.usingNitro) game.speed += ACCEL * v.accel * (game.usingNitro ? 1.6 : 1) * dt;
  else game.speed += DECEL * dt;
  if (game.speed > maxNow) game.speed = Math.max(maxNow, game.speed + DECEL * dt);

  // off road: slow down and bump into scenery
  if (Math.abs(game.playerX) > 1) {
    if (game.speed > OFFROAD_LIMIT) game.speed += OFFROAD_DECEL * d.offroad * dt;
    for (const s of pSeg.sprites) {
      if (s.collide && overlap(game.playerX, v.half, s.offset, s.w / ROAD_W, 0.7)) {
        if (game.speed > MAX_SPEED / 6) { audio.crash(); game.shake = 0.35; sparks(); }
        game.speed = Math.min(game.speed, MAX_SPEED / 8);
        game.position = wrap(pSeg.p1.world.z, -PLAYER_Z, trackLength);
        break;
      }
    }
  }

  // traffic collisions
  for (const car of pSeg.cars) {
    const ch = halfOf(car);
    if (game.speed > car.speed && overlap(game.playerX, v.half, car.offset, ch, 0.8)) {
      const keep = d.crashKeep || (v.tough ? 0.55 : 0);
      if (keep) {
        // sideswipe — keep most of the speed and slide out of the way (easy mode, or a tough SUV)
        game.speed *= keep;
        game.playerX = car.offset + (game.playerX > car.offset ? 1 : -1) * ((v.half + ch) / 2 * 0.8 + 0.03);
        if (car.racer) car.speed *= 1.05;
      } else {
        game.speed = car.speed * (car.speed / game.speed);
        game.position = wrap(car.z, -PLAYER_Z - 30, trackLength);
        game.playerX += game.playerX > car.offset ? 0.06 : -0.06;
      }
      audio.crash(); game.shake = 0.3; sparks();
      break;
    }
  }

  game.playerX = clamp(game.playerX, -3, 3);
  game.speed = clamp(game.speed, 0, maxNow);
  game.position = wrap(game.position, dt * game.speed, trackLength);

  updateCars(dt);
  updateRacers(dt);
  spawnTrailEffects(c, speedPct);

  // background parallax follows the curve
  const travelled = (game.position - startPos + trackLength) % trackLength;
  game.bgFar = wrap(game.bgFar, 0.001 * pSeg.curve * travelled / SEG_LEN, 1);
  game.bgNear = wrap(game.bgNear, 0.002 * pSeg.curve * travelled / SEG_LEN, 1);

  // laps
  if (game.state === 'race' || game.state === 'finished') game.clock += dt;
  if (game.state === 'race') {
    game.lapTime += dt; game.totalTime += dt;
    if (game.position < startPos && startPos - game.position > trackLength / 2) {
      game.lapTimes.push(game.lapTime);
      if (!game.best || game.lapTime < game.best) {
        game.best = game.lapTime;
        localStorage.setItem(bestKey(), String(game.best));
      }
      game.lapTime = 0;
      game.lap++;
      if (game.lap > settings.laps) {
        game.lap = settings.laps;
        game.state = 'finished'; game.startHold = 0;
        game.finishTime = game.clock;
        onPlayerFinish();
      } else {
        showBanner(game.lap === settings.laps ? '🔥 VÒNG CUỐI!' : 'VÒNG ' + game.lap);
        audio.beep(1046, 0.25, 'triangle');
      }
    }
  }
  // standings + overtake notices
  if (game.state === 'race' || game.state === 'finished') {
    game.standings = computeStandings();
    if (game.state === 'race') {
      game.place = game.standings.findIndex((s) => s.me) + 1;
      if (game.prevPlace && game.place !== game.prevPlace && game.clock > 2) {
        showToast(game.place < game.prevPlace ? '▲ Vượt lên hạng ' + game.place : '▼ Tụt xuống hạng ' + game.place, game.place < game.prevPlace);
        if (game.place < game.prevPlace) audio.beep(660, 0.12, 'triangle');
      }
      game.prevPlace = game.place;
    }
  }

  game.shake = Math.max(0, game.shake - dt);
  game.flash = Math.max(0, game.flash - dt);
  audio.update(game.speed / MAX_SPEED, game.usingNitro);
}

// ---------------------------------------------------------------- rendering helpers
function project(p, camX, camY, camZ) {
  p.camera.x = -camX;
  p.camera.y = p.world.y - camY;
  p.camera.z = p.world.z - camZ;
  const scale = p.screen.scale = CAM_DEPTH / p.camera.z;
  p.screen.x = Math.round(W / 2 + scale * p.camera.x * W / 2);
  p.screen.y = Math.round(H / 2 - scale * p.camera.y * H / 2);
  p.screen.w = Math.round(scale * ROAD_W * W / 2);
}
function poly(x1, y1, x2, y2, x3, y3, x4, y4, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.lineTo(x3, y3); ctx.lineTo(x4, y4);
  ctx.closePath(); ctx.fill();
}
function drawSegment(seg, fog) {
  const p1 = seg.p1.screen, p2 = seg.p2.screen, col = PAL[seg.color];
  const r1 = p1.w / Math.max(6, 2 * LANES), r2 = p2.w / Math.max(6, 2 * LANES);
  const l1 = p1.w / Math.max(32, 8 * LANES), l2 = p2.w / Math.max(32, 8 * LANES);
  const y1 = p1.y + 1, y2 = p2.y;
  ctx.fillStyle = col.grass;
  ctx.fillRect(0, y2, W, y1 - y2);
  poly(p1.x - p1.w - r1, y1, p1.x - p1.w, y1, p2.x - p2.w, y2, p2.x - p2.w - r2, y2, col.rumble);
  poly(p1.x + p1.w + r1, y1, p1.x + p1.w, y1, p2.x + p2.w, y2, p2.x + p2.w + r2, y2, col.rumble);
  poly(p1.x - p1.w, y1, p1.x + p1.w, y1, p2.x + p2.w, y2, p2.x - p2.w, y2, col.road);
  if (col.lane) {
    const lw1 = (p1.w * 2) / LANES, lw2 = (p2.w * 2) / LANES;
    let lx1 = p1.x - p1.w + lw1, lx2 = p2.x - p2.w + lw2;
    for (let i = 1; i < LANES; i++, lx1 += lw1, lx2 += lw2) {
      poly(lx1 - l1 / 2, y1, lx1 + l1 / 2, y1, lx2 + l2 / 2, y2, lx2 - l2 / 2, y2, col.lane);
    }
  }
  if (fog > 0.01) {
    ctx.globalAlpha = fog;
    ctx.fillStyle = TH.fog;
    ctx.fillRect(0, y2, W, y1 - y2);
    ctx.globalAlpha = 1;
  }
}

// mountains: two procedural ridgelines, generated once
function ridge(n, rough, seed) {
  const pts = []; let v = 0.5, s = seed;
  const r = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
  for (let i = 0; i < n; i++) { v = clamp(v + (r() - 0.5) * rough, 0.15, 1); pts.push(v); }
  pts.push(pts[0]);
  return pts;
}
const FAR_RIDGE = ridge(48, 0.5, 7);
const NEAR_RIDGE = ridge(36, 0.6, 31);
function drawRidge(pts, offset, baseY, height, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  const span = W * 1.6, step = span / (pts.length - 1);
  const start = -((offset % 1) * span);
  ctx.moveTo(start, baseY);
  for (let k = 0; k < 3; k++) {
    for (let i = 0; i < pts.length; i++) ctx.lineTo(start + k * span + i * step, baseY - pts[i] * height);
  }
  ctx.lineTo(start + 3 * span, baseY);
  ctx.closePath(); ctx.fill();
}
let stars = [], clouds = [], skyline = [], flakes = [];
function genBackdrop() {
  stars = Array.from({ length: 150 }, () => ({ x: Math.random(), y: Math.random() * 0.46, r: rnd(0.5, 1.8), p: rnd(0, 6) }));
  clouds = Array.from({ length: 10 }, () => ({ x: Math.random(), y: rnd(0.05, 0.3), s: rnd(0.6, 1.5) }));
  skyline = [];
  for (let x = 0; x < 1;) { const w = rnd(0.015, 0.04); skyline.push({ x, w, h: rnd(0.05, 0.2), seed: Math.floor(rnd(1, 1e6)) }); x += w + rnd(0, 0.006); }
  flakes = [];
}
function drawSkyline() {
  const horizon = H * 0.5 + 2, span = W * 1.6;
  const layers = [[TH.ridge[0], game.bgFar, 1, false], [TH.ridge[1], game.bgNear, 0.55, true]];
  for (const [color, off, scale, flip] of layers) {
    const start = -((off % 1) * span);
    for (let k = 0; k < 2; k++) {
      for (const b of skyline) {
        const bx = start + k * span + (flip ? 1 - b.x - b.w : b.x) * span, bw = b.w * span, bh = b.h * H * scale;
        if (bx > W || bx + bw < 0) continue;
        ctx.fillStyle = color;
        ctx.fillRect(bx, horizon - bh, bw + 1, bh);
        if (!flip) {
          // a few lit windows on the far towers
          let s = b.seed;
          ctx.fillStyle = 'rgba(255,214,140,0.75)';
          for (let i = 0; i < 7; i++) {
            s = (s * 9301 + 49297) % 233280;
            const wx = bx + (s % 97) / 97 * bw * 0.8 + bw * 0.1, wy = horizon - bh + ((s >> 3) % 89) / 89 * bh * 0.9 + bh * 0.05;
            ctx.fillRect(wx, wy, Math.max(1, W * 0.002), Math.max(1, H * 0.003));
          }
        }
      }
    }
  }
}
function drawBackground() {
  const horizon = H * 0.5;
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, W, horizon + 2);
  if (TH.stars) {
    ctx.fillStyle = '#fff';
    for (const s of stars) {
      ctx.globalAlpha = 0.45 + 0.45 * Math.sin(game.time * 2 + s.p);
      const r = s.r * H / 800;
      ctx.fillRect(s.x * W, s.y * H, r, r);
    }
    ctx.globalAlpha = 1;
  }
  // sun (or moon at night)
  const sx = W * 0.5 - ((game.bgFar + 0.5) % 1 - 0.5) * W * 0.8;
  const sy = TH.night ? horizon - H * 0.3 : horizon - H * 0.12;
  const sr = TH.night ? H * 0.06 : H * 0.11;
  const glow = ctx.createRadialGradient(sx, sy, sr * 0.6, sx, sy, sr * 2.6);
  glow.addColorStop(0, 'rgba(' + TH.glow + ',0.55)'); glow.addColorStop(1, 'rgba(' + TH.glow + ',0)');
  ctx.fillStyle = glow; ctx.fillRect(sx - sr * 2.7, sy - sr * 2.7, sr * 5.4, sr * 5.4);
  ctx.fillStyle = TH.sun;
  ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.fill();
  if (TH.night) {
    // crescent: cut the moon with a sky-coloured disc, clipped to the moon itself
    ctx.save();
    ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.clip();
    ctx.fillStyle = skyGrad; ctx.beginPath(); ctx.arc(sx + sr * 0.45, sy - sr * 0.2, sr * 0.9, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }
  if (TH.clouds) {
    ctx.fillStyle = TH.clouds;
    for (const c of clouds) {
      const cx = (((c.x - game.bgFar * 0.6) % 1 + 1) % 1) * W * 1.3 - W * 0.15, cy = c.y * H, r = H * 0.035 * c.s;
      ctx.beginPath();
      ctx.ellipse(cx, cy, r * 2.4, r * 0.8, 0, 0, Math.PI * 2);
      ctx.ellipse(cx - r * 0.9, cy - r * 0.35, r * 1.1, r * 0.75, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + r * 0.7, cy - r * 0.5, r * 1.3, r * 0.9, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  if (TH.skyline) drawSkyline();
  else {
    drawRidge(FAR_RIDGE, game.bgFar, horizon + 2, H * 0.16, TH.ridge[0]);
    drawRidge(NEAR_RIDGE, game.bgNear, horizon + 2, H * 0.1, TH.ridge[1]);
  }
  ctx.fillStyle = TH.ground;
  ctx.fillRect(0, horizon, W, H - horizon);
}

function drawPine(x, y, w, h, colors, snow) {
  ctx.fillStyle = '#4a2e22';
  ctx.fillRect(x - w * 0.06, y - h * 0.22, w * 0.12, h * 0.22);
  for (let i = 0; i < 3; i++) {
    const by = y - h * 0.16 - i * h * 0.25, tw = w * (0.5 - i * 0.12);
    ctx.fillStyle = colors[i % 2];
    ctx.beginPath(); ctx.moveTo(x - tw, by); ctx.lineTo(x + tw, by); ctx.lineTo(x, by - h * 0.42); ctx.closePath(); ctx.fill();
    // shaded half gives the cone some volume
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.beginPath(); ctx.moveTo(x, by); ctx.lineTo(x + tw, by); ctx.lineTo(x, by - h * 0.42); ctx.closePath(); ctx.fill();
    if (snow) {
      ctx.fillStyle = '#f4f8ff';
      ctx.beginPath(); ctx.moveTo(x - tw * 0.45, by - h * 0.23); ctx.lineTo(x + tw * 0.45, by - h * 0.23); ctx.lineTo(x, by - h * 0.42); ctx.closePath(); ctx.fill();
    }
  }
}
function drawSprite(s, x, y, k) {
  const w = s.w * k, h = s.h * k;
  if (w < 1.5) return;
  if (s.type === 'pine') drawPine(x, y, w, h, s.tint, false);
  else if (s.type === 'snowpine') drawPine(x, y, w, h, ['#1f4a3e', '#285a4b'], true);
  else if (s.type === 'bush') {
    ctx.fillStyle = '#2e5a35';
    for (const [ox, oy, r] of [[-0.25, 0.45, 0.3], [0.2, 0.5, 0.32], [0, 0.65, 0.35]]) {
      ctx.beginPath(); ctx.ellipse(x + ox * w, y - oy * h, r * w, r * h * 1.4, 0, 0, Math.PI * 2); ctx.fill();
    }
  } else if (s.type === 'rock') {
    const tint = s.tint || ['#6d6470', '#857b88'];
    ctx.fillStyle = tint[0];
    ctx.beginPath();
    ctx.moveTo(x - w / 2, y); ctx.lineTo(x - w * 0.35, y - h * 0.7); ctx.lineTo(x - w * 0.05, y - h);
    ctx.lineTo(x + w * 0.3, y - h * 0.8); ctx.lineTo(x + w / 2, y); ctx.closePath(); ctx.fill();
    ctx.fillStyle = s.snowy ? '#f4f8ff' : tint[1];
    ctx.beginPath(); ctx.moveTo(x - w * 0.35, y - h * 0.7); ctx.lineTo(x - w * 0.05, y - h); ctx.lineTo(x + w * 0.3, y - h * 0.8); ctx.lineTo(x, y - h * 0.55); ctx.closePath(); ctx.fill();
  } else if (s.type === 'lamp') {
    ctx.fillStyle = '#2b2733';
    ctx.fillRect(x - w * 0.2, y - h, w * 0.4, h);
    const dir = s.offset < 0 ? 1 : -1;
    ctx.fillRect(x, y - h, dir * w * 2.2, w * 0.35);
    const lx = x + dir * w * 1.6, ly = y - h + w * 0.45;
    ctx.fillStyle = s.neon || '#ffe9a8';
    ctx.fillRect(lx - w * 0.5, y - h + w * 0.3, w, w * 0.3);
    if (TH.night) {
      const a = ctx.globalAlpha;
      ctx.globalAlpha = a * 0.14;
      ctx.beginPath(); ctx.arc(lx, ly, w * 1.4, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = a * 0.1;
      ctx.beginPath(); ctx.moveTo(lx - w * 0.5, ly); ctx.lineTo(lx + w * 0.5, ly); ctx.lineTo(lx + w * 3, y); ctx.lineTo(lx - w * 3, y); ctx.closePath(); ctx.fill();
      ctx.globalAlpha = a;
    }
  } else if (s.type === 'sign') {
    ctx.fillStyle = '#2b2733';
    ctx.fillRect(x - w * 0.35, y - h * 0.5, w * 0.05, h * 0.5);
    ctx.fillRect(x + w * 0.3, y - h * 0.5, w * 0.05, h * 0.5);
    ctx.fillStyle = '#1d1a24';
    ctx.fillRect(x - w / 2, y - h, w, h * 0.55);
    ctx.fillStyle = TH.night ? '#ff2d95' : '#ff8a3d';
    ctx.fillRect(x - w / 2 + w * 0.03, y - h + h * 0.04, w * 0.94, h * 0.47);
    if (w > 40) {
      ctx.fillStyle = '#1d1320';
      ctx.font = '900 italic ' + Math.round(h * 0.17) + 'px "Avenir Next", system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(s.text, x, y - h + h * 0.275, w * 0.88);
    }
  } else if (s.type === 'building') {
    const bx = x - w / 2, by = y - h;
    ctx.fillStyle = s.c;
    ctx.fillRect(bx, by, w, h);
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(bx, by, w * 0.14, h);
    if (w > 28) {
      const cols = 5, rows = Math.min(16, Math.max(4, Math.round(h / w * 4)));
      const cw = w / (cols * 1.6 + 0.6), chh = h / (rows * 1.7 + 0.7);
      let seed = s.seed;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        seed = (seed * 9301 + 49297) % 233280;
        if (seed / 233280 < 0.45) continue;
        ctx.fillStyle = seed % 3 ? '#ffd88a' : '#8fe8ff';
        ctx.fillRect(bx + cw * 0.6 + c * cw * 1.6, by + chh * 0.7 + r * chh * 1.7, cw, chh);
      }
    }
    ctx.fillStyle = s.neon;
    ctx.fillRect(bx, by, w, Math.max(1, h * 0.012));
  } else if (s.type === 'cactus') {
    ctx.fillStyle = '#3f7d3a';
    rr(x - w * 0.12, y - h, w * 0.24, h, w * 0.12);
    rr(x - w * 0.46, y - h * 0.68, w * 0.17, h * 0.32, w * 0.085);
    rr(x - w * 0.46, y - h * 0.44, w * 0.42, w * 0.16, w * 0.08);
    rr(x + w * 0.29, y - h * 0.82, w * 0.17, h * 0.36, w * 0.085);
    rr(x + w * 0.04, y - h * 0.54, w * 0.42, w * 0.16, w * 0.08);
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    ctx.fillRect(x - w * 0.07, y - h * 0.95, w * 0.04, h * 0.9);
  } else if (s.type === 'palm') {
    ctx.strokeStyle = '#7a5434'; ctx.lineWidth = w * 0.08; ctx.lineCap = 'round';
    const tx = x + w * 0.15, ty = y - h * 0.85;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.quadraticCurveTo(x - w * 0.05, y - h * 0.5, tx, ty); ctx.stroke();
    ctx.lineCap = 'butt';
    ctx.fillStyle = '#2f7a3c';
    for (let i = 0; i < 7; i++) {
      const a = -Math.PI / 2 + (i - 3) * 0.55;
      ctx.beginPath(); ctx.ellipse(tx + Math.cos(a) * w * 0.3, ty + Math.sin(a) * h * 0.08 + h * 0.03, w * 0.32, h * 0.04, a, 0, Math.PI * 2); ctx.fill();
    }
  } else if (s.type === 'snowman') {
    ctx.fillStyle = '#f6f9ff';
    for (const [oy, r] of [[0.22, 0.42], [0.55, 0.3], [0.8, 0.2]]) { ctx.beginPath(); ctx.arc(x, y - h * oy, w * r, 0, Math.PI * 2); ctx.fill(); }
    ctx.fillStyle = '#1d1a24';
    ctx.fillRect(x - w * 0.18, y - h * 1.02, w * 0.36, h * 0.1);
    ctx.fillRect(x - w * 0.26, y - h * 0.93, w * 0.52, h * 0.025);
    ctx.fillStyle = '#ff8a3d';
    ctx.beginPath(); ctx.moveTo(x, y - h * 0.8); ctx.lineTo(x + w * 0.22, y - h * 0.79); ctx.lineTo(x, y - h * 0.77); ctx.closePath(); ctx.fill();
  } else if (s.type === 'gantry') {
    const pw = w * 0.025, bh = h * 0.16, by = y - h;
    ctx.fillStyle = '#2b2733';
    ctx.fillRect(x - w / 2, by, pw, h); ctx.fillRect(x + w / 2 - pw, by, pw, h);
    const n = 24, cw = w / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++) {
      ctx.fillStyle = (i + j) % 2 ? '#111' : '#f4f4f4';
      ctx.fillRect(x - w / 2 + i * cw, by + j * bh / 2, cw + 1, bh / 2 + 1);
    }
    ctx.fillStyle = '#1d1a24';
    ctx.fillRect(x - w * 0.18, by - bh * 0.1, w * 0.36, bh * 1.2);
    if (w > 120) {
      ctx.fillStyle = TH.night ? '#24e1ff' : '#ff8a3d';
      ctx.font = '900 italic ' + Math.round(bh * 0.62) + 'px "Avenir Next", system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('START • FINISH', x, by + bh * 0.5, w * 0.34);
    }
  }
}

// side: -1..1, how much of the car's flank faces the camera (+ = right flank, for cars left of centre)
function drawCar(x, y, k, color, opts = {}) {
  const suv = opts.kind === 'suv';
  const w = CAR_W * k * (suv ? 1.06 : 1), h = CAR_H * k * (suv ? 1.28 : 1);
  if (w < 2) return;
  const lean = (opts.lean || 0) * w * 0.07;
  const side = opts.side || 0;
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(x + side * w * 0.08, y, w * 0.6, h * 0.09, 0, 0, Math.PI * 2); ctx.fill();
  // flank: a slab running from the rear corner towards the horizon
  if (Math.abs(side) > 0.04) {
    const e = side > 0 ? x + w / 2 : x - w / 2, d = side * w * 0.2;
    ctx.fillStyle = shade(color, -60);
    ctx.beginPath();
    ctx.moveTo(e, y - h * 0.18); ctx.lineTo(e, y - h * 0.62);
    ctx.lineTo(e + d, y - h * 0.66); ctx.lineTo(e + d, y - h * 0.3);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = shade(color, -85);
    ctx.beginPath();
    ctx.moveTo(e - Math.sign(side) * w * 0.1, y - h * 0.58); ctx.lineTo(e + d * 0.2, y - h * 0.94);
    ctx.lineTo(e + d * 0.75, y - h * 0.9); ctx.lineTo(e + d, y - h * 0.64); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#0d0c10';
    ctx.beginPath(); ctx.ellipse(e + d * 0.62, y - h * 0.24, Math.abs(d) * 0.22 + 1, h * 0.12, 0, 0, Math.PI * 2); ctx.fill();
  }
  // tyres
  ctx.fillStyle = '#111';
  rr(x - w * 0.47, y - h * 0.26, w * 0.17, h * 0.26, w * 0.03);
  rr(x + w * 0.30, y - h * 0.26, w * 0.17, h * 0.26, w * 0.03);
  // cabin + rear window with a reflection
  const topW = suv ? 0.36 : 0.28, cabTop = suv ? 0.98 : 0.96;
  ctx.fillStyle = shade(color, -45);
  ctx.beginPath();
  ctx.moveTo(x - w * 0.4, y - h * 0.58); ctx.lineTo(x + w * 0.4, y - h * 0.58);
  ctx.lineTo(x + w * topW + lean, y - h * cabTop); ctx.lineTo(x - w * topW + lean, y - h * cabTop);
  ctx.closePath(); ctx.fill();
  const gw = ctx.createLinearGradient(0, y - h * 0.92, 0, y - h * 0.62);
  gw.addColorStop(0, TH.night ? '#2a2f48' : '#4a5c7e'); gw.addColorStop(1, '#121722');
  ctx.fillStyle = gw;
  ctx.beginPath();
  ctx.moveTo(x - w * 0.33, y - h * 0.62); ctx.lineTo(x + w * 0.33, y - h * 0.62);
  ctx.lineTo(x + w * (topW - 0.04) + lean, y - h * (cabTop - 0.06)); ctx.lineTo(x - w * (topW - 0.04) + lean, y - h * (cabTop - 0.06));
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  ctx.beginPath();
  ctx.moveTo(x - w * 0.22, y - h * 0.62); ctx.lineTo(x - w * 0.08, y - h * 0.62);
  ctx.lineTo(x + w * 0.02 + lean, y - h * (cabTop - 0.06)); ctx.lineTo(x - w * 0.1 + lean, y - h * (cabTop - 0.06));
  ctx.closePath(); ctx.fill();
  if (suv) { ctx.fillStyle = '#1b1820'; ctx.fillRect(x - w * 0.3 + lean, y - h * 1.02, w * 0.6, h * 0.04); }
  // body with top-lit shading
  const gb = ctx.createLinearGradient(0, y - h * 0.62, 0, y - h * 0.18);
  gb.addColorStop(0, shade(color, 45)); gb.addColorStop(0.45, color); gb.addColorStop(1, shade(color, -55));
  ctx.fillStyle = gb;
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - h * 0.62, w, h * 0.44, h * 0.08); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.3)';
  ctx.fillRect(x - w * 0.44, y - h * 0.605, w * 0.88, Math.max(1, h * 0.02));
  ctx.fillStyle = shade(color, -80);
  ctx.fillRect(x - w / 2, y - h * 0.24, w, h * 0.06);
  if (opts.kind === 'sport') {
    // rear wing
    ctx.fillStyle = shade(color, -70);
    ctx.fillRect(x - w * 0.32, y - h * 0.72, w * 0.035, h * 0.12);
    ctx.fillRect(x + w * 0.285, y - h * 0.72, w * 0.035, h * 0.12);
    ctx.fillStyle = shade(color, -30);
    ctx.fillRect(x - w * 0.46, y - h * 0.77, w * 0.92, h * 0.06);
  }
  // lights (they glow when braking or at night) + plate + exhausts
  const lit = opts.brake || TH.night;
  ctx.fillStyle = opts.brake ? '#ff2b3a' : TH.night ? '#e0303c' : '#9e1622';
  ctx.fillRect(x - w * 0.46, y - h * 0.55, w * 0.2, h * 0.1);
  ctx.fillRect(x + w * 0.26, y - h * 0.55, w * 0.2, h * 0.1);
  if (lit && w > 8) {
    ctx.fillStyle = opts.brake ? 'rgba(255,50,60,0.35)' : 'rgba(255,50,60,0.2)';
    ctx.beginPath(); ctx.ellipse(x - w * 0.36, y - h * 0.5, w * 0.2, h * 0.16, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(x + w * 0.36, y - h * 0.5, w * 0.2, h * 0.16, 0, 0, Math.PI * 2); ctx.fill();
  }
  ctx.fillStyle = '#ece6cf';
  ctx.fillRect(x - w * 0.1, y - h * 0.44, w * 0.2, h * 0.1);
  ctx.fillStyle = '#26222b';
  ctx.beginPath(); ctx.arc(x - w * 0.22, y - h * 0.2, w * 0.03, 0, Math.PI * 2); ctx.arc(x + w * 0.22, y - h * 0.2, w * 0.03, 0, Math.PI * 2); ctx.fill();
  if (opts.nitro) for (const ex of [-0.22, 0.22]) nitroFlame(x + ex * w, y - h * 0.2, w * 0.05, h * rnd(0.25, 0.45));
}
function nitroFlame(x, y, hw, len) {
  ctx.fillStyle = 'rgba(90,200,255,0.85)';
  ctx.beginPath(); ctx.moveTo(x - hw, y); ctx.lineTo(x + hw, y); ctx.lineTo(x, y + len); ctx.closePath(); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.beginPath(); ctx.moveTo(x - hw * 0.4, y); ctx.lineTo(x + hw * 0.4, y); ctx.lineTo(x, y + len * 0.5); ctx.closePath(); ctx.fill();
}

// open-wheel race car from behind: fat exposed tyres, narrow body, big rear wing
function drawF1(x, y, k, color, opts = {}) {
  const w = 520 * k, h = 260 * k;
  if (w < 2) return;
  const side = opts.side || 0;
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(x, y, w * 0.58, h * 0.1, 0, 0, Math.PI * 2); ctx.fill();
  if (Math.abs(side) > 0.04) {
    // front tyre and sidepod seen past the rear tyre
    const sx = x + Math.sign(side) * w * 0.36 + side * w * 0.2;
    ctx.fillStyle = '#121014';
    rr(sx - w * 0.07, y - h * 0.46, w * 0.14, h * 0.32, w * 0.03);
    ctx.fillStyle = shade(color, -50);
    ctx.beginPath();
    ctx.moveTo(x + Math.sign(side) * w * 0.25, y - h * 0.22); ctx.lineTo(x + Math.sign(side) * w * 0.25, y - h * 0.45);
    ctx.lineTo(sx, y - h * 0.48); ctx.lineTo(sx, y - h * 0.32); ctx.closePath(); ctx.fill();
  }
  ctx.fillStyle = '#121014';
  rr(x - w * 0.5, y - h * 0.52, w * 0.24, h * 0.52, w * 0.05);
  rr(x + w * 0.26, y - h * 0.52, w * 0.24, h * 0.52, w * 0.05);
  ctx.fillStyle = 'rgba(255,255,255,0.1)';
  ctx.fillRect(x - w * 0.47, y - h * 0.46, w * 0.18, h * 0.03);
  ctx.fillRect(x + w * 0.29, y - h * 0.46, w * 0.18, h * 0.03);
  ctx.fillStyle = '#1b1820';
  ctx.fillRect(x - w * 0.27, y - h * 0.2, w * 0.54, h * 0.14);
  const gb = ctx.createLinearGradient(0, y - h * 0.65, 0, y - h * 0.2);
  gb.addColorStop(0, shade(color, 45)); gb.addColorStop(1, shade(color, -45));
  ctx.fillStyle = gb;
  ctx.beginPath();
  ctx.moveTo(x - w * 0.25, y - h * 0.2); ctx.lineTo(x - w * 0.25, y - h * 0.4);
  ctx.quadraticCurveTo(x - w * 0.2, y - h * 0.6, x - w * 0.07, y - h * 0.64);
  ctx.lineTo(x + w * 0.07, y - h * 0.64);
  ctx.quadraticCurveTo(x + w * 0.2, y - h * 0.6, x + w * 0.25, y - h * 0.4);
  ctx.lineTo(x + w * 0.25, y - h * 0.2); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#ffd166';
  ctx.beginPath(); ctx.arc(x, y - h * 0.68, w * 0.055, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = shade(color, -30);
  ctx.fillRect(x - w * 0.045, y - h * 0.86, w * 0.09, h * 0.2);
  ctx.fillStyle = '#1b1820';
  ctx.fillRect(x - w * 0.37, y - h * 0.98, w * 0.03, h * 0.58);
  ctx.fillRect(x + w * 0.34, y - h * 0.98, w * 0.03, h * 0.58);
  ctx.fillStyle = color;
  ctx.fillRect(x - w * 0.37, y - h * 1.0, w * 0.74, h * 0.1);
  ctx.fillStyle = shade(color, -60);
  ctx.fillRect(x - w * 0.37, y - h * 0.9, w * 0.74, h * 0.05);
  ctx.fillStyle = opts.brake || TH.night ? '#ff2b3a' : '#7a1520';
  ctx.fillRect(x - w * 0.035, y - h * 0.34, w * 0.07, h * 0.07);
  if ((opts.brake || TH.night) && w > 8) {
    ctx.fillStyle = 'rgba(255,50,60,0.3)';
    ctx.beginPath(); ctx.arc(x, y - h * 0.3, w * 0.09, 0, Math.PI * 2); ctx.fill();
  }
  if (opts.nitro) nitroFlame(x, y - h * 0.24, w * 0.05, h * rnd(0.35, 0.6));
}

function drawVehicle(kind, x, y, k, color, opts = {}) {
  if (kind === 'moto') return drawMoto(x, y, k, color, opts);
  if (kind === 'f1') return drawF1(x, y, k, color, opts);
  return drawCar(x, y, k, color, { ...opts, kind });
}

// ---------------------------------------------------------------- particles + effects
const particles = [];
const CONFETTI = ['#ff8a3d', '#ffd166', '#06d6a0', '#3a86ff', '#ef476f', '#8338ec', '#ffffff'];
function emit(n, make) { for (let i = 0; i < n && particles.length < 600; i++) particles.push(make(i)); }
function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) { particles.splice(i, 1); continue; }
    p.vy += (p.g || 0) * dt;
    p.x += p.vx * dt; p.y += p.vy * dt;
    if (p.spin) p.a += p.spin * dt;
  }
}
function drawParticles() {
  for (const p of particles) {
    const t = p.life / p.max;
    ctx.globalAlpha = Math.min(1, t * (p.fade || 1.5));
    ctx.fillStyle = p.color;
    if (p.type === 'confetti') {
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a);
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, (p.size / 2) * Math.abs(Math.cos(p.a * 1.7)) + 1);
      ctx.restore();
    } else if (p.type === 'smoke') {
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (1.8 - t), 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
  }
  ctx.globalAlpha = 1;
}
function sparks() {
  const u = H / 900;
  game.flash = 0.2;
  emit(28, () => ({
    type: 'spark', x: W / 2 + rnd(-W * 0.08, W * 0.08), y: H * 0.8, vx: rnd(-520, 520) * u, vy: rnd(-650, -150) * u, g: 1500 * u,
    life: rnd(0.3, 0.7), max: 0.7, size: rnd(3, 6) * u, color: pick(['#ffd166', '#ff8a3d', '#ffffff']),
  }));
}
// tyre smoke when braking hard, dust when off the road
function spawnTrailEffects(c, speedPct) {
  if (game.state === 'menu' || particles.length > 400) return;
  const offroad = Math.abs(game.playerX) > 1 && speedPct > 0.15;
  const skid = c.brake && speedPct > 0.35;
  if (!(offroad || skid) || Math.random() > 0.8) return;
  const u = H / 900, chase = settings.view === 'chase';
  const color = offroad ? 'rgba(' + TH.dust + ',0.5)' : 'rgba(225,225,230,0.4)';
  const spread = chase ? W * 0.11 : W * 0.4;
  emit(1, () => {
    const s = Math.random() < 0.5 ? -1 : 1;
    return { type: 'smoke', x: W / 2 + s * spread * rnd(0.8, 1.1), y: chase ? H * 0.96 : H * 1.02, vx: s * rnd(20, 140) * u, vy: -rnd(60, 180) * u, life: rnd(0.5, 0.9), max: 0.9, size: rnd(10, 26) * u, color };
  });
}
function confetti() {
  const u = H / 900;
  emit(220, () => ({
    type: 'confetti', x: rnd(0, W), y: rnd(-H * 0.4, 0), vx: rnd(-80, 80) * u, vy: rnd(90, 260) * u, g: 40 * u,
    a: rnd(0, 6), spin: rnd(-9, 9), life: rnd(3.5, 5.5), max: 5.5, size: rnd(9, 17) * u, color: pick(CONFETTI), fade: 4,
  }));
}
function firework() {
  const u = H / 900, x = rnd(0.15, 0.85) * W, y = rnd(0.1, 0.38) * H, color = pick(CONFETTI), n = 70;
  emit(n, (i) => {
    const a = (i / n) * Math.PI * 2, sp = rnd(220, 380) * u;
    return { type: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, g: 220 * u, life: rnd(0.9, 1.4), max: 1.4, size: rnd(3, 5) * u, color };
  });
  audio.boom();
}
function drawSnow(dt) {
  if (!TH.snow) return;
  while (flakes.length < 170) flakes.push({ x: Math.random(), y: Math.random(), s: rnd(1, 3.4), v: rnd(0.06, 0.2) });
  const sp = game.speed / MAX_SPEED;
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  for (const f of flakes) {
    f.y += f.v * dt * (1 + sp * 2);
    f.x += (Math.sin(game.time + f.s) * 0.02 - game.steer * sp * 0.2 + (f.x - 0.5) * sp * 0.9) * dt;
    if (f.y > 1 || f.x < 0 || f.x > 1) { f.y = -0.02; f.x = Math.random(); }
    ctx.beginPath(); ctx.arc(f.x * W, f.y * H, f.s * H / 900, 0, Math.PI * 2); ctx.fill();
  }
}
function drawSpeedLines() {
  const sp = game.speed / MAX_SPEED;
  if (!game.usingNitro && sp < 0.88) return;
  const n = game.usingNitro ? 16 : 6;
  ctx.strokeStyle = game.usingNitro ? 'rgba(180,240,255,0.4)' : 'rgba(255,255,255,0.18)';
  ctx.lineWidth = Math.max(1, W / 800);
  for (let i = 0; i < n; i++) {
    const a = rnd(0, Math.PI * 2), r1 = rnd(0.35, 0.5) * W, r2 = r1 + rnd(0.05, 0.15) * W;
    ctx.beginPath();
    ctx.moveTo(W / 2 + Math.cos(a) * r1, H / 2 + Math.sin(a) * r1 * 0.6);
    ctx.lineTo(W / 2 + Math.cos(a) * r2, H / 2 + Math.sin(a) * r2 * 0.6);
    ctx.stroke();
  }
}
function drawStartLights() {
  let lit = 0, green = false;
  if (game.state === 'countdown') lit = clamp(4 - Math.ceil(game.countdown), 0, 3);
  else if (game.state === 'race' && game.countdown > -0.8) green = true;
  else return;
  const r = Math.min(W, H) * 0.035, cx = W / 2, cy = H * 0.11;
  ctx.fillStyle = 'rgba(10,8,14,0.85)';
  rr(cx - r * 4.3, cy - r * 1.45, r * 8.6, r * 2.9, r * 0.7);
  for (let i = 0; i < 3; i++) {
    const on = green || i < lit, col = green ? '#2ee06a' : '#ff2b3a';
    ctx.fillStyle = on ? col : '#2a2530';
    if (on) { ctx.shadowColor = col; ctx.shadowBlur = r * 1.4; }
    ctx.beginPath(); ctx.arc(cx + (i - 1) * r * 2.8, cy, r, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
  }
}
function drawMinimap() {
  if (game.state === 'menu' || mapPts.length < 2) return;
  const m = Math.min(W, H), sz = m * 0.22, pad = sz * 0.12;
  const mx = W - sz - m * 0.025, my = H * 0.4;
  ctx.fillStyle = 'rgba(20,14,32,0.55)';
  rr(mx, my, sz, sz, sz * 0.08);
  const P = (p) => [mx + pad + p[0] * (sz - 2 * pad), my + pad + p[1] * (sz - 2 * pad)];
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.beginPath();
  mapPts.forEach((p, i) => { const [a, b] = P(p); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); });
  ctx.strokeStyle = 'rgba(0,0,0,0.45)'; ctx.lineWidth = sz * 0.06; ctx.stroke();
  ctx.strokeStyle = '#fff6ea'; ctx.lineWidth = sz * 0.02; ctx.stroke();
  ctx.lineCap = 'butt';
  const at = (z) => P(mapPts[Math.min(mapPts.length - 1, Math.floor(z / SEG_LEN / 4))]);
  const [sx, sy] = at(startIdx * SEG_LEN);
  ctx.fillStyle = '#fff'; ctx.fillRect(sx - sz * 0.03, sy - sz * 0.03, sz * 0.06, sz * 0.06);
  ctx.fillStyle = '#111'; ctx.fillRect(sx - sz * 0.03, sy - sz * 0.03, sz * 0.03, sz * 0.03); ctx.fillRect(sx, sy, sz * 0.03, sz * 0.03);
  for (const r of racers) {
    const [a, b] = at(r.z);
    ctx.fillStyle = r.color;
    ctx.beginPath(); ctx.arc(a, b, sz * 0.03, 0, Math.PI * 2); ctx.fill();
  }
  const [px, py] = at(wrap(game.position, PLAYER_Z, trackLength));
  ctx.fillStyle = settings.color; ctx.strokeStyle = '#fff'; ctx.lineWidth = sz * 0.015;
  ctx.beginPath(); ctx.arc(px, py, sz * 0.045, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
}
function drawNameTag(car, cx, cy, k) {
  if (!car.racer || k * CAR_W < 46) return;
  const fs = clamp(k * 60, 11, 22);
  ctx.font = '800 ' + Math.round(fs) + 'px "Avenir Next", system-ui, sans-serif';
  const label = (car.pos ? car.pos + '. ' : '') + car.name;
  const tw = ctx.measureText(label).width + fs * 1.2;
  const ty = cy - k * (car.kind === 'moto' ? 480 : car.kind === 'suv' ? 440 : 370);
  ctx.fillStyle = 'rgba(15,10,25,0.7)';
  rr(cx - tw / 2, ty - fs * 0.8, tw, fs * 1.6, fs * 0.5);
  ctx.fillStyle = car.color;
  rr(cx - tw / 2 + fs * 0.3, ty - fs * 0.35, fs * 0.25, fs * 0.7, fs * 0.12);
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(label, cx + fs * 0.2, ty);
}

// motorbike seen from behind with its rider; leans into turns around the tyre contact point
function drawMoto(x, y, k, color, opts = {}) {
  const u = k;  // world units -> pixels
  if (260 * u < 2) return;
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(x, y, 150 * u, 22 * u, 0, 0, Math.PI * 2); ctx.fill();
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate((opts.lean || 0) * 0.38);
  const R = (x0, y0, w, h, r, c) => { ctx.fillStyle = c; ctx.beginPath(); ctx.roundRect(x0 * u, y0 * u, w * u, h * u, r * u); ctx.fill(); };
  // rear tyre + mudguard
  R(-24, -86, 48, 86, 20, '#121014');
  R(-30, -112, 60, 34, 12, shade(color, -60));
  // exhaust
  R(44, -96, 26, 62, 12, '#9aa0a8');
  R(48, -42, 18, 10, 4, '#3a3d42');
  if (opts.nitro) {
    const fl = rnd(40, 80);
    ctx.fillStyle = 'rgba(90,200,255,0.85)';
    ctx.beginPath(); ctx.moveTo(48 * u, -34 * u); ctx.lineTo(66 * u, -34 * u); ctx.lineTo(57 * u, (-34 + fl) * u); ctx.closePath(); ctx.fill();
  }
  // tail section
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(-62 * u, -112 * u); ctx.lineTo(62 * u, -112 * u); ctx.lineTo(48 * u, -168 * u); ctx.lineTo(-48 * u, -168 * u);
  ctx.closePath(); ctx.fill();
  R(-36, -160, 72, 16, 6, opts.brake ? '#ff2b3a' : '#9e1622');
  if (opts.brake) R(-46, -168, 92, 32, 10, 'rgba(255,60,60,0.35)');
  R(-22, -138, 44, 22, 3, '#ece6cf');
  // legs + boots
  R(-86, -190, 34, 110, 14, '#26222d');
  R(52, -190, 34, 110, 14, '#26222d');
  R(-92, -96, 40, 26, 8, '#141217');
  R(52, -96, 40, 26, 8, '#141217');
  // arms to the grips, mirrors
  ctx.strokeStyle = '#2b2733'; ctx.lineCap = 'round'; ctx.lineWidth = 30 * u;
  ctx.beginPath(); ctx.moveTo(-58 * u, -300 * u); ctx.lineTo(-128 * u, -228 * u); ctx.moveTo(58 * u, -300 * u); ctx.lineTo(128 * u, -228 * u); ctx.stroke();
  ctx.lineWidth = 6 * u; ctx.strokeStyle = '#1b1820';
  ctx.beginPath(); ctx.moveTo(-122 * u, -232 * u); ctx.lineTo(-138 * u, -290 * u); ctx.moveTo(122 * u, -232 * u); ctx.lineTo(138 * u, -290 * u); ctx.stroke();
  ctx.lineCap = 'butt';
  R(-162, -312, 46, 26, 12, '#1b1820');
  R(116, -312, 46, 26, 12, '#1b1820');
  R(-142, -238, 28, 24, 10, '#111');
  R(114, -238, 28, 24, 10, '#111');
  // torso (jacket with a stripe in the bike colour)
  R(-66, -330, 132, 165, 34, '#2b2733');
  R(-10, -326, 20, 156, 8, color);
  // helmet
  ctx.fillStyle = shade(color, 15);
  ctx.beginPath(); ctx.ellipse(0, -368 * u, 50 * u, 54 * u, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.25)';
  ctx.beginPath(); ctx.ellipse(-16 * u, -388 * u, 16 * u, 22 * u, -0.4, 0, Math.PI * 2); ctx.fill();
  R(-8, -420, 16, 104, 6, '#fff6ea');
  ctx.restore();
}

function render(dt) {
  const base = findSegment(game.position);
  const basePct = (game.position % SEG_LEN) / SEG_LEN;
  const pSeg = findSegment(game.position + PLAYER_Z);
  const pPct = ((game.position + PLAYER_Z) % SEG_LEN) / SEG_LEN;
  const playerY = lerp(pSeg.p1.world.y, pSeg.p2.world.y, pPct);
  const v = veh();

  ctx.save();
  if (game.shake > 0) ctx.translate(rnd(-1, 1) * W * 0.008, rnd(-1, 1) * H * 0.008);
  // world transform: the horizon tilts with the lean on a bike, nitro punches the field of view
  const roll = v.kind === 'moto' && settings.view === 'cabin' ? -game.lean * 0.1 : 0;
  const zoom = (1 + 1.9 * Math.abs(roll)) * (1 + 0.06 * game.punch);
  const worldTx = roll !== 0 || zoom > 1.0005;
  if (worldTx) {
    ctx.save();
    ctx.translate(W / 2, H / 2); ctx.rotate(roll); ctx.scale(zoom, zoom); ctx.translate(-W / 2, -H / 2);
  }
  drawBackground();

  let maxy = H, x = 0, dx = -(base.curve * basePct);
  for (let n = 0; n < DRAW_DIST; n++) {
    const seg = segments[(base.index + n) % segments.length];
    const looped = seg.index < base.index;
    const camZ = game.position - (looped ? trackLength : 0);
    seg.clip = maxy;
    seg.fog = 1 - Math.exp(-((n / DRAW_DIST) ** 2) * FOG_DENSITY);
    project(seg.p1, game.playerX * ROAD_W - x, playerY + CAM_H, camZ);
    project(seg.p2, game.playerX * ROAD_W - x - dx, playerY + CAM_H, camZ);
    x += dx; dx += seg.curve;
    seg.visible = seg.p1.camera.z > CAM_DEPTH;
    if (!seg.visible || seg.p2.screen.y >= seg.p1.screen.y || seg.p2.screen.y >= maxy) continue;
    drawSegment(seg, seg.fog);
    maxy = seg.p1.screen.y;
  }

  // headlights on the road at night
  if (TH.night && game.state !== 'menu') {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createLinearGradient(0, H, 0, H * 0.55);
    g.addColorStop(0, 'rgba(255,235,190,0.2)'); g.addColorStop(1, 'rgba(255,235,190,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.moveTo(W * 0.28, H); ctx.lineTo(W * 0.46, H * 0.55); ctx.lineTo(W * 0.54, H * 0.55); ctx.lineTo(W * 0.72, H); ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  // sprites + cars, far to near
  for (let n = DRAW_DIST - 1; n > 0; n--) {
    const seg = segments[(base.index + n) % segments.length];
    if (!seg.visible) continue;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, W, seg.clip); ctx.clip();
    ctx.globalAlpha = 1 - seg.fog * 0.85;
    for (const s of seg.sprites) {
      const k = seg.p1.screen.scale * W / 2;
      drawSprite(s, seg.p1.screen.x + k * s.offset * ROAD_W, seg.p1.screen.y, k);
    }
    for (const car of seg.cars) {
      const t = (car.z % SEG_LEN) / SEG_LEN;
      const scale = lerp(seg.p1.screen.scale, seg.p2.screen.scale, t);
      const k = scale * W / 2;
      const cx = lerp(seg.p1.screen.x, seg.p2.screen.x, t) + k * car.offset * ROAD_W;
      const cy = lerp(seg.p1.screen.y, seg.p2.screen.y, t);
      drawVehicle(car.kind || 'sedan', cx, cy, k, car.color, { side: clamp((W / 2 - cx) / (W / 2), -1, 1), brake: car.brake, lean: car.racer ? clamp((car.target - car.offset) * 3, -0.6, 0.6) : 0 });
      drawNameTag(car, cx, cy, k);
    }
    ctx.restore();
  }

  // player
  if (settings.view === 'chase') {
    const k = (CAM_DEPTH / PLAYER_Z) * W / 2;
    const speedPct = game.speed / MAX_SPEED;
    const bounce = speedPct * (Math.abs(game.playerX) > 1 ? 6 : 1.5) * Math.sin(game.time * 40) * (H / 900);
    const opts = { lean: v.kind === 'moto' ? game.lean : game.steer, side: -game.steer * 0.35, brake: game.braking, nitro: game.usingNitro };
    drawVehicle(v.kind, W / 2, H - H * 0.03 + bounce, k, settings.color, opts);
  }
  if (worldTx) ctx.restore();

  drawSnow(dt);
  drawSpeedLines();
  updateParticles(dt);
  drawParticles();
  if (settings.view === 'cabin') v.kind === 'moto' ? drawHandlebar() : drawCockpit();

  // screen effects
  ctx.fillStyle = vignette; ctx.fillRect(0, 0, W, H);
  if (game.punch > 0.02) { ctx.globalAlpha = game.punch; ctx.fillStyle = nitroVignette; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
  if (game.flash > 0) { ctx.fillStyle = 'rgba(255,255,255,' + (game.flash * 1.5).toFixed(2) + ')'; ctx.fillRect(0, 0, W, H); }
  if (game.fireworks > 0) {
    game.fireworks -= dt;
    if (Math.random() < dt * 2.8) firework();
  }
  drawStartLights();
  drawMinimap();
  ctx.restore();
}

// ---------------------------------------------------------------- cockpit (wheel + dashboard)
const GESTURE_STATE = { Closed_Fist: 'fist', Open_Palm: 'palm', Thumb_Up: 'thumb' };
function gloveStates() {
  if (game.inputMode === 'camera' && hand.ready && trackKind === 'hand') {
    return hand.g.map((g) => (g ? GESTURE_STATE[g] || 'loose' : 'off'));
  }
  return [game.braking ? 'palm' : 'fist', game.usingNitro ? 'thumb' : 'fist'];
}
function wheelAngle() {
  const kb = keys.ArrowLeft || keys.ArrowRight || keys.KeyA || keys.KeyD;
  if (game.inputMode === 'camera' && hand.ready && !kb) return hand.wheelDeg;
  return game.steer * 100;
}
function rr(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); ctx.fill(); }

function drawDial(x, y, r, value, big, label, color) {
  const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
  ctx.fillStyle = '#100d14';
  ctx.beginPath(); ctx.arc(x, y, r * 1.12, 0, Math.PI * 2); ctx.fill();
  ctx.lineCap = 'round';
  ctx.lineWidth = r * 0.14;
  ctx.strokeStyle = '#2e2936';
  ctx.beginPath(); ctx.arc(x, y, r * 0.88, a0, a1); ctx.stroke();
  ctx.strokeStyle = color;
  ctx.shadowColor = color; ctx.shadowBlur = r * 0.25;
  ctx.beginPath(); ctx.arc(x, y, r * 0.88, a0, a0 + (a1 - a0) * clamp(value, 0, 1)); ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.lineCap = 'butt';
  ctx.fillStyle = '#fff6ea';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = '900 italic ' + Math.round(r * 0.62) + 'px "Avenir Next", system-ui, sans-serif';
  ctx.fillText(big, x, y - r * 0.05);
  ctx.fillStyle = 'rgba(255,246,234,0.6)';
  ctx.font = '700 ' + Math.round(r * 0.2) + 'px "Avenir Next", system-ui, sans-serif';
  ctx.fillText(label, x, y + r * 0.5);
}

function drawGlove(x, s, dir, state) {
  // x: position on the rim, s: rim thickness, dir: -1 left hand, +1 right hand
  ctx.save();
  ctx.translate(x, 0);
  if (state === 'off') {
    ctx.globalAlpha = 0.5;
    ctx.setLineDash([s * 0.3, s * 0.25]);
    ctx.strokeStyle = '#fff6ea'; ctx.lineWidth = s * 0.12;
    ctx.beginPath(); ctx.roundRect(dir * s * 0.2 - s * 0.9, -s * 1.15, s * 1.8, s * 2.3, s * 0.7); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#fff6ea';
    ctx.font = '900 ' + Math.round(s * 1.1) + 'px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('?', dir * s * 0.2, 0);
    ctx.restore();
    return;
  }
  const glow = state === 'palm' ? '#ff3b3b' : state === 'thumb' ? '#4cc9f0' : game.gas ? '#2ee06a' : null;
  if (state === 'loose') ctx.globalAlpha = 0.8;
  if (glow) { ctx.shadowColor = glow; ctx.shadowBlur = s * 1.6; }
  const skin = '#ece7df', fold = '#c8c0b5';
  // cuff + back of hand
  ctx.fillStyle = '#ff8a3d';
  rr(dir * s * 1.2 - s * 0.38, -s * 0.95, s * 0.76, s * 1.9, s * 0.25);
  ctx.fillStyle = skin;
  rr(dir * s * 0.2 - s * 0.9, -s * 1.15, s * 1.8, s * 2.3, s * 0.7);
  ctx.shadowBlur = 0;
  if (state === 'palm') {
    // open hand: fingers pointing up, off the rim
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = skin;
      rr(dir * s * 0.2 - s * 0.8 + i * s * 0.42, -s * 2.55, s * 0.36, s * 1.6, s * 0.18);
    }
    ctx.fillStyle = 'rgba(255,59,59,0.9)';
    rr(dir * s * 0.2 - s * 0.45, -s * 0.2, s * 0.9, s * 0.4, s * 0.2);
  } else {
    // fist: fingers curled over the rim towards the hub
    const inner = -dir * s * 0.65;
    for (let i = 0; i < 4; i++) {
      ctx.fillStyle = i % 2 ? fold : skin;
      const w = s * 0.75;
      rr(dir > 0 ? inner - w : inner, -s * 1.02 + i * s * 0.52, w, s * 0.46, s * 0.22);
    }
    if (state === 'thumb') {
      ctx.fillStyle = skin;
      ctx.shadowColor = '#4cc9f0'; ctx.shadowBlur = s;
      rr(dir * s * 0.05 - s * 0.2, -s * 2.3, s * 0.42, s * 1.3, s * 0.2);
      ctx.shadowBlur = 0;
    }
  }
  ctx.restore();
}

function drawWheel(cx, cy, R, deg, states) {
  const rim = R * 0.13, rr0 = R * 0.9;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(deg * Math.PI / 180);
  ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = R * 0.12; ctx.shadowOffsetY = R * 0.04;
  // spokes: left, right, bottom
  ctx.fillStyle = '#2c2734';
  for (const a of [0, Math.PI, Math.PI / 2]) {
    ctx.save(); ctx.rotate(a);
    ctx.beginPath();
    ctx.moveTo(R * 0.18, -R * 0.13); ctx.lineTo(rr0, -R * 0.07); ctx.lineTo(rr0, R * 0.07); ctx.lineTo(R * 0.18, R * 0.15);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }
  // rim
  ctx.lineWidth = rim; ctx.strokeStyle = '#1c1921';
  ctx.beginPath(); ctx.arc(0, 0, rr0, 0, Math.PI * 2); ctx.stroke();
  ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
  // leather grips at 9 and 3 o'clock, with stitching
  for (const a of [0, Math.PI]) {
    ctx.lineWidth = rim * 1.15; ctx.strokeStyle = '#26222d';
    ctx.beginPath(); ctx.arc(0, 0, rr0, a - 0.5, a + 0.5); ctx.stroke();
    ctx.setLineDash([rim * 0.25, rim * 0.2]);
    ctx.lineWidth = rim * 0.07; ctx.strokeStyle = 'rgba(255,138,61,0.7)';
    ctx.beginPath(); ctx.arc(0, 0, rr0 - rim * 0.32, a - 0.48, a + 0.48); ctx.stroke();
    ctx.beginPath(); ctx.arc(0, 0, rr0 + rim * 0.32, a - 0.48, a + 0.48); ctx.stroke();
    ctx.setLineDash([]);
  }
  // rim highlight + top marker
  ctx.lineWidth = rim * 0.18; ctx.strokeStyle = 'rgba(255,255,255,0.09)';
  ctx.beginPath(); ctx.arc(0, 0, rr0 - rim * 0.2, Math.PI * 1.1, Math.PI * 1.9); ctx.stroke();
  ctx.lineWidth = rim * 1.04; ctx.strokeStyle = '#ff8a3d';
  ctx.beginPath(); ctx.arc(0, 0, rr0, -Math.PI / 2 - 0.08, -Math.PI / 2 + 0.08); ctx.stroke();
  // hub
  const hg = ctx.createRadialGradient(-R * 0.06, -R * 0.08, R * 0.02, 0, 0, R * 0.27);
  hg.addColorStop(0, '#45404e'); hg.addColorStop(1, '#1b1820');
  ctx.fillStyle = hg;
  ctx.beginPath(); ctx.arc(0, 0, R * 0.26, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = R * 0.015; ctx.strokeStyle = '#ff8a3d';
  ctx.beginPath(); ctx.arc(0, 0, R * 0.2, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#ff8a3d';
  ctx.font = '900 italic ' + Math.round(R * 0.16) + 'px "Avenir Next", system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('HR', 0, R * 0.01);
  // hands on the rim (screen-left hand at 9 o'clock)
  drawGlove(-rr0, rim, -1, states[0]);
  drawGlove(rr0, rim, 1, states[1]);
  ctx.restore();
}

function drawF1Nose(top, col) {
  // front tyres with tread that rolls with the speed
  for (const d of [-1, 1]) {
    const tx = W / 2 + d * W * 0.36, ty = top - H * 0.1, tw = W * 0.13, th = H * 0.17;
    ctx.strokeStyle = '#1b1820'; ctx.lineWidth = H * 0.008;
    ctx.beginPath(); ctx.moveTo(W / 2 + d * W * 0.06, top - H * 0.02); ctx.lineTo(tx - d * tw * 0.4, ty + th * 0.4); ctx.stroke();
    ctx.fillStyle = '#121014';
    rr(tx - tw / 2, ty, tw, th, tw * 0.18);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    const off = (game.position / 60) % 1;
    for (let i = 0; i < 4; i++) ctx.fillRect(tx - tw * 0.45, ty + ((i / 4 + off) % 1) * th, tw * 0.9, th * 0.04);
  }
  const g = ctx.createLinearGradient(0, top - H * 0.12, 0, top + H * 0.06);
  g.addColorStop(0, shade(col, 40)); g.addColorStop(1, shade(col, -80));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(W / 2 - W * 0.11, top + H * 0.06); ctx.lineTo(W / 2 - W * 0.022, top - H * 0.11);
  ctx.lineTo(W / 2 + W * 0.022, top - H * 0.11); ctx.lineTo(W / 2 + W * 0.11, top + H * 0.06);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = shade(col, -60);
  ctx.fillRect(W * 0.3, top - H * 0.125, W * 0.4, H * 0.014);
}

function drawCockpit() {
  const speedPct = game.speed / MAX_SPEED;
  const vib = speedPct * (Math.abs(game.playerX) > 1 ? 4 : 0.8) * Math.sin(game.time * 53) * (H / 900);
  const R = Math.min(H * 0.23, W * 0.19);
  const cx = W / 2, cy = H * 0.87 + vib;
  const top = H * 0.8 + vib;

  // hood in the player's colour (F1: a narrow nose between the front tyres)
  const kind = veh().kind, col = settings.color;
  let g;
  if (kind === 'f1') drawF1Nose(top, col);
  else {
    const bulge = kind === 'suv' ? 0.19 : 0.14;
    g = ctx.createLinearGradient(0, top - H * 0.09, 0, top + H * 0.04);
    g.addColorStop(0, shade(col, 35)); g.addColorStop(1, shade(col, -90));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(W * 0.04, top + H * 0.04);
    ctx.quadraticCurveTo(W / 2, top - H * bulge, W * 0.96, top + H * 0.04);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = H * 0.004;
    ctx.beginPath(); ctx.moveTo(W * 0.3, top - H * 0.005); ctx.quadraticCurveTo(W / 2, top - H * (bulge - 0.07), W * 0.7, top - H * 0.005); ctx.stroke();
  }

  // dashboard
  g = ctx.createLinearGradient(0, top - H * 0.04, 0, H);
  g.addColorStop(0, '#2b2531'); g.addColorStop(1, '#0b090e');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(0, H); ctx.lineTo(0, top + H * 0.03);
  ctx.quadraticCurveTo(W / 2, top - H * 0.08, W, top + H * 0.03);
  ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
  ctx.setLineDash([H * 0.008, H * 0.007]);
  ctx.strokeStyle = 'rgba(255,138,61,0.45)'; ctx.lineWidth = Math.max(1, H * 0.002);
  ctx.beginPath(); ctx.moveTo(0, top + H * 0.045); ctx.quadraticCurveTo(W / 2, top - H * 0.065, W, top + H * 0.045); ctx.stroke();
  ctx.setLineDash([]);

  // gauges
  const dr = Math.min(H * 0.075, W * 0.06);
  const kmh = Math.round(speedPct * KMH_AT_MAX);
  drawDial(cx - R * 1.75, top + H * 0.095, dr, game.speed / (MAX_SPEED * NITRO_MULT), String(kmh), 'KM/H', game.usingNitro ? '#4cc9f0' : '#ff8a3d');
  drawDial(cx + R * 1.75, top + H * 0.095, dr, game.nitro, Math.round(game.nitro * 100) + '%', 'NITRO', '#4cc9f0');

  // centre display, visible through the top of the wheel
  const state = game.usingNitro ? ['NITRO', '#4cc9f0'] : game.braking ? ['PHANH', '#ff4d4d'] : game.gas ? ['GA', '#2ee06a'] : ['—', 'rgba(255,246,234,0.5)'];
  ctx.fillStyle = '#0e0b12';
  rr(cx - R * 0.36, cy - R * 0.7, R * 0.72, R * 0.26, R * 0.06);
  ctx.fillStyle = state[1];
  ctx.font = '900 italic ' + Math.round(R * 0.15) + 'px "Avenir Next", system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(state[0], cx, cy - R * 0.57);

  drawWheel(cx, cy, R, wheelAngle(), gloveStates());
}

// ---------------------------------------------------------------- motorbike cockpit (handlebar + clocks)
function drawBikeGlove(x, y, s, dir, state) {
  ctx.save();
  ctx.translate(x, y);
  if (state === 'off') {
    ctx.globalAlpha = 0.5;
    ctx.setLineDash([s * 0.2, s * 0.15]);
    ctx.strokeStyle = '#fff6ea'; ctx.lineWidth = s * 0.07;
    ctx.beginPath(); ctx.roundRect(-s * 0.6, -s * 0.5, s * 1.2, s, s * 0.4); ctx.stroke();
    ctx.restore();
    return;
  }
  const glow = state === 'palm' ? '#ff3b3b' : state === 'thumb' ? '#4cc9f0' : game.gas ? '#2ee06a' : null;
  if (glow) { ctx.shadowColor = glow; ctx.shadowBlur = s; }
  const skin = '#ece7df', fold = '#c8c0b5';
  if (state === 'palm') {
    // hand lifted off the grip, fingers up
    ctx.fillStyle = skin;
    rr(-s * 0.55, -s * 1.3, s * 1.1, s * 0.9, s * 0.35);
    for (let i = 0; i < 4; i++) rr(-s * 0.52 + i * s * 0.27, -s * 2.1, s * 0.22, s * 0.95, s * 0.11);
    ctx.restore();
    return;
  }
  // fist wrapped around the grip: knuckles in a row on top of the bar
  ctx.fillStyle = '#ff8a3d';
  rr(dir * s * 0.55 - s * 0.2, -s * 0.55, s * 0.4, s * 1.1, s * 0.15);
  ctx.fillStyle = skin;
  rr(-s * 0.6, -s * 0.75, s * 1.2, s * 1.05, s * 0.4);
  ctx.shadowBlur = 0;
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = i % 2 ? fold : skin;
    rr(-s * 0.58 + i * s * 0.29, -s * 0.05, s * 0.27, s * 0.5, s * 0.12);
  }
  if (state === 'thumb') {
    ctx.fillStyle = skin;
    ctx.shadowColor = '#4cc9f0'; ctx.shadowBlur = s * 0.8;
    rr(-dir * s * 0.55 - s * 0.12, -s * 1.5, s * 0.26, s * 0.9, s * 0.12);
  }
  ctx.restore();
}

function drawHandlebar() {
  const speedPct = game.speed / MAX_SPEED;
  const vib = speedPct * (Math.abs(game.playerX) > 1 ? 5 : 1) * Math.sin(game.time * 61) * (H / 900);
  const cx = W / 2, by = H * 0.83 + vib;
  const half = Math.min(W * 0.33, H * 0.58);
  const s = Math.min(H * 0.075, W * 0.05);

  // tank + headlight fairing at the bottom
  let g = ctx.createLinearGradient(0, by, 0, H);
  g.addColorStop(0, shade(settings.color, 30)); g.addColorStop(1, shade(settings.color, -110));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(cx - half * 0.5, H); ctx.quadraticCurveTo(cx - half * 0.42, by + H * 0.02, cx, by + H * 0.005);
  ctx.quadraticCurveTo(cx + half * 0.42, by + H * 0.02, cx + half * 0.5, H); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.25)'; ctx.lineWidth = H * 0.004;
  ctx.beginPath(); ctx.moveTo(cx - half * 0.18, H); ctx.quadraticCurveTo(cx, by + H * 0.05, cx + half * 0.18, H); ctx.stroke();

  // the bar turns a little with the steering
  ctx.save();
  ctx.translate(cx, by);
  ctx.rotate(wheelAngle() * Math.PI / 180 * 0.12);
  // mirrors
  for (const d of [-1, 1]) {
    ctx.strokeStyle = '#1b1820'; ctx.lineWidth = s * 0.14; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(d * half * 0.62, -s * 0.2); ctx.lineTo(d * half * 0.72, -s * 2.6); ctx.stroke();
    ctx.fillStyle = '#1b1820';
    ctx.beginPath(); ctx.ellipse(d * half * 0.76, -s * 3.1, s * 1.25, s * 0.7, d * 0.15, 0, Math.PI * 2); ctx.fill();
    const mg = ctx.createLinearGradient(0, -s * 3.6, 0, -s * 2.6);
    mg.addColorStop(0, '#a8487a'); mg.addColorStop(1, '#3a3446');
    ctx.fillStyle = mg;
    ctx.beginPath(); ctx.ellipse(d * half * 0.76, -s * 3.1, s * 1.05, s * 0.52, d * 0.15, 0, Math.PI * 2); ctx.fill();
  }
  ctx.lineCap = 'round';
  // bar, slightly swept back
  ctx.strokeStyle = '#2c2734'; ctx.lineWidth = s * 0.34;
  ctx.beginPath(); ctx.moveTo(-half, s * 0.25); ctx.quadraticCurveTo(-half * 0.5, -s * 0.35, 0, -s * 0.2);
  ctx.quadraticCurveTo(half * 0.5, -s * 0.35, half, s * 0.25); ctx.stroke();
  ctx.lineCap = 'butt';
  // clocks in the middle
  ctx.fillStyle = '#0e0b12';
  rr(-s * 2.6, -s * 1.9, s * 5.2, s * 2.2, s * 0.6);
  const kmh = Math.round(speedPct * KMH_AT_MAX);
  const state = game.usingNitro ? ['NITRO', '#4cc9f0'] : game.braking ? ['PHANH', '#ff4d4d'] : game.gas ? ['GA', '#2ee06a'] : ['—', 'rgba(255,246,234,0.5)'];
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff6ea';
  ctx.font = '900 italic ' + Math.round(s * 1.05) + 'px "Avenir Next", system-ui, sans-serif';
  ctx.fillText(String(kmh), -s * 1.05, -s * 0.95);
  ctx.fillStyle = 'rgba(255,246,234,0.6)';
  ctx.font = '700 ' + Math.round(s * 0.32) + 'px "Avenir Next", system-ui, sans-serif';
  ctx.fillText('KM/H', -s * 1.05, -s * 0.2);
  ctx.fillStyle = state[1];
  ctx.font = '900 italic ' + Math.round(s * 0.42) + 'px "Avenir Next", system-ui, sans-serif';
  ctx.fillText(state[0], s * 1.35, -s * 1.3);
  ctx.fillStyle = '#2e2936';
  rr(s * 0.35, -s * 0.75, s * 2, s * 0.32, s * 0.16);
  ctx.fillStyle = '#4cc9f0';
  rr(s * 0.35, -s * 0.75, s * 2 * game.nitro, s * 0.32, s * 0.16);
  // grips + hands
  const states = gloveStates();
  for (const [i, d] of [[0, -1], [1, 1]]) {
    ctx.fillStyle = '#141217';
    rr(d > 0 ? half * 0.78 : -half * 1.06, 0, half * 0.28, s * 0.5, s * 0.25);
    drawBikeGlove(d * half * 0.92, s * 0.25, s, d, states[i]);
  }
  ctx.restore();
}

// ---------------------------------------------------------------- HUD
const $id = (id) => document.getElementById(id);
const ui = {
  hud: $id('hud'), cam: $id('cam'), menu: $id('menu'), msg: $id('message'),
  lap: $id('lap'), time: $id('time'), best: $id('best'), speed: $id('speed'), pos: $id('pos'),
  nitro: $id('nitroFill'), wheel: $id('wheel'), pGas: $id('pGas'), pBrake: $id('pBrake'), pNitro: $id('pNitro'),
  prog: $id('prog'), perf: $id('perf'), gL: $id('gL'), gR: $id('gR'), angle: $id('angle'), status: $id('loadStatus'),
  btnCam: $id('btnCam'), btnKb: $id('btnKb'), board: $id('board'), toast: $id('toast'),
  results: $id('results'), resTitle: $id('resTitle'), podium: $id('podium'), resList: $id('resList'), resHint: $id('resHint'),
  pause: $id('pause'), preview: $id('preview'), vName: $id('vName'), stTop: $id('stTop'), stAcc: $id('stAcc'), stHan: $id('stHan'),
};
let lastMsg = '';
function setMessage(html, big = false) {
  if (html === lastMsg) return;
  lastMsg = html;
  ui.msg.innerHTML = html;
  ui.msg.classList.toggle('big', big);
  ui.msg.classList.toggle('long', big && html.length > 4);
  if (big) { ui.msg.classList.remove('pop'); void ui.msg.offsetWidth; ui.msg.classList.add('pop'); }
}
let toastTimer = 0, boardT = 0;
function showToast(text, good) {
  ui.toast.textContent = text;
  ui.toast.className = 'toast show ' + (good ? 'good' : 'bad');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { ui.toast.className = 'toast'; }, 1400);
}
function showBanner(text) { game.banner = { text, until: game.clock + 2 }; }
const PLACE_TITLE = ['', '🏆 VÔ ĐỊCH!', '🥈 HẠNG NHÌ', '🥉 HẠNG BA'];
function onPlayerFinish() {
  game.standings = computeStandings();
  game.place = game.standings.findIndex((s) => s.me) + 1;
  audio.fanfare(game.place);
  if (game.place <= 3) confetti();
  if (game.place === 1) game.fireworks = 6;
  setTimeout(() => { if (game.state === 'finished') { renderResults(); ui.results.classList.remove('hidden'); } }, 1600);
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function renderResults() {
  const st = game.standings, n = st.length;
  ui.resTitle.textContent = n === 1 ? '🏁 VỀ ĐÍCH: ' + fmt(game.finishTime) : PLACE_TITLE[game.place] || 'HẠNG ' + game.place + '/' + n;
  ui.resTitle.className = 'resTitle p' + Math.min(game.place, 4);
  const podium = [st[1], st[0], st[2]].map((s, i) => s ? '<div class="pod p' + [2, 1, 3][i] + (s.me ? ' me' : '') + '"><span class="pn">' + esc(s.name) + '</span><i style="background:' + s.color + '"></i><div class="step">' + [2, 1, 3][i] + '</div></div>' : '').join('');
  ui.podium.innerHTML = podium;
  ui.resList.innerHTML = st.map((s, i) => '<li class="' + (s.me ? 'me' : '') + '"><b>' + (i + 1) + '</b><i style="background:' + s.color + '"></i><span>' + esc(s.name) + '</span><em>' + (s.finished ? fmt(s.time) : 'đang chạy…') + '</em></li>').join('');
  const camMode = game.inputMode === 'camera';
  const best = game.lapTimes.length ? 'Vòng nhanh nhất của bạn: ' + fmt(Math.min(...game.lapTimes)) + '. ' : '';
  ui.resHint.textContent = best + (!camMode ? 'Nhấn Enter để đua lại.' : trackKind === 'face' ? 'Nhìn thẳng vào camera 1,5 giây hoặc nhấn Enter để đua lại.' : 'Giữ hai tay trên vô lăng 1,5 giây hoặc nhấn Enter để đua lại.');
}
function renderBoard() {
  const st = game.standings;
  if (!st.length) { ui.board.innerHTML = ''; return; }
  const lead = st[0];
  ui.board.innerHTML = st.map((s, i) => {
    const gap = i === 0 ? (s.finished ? fmt(s.time) : 'Dẫn đầu') : s.finished ? fmt(s.time) : '+' + ((lead.prog - s.prog) / (MAX_SPEED * 0.75)).toFixed(1) + 's';
    return '<li class="' + (s.me ? 'me' : '') + '"><b>' + (i + 1) + '</b><i style="background:' + s.color + '"></i><span>' + esc(s.name) + '</span><em>' + gap + '</em></li>';
  }).join('');
}

function updateHud() {
  if (game.state === 'menu') return;
  const n = game.standings.length || settings.racers;
  ui.pos.innerHTML = (game.place || n) + '<small>/' + n + '</small>';
  ui.lap.textContent = game.lap + '/' + settings.laps;
  ui.prog.style.width = ((game.position / trackLength) * 100).toFixed(1) + '%';
  ui.time.textContent = fmt(game.state === 'race' || game.state === 'finished' ? game.lapTime : 0);
  ui.best.textContent = game.best ? fmt(game.best) : '--';
  ui.speed.textContent = Math.round((game.speed / MAX_SPEED) * KMH_AT_MAX);
  ui.nitro.style.width = (game.nitro * 100).toFixed(0) + '%';
  ui.wheel.style.transform = 'rotate(' + (game.steer * 110).toFixed(1) + 'deg)';
  ui.pGas.classList.toggle('on', game.gas);
  ui.pBrake.classList.toggle('on', game.braking);
  ui.pNitro.classList.toggle('on', game.usingNitro);
  const now = performance.now();
  if (now - boardT > 200) {
    boardT = now;
    if (game.state === 'race' || game.state === 'finished') renderBoard();
    else ui.board.innerHTML = '';
    if (game.state === 'finished' && !ui.results.classList.contains('hidden')) renderResults();
  }
  if (hand.ready) {
    ui.gL.textContent = hand.labels[0];
    ui.gR.textContent = hand.labels[1];
    ui.angle.textContent = (hand.count === (trackKind === 'face' ? 1 : 2) ? Math.round(hand.angle) : 0) + '°';
    const s = hand.stats;
    ui.perf.textContent = 'AI ' + Math.round(s.inferMs) + ' ms · trễ ' + Math.round(s.latencyMs) + ' ms · ' + Math.round(s.fps) + ' fps · ' + s.delegate + (s.mode === 'worker' ? '' : ' (luồng chính)') + ' · game ' + Math.round(1000 / frameEma) + ' fps';
  }

  const camMode = game.inputMode === 'camera';
  if (game.state === 'ready') {
    const pct = Math.round(clamp(game.startHold, 0, 1) * 100);
    const bar = '<div class="bar"><i style="width:' + pct + '%"></i></div>';
    if (camMode && trackKind === 'face') {
      const hint = hand.count < 1 ? 'Đưa khuôn mặt vào khung hình' : 'Giữ đầu thẳng và ngậm miệng';
      setMessage('🙂 Nhìn thẳng vào camera để xuất phát<small>' + hint + ' (hoặc nhấn Enter)</small>' + bar);
    } else if (camMode) {
      const easy = diff().autoGas;
      const hint = hand.count < 2 ? 'Đưa cả hai tay vào khung hình' : easy ? 'Giữ yên hai tay như đang cầm vô lăng' : 'Nắm cả hai tay và giữ yên';
      setMessage((easy ? '🙌 Đặt hai tay lên vô lăng để xuất phát' : '✊ ✊ Nắm hai tay để xuất phát') + '<small>' + hint + ' (hoặc nhấn Enter)</small>' + bar);
    } else setMessage('Nhấn Enter để xuất phát<small>← → lái · ↑ ga · ↓ phanh · Space nitro · Esc tạm dừng</small>');
  } else if (game.state === 'countdown') {
    const c = Math.ceil(game.countdown);
    setMessage(c > 0 ? String(c) : 'GO!', true);
  } else if (game.state === 'race') {
    if (game.countdown > -0.8) { game.countdown -= 1 / 60; setMessage('GO!', true); }
    else if (game.banner && game.clock < game.banner.until) setMessage(game.banner.text, true);
    else if (camMode && trackKind === 'face' && hand.count < 1 && !keys.ArrowUp) setMessage('🙂 Đưa khuôn mặt vào khung hình');
    else if (camMode && trackKind === 'hand' && hand.count < 2 && !keys.ArrowUp) setMessage('✋ Đưa cả hai tay vào khung hình');
    else if (game.lapTimes.length && game.lapTime < 2.5) setMessage('Vòng ' + game.lapTimes.length + ': ' + fmt(game.lapTimes[game.lapTimes.length - 1]));
    else setMessage('');
  } else if (game.state === 'finished') {
    setMessage(ui.results.classList.contains('hidden') ? '🏁 VỀ ĐÍCH!' : '', ui.results.classList.contains('hidden'));
  }
}

// ---------------------------------------------------------------- garage (menu), pause, theme
function applyTheme() {
  TH = THEMES[settings.theme] || THEMES.sunset;
  makePalette();
  resize();
  genBackdrop();
  buildTrack();
  racers = [];
  resetCars();
  game.position = 0; game.playerX = 0;
}
function updateVehicleCard() {
  if (!ui.vName) return;
  const v = veh();
  ui.vName.textContent = v.name;
  ui.stTop.style.width = Math.round(v.top / 1.1 * 100) + '%';
  ui.stAcc.style.width = Math.round(v.accel / 1.35 * 100) + '%';
  ui.stHan.style.width = Math.round(v.lateral / 1.25 * 100) + '%';
}
// rotating showroom view of the chosen vehicle
function drawPreview(now) {
  const c = ui.preview;
  if (!c || !c.offsetParent) return;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const cw = Math.round(c.clientWidth * dpr), ch = Math.round(c.clientHeight * dpr);
  if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
  const saved = ctx;
  ctx = c.getContext('2d');
  ctx.clearRect(0, 0, cw, ch);
  const floor = ctx.createRadialGradient(cw * 0.6, ch * 0.86, 0, cw * 0.6, ch * 0.86, cw * 0.4);
  floor.addColorStop(0, 'rgba(255,138,61,0.35)'); floor.addColorStop(1, 'rgba(255,138,61,0)');
  ctx.fillStyle = floor;
  ctx.fillRect(0, 0, cw, ch);
  const v = veh();
  const k = v.kind === 'moto' ? ch * 0.6 / 430 : Math.min(cw * 0.42 / 520, ch * 0.5 / (v.kind === 'suv' ? 400 : 300));
  const sway = Math.sin(now / 1100);
  drawVehicle(v.kind, cw * 0.6, ch * 0.88, k, settings.color, { side: sway * 0.9, lean: v.kind === 'moto' ? sway * 0.35 : 0, brake: Math.sin(now / 700) > 0.7, nitro: Math.sin(now / 1300) > 0.85 });
  ctx = saved;
}
function enterGame(mode) {
  if (document.activeElement) document.activeElement.blur();   // Enter must start the race, not click the menu button again
  game.inputMode = mode;
  ui.menu.classList.add('hidden');
  ui.hud.classList.remove('hidden');
  ui.cam.classList.toggle('hidden', mode !== 'camera');
  resetRace();
  resetRacers();
  game.state = 'ready';
}
function openGarage() {
  game.paused = false;
  resetRace();
  game.state = 'menu';
  ui.pause.classList.add('hidden');
  ui.results.classList.add('hidden');
  ui.hud.classList.add('hidden');
  ui.cam.classList.add('hidden');
  ui.menu.classList.remove('hidden');
  setMessage('');
}
function togglePause(force) {
  if (game.state === 'menu') return;
  game.paused = force === undefined ? !game.paused : force;
  ui.pause.classList.toggle('hidden', !game.paused);
}
document.querySelectorAll('[data-key] button').forEach((b) => b.addEventListener('click', () => setSetting(b.closest('[data-key]').dataset.key, b.dataset.v)));
document.querySelectorAll('[data-key="theme"] button').forEach((b) => {
  const t = THEMES[b.dataset.v];
  b.style.backgroundImage = 'linear-gradient(180deg, ' + t.sky[0] + ', ' + t.sky[1] + ' 40%, ' + t.sky[2] + ' 58%, ' + t.ridge[1] + ' 58%, ' + t.ridge[1] + ' 66%, ' + t.light.grass + ' 66%)';
});
document.querySelectorAll('[data-key="color"] button').forEach((b) => { b.style.background = b.dataset.v; });
$id('btnPause').addEventListener('click', () => togglePause(true));
$id('btnResume').addEventListener('click', () => { document.activeElement.blur(); togglePause(false); });
$id('btnRestart').addEventListener('click', () => { document.activeElement.blur(); togglePause(false); startCountdown(); });
$id('btnGarage').addEventListener('click', openGarage);
$id('btnGarage2').addEventListener('click', openGarage);
$id('btnAgain').addEventListener('click', () => { document.activeElement.blur(); startCountdown(); });
ui.btnKb.addEventListener('click', () => { audio.init(); enterGame('keyboard'); });
ui.btnCam.addEventListener('click', async () => {
  audio.init();
  if (hand.ready && trackKind === settings.control) { enterGame('camera'); return; }
  ui.btnCam.disabled = ui.btnKb.disabled = true;
  try {
    if (hand.ready) stopTracking();
    await initHands((s) => { ui.status.textContent = s; });
    ui.status.textContent = '';
    enterGame('camera');
  } catch (e) {
    console.error(e);
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    ui.status.textContent = denied
      ? 'Không được phép dùng camera. Hãy cho phép camera trong trình duyệt (và System Settings → Privacy & Security → Camera), rồi tải lại trang.'
      : 'Lỗi: ' + (e && e.message ? e.message : e) + '. Hãy kiểm tra mạng, hoặc chơi bằng bàn phím.';
  }
  ui.btnCam.disabled = ui.btnKb.disabled = false;
});

// ---------------------------------------------------------------- main loop
makePalette();
resize();
genBackdrop();
buildTrack();
resetCars();
themeReady = true;
for (const k of Object.keys(settings)) setSetting(k, settings[k]);
const STEP = 1 / 60;
let last = performance.now(), acc = 0, frameEma = 16.7, slowFrames = 0;
function frame(now) {
  const delta = now - last;
  frameEma = lerp(frameEma, delta, 0.05);
  slowFrames = frameEma > 21 ? slowFrames + 1 : 0;
  if (slowFrames > 120 && renderScale > 0.55) { renderScale -= 0.15; resize(); slowFrames = 0; }
  const dt = Math.min(0.25, delta / 1000);
  last = now;
  if (game.paused) { acc = 0; audio.update(0, false); }
  else {
    acc += dt;
    updateHands(now);
    while (acc >= STEP) { update(STEP); acc -= STEP; }
  }
  render(game.paused ? 0 : dt);
  updateHud();
  if (game.state === 'menu') drawPreview(now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// exposed for debugging in the console
window.handRacer = { game, hand, settings, racers: () => racers, trackLength: () => trackLength, debug: () => ({ wheel: wheelAngle(), steer: game.steer, frameId, workerBusy, mode: hand.stats.mode, rs: renderScale }) };
