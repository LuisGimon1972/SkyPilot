<template>
  <q-layout view="lHh Lpr lFf" class="game-layout">
    <q-header v-if="!isEmbeddedGame" elevated class="bg-primary text-white">
      <q-toolbar>
        <q-toolbar-title>Sky Pilot Simulator</q-toolbar-title>
        <div>Dev. Luis Manuel Gimón</div>
      </q-toolbar>
    </q-header>

    <q-page-container class="game-page-container">
      <router-view />
    </q-page-container>
  </q-layout>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';

const route = useRoute();

const isEmbeddedGame = computed(() => {
  if (typeof window === 'undefined') return false;
  const inIframe = window.self !== window.top;
  const compactViewport = window.innerHeight <= 600;
  return inIframe || compactViewport || route.meta?.hideHeader === true;
});
</script>

<style scoped>
.game-layout,
.game-page-container {
  width: 100%;
  height: 100dvh;
  min-height: 100dvh;
  max-height: 100dvh;
  overflow: hidden;
  touch-action: none;
  box-sizing: border-box;
}
</style>
