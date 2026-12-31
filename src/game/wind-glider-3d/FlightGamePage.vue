<template>
  <q-page class="q-pa-md bg-dark text-white">
    <div class="row items-center justify-between q-mb-md q-gutter-sm">
      <div>
        <div class="text-h5 text-weight-bold">Sky Pilot Simulator</div>
        <div class="text-caption text-grey-4">
          Level {{ levelId }} · Rings: {{ telemetry.ringsCleared }}/{{ telemetry.totalRings }} ·
          Score: {{ telemetry.score }}
        </div>
      </div>

      <div class="row items-center q-gutter-sm">
        <q-btn-toggle
          v-model="levelId"
          unelevated
          no-caps
          toggle-color="cyan-6"
          color="blue-grey-9"
          text-color="grey-3"
          :options="levelOptions"
        />
        <q-btn
          unelevated
          no-caps
          color="amber-7"
          text-color="dark"
          icon="replay"
          label="Reset"
          @click="handleReset"
        />
        <q-btn
          unelevated
          no-caps
          :icon="isMuted ? 'volume_off' : 'volume_up'"
          :label="isMuted ? 'Muted' : 'Audio'"
          @click="toggleMute"
        />
      </div>
    </div>

    <div class="row q-gutter-sm q-mb-sm text-body2">
      <q-chip :color="phaseChipColor" text-color="dark" class="text-weight-bold">
        Phase: {{ phaseLabel }}
      </q-chip>
      <q-chip color="blue-grey-9" text-color="white"> Speed: {{ telemetry.speed }} km/h </q-chip>
      <q-chip color="blue-grey-9" text-color="white"> Altitude: {{ telemetry.altitude }} m </q-chip>
      <q-chip color="blue-grey-9" text-color="amber-3"> Boost: {{ telemetry.boost }}% </q-chip>
      <q-chip :color="telemetry.inThermal ? 'cyan-8' : 'grey-9'" text-color="white">
        {{ telemetry.inThermal ? 'In thermal updraft' : 'Free flight' }}
      </q-chip>
      <q-chip v-if="telemetry.takeoffRating" color="teal-8" text-color="white">
        Takeoff: {{ telemetry.takeoffRating }}
      </q-chip>
      <q-chip v-if="telemetry.landingGrade" color="indigo-8" text-color="white">
        Landing: {{ telemetry.landingGrade }}
      </q-chip>
    </div>

    <q-banner v-if="phaseHint" dense rounded class="bg-blue-grey-10 text-grey-2 q-mb-sm">
      {{ phaseHint }}
    </q-banner>

    <FlightCanvas3D
      :level-id="levelId"
      :touch-input="touchInput"
      :reset-token="resetToken"
      @telemetry="onTelemetry"
      @ring-cleared="onRingCleared"
      @flight-completed="onFlightCompleted"
    />

    <div class="row justify-between q-mt-md q-gutter-sm">
      <div class="row q-gutter-xs">
        <q-btn
          unelevated
          style="touch-action: none"
          label="Pitch +"
          @pointerdown="setTouch('pitch', 1)"
          @pointerup="clearTouch('pitch')"
          @pointerleave="clearTouch('pitch')"
          @pointercancel="clearTouch('pitch')"
        />
        <q-btn
          unelevated
          style="touch-action: none"
          label="Pitch -"
          @pointerdown="setTouch('pitch', -1)"
          @pointerup="clearTouch('pitch')"
          @pointerleave="clearTouch('pitch')"
          @pointercancel="clearTouch('pitch')"
        />
      </div>

      <div class="row q-gutter-xs">
        <q-btn
          unelevated
          style="touch-action: none"
          label="Roll L"
          @pointerdown="setTouch('roll', -1)"
          @pointerup="clearTouch('roll')"
          @pointerleave="clearTouch('roll')"
          @pointercancel="clearTouch('roll')"
        />
        <q-btn
          unelevated
          style="touch-action: none"
          label="Roll R"
          @pointerdown="setTouch('roll', 1)"
          @pointerup="clearTouch('roll')"
          @pointerleave="clearTouch('roll')"
          @pointercancel="clearTouch('roll')"
        />
        <q-btn
          unelevated
          style="touch-action: none"
          color="blue-grey-8"
          label="Brake"
          @pointerdown="setTouch('brake', true)"
          @pointerup="clearTouch('brake')"
          @pointerleave="clearTouch('brake')"
          @pointercancel="clearTouch('brake')"
        />
        <q-btn
          unelevated
          style="touch-action: none"
          color="amber-7"
          text-color="dark"
          label="Boost"
          @pointerdown="setTouch('boost', true)"
          @pointerup="clearTouch('boost')"
          @pointerleave="clearTouch('boost')"
          @pointercancel="clearTouch('boost')"
        />
      </div>
    </div>

    <q-dialog v-model="summaryOpen" persistent>
      <q-card class="bg-grey-10 text-white" style="min-width: 340px">
        <q-card-section>
          <div class="text-h6 text-weight-bold">
            {{ summaryTitle }}
          </div>
          <div class="text-caption text-grey-4 q-mt-xs">
            {{ summarySubtitle }}
          </div>
        </q-card-section>

        <q-card-section class="q-pt-none q-gutter-xs">
          <div v-if="lastEvaluation?.takeoff">
            Takeoff (<strong>{{ lastEvaluation.takeoff.rating }}</strong
            >):
            {{ lastEvaluation.takeoff.summary }}
            ({{ lastEvaluation.takeoff.scoreDelta >= 0 ? '+' : ''
            }}{{ lastEvaluation.takeoff.scoreDelta }} pts)
          </div>
          <div v-if="lastEvaluation?.landing">
            Landing (<strong>{{ lastEvaluation.landing.grade }}</strong
            >):
            {{ lastEvaluation.landing.summary }}
            ({{ lastEvaluation.landing.scoreDelta >= 0 ? '+' : ''
            }}{{ lastEvaluation.landing.scoreDelta }} pts)
          </div>
          <div class="q-pt-xs">
            Final score: <strong>{{ lastEvaluation?.totalScore ?? telemetry.score }}</strong>
          </div>
          <div>
            Rings: <strong>{{ telemetry.ringsCleared }}/{{ telemetry.totalRings }}</strong>
          </div>
        </q-card-section>

        <q-card-actions align="right">
          <q-btn
            unelevated
            no-caps
            color="amber-7"
            text-color="dark"
            label="Fly again"
            @click="handleReset"
          />
        </q-card-actions>
      </q-card>
    </q-dialog>

    <canvas ref="confettiCanvasRef" class="victory-confetti-canvas" />
  </q-page>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import FlightCanvas3D from './components/FlightCanvas3D.vue';
import { useFlightAudio } from './composables/useFlightAudio';
import { FLIGHT_LEVELS, type FlightLevelId } from './config/levels.config';
import type { FlightEvaluation, FlightInput, FlightTelemetry } from './types/flight.types';

type FlightCompletedPayload = FlightEvaluation & {
  outcome?: string;
  isPerfectLanding?: boolean;
};

interface ConfettiPiece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rotation: number;
  vRot: number;
  color: string;
  opacity: number;
}

const {
  isMuted,
  toggleMute,
  startEngineLoop,
  updateEnginePitch,
  playRingTone,
  playCrashTone,
  playVictoryTone,
} = useFlightAudio();

const levelId = ref<FlightLevelId>(1);
const levelOptions = [
  { label: 'Day (L1)', value: 1 as FlightLevelId },
  { label: 'Night (L2)', value: 2 as FlightLevelId },
];

const resetToken = ref(0);
const summaryOpen = ref(false);
const hasPlayedEndAudio = ref(false);
const lastEvaluation = ref<FlightCompletedPayload | null>(null);
const touchInput = reactive<Partial<FlightInput>>({});

const confettiCanvasRef = ref<HTMLCanvasElement | null>(null);
let confettiRafId: number | null = null;
let confettiPieces: ConfettiPiece[] = [];
let confettiStopAt = 0;

const CONFETTI_COLORS = ['#facc15', '#38bdf8', '#4ade80', '#fb7185', '#c084fc', '#fb923c'];

const telemetry = reactive<FlightTelemetry>({
  speed: 0,
  altitude: 1,
  boost: 100,
  inThermal: false,
  score: 0,
  ringsCleared: 0,
  totalRings: FLIGHT_LEVELS[1].rings.length,
  crashed: false,
  phase: 'takeoff',
  takeoffRating: null,
  landingGrade: null,
  braking: false,
});

const phaseLabelMap: Record<FlightTelemetry['phase'], string> = {
  takeoff: 'Takeoff',
  airborne: 'Airborne',
  landing: 'Approach / Landing',
  finished: 'Completed',
};

const phaseColorMap: Record<FlightTelemetry['phase'], string> = {
  takeoff: 'amber-5',
  airborne: 'cyan-4',
  landing: 'lime-5',
  finished: 'green-5',
};

const phaseHintMap: Record<FlightTelemetry['phase'], string> = {
  takeoff:
    'Accelerate down the runway (Boost/Shift) and, once up to speed, pull Pitch + (W/Up Arrow) to take off.',
  airborne: 'Fly through the rings and ride thermals to keep altitude and boost.',
  landing: 'Return to the lit runway, align your heading, and descend smoothly to touch down.',
  finished: 'Mission complete. Review your evaluation or restart the flight.',
};

const phaseLabel = computed(() => phaseLabelMap[telemetry.phase]);
const phaseChipColor = computed(() => phaseColorMap[telemetry.phase]);
const phaseHint = computed(() => phaseHintMap[telemetry.phase]);

const allRingsCleared = computed(
  () => telemetry.totalRings > 0 && telemetry.ringsCleared >= telemetry.totalRings,
);

const isCrashOutcome = computed(() => {
  const evalLanding = lastEvaluation.value?.landing;
  if (evalLanding && evalLanding.grade !== 'CRASH' && !telemetry.crashed) {
    return false;
  }
  return telemetry.crashed || evalLanding?.grade === 'CRASH' || telemetry.landingGrade === 'CRASH';
});

const isPerfectLandingSuccess = computed(() => {
  if (isCrashOutcome.value) return false;
  if (!allRingsCleared.value) return false;

  if (typeof lastEvaluation.value?.isPerfectLanding === 'boolean') {
    return lastEvaluation.value.isPerfectLanding;
  }
  return lastEvaluation.value?.outcome === 'Simulation completed successfully';
});

const summaryTitle = computed(() => {
  if (isCrashOutcome.value) return 'Crash landing';
  if (isPerfectLandingSuccess.value) return 'Simulation completed successfully';
  return 'Flight finished — you can do better!';
});

const summarySubtitle = computed(() => {
  if (isCrashOutcome.value) {
    return (
      lastEvaluation.value?.landing?.summary ||
      'Touchdown or rollout did not stay within runway limits.'
    );
  }
  if (isPerfectLandingSuccess.value) {
    return `All ${telemetry.totalRings} checkpoints cleared, gear stayed locked down, and touchdown was smooth, aligned, and within runway bounds.`;
  }
  return `Score recorded! You cleared ${telemetry.ringsCleared}/${telemetry.totalRings} checkpoints. Hit all ${telemetry.totalRings} rings and keep a clean landing to complete the simulation successfully.`;
});

function stopConfetti() {
  if (confettiRafId !== null) {
    window.cancelAnimationFrame(confettiRafId);
    confettiRafId = null;
  }
  confettiPieces = [];
  const canvas = confettiCanvasRef.value;
  const ctx = canvas?.getContext('2d');
  if (canvas && ctx) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}

function launchVictoryConfetti(durationMs = 4200) {
  const canvas = confettiCanvasRef.value;
  if (!canvas || typeof window === 'undefined') return;

  stopConfetti();

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const count = 130;
  confettiPieces = Array.from({ length: count }, (_, i) => {
    const fromLeft = i % 2 === 0;
    return {
      x: fromLeft ? width * (0.1 + Math.random() * 0.25) : width * (0.65 + Math.random() * 0.25),
      y: height * (0.15 + Math.random() * 0.25),
      vx: (fromLeft ? 1 : -1) * (2.5 + Math.random() * 6.5),
      vy: -(4 + Math.random() * 7),
      size: 6 + Math.random() * 7,
      rotation: Math.random() * Math.PI * 2,
      vRot: (Math.random() - 0.5) * 0.24,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length] ?? '#facc15',
      opacity: 1,
    };
  });

  confettiStopAt = performance.now() + durationMs;

  const step = (now: number) => {
    ctx.clearRect(0, 0, width, height);
    const remaining = confettiStopAt - now;
    const fadeFactor = remaining < 900 ? Math.max(0, remaining / 900) : 1;

    let alive = 0;
    for (const p of confettiPieces) {
      p.vy += 0.22;
      p.vx *= 0.99;
      p.x += p.vx;
      p.y += p.vy;
      p.rotation += p.vRot;
      p.opacity = fadeFactor;

      if (p.y < height + 40 && p.opacity > 0.02) {
        alive += 1;
        ctx.save();
        ctx.globalAlpha = p.opacity;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 3, p.size, (p.size * 2) / 3);
        ctx.restore();
      }
    }

    if (alive > 0 && now < confettiStopAt + 600) {
      confettiRafId = window.requestAnimationFrame(step);
    } else {
      stopConfetti();
    }
  };

  confettiRafId = window.requestAnimationFrame(step);
}

function setTouch<K extends keyof FlightInput>(key: K, value: FlightInput[K]) {
  touchInput[key] = value;
}

function clearTouch(key: keyof FlightInput) {
  delete touchInput[key];
}

function resetTouchInput() {
  delete touchInput.pitch;
  delete touchInput.roll;
  delete touchInput.yaw;
  delete touchInput.boost;
  delete touchInput.brake;
}

function onKeyShortcut(e: KeyboardEvent) {
  const target = e.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  ) {
    return;
  }
  if (e.code === 'KeyM') {
    toggleMute();
  }
}

function onTelemetry(payload: FlightTelemetry) {
  Object.assign(telemetry, payload);
  updateEnginePitch(payload.speed, payload.inThermal);
}

function onRingCleared() {
  playRingTone();
}

function triggerEndAudioOnce() {
  if (hasPlayedEndAudio.value) return;
  hasPlayedEndAudio.value = true;

  if (isCrashOutcome.value) {
    playCrashTone();
  } else if (isPerfectLandingSuccess.value) {
    if (!isMuted.value) {
      playVictoryTone();
    }
    launchVictoryConfetti();
  }
}

function onFlightCompleted(payload: FlightCompletedPayload) {
  lastEvaluation.value = payload;
  if (payload.landing) {
    telemetry.landingGrade = payload.landing.grade;
    telemetry.crashed = payload.landing.grade === 'CRASH';
  }
  telemetry.phase = 'finished';
  summaryOpen.value = true;
  triggerEndAudioOnce();
}

function handleReset() {
  stopConfetti();
  summaryOpen.value = false;
  hasPlayedEndAudio.value = false;
  lastEvaluation.value = null;
  telemetry.ringsCleared = 0;
  telemetry.totalRings = FLIGHT_LEVELS[levelId.value].rings.length;
  telemetry.score = 0;
  telemetry.crashed = false;
  telemetry.landingGrade = null;
  telemetry.phase = 'takeoff';
  resetTouchInput();
  resetToken.value += 1;
}

watch(levelId, (nextLevel) => {
  telemetry.totalRings = FLIGHT_LEVELS[nextLevel].rings.length;
  handleReset();
});

watch(
  () => [telemetry.crashed, telemetry.phase] as const,
  ([crashed, phase]) => {
    if (crashed && !lastEvaluation.value) {
      summaryOpen.value = true;
      triggerEndAudioOnce();
      return;
    }
    if (phase === 'finished' && lastEvaluation.value) {
      summaryOpen.value = true;
    }
  },
);

onMounted(() => {
  window.addEventListener('keydown', onKeyShortcut);
  window.addEventListener('pointerdown', startEngineLoop, { once: true });
});

onBeforeUnmount(() => {
  stopConfetti();
  window.removeEventListener('keydown', onKeyShortcut);
  window.removeEventListener('pointerdown', startEngineLoop);
});
</script>

<style scoped>
.victory-confetti-canvas {
  position: fixed;
  inset: 0;
  width: 100vw;
  height: 100vh;
  pointer-events: none;
  z-index: 9999;
}
</style>
