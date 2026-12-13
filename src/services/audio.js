// Lightweight Web Audio API tactical sound effects (zero external assets, ultra-fast).

let audioCtx = null;

function getCtx() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) audioCtx = new Ctx();
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(freq, duration = 0.12, type = 'sine', gain = 0.08, delay = 0) {
  const ctx = getCtx();
  if (!ctx) return;
  const now = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const vol = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  vol.gain.setValueAtTime(0.001, now);
  vol.gain.exponentialRampToValueAtTime(gain, now + 0.015);
  vol.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(vol);
  vol.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

export const sfx = {
  click() { playTone(680, 0.05, 'triangle', 0.04); },
  coin() {
    playTone(880, 0.09, 'sine', 0.08, 0);
    playTone(1320, 0.16, 'sine', 0.09, 0.07);
  },
  vault() {
    playTone(523.25, 0.1, 'triangle', 0.08, 0);
    playTone(659.25, 0.1, 'triangle', 0.08, 0.08);
    playTone(1046.5, 0.22, 'triangle', 0.09, 0.16);
  },
  alert() {
    playTone(320, 0.14, 'sawtooth', 0.07, 0);
    playTone(240, 0.18, 'sawtooth', 0.07, 0.14);
  },
  capture() {
    playTone(180, 0.18, 'sawtooth', 0.1, 0);
    playTone(110, 0.32, 'sawtooth', 0.11, 0.15);
  },
  sonar() {
    playTone(1150, 0.28, 'sine', 0.06, 0);
    playTone(760, 0.32, 'sine', 0.04, 0.12);
  },
  chat() {
    playTone(740, 0.07, 'sine', 0.05, 0);
  },
  tick() {
    playTone(520, 0.04, 'sine', 0.03, 0);
  }
};
