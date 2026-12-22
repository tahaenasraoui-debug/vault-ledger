// Paper and thumps made from filtered noise, so there are no audio files to download.
const KEY = "vaultledger.sound";
let context: AudioContext | null = null;
let noise: AudioBuffer | null = null;

export const soundOn = () => localStorage.getItem(KEY) === "on";

export function setSound(on: boolean) {
  localStorage.setItem(KEY, on ? "on" : "off");
  if (on) rustle(1);
}

function audio(): AudioContext | null {
  if (!soundOn()) return null;
  context ??= new AudioContext();
  void context.resume();
  if (!noise) {
    noise = context.createBuffer(1, context.sampleRate / 2, context.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  return context;
}

function burst(ctx: AudioContext, at: number, length: number, frequency: number, volume: number) {
  const source = new AudioBufferSourceNode(ctx, { buffer: noise, playbackRate: 0.8 + Math.random() * 0.4 });
  const filter = new BiquadFilterNode(ctx, { type: "bandpass", frequency, Q: 0.8 });
  const gain = new GainNode(ctx, { gain: volume });
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  source.connect(filter).connect(gain).connect(ctx.destination);
  source.start(at, Math.random() * 0.2, length);
}

/** Paper. `strength` runs from 0 to 1. */
export function rustle(strength: number) {
  const ctx = audio();
  if (!ctx) return;
  for (let i = 0; i < 2 + strength * 5; i++) burst(ctx, ctx.currentTime + Math.random() * 0.16, 0.05 + Math.random() * 0.05, 2500 + Math.random() * 3500, 0.05 + 0.12 * strength);
}

/** Something heavy landing. */
export function thump(strength: number) {
  const ctx = audio();
  if (!ctx) return;
  const now = ctx.currentTime;
  const tone = new OscillatorNode(ctx, { frequency: 130 });
  const gain = new GainNode(ctx, { gain: 0.4 * strength });
  tone.frequency.exponentialRampToValueAtTime(45, now + 0.12);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
  tone.connect(gain).connect(ctx.destination);
  tone.start(now);
  tone.stop(now + 0.22);
  burst(ctx, now, 0.06, 500, 0.2 * strength);
}
