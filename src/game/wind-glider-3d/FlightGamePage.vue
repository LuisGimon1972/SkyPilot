<template>
  <q-page class="q-pa-md bg-dark text-white">
    <div class="row items-center justify-between q-mb-md q-gutter-sm">
      <div>
        <div class="text-h5 text-weight-bold">Sky Pilot Game</div>
        <div class="text-caption text-grey-4">
          Rings: {{ telemetry.ringsCleared }}/{{ telemetry.totalRings }} · Score:
          {{ telemetry.score }}
        </div>
      </div>

      <div class="row q-gutter-sm">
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
          label="Pitch +"
          @pointerdown="setTouch('pitch', 1)"
          @pointerup="clearTouch('pitch')"
          @pointerleave="clearTouch('pitch')"
          @pointercancel="clearTouch('pitch')"
        />
        <q-btn
          unelevated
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
          label="Roll L"
          @pointerdown="setTouch('roll', -1)"
          @pointerup="clearTouch('roll')"
          @pointerleave="clearTouch('roll')"
          @pointercancel="clearTouch('roll')"
        />
        <q-btn
          unelevated
          label="Roll R"
          @pointerdown="setTouch('roll', 1)"
          @pointerup="clearTouch('roll')"
          @pointerleave="clearTouch('roll')"
          @pointercancel="clearTouch('roll')"
        />
        <q-btn
          unelevated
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
  </q-page>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import FlightCanvas3D from './components/FlightCanvas3D.vue';
import { useFlightAudio } from './composables/useFlightAudio';
import { INITIAL_RINGS } from './config/flight.config';
import type { FlightEvaluation, FlightInput, FlightTelemetry } from './types/flight.types';

type FlightCompletedPayload = FlightEvaluation & {
  outcome?: string;
  isPerfectLanding?: boolean;
};

const {
  isMuted,
  toggleMute,
  startEngineLoop,
  updateEnginePitch,
  playRingTone,
  playCrashTone,
  playVictoryTone,
} = useFlightAudio();

const resetToken = ref(0);
const summaryOpen = ref(false);
const hasPlayedEndAudio = ref(false);
const lastEvaluation = ref<FlightCompletedPayload | null>(null);
const touchInput = reactive<Partial<FlightInput>>({});

const telemetry = reactive<FlightTelemetry>({
  speed: 0,
  altitude: 1,
  boost: 100,
  inThermal: false,
  score: 0,
  ringsCleared: 0,
  totalRings: INITIAL_RINGS.length,
  crashed: false,
  phase: 'takeoff',
  takeoffRating: null,
  landingGrade: null,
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

const isCrashOutcome = computed(
  () =>
    telemetry.crashed ||
    lastEvaluation.value?.landing?.grade === 'CRASH' ||
    telemetry.landingGrade === 'CRASH',
);

const isPerfectLandingSuccess = computed(() => {
  if (isCrashOutcome.value) return false;
  if (typeof lastEvaluation.value?.isPerfectLanding === 'boolean') {
    return lastEvaluation.value.isPerfectLanding;
  }
  return lastEvaluation.value?.outcome === 'Simulation completed successfully';
});

const summaryTitle = computed(() => {
  if (isCrashOutcome.value) return 'Crash landing';
  if (isPerfectLandingSuccess.value) return 'Simulation completed successfully';
  return lastEvaluation.value?.outcome || 'Flight finished (score recorded)';
});

const summarySubtitle = computed(() => {
  if (isCrashOutcome.value) {
    return 'Touchdown or rollout did not stay within runway limits.';
  }
  if (isPerfectLandingSuccess.value) {
    return 'Gear stayed locked down, touchdown was smooth, aligned, and within runway bounds.';
  }
  return 'Score recorded and landing gear stayed locked down. Complete all 4 landing checkpoints (gear, smooth touch, alignment, and runway bounds) for a perfect victory.';
});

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
}

function onKeyShortcut(e: KeyboardEvent) {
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
    playVictoryTone();
  }
}

function onFlightCompleted(payload: FlightCompletedPayload) {
  lastEvaluation.value = payload;
  summaryOpen.value = true;
  triggerEndAudioOnce();
}

function handleReset() {
  summaryOpen.value = false;
  hasPlayedEndAudio.value = false;
  lastEvaluation.value = null;
  resetTouchInput();
  resetToken.value += 1;
}

watch(
  () => [telemetry.crashed, telemetry.phase] as const,
  ([crashed, phase]) => {
    if (crashed) {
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
  window.removeEventListener('keydown', onKeyShortcut);
  window.removeEventListener('pointerdown', startEngineLoop);
});
</script>
