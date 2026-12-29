<template>
  <div class="error-404 fullscreen bg-blue text-white text-center q-pa-md flex flex-center">
    <div>
      <div class="error-404-code">404</div>

      <div class="error-404-title">Oops. Nothing here...</div>

      <q-btn
        class="q-mt-md"
        color="white"
        text-color="blue"
        unelevated
        to="/"
        label="Go Home"
        no-caps
      />
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue';

export default defineComponent({
  name: 'ErrorNotFound',
});
</script>

<style scoped>
.error-404 {
  overflow: hidden;
  touch-action: none;
  box-sizing: border-box;
}

.error-404-code {
  font-size: clamp(64px, 24vh, 220px);
  line-height: 1;
  font-weight: 800;
}

.error-404-title {
  font-size: clamp(18px, 4.5vh, 42px);
  opacity: 0.7;
  margin-top: 8px;
}
</style>
