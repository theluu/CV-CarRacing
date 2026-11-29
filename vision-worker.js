// Runs a MediaPipe vision task off the main thread so the game never waits for it.
// kind 'hand' = Gesture Recognizer (hand landmarks + gesture), 'face' = Face Landmarker (+ blendshapes).
let task = null, kind = 'hand';

function serialize(res) {
  const pts = (lms) => lms.map((lm) => lm.map((p) => ({ x: p.x, y: p.y, z: p.z })));
  if (kind === 'face') {
    const blend = {};
    const b = res.faceBlendshapes && res.faceBlendshapes[0];
    if (b) for (const c of b.categories) blend[c.categoryName] = c.score;
    return { landmarks: pts(res.faceLandmarks || []), blend };
  }
  return { landmarks: pts(res.landmarks), gestures: res.gestures.map((g) => (g[0] ? g[0].categoryName : 'None')) };
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'init') {
    try {
      kind = m.kind;
      const vision = await import(m.mpUrl);
      const fileset = await vision.FilesetResolver.forVisionTasks(m.wasmUrl, true);
      const Task = kind === 'face' ? vision.FaceLandmarker : vision.GestureRecognizer;
      const options = (delegate) => ({ baseOptions: { modelAssetPath: m.modelUrl, delegate }, runningMode: 'VIDEO', ...m.options });
      let delegate = m.prefer || 'GPU';
      try {
        if (delegate === 'CPU') throw new Error('CPU requested');
        task = await Task.createFromOptions(fileset, { ...options('GPU'), canvas: new OffscreenCanvas(1, 1) });
      } catch (err) {
        delegate = 'CPU';
        task = await Task.createFromOptions(fileset, options('CPU'));
      }
      self.postMessage({ type: 'ready', delegate, connections: kind === 'face' ? [] : Task.HAND_CONNECTIONS });
    } catch (err) {
      self.postMessage({ type: 'error', message: String((err && err.message) || err) });
    }
  } else if (m.type === 'frame') {
    const t0 = performance.now();
    let out;
    try {
      const res = kind === 'face' ? task.detectForVideo(m.bitmap, m.ts) : task.recognizeForVideo(m.bitmap, m.ts);
      out = serialize(res);
    } catch (err) {
      out = { landmarks: [], gestures: [], blend: {}, error: String(err) };
    }
    m.bitmap.close();
    self.postMessage({ type: 'result', id: m.id, sentAt: m.sentAt, ms: performance.now() - t0, ...out });
  }
};
