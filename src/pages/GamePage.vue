<template>
  <q-page class="game-route-page bg-grey-10">
    <FlightGame />
  </q-page>
</template>

<script setup lang="ts">
// Se tiveres o alias `src/` ou `@/` configurado no Vite/Quasar:
import FlightGame from '../game/wind-glider-3d/FlightGamePage.vue';
</script>

<style scoped>
.game-route-page {
  width: 100%;
  height: 100dvh;
  min-height: 100dvh !important;
  max-height: 100dvh;
  padding: 0 !important;
  overflow: hidden;
  touch-action: none;
  box-sizing: border-box;
}
</style>
