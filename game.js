// Hand Racer — pseudo-3D racing game controlled by two hands via MediaPipe Gesture Recognizer.
// Steering = angle of the line between the two palms (like holding a wheel).
// Gas = fist, brake = open palm, nitro = thumb up.

const MP_VERSION = '1.2.3';
const MP_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + MP_VERSION + '/vision_bundle.mjs';
const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + MP_VERSION + '/wasm';
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task';

// ---------------------------------------------------------------- tuning
// deadzone: hand tilt (degrees) below which the car goes straight
// maxDeg:   hand tilt at which steering is at full lock
// autoGas:  car accelerates whenever hands are on the wheel (no fist needed)
const DIFFICULTY = {
  easy:   { cars: 18, centrifugal: 0.12, edgeAssist: 0.8, autoGas: true,  crashKeep: 0.65, offroad: 0.5, deadzone: 5, maxDeg: 26 },
  normal: { cars: 45, centrifugal: 0.3,  edgeAssist: 0,   autoGas: false, crashKeep: 0,    offroad: 1,   deadzone: 6, maxDeg: 38 },
};
const settings = {
  difficulty: localStorage.getItem('handracer.difficulty') || 'easy',
  view: localStorage.getItem('handracer.view') || 'cabin',   // cabin | chase
};
const diff = () => DIFFICULTY[settings.difficulty] || DIFFICULTY.easy;
function setSetting(key, value) {
  settings[key] = value;
  localStorage.setItem('handracer.' + key, value);
  document.body.classList.toggle('cabin', settings.view === 'cabin');
  document.querySelectorAll('.seg[data-key="' + key + '"] button').forEach((b) => b.classList.toggle('sel', b.dataset.v === value));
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
const ctx = canvas.getContext('2d');
let W = 0, H = 0, skyGrad = null;
let renderScale = 1;  // lowered automatically if the machine can't keep 60 fps
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * renderScale;
  W = canvas.width = Math.floor(innerWidth * dpr);
  H = canvas.height = Math.floor(innerHeight * dpr);
  skyGrad = ctx.createLinearGradient(0, 0, 0, H * 0.5);
  skyGrad.addColorStop(0, '#24184a');
  skyGrad.addColorStop(0.55, '#a8487a');
  skyGrad.addColorStop(1, '#f6a66a');
}
addEventListener('resize', resize);
resize();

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
const FOG = '#e9926f';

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

const COLORS = {
  light: { road: '#5d5663', grass: '#356b43', rumble: '#f1ece4', lane: '#f3e6c4' },
  dark:  { road: '#58515e', grass: '#2f6140', rumble: '#c8423f', lane: null },
  start: { road: '#f4f4f4', grass: '#356b43', rumble: '#f4f4f4', lane: null },
  finish:{ road: '#1a1a1a', grass: '#356b43', rumble: '#1a1a1a', lane: null },
};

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
    color: Math.floor(n / RUMBLE_LEN) % 2 ? COLORS.dark : COLORS.light,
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

function buildTrack() {
  segments = [];
  addRoad(LEN.M, LEN.M, LEN.M, 0, 0);                    // start straight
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
  addRoad(LEN.L, LEN.L, LEN.L, 0, -lastY() / SEG_LEN);   // back down to zero
  addRoad(LEN.M, LEN.M, LEN.M, 0, 0);

  const startIdx = Math.floor(PLAYER_Z / SEG_LEN) + 2;
  segments[startIdx].color = COLORS.start;
  segments[startIdx + 1].color = COLORS.start;
  for (let i = 0; i < RUMBLE_LEN; i++) segments[segments.length - 1 - i].color = COLORS.finish;
  trackLength = segments.length * SEG_LEN;
  addScenery();
}
const findSegment = (z) => segments[Math.floor(z / SEG_LEN) % segments.length];

// ---------------------------------------------------------------- scenery sprites
const SPRITE_DEF = {
  pine:  { w: 900, h: 1500, collide: true },
  bush:  { w: 700, h: 380, collide: false },
  rock:  { w: 600, h: 420, collide: true },
  lamp:  { w: 160, h: 1500, collide: true },
  sign:  { w: 1500, h: 1000, collide: true },
};
const SIGN_TEXT = ['HAND RACER', 'NẮM CHẶT TAY!', '👍 = NITRO', 'MEDIAPIPE', 'XÒE TAY = PHANH'];

function addSprite(n, type, offset, extra = {}) {
  if (n < 0 || n >= segments.length) return;
  const def = SPRITE_DEF[type];
  segments[n].sprites.push({ type, offset, w: def.w, h: def.h, collide: def.collide, ...extra });
}
function addScenery() {
  const tints = [['#1e4a36', '#29604a'], ['#24503a', '#2f6a4c'], ['#2c4a2e', '#3b6339']];
  for (let n = 10; n < segments.length; n += 3 + Math.floor(Math.random() * 3)) {
    const side = Math.random() < 0.5 ? -1 : 1;
    const t = Math.random();
    if (t < 0.6) addSprite(n, 'pine', side * rnd(1.5, 4.5), { tint: pick(tints), s: rnd(0.8, 1.3) });
    else if (t < 0.85) addSprite(n, 'bush', side * rnd(1.3, 3), { s: rnd(0.7, 1.2) });
    else addSprite(n, 'rock', side * rnd(1.4, 3), { s: rnd(0.6, 1.2) });
  }
  for (let n = 20; n < segments.length; n += 40) { addSprite(n, 'lamp', -1.3); addSprite(n, 'lamp', 1.3); }
  [60, 400, 800, 1200, 1600].forEach((n, i) => addSprite(n, 'sign', i % 2 ? 1.9 : -1.9, { text: SIGN_TEXT[i % SIGN_TEXT.length] }));
  for (const seg of segments) for (const s of seg.sprites) if (s.s) { s.w *= s.s; s.h *= s.s; }
}

// ---------------------------------------------------------------- traffic
const CAR_COLORS = ['#3a86ff', '#ffbe0b', '#8338ec', '#06d6a0', '#ef476f', '#f1f1f1', '#ff7b00'];
let cars = [];
function resetCars() {
  cars = [];
  for (const seg of segments) seg.cars = [];
  for (let i = 0; i < diff().cars; i++) {
    const z = Math.floor(rnd(0.08, 1) * segments.length) * SEG_LEN;
    const car = { z, offset: pick([-0.66, 0, 0.66]) + rnd(-0.08, 0.08), speed: MAX_SPEED * rnd(0.22, 0.5), color: pick(CAR_COLORS), brake: false };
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

// ---------------------------------------------------------------- game state
const game = {
  state: 'menu', // menu | ready | countdown | race | finished
  position: 0, speed: 0, playerX: 0, steer: 0,
  lap: 1, lapTime: 0, totalTime: 0, lapTimes: [],
  best: Number(localStorage.getItem('handracer.best')) || 0,
  nitro: 1, usingNitro: false, braking: false, gas: false,
  countdown: 0, startHold: 0, shake: 0, time: 0,
  bgFar: 0, bgNear: 0, inputMode: 'keyboard',
};
function resetRace() {
  Object.assign(game, { position: 0, speed: 0, playerX: 0, steer: 0, lap: 1, lapTime: 0, totalTime: 0, lapTimes: [], nitro: 1, startHold: 0 });
  resetCars();
}

// ---------------------------------------------------------------- keyboard
const keys = {};
let kbSteer = 0;
addEventListener('keydown', (e) => {
  keys[e.code] = true;
  if (e.code === 'KeyM') audio.toggle();
  if (e.code === 'KeyV') setSetting('view', settings.view === 'cabin' ? 'chase' : 'cabin');
  if (e.code === 'Enter' && (game.state === 'ready' || game.state === 'finished')) startCountdown();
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
    const w = new Worker(new URL('./hand-worker.js', import.meta.url), { type: 'module' });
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
    w.postMessage({ type: 'init', mpUrl: MP_URL, wasmUrl: WASM_URL, modelUrl: MODEL_URL, prefer });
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
  processHands(m.landmarks, m.gestures, now);
}

async function initMainThreadRecognizer() {
  const { FilesetResolver, GestureRecognizer } = await import(MP_URL);
  const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
  const create = (delegate) => GestureRecognizer.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: 'VIDEO', numHands: 2,
    minHandDetectionConfidence: 0.5, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  try { recognizer = await create('GPU'); hand.stats.delegate = 'GPU'; }
  catch (e) { recognizer = await create('CPU'); hand.stats.delegate = 'CPU'; }
  HAND_CONNECTIONS = GestureRecognizer.HAND_CONNECTIONS;
}

async function initHands(onStatus) {
  onStatus('Đang tải mô hình nhận diện cử chỉ…');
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
    const onFrame = () => { sendFrame(); video.requestVideoFrameCallback(onFrame); };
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
  if (!hand.ready || hand.count !== 2 || !hand.filtT) return;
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
  const res = recognizer.recognizeForVideo(video, now);
  hand.stats.inferMs = lerp(hand.stats.inferMs, performance.now() - t0, 0.2);
  hand.stats.latencyMs = hand.stats.inferMs;
  processHands(res.landmarks, res.gestures.map((g) => (g[0] ? g[0].categoryName : 'None')), now);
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

function processHands(landmarks, gestureNames, now) {
  const st = hand.stats;
  st.frames++;
  if (now - st.fpsT > 1000) { st.fps = st.frames * 1000 / (now - st.fpsT); st.frames = 0; st.fpsT = now; }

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
    this.gain.gain.setTargetAtTime(this.muted || game.state === 'menu' ? 0 : 0.035 + speedPct * 0.03, t, 0.1);
  },
  crash() {
    if (!this.ctx || this.muted) return;
    const ac = this.ctx, len = ac.sampleRate * 0.25;
    const buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2;
    const src = ac.createBufferSource(), g = ac.createGain();
    g.gain.value = 0.25; src.buffer = buf; src.connect(g); g.connect(ac.destination); src.start();
  },
  toggle() { this.muted = !this.muted; },
};

// ---------------------------------------------------------------- update
// easy: both hands visible and not open; normal: two fists
function startGesture() {
  if (hand.count !== 2) return false;
  return diff().autoGas ? !hand.g.includes('Open_Palm') : hand.fists === 2;
}
function startCountdown() {
  resetRace();
  game.state = 'countdown';
  game.countdown = 3.2;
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
    if (game.countdown <= 0) game.state = 'race';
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

  const maxNow = MAX_SPEED * (game.usingNitro ? NITRO_MULT : 1);
  // lateral speed: responsive even at low speed so the wheel feels connected to the car
  const dx = game.speed > 1 ? dt * 2 * (0.3 + 0.7 * speedPct) : 0;
  game.playerX += dx * c.steer;
  const d = diff();
  game.playerX -= dx * speedPct * pSeg.curve * d.centrifugal;
  // easy mode: gently push the car back when it drifts to the road edge
  if (d.edgeAssist && Math.abs(game.playerX) > 0.85 && c.steer * Math.sign(game.playerX) < 0.2) {
    game.playerX -= Math.sign(game.playerX) * dt * d.edgeAssist * speedPct;
  }

  if (c.brake) game.speed += BRAKING * dt;
  else if (c.gas || game.usingNitro) game.speed += ACCEL * (game.usingNitro ? 1.6 : 1) * dt;
  else game.speed += DECEL * dt;
  if (game.speed > maxNow) game.speed = Math.max(maxNow, game.speed + DECEL * dt);

  // off road: slow down and bump into scenery
  if (Math.abs(game.playerX) > 1) {
    if (game.speed > OFFROAD_LIMIT) game.speed += OFFROAD_DECEL * d.offroad * dt;
    for (const s of pSeg.sprites) {
      if (s.collide && overlap(game.playerX, CAR_HALF, s.offset, s.w / ROAD_W, 0.7)) {
        if (game.speed > MAX_SPEED / 6) { audio.crash(); game.shake = 0.35; }
        game.speed = Math.min(game.speed, MAX_SPEED / 8);
        game.position = wrap(pSeg.p1.world.z, -PLAYER_Z, trackLength);
        break;
      }
    }
  }

  // traffic collisions
  for (const car of pSeg.cars) {
    if (game.speed > car.speed && overlap(game.playerX, CAR_HALF, car.offset, CAR_HALF, 0.8)) {
      if (d.crashKeep) {
        // easy: sideswipe — keep most of the speed and slide out of the way
        game.speed *= d.crashKeep;
        game.playerX = car.offset + (game.playerX > car.offset ? 1 : -1) * (CAR_HALF * 0.8 + 0.03);
      } else {
        game.speed = car.speed * (car.speed / game.speed);
        game.position = wrap(car.z, -PLAYER_Z - 30, trackLength);
        game.playerX += game.playerX > car.offset ? 0.06 : -0.06;
      }
      audio.crash(); game.shake = 0.3;
      break;
    }
  }

  game.playerX = clamp(game.playerX, -3, 3);
  game.speed = clamp(game.speed, 0, maxNow);
  game.position = wrap(game.position, dt * game.speed, trackLength);

  updateCars(dt);

  // background parallax follows the curve
  const travelled = (game.position - startPos + trackLength) % trackLength;
  game.bgFar = wrap(game.bgFar, 0.001 * pSeg.curve * travelled / SEG_LEN, 1);
  game.bgNear = wrap(game.bgNear, 0.002 * pSeg.curve * travelled / SEG_LEN, 1);

  // laps
  if (game.state === 'race') {
    game.lapTime += dt; game.totalTime += dt;
    if (game.position < startPos && startPos - game.position > trackLength / 2) {
      game.lapTimes.push(game.lapTime);
      if (!game.best || game.lapTime < game.best) {
        game.best = game.lapTime;
        localStorage.setItem('handracer.best', String(game.best));
      }
      game.lapTime = 0;
      game.lap++;
      if (game.lap > TOTAL_LAPS) { game.lap = TOTAL_LAPS; game.state = 'finished'; game.startHold = 0; }
    }
  }

  game.shake = Math.max(0, game.shake - dt);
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
  const p1 = seg.p1.screen, p2 = seg.p2.screen, col = seg.color;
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
    ctx.fillStyle = FOG;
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
function drawBackground() {
  const horizon = H * 0.5;
  ctx.fillStyle = skyGrad;
  ctx.fillRect(0, 0, W, horizon + 2);
  // sun
  const sx = W * 0.5 - ((game.bgFar + 0.5) % 1 - 0.5) * W * 0.8, sy = horizon - H * 0.12, sr = H * 0.11;
  const glow = ctx.createRadialGradient(sx, sy, sr * 0.6, sx, sy, sr * 2.4);
  glow.addColorStop(0, 'rgba(255,214,140,0.55)'); glow.addColorStop(1, 'rgba(255,214,140,0)');
  ctx.fillStyle = glow; ctx.fillRect(sx - sr * 2.5, sy - sr * 2.5, sr * 5, sr * 5);
  ctx.fillStyle = '#ffd98c';
  ctx.beginPath(); ctx.arc(sx, sy, sr, 0, Math.PI * 2); ctx.fill();
  drawRidge(FAR_RIDGE, game.bgFar, horizon + 2, H * 0.16, '#8b4670');
  drawRidge(NEAR_RIDGE, game.bgNear, horizon + 2, H * 0.1, '#5b335e');
  ctx.fillStyle = '#2f6140';
  ctx.fillRect(0, horizon, W, H - horizon);
}

function drawSprite(s, x, y, k) {
  const w = s.w * k, h = s.h * k;
  if (w < 1.5) return;
  if (s.type === 'pine') {
    ctx.fillStyle = '#4a2e22';
    ctx.fillRect(x - w * 0.06, y - h * 0.22, w * 0.12, h * 0.22);
    for (let i = 0; i < 3; i++) {
      const by = y - h * 0.16 - i * h * 0.25, tw = w * (0.5 - i * 0.12);
      ctx.fillStyle = s.tint[i % 2];
      ctx.beginPath(); ctx.moveTo(x - tw, by); ctx.lineTo(x + tw, by); ctx.lineTo(x, by - h * 0.42); ctx.closePath(); ctx.fill();
    }
  } else if (s.type === 'bush') {
    ctx.fillStyle = '#2e5a35';
    for (const [ox, oy, r] of [[-0.25, 0.45, 0.3], [0.2, 0.5, 0.32], [0, 0.65, 0.35]]) {
      ctx.beginPath(); ctx.ellipse(x + ox * w, y - oy * h, r * w, r * h * 1.4, 0, 0, Math.PI * 2); ctx.fill();
    }
  } else if (s.type === 'rock') {
    ctx.fillStyle = '#6d6470';
    ctx.beginPath();
    ctx.moveTo(x - w / 2, y); ctx.lineTo(x - w * 0.35, y - h * 0.7); ctx.lineTo(x - w * 0.05, y - h);
    ctx.lineTo(x + w * 0.3, y - h * 0.8); ctx.lineTo(x + w / 2, y); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#857b88';
    ctx.beginPath(); ctx.moveTo(x - w * 0.35, y - h * 0.7); ctx.lineTo(x - w * 0.05, y - h); ctx.lineTo(x, y - h * 0.5); ctx.closePath(); ctx.fill();
  } else if (s.type === 'lamp') {
    ctx.fillStyle = '#2b2733';
    ctx.fillRect(x - w * 0.2, y - h, w * 0.4, h);
    const dir = s.offset < 0 ? 1 : -1;
    ctx.fillRect(x, y - h, dir * w * 2.2, w * 0.35);
    ctx.fillStyle = '#ffe9a8';
    ctx.fillRect(x + dir * w * 1.6 - w * 0.5, y - h + w * 0.3, w, w * 0.3);
  } else if (s.type === 'sign') {
    ctx.fillStyle = '#2b2733';
    ctx.fillRect(x - w * 0.35, y - h * 0.5, w * 0.05, h * 0.5);
    ctx.fillRect(x + w * 0.3, y - h * 0.5, w * 0.05, h * 0.5);
    ctx.fillStyle = '#1d1a24';
    ctx.fillRect(x - w / 2, y - h, w, h * 0.55);
    ctx.fillStyle = '#ff8a3d';
    ctx.fillRect(x - w / 2 + w * 0.03, y - h + h * 0.04, w * 0.94, h * 0.47);
    if (w > 40) {
      ctx.fillStyle = '#1d1320';
      ctx.font = '900 italic ' + Math.round(h * 0.17) + 'px "Avenir Next", system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(s.text, x, y - h + h * 0.275, w * 0.88);
    }
  }
}

function drawCar(x, y, k, color, opts = {}) {
  const w = CAR_W * k, h = CAR_H * k;
  if (w < 2) return;
  const lean = (opts.lean || 0) * w * 0.07;
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.ellipse(x, y, w * 0.56, h * 0.08, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#111';
  ctx.fillRect(x - w * 0.47, y - h * 0.24, w * 0.17, h * 0.24);
  ctx.fillRect(x + w * 0.30, y - h * 0.24, w * 0.17, h * 0.24);
  // cabin
  ctx.fillStyle = shade(color, -45);
  ctx.beginPath();
  ctx.moveTo(x - w * 0.4, y - h * 0.58); ctx.lineTo(x + w * 0.4, y - h * 0.58);
  ctx.lineTo(x + w * 0.28 + lean, y - h * 0.96); ctx.lineTo(x - w * 0.28 + lean, y - h * 0.96);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#1b2333';
  ctx.beginPath();
  ctx.moveTo(x - w * 0.33, y - h * 0.62); ctx.lineTo(x + w * 0.33, y - h * 0.62);
  ctx.lineTo(x + w * 0.24 + lean, y - h * 0.9); ctx.lineTo(x - w * 0.24 + lean, y - h * 0.9);
  ctx.closePath(); ctx.fill();
  // body
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.roundRect(x - w / 2, y - h * 0.62, w, h * 0.44, h * 0.08); ctx.fill();
  ctx.fillStyle = shade(color, -70);
  ctx.fillRect(x - w / 2, y - h * 0.24, w, h * 0.06);
  // lights + plate
  ctx.fillStyle = opts.brake ? '#ff2b3a' : '#9e1622';
  ctx.fillRect(x - w * 0.46, y - h * 0.55, w * 0.2, h * 0.1);
  ctx.fillRect(x + w * 0.26, y - h * 0.55, w * 0.2, h * 0.1);
  if (opts.brake) {
    ctx.fillStyle = 'rgba(255,60,60,0.35)';
    ctx.fillRect(x - w * 0.5, y - h * 0.6, w * 0.28, h * 0.2);
    ctx.fillRect(x + w * 0.22, y - h * 0.6, w * 0.28, h * 0.2);
  }
  ctx.fillStyle = '#ece6cf';
  ctx.fillRect(x - w * 0.1, y - h * 0.44, w * 0.2, h * 0.1);
  if (opts.nitro) {
    for (const ex of [-0.22, 0.22]) {
      const fl = h * rnd(0.25, 0.45);
      ctx.fillStyle = 'rgba(90,200,255,0.85)';
      ctx.beginPath(); ctx.moveTo(x + ex * w - w * 0.05, y - h * 0.2); ctx.lineTo(x + ex * w + w * 0.05, y - h * 0.2); ctx.lineTo(x + ex * w, y - h * 0.2 + fl); ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.beginPath(); ctx.moveTo(x + ex * w - w * 0.02, y - h * 0.2); ctx.lineTo(x + ex * w + w * 0.02, y - h * 0.2); ctx.lineTo(x + ex * w, y - h * 0.2 + fl * 0.5); ctx.closePath(); ctx.fill();
    }
  }
}

function render() {
  const base = findSegment(game.position);
  const basePct = (game.position % SEG_LEN) / SEG_LEN;
  const pSeg = findSegment(game.position + PLAYER_Z);
  const pPct = ((game.position + PLAYER_Z) % SEG_LEN) / SEG_LEN;
  const playerY = lerp(pSeg.p1.world.y, pSeg.p2.world.y, pPct);

  ctx.save();
  if (game.shake > 0) ctx.translate(rnd(-1, 1) * W * 0.008, rnd(-1, 1) * H * 0.008);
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
      drawCar(cx, cy, k, car.color);
    }
    ctx.restore();
  }

  // player
  if (settings.view === 'chase') {
    const k = (CAM_DEPTH / PLAYER_Z) * W / 2;
    const speedPct = game.speed / MAX_SPEED;
    const bounce = speedPct * (Math.abs(game.playerX) > 1 ? 6 : 1.5) * Math.sin(game.time * 40) * (H / 900);
    drawCar(W / 2, H - H * 0.03 + bounce, k, '#e63946', { lean: game.steer, brake: game.braking, nitro: game.usingNitro });
  }

  // speed lines during nitro
  if (game.usingNitro) {
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = Math.max(1, W / 800);
    for (let i = 0; i < 14; i++) {
      const a = rnd(0, Math.PI * 2), r1 = rnd(0.35, 0.5) * W, r2 = r1 + rnd(0.05, 0.15) * W;
      ctx.beginPath();
      ctx.moveTo(W / 2 + Math.cos(a) * r1, H / 2 + Math.sin(a) * r1 * 0.6);
      ctx.lineTo(W / 2 + Math.cos(a) * r2, H / 2 + Math.sin(a) * r2 * 0.6);
      ctx.stroke();
    }
  }
  if (settings.view === 'cabin') drawCockpit();
  ctx.restore();
}

// ---------------------------------------------------------------- cockpit (wheel + dashboard)
const GESTURE_STATE = { Closed_Fist: 'fist', Open_Palm: 'palm', Thumb_Up: 'thumb' };
function gloveStates() {
  if (game.inputMode === 'camera' && hand.ready) {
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

function drawCockpit() {
  const speedPct = game.speed / MAX_SPEED;
  const vib = speedPct * (Math.abs(game.playerX) > 1 ? 4 : 0.8) * Math.sin(game.time * 53) * (H / 900);
  const R = Math.min(H * 0.23, W * 0.19);
  const cx = W / 2, cy = H * 0.87 + vib;
  const top = H * 0.8 + vib;

  // hood
  let g = ctx.createLinearGradient(0, top - H * 0.09, 0, top + H * 0.04);
  g.addColorStop(0, '#e04a55'); g.addColorStop(1, '#7d1a25');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(W * 0.04, top + H * 0.04);
  ctx.quadraticCurveTo(W / 2, top - H * 0.14, W * 0.96, top + H * 0.04);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = H * 0.004;
  ctx.beginPath(); ctx.moveTo(W * 0.3, top - H * 0.005); ctx.quadraticCurveTo(W / 2, top - H * 0.07, W * 0.7, top - H * 0.005); ctx.stroke();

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

// ---------------------------------------------------------------- HUD
const $id = (id) => document.getElementById(id);
const ui = {
  hud: $id('hud'), cam: $id('cam'), menu: $id('menu'), msg: $id('message'),
  lap: $id('lap'), time: $id('time'), best: $id('best'), speed: $id('speed'),
  nitro: $id('nitroFill'), wheel: $id('wheel'), pGas: $id('pGas'), pBrake: $id('pBrake'), pNitro: $id('pNitro'),
  prog: $id('prog'), perf: $id('perf'), gL: $id('gL'), gR: $id('gR'), angle: $id('angle'), status: $id('loadStatus'),
  btnCam: $id('btnCam'), btnKb: $id('btnKb'),
};
let lastMsg = '';
function setMessage(html, big = false) {
  if (html === lastMsg) return;
  lastMsg = html;
  ui.msg.innerHTML = html;
  ui.msg.classList.toggle('big', big);
  if (big) { ui.msg.classList.remove('pop'); void ui.msg.offsetWidth; ui.msg.classList.add('pop'); }
}
function updateHud() {
  if (game.state === 'menu') return;
  ui.lap.textContent = game.lap + '/' + TOTAL_LAPS;
  ui.prog.style.width = ((game.position / trackLength) * 100).toFixed(1) + '%';
  ui.time.textContent = fmt(game.state === 'race' || game.state === 'finished' ? game.lapTime : 0);
  ui.best.textContent = game.best ? fmt(game.best) : '--';
  ui.speed.textContent = Math.round((game.speed / MAX_SPEED) * KMH_AT_MAX);
  ui.nitro.style.width = (game.nitro * 100).toFixed(0) + '%';
  ui.wheel.style.transform = 'rotate(' + (game.steer * 110).toFixed(1) + 'deg)';
  ui.pGas.classList.toggle('on', game.gas);
  ui.pBrake.classList.toggle('on', game.braking);
  ui.pNitro.classList.toggle('on', game.usingNitro);
  if (hand.ready) {
    ui.gL.textContent = hand.labels[0];
    ui.gR.textContent = hand.labels[1];
    ui.angle.textContent = (hand.count === 2 ? Math.round(hand.angle) : 0) + '°';
    const s = hand.stats;
    ui.perf.textContent = 'AI ' + Math.round(s.inferMs) + ' ms · trễ ' + Math.round(s.latencyMs) + ' ms · ' + Math.round(s.fps) + ' fps · ' + s.delegate + (s.mode === 'worker' ? '' : ' (luồng chính)') + ' · game ' + Math.round(1000 / frameEma) + ' fps';
  }

  const camMode = game.inputMode === 'camera';
  if (game.state === 'ready') {
    if (camMode) {
      const pct = Math.round(clamp(game.startHold, 0, 1) * 100);
      const easy = diff().autoGas;
      const hint = hand.count < 2 ? 'Đưa cả hai tay vào khung hình' : easy ? 'Giữ yên hai tay như đang cầm vô lăng' : 'Nắm cả hai tay và giữ yên';
      setMessage((easy ? '🙌 Đặt hai tay lên vô lăng để xuất phát' : '✊ ✊ Nắm hai tay để xuất phát') + '<small>' + hint + ' (hoặc nhấn Enter)</small><div class="bar"><i style="width:' + pct + '%"></i></div>');
    } else setMessage('Nhấn Enter để xuất phát<small>← → lái · ↑ ga · ↓ phanh · Space nitro</small>');
  } else if (game.state === 'countdown') {
    const n = Math.ceil(game.countdown);
    setMessage(n > 0 ? String(n) : 'GO!', true);
  } else if (game.state === 'race') {
    if (game.countdown > -0.8) { game.countdown -= 1 / 60; setMessage('GO!', true); }
    else if (camMode && hand.count < 2 && !keys.ArrowUp) setMessage('✋ Đưa cả hai tay vào khung hình');
    else if (game.lapTimes.length && game.lapTime < 2.5) setMessage('Vòng ' + game.lapTimes.length + ': ' + fmt(game.lapTimes[game.lapTimes.length - 1]));
    else setMessage('');
  } else if (game.state === 'finished') {
    const total = game.lapTimes.reduce((a, b) => a + b, 0);
    const laps = game.lapTimes.map((t, i) => 'Vòng ' + (i + 1) + ': ' + fmt(t)).join(' · ');
    const again = camMode ? 'Giữ hai tay trên vô lăng 1,5 giây hoặc nhấn Enter để chơi lại' : 'Nhấn Enter để chơi lại';
    setMessage('🏁 Về đích: ' + fmt(total) + '<small>' + laps + '</small><small>' + again + '</small>');
  }
}

// ---------------------------------------------------------------- menu wiring
function enterGame(mode) {
  game.inputMode = mode;
  ui.menu.classList.add('hidden');
  ui.hud.classList.remove('hidden');
  if (mode === 'camera') ui.cam.classList.remove('hidden');
  resetRace();
  game.state = 'ready';
}
document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => setSetting(b.parentElement.dataset.key, b.dataset.v)));
setSetting('difficulty', settings.difficulty);
setSetting('view', settings.view);
ui.btnKb.addEventListener('click', () => { audio.init(); enterGame('keyboard'); });
ui.btnCam.addEventListener('click', async () => {
  audio.init();
  ui.btnCam.disabled = ui.btnKb.disabled = true;
  try {
    await initHands((s) => { ui.status.textContent = s; });
    ui.status.textContent = '';
    enterGame('camera');
  } catch (e) {
    console.error(e);
    const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    ui.status.textContent = denied
      ? 'Không được phép dùng camera. Hãy cho phép camera trong trình duyệt (và System Settings → Privacy & Security → Camera), rồi tải lại trang.'
      : 'Lỗi: ' + (e && e.message ? e.message : e) + '. Hãy kiểm tra mạng, hoặc chơi bằng bàn phím.';
    ui.btnCam.disabled = ui.btnKb.disabled = false;
  }
});

// ---------------------------------------------------------------- main loop
buildTrack();
resetCars();
const STEP = 1 / 60;
let last = performance.now(), acc = 0, frameEma = 16.7, slowFrames = 0;
function frame(now) {
  const delta = now - last;
  frameEma = lerp(frameEma, delta, 0.05);
  slowFrames = frameEma > 21 ? slowFrames + 1 : 0;
  if (slowFrames > 120 && renderScale > 0.55) { renderScale -= 0.15; resize(); slowFrames = 0; }
  acc += Math.min(0.25, delta / 1000);
  last = now;
  updateHands(now);
  while (acc >= STEP) { update(STEP); acc -= STEP; }
  render();
  updateHud();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// exposed for debugging in the console
window.handRacer = { game, hand, debug: () => ({ frameId, workerBusy, mode: hand.stats.mode, rs: renderScale }) };
