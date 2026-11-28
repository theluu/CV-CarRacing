// Runs MediaPipe Gesture Recognizer off the main thread so the game never waits for it.
let recognizer = null;

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'init') {
    try {
      const { FilesetResolver, GestureRecognizer } = await import(m.mpUrl);
      const fileset = await FilesetResolver.forVisionTasks(m.wasmUrl, true);
      const options = (delegate) => ({
        baseOptions: { modelAssetPath: m.modelUrl, delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.5,
        minHandPresenceConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
      let delegate = m.prefer || 'GPU';
      try {
        if (delegate === 'CPU') throw new Error('CPU requested');
        recognizer = await GestureRecognizer.createFromOptions(fileset, { ...options('GPU'), canvas: new OffscreenCanvas(1, 1) });
      } catch (err) {
        delegate = 'CPU';
        recognizer = await GestureRecognizer.createFromOptions(fileset, options('CPU'));
      }
      self.postMessage({ type: 'ready', delegate, connections: GestureRecognizer.HAND_CONNECTIONS });
    } catch (err) {
      self.postMessage({ type: 'error', message: String((err && err.message) || err) });
    }
  } else if (m.type === 'frame') {
    const t0 = performance.now();
    let res;
    try {
      res = recognizer.recognizeForVideo(m.bitmap, m.ts);
    } catch (err) {
      m.bitmap.close();
      self.postMessage({ type: 'result', id: m.id, sentAt: m.sentAt, ms: 0, landmarks: [], gestures: [], error: String(err) });
      return;
    }
    m.bitmap.close();
    self.postMessage({
      type: 'result', id: m.id, sentAt: m.sentAt,
      ms: performance.now() - t0,
      landmarks: res.landmarks.map((lm) => lm.map((p) => ({ x: p.x, y: p.y, z: p.z }))),
      gestures: res.gestures.map((g) => (g[0] ? g[0].categoryName : 'None')),
    });
  }
};
