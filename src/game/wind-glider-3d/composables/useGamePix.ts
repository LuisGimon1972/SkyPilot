import { ref, onScopeDispose, getCurrentScope } from 'vue';

export type GamePixLocale = 'de' | 'en' | 'es' | 'pt';

export type GamePixPhase =
  | 'menu'
  | 'playing'
  | 'paused'
  | 'goal'
  | 'halftime'
  | 'full_time'
  | 'level_complete'
  | 'game_over'
  | 'victory';

interface GamePixAdResult {
  success: boolean;
  message?: string;
}

export interface GamePixSdkApi {
  lifecycle?: {
    loading?: (progress: number) => number | void;
    loaded?: () => Promise<unknown>;
    gameStart?: () => boolean;
  };

  ads?: {
    interstitial?: () => Promise<GamePixAdResult>;
    reward?: () => Promise<GamePixAdResult>;
  };

  events?: {
    on?: (event: string, callback: () => void) => (() => void) | void;

    off?: (event: string, callback: () => void) => void;
  };

  // Compatibilidade com comandos de áudio do Preview
  soundOn?: () => void;
  soundOff?: () => void;
}

declare global {
  interface Window {
    GamePix?: GamePixSdkApi;
    GamePixConfig?: {
      lifecycle?: 'manual';
    };
  }
}

export interface UseGamePixOptions {
  onPauseGame?: () => void;
  onResumeGame?: () => void;
  onMuteAudio?: () => void;
  onUnmuteAudio?: () => void;
  onPauseForAd?: () => void;
  onResumeAfterAd?: () => void;
  interstitialCooldownMs?: number;
  adTimeoutMs?: number;
}

function resolveLocale(): GamePixLocale {
  if (typeof navigator === 'undefined') return 'en';

  const lang = (navigator.language || 'en').slice(0, 2).toLowerCase();

  if (lang === 'pt' || lang === 'es' || lang === 'de') {
    return lang;
  }

  return 'en';
}

export function useGamePix(options: UseGamePixOptions = {}) {
  const locale = ref<GamePixLocale>('en');
  const isShowingAd = ref(false);

  const interstitialCooldownMs = options.interstitialCooldownMs ?? 45_000;

  const adTimeoutMs = options.adTimeoutMs ?? 15_000;

  let initialized = false;
  let destroyed = false;

  let loadedSent = false;
  let loadingPromise: Promise<void> | null = null;

  let gameplayActive = false;
  let gameStartSent = false;

  let lastScoreSent: number | null = null;
  let lastLevelSent: number | null = null;

  let lastInterstitialAt = 0;
  let lastHappyMomentAt = 0;

  let paused = false;
  let audioMutedByGamePix = false;
  let adInProgress = false;

  let unsubscribePause: (() => void) | void;
  let unsubscribeResume: (() => void) | void;

  // =====================================================
  // SDK
  // =====================================================

  function sdk(): GamePixSdkApi | undefined {
    if (typeof window === 'undefined') {
      return undefined;
    }

    return window.GamePix;
  }

  function isManualLifecycle(): boolean {
    return typeof window !== 'undefined' && window.GamePixConfig?.lifecycle === 'manual';
  }

  // =====================================================
  // CONTROLE DE ÁUDIO
  // =====================================================

  function soundOff(): void {
    if (destroyed || audioMutedByGamePix) return;

    audioMutedByGamePix = true;

    try {
      options.onMuteAudio?.();

      console.info('[GamePix] Áudio silenciado.');
    } catch (error) {
      console.error('[GamePix] Erro ao silenciar áudio:', error);
    }
  }

  function soundOn(): void {
    if (destroyed || !audioMutedByGamePix) return;

    // Não restaura o áudio durante uma pausa.
    if (paused) return;

    audioMutedByGamePix = false;

    try {
      options.onUnmuteAudio?.();

      console.info('[GamePix] Áudio restaurado.');
    } catch (error) {
      console.error('[GamePix] Erro ao restaurar áudio:', error);
    }
  }

  // =====================================================
  // PAUSA E RETOMADA
  // =====================================================

  function pauseGame(): void {
    if (destroyed || paused) return;

    paused = true;

    soundOff();

    try {
      options.onPauseGame?.();
    } catch (error) {
      console.error('[GamePix] Erro ao pausar jogo:', error);
    }

    try {
      options.onPauseForAd?.();
    } catch (error) {
      console.error('[GamePix] Erro na pausa do anúncio:', error);
    }
  }

  function resumeGame(): void {
    if (destroyed || !paused) return;

    paused = false;

    try {
      options.onResumeAfterAd?.();
    } catch (error) {
      console.error('[GamePix] Erro após anúncio:', error);
    }

    try {
      options.onResumeGame?.();
    } catch (error) {
      console.error('[GamePix] Erro ao retomar jogo:', error);
    }

    soundOn();
  }

  // =====================================================
  // REGISTRO DE EVENTOS
  // =====================================================

  function registerEvents(): void {
    const api = sdk();

    if (!api) {
      console.warn('[GamePix] SDK indisponível para registrar eventos.');
      return;
    }

    // Compatibilidade com comandos de áudio do Preview
    api.soundOff = soundOff;
    api.soundOn = soundOn;

    console.info('[GamePix] Funções soundOn/soundOff declaradas.');

    if (typeof api.events?.on !== 'function') {
      console.warn('[GamePix] API de eventos indisponível.');
      return;
    }

    unsubscribePause = api.events.on('pause', pauseGame);

    unsubscribeResume = api.events.on('resume', resumeGame);

    console.info('[GamePix] Eventos pause/resume registrados.');
  }

  // =====================================================
  // CARREGAMENTO
  // =====================================================

  function gameLoading(progress: number): void {
    if (!isManualLifecycle() || destroyed) return;

    if (!Number.isFinite(progress)) return;

    const api = sdk();

    if (typeof api?.lifecycle?.loading !== 'function') {
      return;
    }

    const value = Math.max(0, Math.min(100, Math.round(progress)));

    api.lifecycle.loading(value);
  }

  async function loaded(): Promise<void> {
    if (loadedSent || destroyed) return;

    if (loadingPromise) {
      return loadingPromise;
    }

    const api = sdk();

    if (!api) {
      console.warn('[GamePix] SDK não disponível.');
      return;
    }

    if (!isManualLifecycle()) {
      loadedSent = true;
      return;
    }

    const lifecycle = api.lifecycle;

    if (typeof lifecycle?.loaded !== 'function') {
      console.warn('[GamePix] lifecycle.loaded indisponível.');
      return;
    }

    loadingPromise = (async () => {
      try {
        await lifecycle.loaded!();

        if (destroyed) return;

        loadedSent = true;

        console.info('[GamePix] Carregamento concluído.');
      } catch (error) {
        console.error('[GamePix] Falha no carregamento:', error);
      }
    })();

    try {
      await loadingPromise;
    } finally {
      loadingPromise = null;
    }
  }

  // =====================================================
  // INICIALIZAÇÃO
  // =====================================================

  function init(): void {
    if (initialized || destroyed) return;

    locale.value = resolveLocale();

    const api = sdk();

    if (!api) {
      console.warn('[GamePix] SDK não encontrado. Verifique o index.html.');
      return;
    }

    initialized = true;

    registerEvents();

    if (isManualLifecycle()) {
      gameLoading(100);
      void loaded();
    } else {
      loadedSent = true;
    }

    console.info('[GamePix] SDK v3 inicializado.', {
      ads: Boolean(api.ads),
      interstitial: typeof api.ads?.interstitial === 'function',
      reward: typeof api.ads?.reward === 'function',
      lifecycle: Boolean(api.lifecycle),
      events: Boolean(api.events),
      manual: isManualLifecycle(),
      soundOn: typeof api.soundOn === 'function',
      soundOff: typeof api.soundOff === 'function',
    });
  }

  // =====================================================
  // INÍCIO DA PARTIDA
  // =====================================================

  function gameplayStart(): void {
    if (destroyed || gameplayActive) return;

    if (!initialized) {
      init();
    }

    gameplayActive = true;

    if (!isManualLifecycle()) return;

    const sendGameStart = (): void => {
      if (destroyed || !gameplayActive || !loadedSent || gameStartSent) {
        return;
      }

      const lifecycle = sdk()?.lifecycle;

      if (typeof lifecycle?.gameStart !== 'function') {
        console.warn('[GamePix] lifecycle.gameStart indisponível.');
        return;
      }

      try {
        const result = lifecycle.gameStart();

        gameStartSent = true;

        console.info('[GamePix] lifecycle.gameStart:', result);
      } catch (error) {
        console.error('[GamePix] Erro em gameStart:', error);
      }
    };

    if (loadedSent) {
      sendGameStart();
    } else {
      void loaded().then(sendGameStart);
    }
  }

  function gameplayStop(): void {
    gameplayActive = false;
  }

  // =====================================================
  // PROGRESSO
  // =====================================================

  function updateScore(score: number): void {
    if (!Number.isFinite(score)) return;

    if (score === lastScoreSent) return;

    lastScoreSent = score;
  }

  function updateLevel(levelNumber: number): void {
    if (!Number.isFinite(levelNumber)) return;

    if (levelNumber === lastLevelSent) return;

    lastLevelSent = levelNumber;
  }

  function happyMoment(): void {
    const now = Date.now();

    if (now - lastHappyMomentAt < 1500) return;

    lastHappyMomentAt = now;
  }

  function notifyHappyMoment(): void {
    happyMoment();
  }

  function resetSessionTracking(): void {
    lastScoreSent = null;
    lastLevelSent = null;
  }

  function syncProgress(levelNumber: number, score: number): void {
    updateLevel(levelNumber);
    updateScore(score);
  }

  function syncPhase(phase: GamePixPhase | (string & {})): void {
    const normalized = phase.trim().toLowerCase();

    if (normalized === 'playing') {
      gameplayStart();
      return;
    }

    gameplayStop();

    if (normalized === 'goal' || normalized === 'level_complete' || normalized === 'victory') {
      happyMoment();
    }
  }

  // =====================================================
  // VERIFICAÇÃO DE PRONTIDÃO
  // =====================================================

  async function ensureReady(): Promise<boolean> {
    if (destroyed) return false;

    if (!initialized) {
      init();
    }

    if (!sdk()) return false;

    if (isManualLifecycle() && !loadedSent) {
      await loaded();
    }

    return !destroyed && (!isManualLifecycle() || loadedSent);
  }

  // =====================================================
  // INTERSTITIAL
  // =====================================================

  async function showInterstitial(): Promise<void> {
    if (destroyed || adInProgress) return;

    adInProgress = true;

    try {
      const ready = await ensureReady();

      if (!ready || destroyed) {
        console.warn('[GamePix] SDK não está pronto para anúncios.');
        return;
      }

      const api = sdk();

      if (typeof api?.ads?.interstitial !== 'function') {
        console.warn('[GamePix] ads.interstitial indisponível.');
        return;
      }

      const now = Date.now();

      if (lastInterstitialAt > 0 && now - lastInterstitialAt < interstitialCooldownMs) {
        console.info('[GamePix] Interstitial ignorado pelo cooldown.');
        return;
      }

      isShowingAd.value = true;

      let diagnosticTimer: ReturnType<typeof setTimeout> | undefined;

      try {
        console.info('[GamePix] Solicitando anúncio interstitial...');

        if (adTimeoutMs > 0) {
          diagnosticTimer = setTimeout(() => {
            console.warn('[GamePix] Anúncio ainda pendente após', adTimeoutMs, 'ms.');
          }, adTimeoutMs);
        }

        const result = await api.ads.interstitial();

        console.info('[GamePix] Resultado interstitial:', result);

        if (result?.success === true) {
          lastInterstitialAt = Date.now();

          console.info('[GamePix] Fluxo interstitial concluído.');
        } else {
          console.warn(
            '[GamePix] Anúncio não exibido:',
            result?.message ?? 'Sem motivo informado.',
          );
        }
      } finally {
        if (diagnosticTimer) {
          clearTimeout(diagnosticTimer);
        }

        isShowingAd.value = false;
      }
    } catch (error) {
      console.error('[GamePix] Erro no interstitial:', error);
    } finally {
      adInProgress = false;
    }
  }

  // =====================================================
  // REWARDED
  // =====================================================

  async function showRewarded(): Promise<boolean> {
    if (destroyed || adInProgress) return false;

    adInProgress = true;

    try {
      const ready = await ensureReady();

      if (!ready || destroyed) return false;

      const api = sdk();

      if (typeof api?.ads?.reward !== 'function') {
        console.warn('[GamePix] ads.reward indisponível.');
        return false;
      }

      isShowingAd.value = true;

      try {
        console.info('[GamePix] Solicitando anúncio recompensado...');

        const result = await api.ads.reward();

        console.info('[GamePix] Resultado rewarded:', result);

        if (result?.success === true) {
          console.info('[GamePix] Recompensa autorizada.');

          return true;
        }

        console.warn(
          '[GamePix] Rewarded não concluído:',
          result?.message ?? 'Sem motivo informado.',
        );

        return false;
      } finally {
        isShowingAd.value = false;
      }
    } catch (error) {
      console.error('[GamePix] Erro no rewarded:', error);

      return false;
    } finally {
      adInProgress = false;
    }
  }

  // =====================================================
  // LIMPEZA
  // =====================================================

  function destroy(): void {
    if (destroyed) return;

    destroyed = true;

    const api = sdk();

    if (typeof unsubscribePause === 'function') {
      unsubscribePause();
    } else {
      api?.events?.off?.('pause', pauseGame);
    }

    if (typeof unsubscribeResume === 'function') {
      unsubscribeResume();
    } else {
      api?.events?.off?.('resume', resumeGame);
    }

    // Remove somente as funções desta instância.
    if (api) {
      if (api.soundOn === soundOn) {
        delete api.soundOn;
      }

      if (api.soundOff === soundOff) {
        delete api.soundOff;
      }
    }

    audioMutedByGamePix = false;
    paused = false;

    gameplayActive = false;
    initialized = false;
  }

  if (getCurrentScope()) {
    onScopeDispose(destroy);
  }

  return {
    locale,
    isShowingAd,

    init,
    destroy,

    gameLoading,
    loaded,

    gameplayStart,
    gameplayStop,

    updateScore,
    updateLevel,

    happyMoment,
    notifyHappyMoment,

    resetSessionTracking,
    syncProgress,
    syncPhase,

    showInterstitial,
    showRewarded,
  };
}
