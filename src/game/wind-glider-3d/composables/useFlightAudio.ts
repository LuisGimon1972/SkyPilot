import { onBeforeUnmount, ref } from 'vue';
import { SKY_PILOT_MUTE_STORAGE_KEY } from '../config/flight.config';
import type { LandingGrade } from '../types/flight.types';

function readInitialMute(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SKY_PILOT_MUTE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function createNoiseBuffer(audio: AudioContext, seconds = 1.5): AudioBuffer {
  const length = Math.max(1, Math.floor(audio.sampleRate * seconds));
  const buffer = audio.createBuffer(1, length, audio.sampleRate);
  const data = buffer.getChannelData(0);
  let lastOut = 0;

  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    // Ruído rosa suave para vento/ar
    const next = (lastOut + 0.04 * white) / 1.04;
    lastOut = next;
    data[i] = Math.max(-1, Math.min(1, next * 2.4));
  }

  return buffer;
}

export function useFlightAudio() {
  const isMuted = ref<boolean>(readInitialMute());

  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;

  // Camadas do motor
  let oscLow: OscillatorNode | null = null;
  let oscHarmonic: OscillatorNode | null = null;
  let engineFilter: BiquadFilterNode | null = null;
  let engineGain: GainNode | null = null;

  // Camada de vento / térmica
  let windSource: AudioBufferSourceNode | null = null;
  let windFilter: BiquadFilterNode | null = null;
  let windGain: GainNode | null = null;

  const pendingTimers = new Set<number>();
  let isDisposed = false;

  function createAudioContext(AudioCtx: typeof AudioContext): AudioContext {
    try {
      return new AudioCtx({ latencyHint: 'interactive' });
    } catch {
      return new AudioCtx();
    }
  }

  function ensureContext(resumeNow = true): AudioContext | null {
    if (typeof window === 'undefined' || isDisposed) return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!ctx) {
      ctx = createAudioContext(AudioCtx);
      masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(isMuted.value ? 0 : 1, ctx.currentTime);
      masterGain.connect(ctx.destination);
    }

    if (resumeNow && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {
        // aguarda próximo gesto do usuário
      });
    }
    return ctx;
  }

  function unlockAudio(): void {
    const audio = ensureContext(true);
    if (!audio || !masterGain) return;

    // Pulso silencioso de 1 amostra para destravar saída em alguns browsers/WebViews
    if (audio.state === 'running') {
      const now = audio.currentTime;
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      gain.gain.setValueAtTime(0.00001, now);
      osc.connect(gain);
      gain.connect(masterGain);
      osc.start(now);
      osc.stop(now + 0.005);
    }
  }

  function startEngineLoop(): void {
    const audio = ensureContext(true);
    if (!audio || !masterGain || oscLow) return;

    const now = audio.currentTime;

    engineFilter = audio.createBiquadFilter();
    engineFilter.type = 'lowpass';
    engineFilter.frequency.setValueAtTime(240, now);
    engineFilter.Q.setValueAtTime(1.4, now);

    engineGain = audio.createGain();
    engineGain.gain.setValueAtTime(0.035, now);

    oscLow = audio.createOscillator();
    oscLow.type = 'sawtooth';
    oscLow.frequency.setValueAtTime(58, now);

    oscHarmonic = audio.createOscillator();
    oscHarmonic.type = 'triangle';
    oscHarmonic.frequency.setValueAtTime(116.8, now);

    const harmonicGain = audio.createGain();
    harmonicGain.gain.setValueAtTime(0.45, now);

    oscLow.connect(engineFilter);
    oscHarmonic.connect(harmonicGain);
    harmonicGain.connect(engineFilter);
    engineFilter.connect(engineGain);
    engineGain.connect(masterGain);

    oscLow.start(now);
    oscHarmonic.start(now);

    const noiseBuffer = createNoiseBuffer(audio, 1.5);
    windSource = audio.createBufferSource();
    windSource.buffer = noiseBuffer;
    windSource.loop = true;

    windFilter = audio.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.setValueAtTime(520, now);
    windFilter.Q.setValueAtTime(0.9, now);

    windGain = audio.createGain();
    windGain.gain.setValueAtTime(0.012, now);

    windSource.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(masterGain);
    windSource.start(now);
  }

  function updateEnginePitch(speedKmh: number, inThermal: boolean): void {
    if (!ctx || !oscLow || !oscHarmonic || !engineFilter || !engineGain || isDisposed) return;
    const now = ctx.currentTime;
    const normSpeed = Math.max(0, Math.min(1.6, speedKmh / 140));

    const baseFreq = 52 + speedKmh * 0.42 + (inThermal ? 10 : 0);
    oscLow.frequency.setTargetAtTime(baseFreq, now, 0.015);
    oscHarmonic.frequency.setTargetAtTime(baseFreq * 2.01, now, 0.015);

    engineFilter.frequency.setTargetAtTime(220 + normSpeed * 620, now, 0.018);
    engineGain.gain.setTargetAtTime(0.028 + normSpeed * 0.025, now, 0.018);

    if (windFilter && windGain) {
      windFilter.frequency.setTargetAtTime(inThermal ? 1050 : 420 + normSpeed * 520, now, 0.025);
      windGain.gain.setTargetAtTime(inThermal ? 0.055 : 0.01 + normSpeed * 0.025, now, 0.025);
    }
  }

  function scheduleTone(
    audio: AudioContext,
    startOffsetSec: number,
    startFreq: number,
    endFreq: number,
    duration: number,
    type: OscillatorType = 'sine',
    peakGain = 0.08,
  ): void {
    if (!masterGain || isDisposed) return;
    const startAt = audio.currentTime + Math.max(0, startOffsetSec);
    const osc = audio.createOscillator();
    const gain = audio.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, startAt);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startAt + duration);

    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(peakGain, startAt + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration + 0.02);

    osc.connect(gain);
    gain.connect(masterGain);
    osc.start(startAt);
    osc.stop(startAt + duration + 0.03);
  }

  function triggerWhenRunning(audio: AudioContext, fn: () => void): void {
    if (isMuted.value || ctx !== audio || isDisposed) return;
    if (audio.state === 'running') {
      fn();
      return;
    }

    let fired = false;
    let timerId: number | null = null;

    const runOnce = () => {
      if (fired || isMuted.value || ctx !== audio || isDisposed) return;
      fired = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
        pendingTimers.delete(timerId);
        timerId = null;
      }
      fn();
    };

    timerId = window.setTimeout(() => {
      if (timerId !== null) pendingTimers.delete(timerId);
      runOnce();
    }, 10);
    pendingTimers.add(timerId);

    void audio
      .resume()
      .then(runOnce)
      .catch(() => {
        // fallback do timer já agendado
      });
  }

  function playTone(
    startFreq: number,
    endFreq: number,
    duration: number,
    type: OscillatorType = 'sine',
    peakGain = 0.08,
  ): void {
    if (isMuted.value) return;
    const audio = ensureContext(false);
    if (!audio) return;

    triggerWhenRunning(audio, () => {
      scheduleTone(audio, 0, startFreq, endFreq, duration, type, peakGain);
    });
  }

  function playRingTone(): void {
    playTone(587.33, 987.77, 0.14, 'triangle', 0.08);
  }

  function playLiftoffTone(): void {
    playTone(140, 320, 0.24, 'triangle', 0.06);
  }

  function playCrashTone(): void {
    playTone(190, 42, 0.36, 'sawtooth', 0.1);
  }

  function playVictoryTone(): void {
    if (isMuted.value) return;
    const audio = ensureContext(false);
    if (!audio) return;

    triggerWhenRunning(audio, () => {
      scheduleTone(audio, 0, 587.33, 880, 0.18, 'triangle', 0.08);
      scheduleTone(audio, 0.13, 880, 1174.66, 0.24, 'sine', 0.08);
    });
  }

  function playLandingTone(grade: LandingGrade): void {
    if (grade === 'CRASH') {
      playCrashTone();
      return;
    }
    if (grade === 'S' || grade === 'A') {
      playVictoryTone();
      return;
    }
    playTone(440, 660, 0.2, 'triangle', 0.07);
  }

  function setMuted(value: boolean): void {
    isMuted.value = value;
    try {
      window.localStorage.setItem(SKY_PILOT_MUTE_STORAGE_KEY, value ? '1' : '0');
    } catch {
      // ignora bloqueio de storage
    }
    if (masterGain && ctx) {
      const now = ctx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setTargetAtTime(value ? 0 : 1, now, 0.004);
    }
  }

  function toggleMute(): void {
    setMuted(!isMuted.value);
  }

  onBeforeUnmount(() => {
    isDisposed = true;

    for (const timerId of pendingTimers) {
      window.clearTimeout(timerId);
    }
    pendingTimers.clear();

    oscLow?.stop();
    oscHarmonic?.stop();
    windSource?.stop();

    oscLow?.disconnect();
    oscHarmonic?.disconnect();
    engineFilter?.disconnect();
    engineGain?.disconnect();
    windSource?.disconnect();
    windFilter?.disconnect();
    windGain?.disconnect();
    masterGain?.disconnect();

    oscLow = null;
    oscHarmonic = null;
    engineFilter = null;
    engineGain = null;
    windSource = null;
    windFilter = null;
    windGain = null;
    masterGain = null;

    void ctx?.close();
    ctx = null;
  });

  return {
    isMuted,
    unlockAudio,
    setMuted,
    toggleMute,
    startEngineLoop,
    updateEnginePitch,
    playRingTone,
    playLiftoffTone,
    playCrashTone,
    playVictoryTone,
    playLandingTone,
  };
}
