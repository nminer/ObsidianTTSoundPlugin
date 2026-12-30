import {
  ItemView,
  Notice,
  Platform,
  Plugin,
  requestUrl,
  TFile,
  WorkspaceLeaf,
} from "obsidian";

type PlaybackState = "idle" | "loading" | "playing" | "paused";
type AudioSource =
  | "tabletopaudio"
  | "dndsoundboard"
  | "ambientmixer"
  | "local";
type PlayerState = {
  label: string;
  playbackState: PlaybackState;
};
type PlaybackHistoryEntry = {
  label: string;
  url: string;
  source: AudioSource;
  tabletopTrackIds: string[];
};

type TtaWebview = HTMLElement & {
  src: string;
  executeJavaScript(script: string): Promise<unknown>;
};

const FADE_MS = 2000;
const FADE_STEPS = 20;

const DND_SOUNDBOARD_PLAY_SELECTOR = "main > button";
const AMBIENT_MIXER_PLAY_SELECTOR = "#StartPlayerButton";
const PLAYER_VIEW_TYPE = "tabletop-audio-player-view";
const PLAYBACK_HISTORY_LIMIT = 10;
const LOCAL_AUDIO_MIME_TYPES: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  flac: "audio/flac",
};

export default class TabletopAudioPlugin extends Plugin {
  private activeUrl: string | null = null;
  private activeLabel = "";
  private activeSource: AudioSource | null = null;
  private playbackState: PlaybackState = "idle";
  private masterVolume = 1;
  private playbackGeneration = 0;

  private playerView: TabletopAudioView | null = null;
  private playerCollapsed = false;
  private playbackHistory: PlaybackHistoryEntry[] = [];

  // Tabletop Audio playback (HTML5 Audio + Blob URL)
  private activeAudio: HTMLAudioElement | null = null;
  private activeObjectUrl: string | null = null;
  private activeTracks: string[] = [];
  private activeTrackIndex = 0;
  private activeFadeTimer: number | null = null;
  private trackCache: Map<string, string> = new Map();

  // Hidden <webview> playback (D&D Soundboard & Ambient Mixer)
  private activeWebview: TtaWebview | null = null;
  private fadingWebviews: Set<TtaWebview> = new Set();

  async onload() {
    this.registerView(PLAYER_VIEW_TYPE, (leaf) => {
      const view = new TabletopAudioView(leaf, this);
      this.playerView = view;
      return view;
    });

    this.addCommand({
      id: "open-audio-player",
      name: "Open audio player",
      callback: () => this.activatePlayerView(),
    });

    this.addCommand({
      id: "stop-tabletop-audio",
      name: "Stop audio",
      callback: () => this.stopCurrent(true),
    });

    this.addCommand({
      id: "toggle-pause-tabletop-audio",
      name: "Pause / resume audio",
      callback: () => this.togglePause(),
    });

    this.registerMarkdownPostProcessor((element, context) => {
      const links = element.querySelectorAll(
        "a.external-link, a.internal-link"
      );
      links.forEach((link) => {
        const href = link.getAttribute("href") || "";
        const linkPath = link.getAttribute("data-href") || href;
        const cleanUrl = href.replace(/^http:/, "https:");
        const label = link.textContent?.trim();

        const ttaIds = this.extractTabletopTrackIds(cleanUrl);
        if (ttaIds.length > 0) {
          const btn = this.createPlayButton(
            label || "Tabletop Audio",
            cleanUrl,
            "tabletopaudio",
            ttaIds
          );
          link.replaceWith(btn);
          return;
        }

        if (this.isDndSoundboardUrl(cleanUrl)) {
          const btn = this.createPlayButton(
            label || "D&D Soundboard",
            cleanUrl,
            "dndsoundboard",
            []
          );
          link.replaceWith(btn);
          return;
        }

        if (this.isAmbientMixerUrl(cleanUrl)) {
          const btn = this.createPlayButton(
            label || "Ambient Mixer",
            cleanUrl,
            "ambientmixer",
            []
          );
          link.replaceWith(btn);
          return;
        }

        if (!/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(linkPath)) {
          const file = this.app.metadataCache.getFirstLinkpathDest(
            linkPath,
            context.sourcePath
          );
          if (file && this.isSupportedLocalAudio(file)) {
            const btn = this.createPlayButton(
              label || file.basename,
              file.path,
              "local",
              []
            );
            link.replaceWith(btn);
          }
        }
      });
    });

    await this.activatePlayerView();
  }

  private isSupportedLocalAudio(file: TFile) {
    return Object.prototype.hasOwnProperty.call(
      LOCAL_AUDIO_MIME_TYPES,
      file.extension.toLowerCase()
    );
  }

  private async activatePlayerView() {
    let leaf = this.app.workspace.getLeavesOfType(PLAYER_VIEW_TYPE)[0];
    if (!leaf) {
      leaf = this.app.workspace.getRightLeaf(false) ?? undefined;
      if (!leaf) {
        new Notice("Could not open the audio player in the right sidebar.");
        return;
      }
    }
    await leaf.setViewState({ type: PLAYER_VIEW_TYPE, active: true });
  }

  setPlayerView(view: TabletopAudioView | null) {
    this.playerView = view;
  }

  getPlayerState(): PlayerState {
    return {
      label: this.activeLabel,
      playbackState: this.playbackState,
    };
  }

  setVolume(volume: number) {
    this.masterVolume = volume;
    this.applyVolumeToActive();
  }

  getVolume() {
    return this.masterVolume;
  }

  setPlayerCollapsed(collapsed: boolean) {
    this.playerCollapsed = collapsed;
    this.playerView?.updatePlayer(this.getPlayerState(), this.masterVolume);
  }

  isPlayerCollapsed() {
    return this.playerCollapsed;
  }

  getPlaybackHistory(): readonly PlaybackHistoryEntry[] {
    return this.playbackHistory;
  }

  clearPlaybackHistory() {
    this.playbackHistory = [];
    this.playerView?.updateHistory(this.playbackHistory);
  }

  private recordPlayedLink(
    label: string,
    url: string,
    source: AudioSource,
    tabletopTrackIds: string[]
  ) {
    this.playbackHistory.unshift({
      label,
      url,
      source,
      tabletopTrackIds: [...tabletopTrackIds],
    });
    this.playbackHistory.length = Math.min(
      this.playbackHistory.length,
      PLAYBACK_HISTORY_LIMIT
    );
    this.playerView?.updateHistory(this.playbackHistory);
  }

  replayHistoryEntry(entry: PlaybackHistoryEntry) {
    this.startLink(
      entry.label,
      entry.url,
      entry.source,
      entry.tabletopTrackIds,
      false
    );
  }

  private syncAllUI() {
    const buttons =
      document.querySelectorAll<HTMLButtonElement>(".tta-play-button");
    buttons.forEach((btn) => {
      const label = btn.dataset.label || "Audio";
      const isCurrent =
        this.activeUrl !== null && btn.dataset.url === this.activeUrl;

      if (isCurrent && this.playbackState === "loading") {
        btn.textContent = `⏳ ${label}`;
        btn.classList.remove("is-playing");
      } else if (isCurrent && this.playbackState === "playing") {
        btn.textContent = `■ ${label}`;
        btn.classList.add("is-playing");
      } else if (isCurrent && this.playbackState === "paused") {
        btn.textContent = `⏸ ${label}`;
        btn.classList.add("is-playing");
      } else {
        btn.textContent = `▶ ${label}`;
        btn.classList.remove("is-playing");
      }
    });

    this.playerView?.updatePlayer(this.getPlayerState(), this.masterVolume);
  }

  private extractTabletopTrackIds(url: string): string[] {
    try {
      const parsed = new URL(url);
      if (!parsed.hostname.includes("tabletopaudio.com")) return [];
      const query = parsed.search.replace(/^\?/, "");
      return query.split("&").filter((part) => /^\d+$/.test(part));
    } catch {
      return [];
    }
  }

  private isDndSoundboardUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      return (
        (parsed.hostname === "dndsoundboard.com" ||
          parsed.hostname === "www.dndsoundboard.com") &&
        /^\/listen\/[^/]+\/?$/.test(parsed.pathname)
      );
    } catch {
      return false;
    }
  }

  private isAmbientMixerUrl(url: string): boolean {
    try {
      const parsed = new URL(url);
      const isHost =
        parsed.hostname === "ambient-mixer.com" ||
        parsed.hostname.endsWith(".ambient-mixer.com");
      return isHost && parsed.pathname.length > 1;
    } catch {
      return false;
    }
  }

  private createPlayButton(
    label: string,
    url: string,
    source: AudioSource,
    ttaIds: string[]
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.className = "tta-play-button";
    btn.dataset.label = label;
    btn.dataset.url = url;

    if (this.activeUrl === url && this.playbackState === "loading") {
      btn.textContent = `⏳ ${label}`;
    } else if (this.activeUrl === url && this.playbackState === "playing") {
      btn.textContent = `■ ${label}`;
      btn.classList.add("is-playing");
    } else if (this.activeUrl === url && this.playbackState === "paused") {
      btn.textContent = `⏸ ${label}`;
      btn.classList.add("is-playing");
    } else {
      btn.textContent = `▶ ${label}`;
    }

    btn.addEventListener("click", () => {
      if (this.activeUrl === url && this.playbackState !== "idle") {
        this.stopCurrent(true);
        return;
      }

      this.startLink(label, url, source, ttaIds, true);
    });

    return btn;
  }

  private startLink(
    label: string,
    url: string,
    source: AudioSource,
    tabletopTrackIds: string[],
    recordHistory: boolean
  ) {
    if (
      (source === "dndsoundboard" || source === "ambientmixer") &&
      Platform.isMobile
    ) {
      const siteName =
        source === "dndsoundboard" ? "D&D Soundboard" : "Ambient Mixer";
      new Notice(`${siteName} links are only supported on Obsidian desktop.`);
      return;
    }

    const generation = ++this.playbackGeneration;
    this.releaseCurrentPlayer(true);

    this.activeUrl = url;
    this.activeLabel = label;
    this.activeSource = source;
    this.playbackState = "loading";
    this.syncAllUI();

    if (source === "tabletopaudio") {
      void this.startTabletopPlayback(
        tabletopTrackIds,
        url,
        generation,
        recordHistory
      );
    } else if (source === "dndsoundboard") {
      this.startHiddenWebview(
        url,
        DND_SOUNDBOARD_PLAY_SELECTOR,
        "persist:dndsoundboard",
        "D&D Soundboard",
        generation,
        recordHistory
      );
    } else if (source === "ambientmixer") {
      this.startHiddenWebview(
        url,
        AMBIENT_MIXER_PLAY_SELECTOR,
        "persist:ambientmixer",
        "Ambient Mixer",
        generation,
        recordHistory
      );
    } else {
      void this.startLocalPlayback(url, generation, recordHistory);
    }
  }

  // ---------- HIDDEN WEBVIEW (D&D Soundboard & Ambient Mixer) ----------
  private readonly webviewAudioHookScript = `
    (() => {
      if (window.__ttaAudioHooked) return;
      window.__ttaAudioHooked = true;

      window.__ttaVolume = 1;
      window.__ttaMedia = new Set();
      window.__ttaContexts = new Set();
      window.__ttaFadeTimer = null;

      // 1. Track any <audio> / new Audio() elements when played
      const origPlay = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function (...args) {
        window.__ttaMedia.add(this);
        this.volume = window.__ttaVolume;
        return origPlay.apply(this, args);
      };

      // 2. Intercept Web Audio API contexts and route through a master GainNode
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const origConnect = AudioNode.prototype.connect;
        AudioNode.prototype.connect = function (destination, ...rest) {
          if (destination && destination === this.context.destination) {
            if (!this.context.__ttaMasterGain) {
              const gain = this.context.createGain();
              gain.gain.value = window.__ttaVolume;
              origConnect.call(gain, this.context.destination);
              this.context.__ttaMasterGain = gain;
              window.__ttaContexts.add(this.context);
            }
            return origConnect.call(this, this.context.__ttaMasterGain, ...rest);
          }
          return origConnect.call(this, destination, ...rest);
        };
      }

      window.__ttaSetVolume = (vol) => {
        if (window.__ttaFadeTimer) {
          clearInterval(window.__ttaFadeTimer);
          window.__ttaFadeTimer = null;
        }
        window.__ttaVolume = Math.max(0, Math.min(1, vol));
        window.__ttaMedia.forEach((m) => {
          try { m.volume = window.__ttaVolume; } catch {}
        });
        document.querySelectorAll('audio, video').forEach((m) => {
          try { m.volume = window.__ttaVolume; } catch {}
        });
        window.__ttaContexts.forEach((ctx) => {
          if (ctx.__ttaMasterGain) {
            try { ctx.__ttaMasterGain.gain.setValueAtTime(window.__ttaVolume, ctx.currentTime); } catch {}
          }
        });
      };

      window.__ttaFadeTo = (targetVol, durationMs, steps) => {
        if (window.__ttaFadeTimer) {
          clearInterval(window.__ttaFadeTimer);
          window.__ttaFadeTimer = null;
        }
        const startVol = window.__ttaVolume;
        const clampedTarget = Math.max(0, Math.min(1, targetVol));
        let step = 0;
        const stepMs = Math.max(16, Math.round(durationMs / steps));

        return new Promise((resolve) => {
          window.__ttaFadeTimer = setInterval(() => {
            step++;
            const progress = Math.min(1, step / steps);
            const nextVol = startVol + (clampedTarget - startVol) * progress;
            window.__ttaVolume = nextVol;

            window.__ttaMedia.forEach((m) => {
              try { m.volume = nextVol; } catch {}
            });
            document.querySelectorAll('audio, video').forEach((m) => {
              try { m.volume = nextVol; } catch {}
            });
            window.__ttaContexts.forEach((ctx) => {
              if (ctx.__ttaMasterGain) {
                try { ctx.__ttaMasterGain.gain.setValueAtTime(nextVol, ctx.currentTime); } catch {}
              }
            });

            if (step >= steps) {
              clearInterval(window.__ttaFadeTimer);
              window.__ttaFadeTimer = null;
              resolve(true);
            }
          }, stepMs);
        });
      };

      window.__ttaSetPaused = (paused) => {
        window.__ttaMedia.forEach((m) => {
          try { paused ? m.pause() : m.play(); } catch {}
        });
        document.querySelectorAll('audio, video').forEach((m) => {
          try { paused ? m.pause() : m.play(); } catch {}
        });
        window.__ttaContexts.forEach((ctx) => {
          try { paused ? ctx.suspend() : ctx.resume(); } catch {}
        });
      };
    })();
  `;

  private applyVolumeToActive() {
    if (this.activeAudio) {
      if (this.activeFadeTimer !== null) {
        window.clearInterval(this.activeFadeTimer);
        this.activeFadeTimer = null;
      }
      this.activeAudio.volume = this.masterVolume;
    }

    if (this.activeWebview) {
      const vol = this.masterVolume;
      this.activeWebview
        .executeJavaScript(
          `window.__ttaSetVolume && window.__ttaSetVolume(${vol});`
        )
        .catch(() => {});
    }
  }

  togglePause() {
    if (this.playbackState === "playing") {
      if (this.activeAudio) {
        this.activeAudio.pause();
      }
      if (this.activeWebview) {
        this.activeWebview
          .executeJavaScript(
            `window.__ttaSetPaused && window.__ttaSetPaused(true);`
          )
          .catch(() => {});
      }
      this.playbackState = "paused";
      this.syncAllUI();
    } else if (this.playbackState === "paused") {
      if (this.activeAudio) {
        this.activeAudio
          .play()
          .catch((err) => console.error("Resume error:", err));
      }
      if (this.activeWebview) {
        this.activeWebview
          .executeJavaScript(
            `window.__ttaSetPaused && window.__ttaSetPaused(false);`
          )
          .catch(() => {});
      }
      this.playbackState = "playing";
      this.syncAllUI();
    }
  }

  private startHiddenWebview(
    url: string,
    playSelector: string,
    partition: string,
    sourceName: string,
    generation: number,
    recordHistory: boolean
  ) {
    if (!document.getElementById("tta-hidden-webview-style")) {
      const style = createEl("style");
      style.id = "tta-hidden-webview-style";
      style.textContent = `
        .tta-hidden-webview {
          position: fixed;
          top: 0;
          left: -9999px;
          width: 450px;
          height: 320px;
          opacity: 1;
          pointer-events: none;
        }
      `;
      document.head.appendChild(style);
    }

    const wv = document.createElement("webview") as unknown as TtaWebview;
    wv.className = "tta-hidden-webview";
    wv.src = url;
    wv.setAttribute("allowpopups", "false");
    wv.setAttribute("partition", partition);

    wv.addEventListener("dom-ready", () => {
      void (async () => {
        if (
          this.activeUrl !== url ||
          this.playbackGeneration !== generation ||
          this.activeWebview !== wv
        ) {
          return;
        }

        try {
          // Install the hook BEFORE clicking play so new Audio() / AudioContext are captured
          await wv.executeJavaScript(this.webviewAudioHookScript);

          const targetVol = this.masterVolume;
          const selector = JSON.stringify(playSelector);
          const clicked = await wv.executeJavaScript(`
            new Promise((resolve) => {
              let attempts = 0;
              const timer = setInterval(() => {
                attempts++;
                const playBtn = document.querySelector(${selector});
                if (playBtn) {
                  clearInterval(timer);
                  setTimeout(() => {
                    window.__ttaSetVolume(0);
                    playBtn.click();
                    window.__ttaFadeTo(${targetVol}, ${FADE_MS}, ${FADE_STEPS});
                    resolve(true);
                  }, 500);
                } else if (attempts >= 20) {
                  clearInterval(timer);
                  resolve(false);
                }
              }, 500);
            });
          `);

          if (this.playbackGeneration !== generation) return;

          if (!clicked) {
            console.warn(
              `${sourceName}: Could not find play button with selector:`,
              playSelector
            );
            this.stopCurrent(false);
            return;
          }

          if (
            this.activeUrl === url &&
            this.playbackGeneration === generation
          ) {
            this.playbackState = "playing";
            if (recordHistory && this.activeSource) {
              this.recordPlayedLink(
                this.activeLabel,
                url,
                this.activeSource,
                []
              );
            }
            this.syncAllUI();
          }
        } catch (err) {
          if (this.playbackGeneration !== generation) return;
          console.error(`${sourceName} webview error:`, err);
          this.stopCurrent(false);
        }
      })();
    });

    document.body.appendChild(wv);
    this.activeWebview = wv;
  }

  private fadeOutAndRemoveWebview(wv: TtaWebview, withFade: boolean) {
    if (!withFade) {
      wv.remove();
      return;
    }

    this.fadingWebviews.add(wv);
    wv.executeJavaScript(
      `window.__ttaFadeTo ? window.__ttaFadeTo(0, ${FADE_MS}, ${FADE_STEPS}) : true`
    )
      .catch(() => {})
      .finally(() => {
        this.fadingWebviews.delete(wv);
        wv.remove();
      });
  }

  // ---------- TABLETOP AUDIO (requestUrl + HTML5 Audio) ----------
  private async resolveTrackUrls(ids: string[]): Promise<string[]> {
    if (this.trackCache.size === 0) {
      let jsUrl = "https://tabletopaudio.com/bootstrap/js/tta4XFADE4_min.js";
      try {
        const indexRes = await requestUrl({
          url: "https://tabletopaudio.com/index.html",
          headers: { Referer: "https://tabletopaudio.com/" },
        });
        const scriptMatch = indexRes.text.match(
          /bootstrap\/js\/tta[^"'\s>]*\.js(?:\?[^"'\s>]*)?/i
        );
        if (scriptMatch) {
          jsUrl = `https://tabletopaudio.com/${scriptMatch[0]}`;
        }
      } catch (err) {
        console.warn("TTA index fetch failed, using fallback JS URL:", err);
      }

      const jsRes = await requestUrl({
        url: jsUrl,
        headers: { Referer: "https://tabletopaudio.com/" },
      });

      const entryRegex =
        /song_(\d+)\s*:\s*\{[^}]*?mp3\s*:\s*e\s*\+\s*"([^"]+\.mp3)"/g;
      let match: RegExpExecArray | null;
      while ((match = entryRegex.exec(jsRes.text)) !== null) {
        const [, id, filename] = match;
        this.trackCache.set(id, `https://sounds.tabletopaudio.com/${filename}`);
      }

      console.log(`TTA loaded ${this.trackCache.size} tracks from ${jsUrl}`);
    }

    return ids
      .map((id) => this.trackCache.get(id))
      .filter((u): u is string => Boolean(u));
  }

  private async startLocalPlayback(
    filePath: string,
    generation: number,
    recordHistory: boolean
  ) {
    try {
      const file = this.app.vault.getAbstractFileByPath(filePath);
      if (!(file instanceof TFile) || !this.isSupportedLocalAudio(file)) {
        new Notice("Could not find a supported audio file in the vault.");
        this.stopCurrent(false);
        return;
      }

      this.activeTracks = [file.path];
      this.activeTrackIndex = 0;
      await this.loadAndPlay(file.path, file.path, true, generation);

      if (
        this.activeUrl === file.path &&
        this.playbackGeneration === generation
      ) {
        this.playbackState = "playing";
        if (recordHistory) {
          this.recordPlayedLink(this.activeLabel, file.path, "local", []);
        }
        this.syncAllUI();
      }
    } catch (err) {
      if (this.playbackGeneration !== generation) return;
      console.error("Local audio playback error:", err);
      new Notice(`Could not play local audio file: ${filePath}`);
      this.stopCurrent(false);
    }
  }

  private async startTabletopPlayback(
    ids: string[],
    url: string,
    generation: number,
    recordHistory: boolean
  ) {
    try {
      const tracks = await this.resolveTrackUrls(ids);
      if (
        this.activeUrl !== url ||
        this.playbackGeneration !== generation
      ) {
        return;
      }

      if (tracks.length === 0) {
        console.error("No MP3 URLs resolved for IDs:", ids);
        this.stopCurrent(false);
        return;
      }

      this.activeTracks = tracks;
      this.activeTrackIndex = 0;

      await this.loadAndPlay(tracks[0], url, true, generation);

      if (
        this.activeUrl === url &&
        this.playbackGeneration === generation
      ) {
        this.playbackState = "playing";
        if (recordHistory) {
          this.recordPlayedLink(this.activeLabel, url, "tabletopaudio", ids);
        }
        this.syncAllUI();
      }
    } catch (err) {
      if (this.playbackGeneration !== generation) return;
      console.error("TTA playback error:", err);
      this.stopCurrent(false);
    }
  }

  private async loadAndPlay(
    mp3Url: string,
    url: string,
    fadeIn: boolean,
    generation: number
  ) {
    let blob: Blob;
    if (this.activeSource === "local") {
      const file = this.app.vault.getAbstractFileByPath(mp3Url);
      if (!(file instanceof TFile)) {
        throw new Error(`Local audio file not found: ${mp3Url}`);
      }
      const mimeType = LOCAL_AUDIO_MIME_TYPES[file.extension.toLowerCase()];
      if (!mimeType) {
        throw new Error(`Unsupported local audio format: ${file.extension}`);
      }
      const data = await this.app.vault.readBinary(file);
      blob = new Blob([data], { type: mimeType });
    } else {
      const res = await requestUrl({
        url: mp3Url,
        headers: { Referer: "https://tabletopaudio.com/" },
      });
      blob = new Blob([res.arrayBuffer], { type: "audio/mpeg" });
    }

    if (
      this.activeUrl !== url ||
      this.playbackGeneration !== generation
    ) {
      return;
    }

    if (this.activeAudio) {
      this.fadeOutAndCleanupAudio(
        this.activeAudio,
        this.activeObjectUrl,
        this.activeFadeTimer,
        true
      );
      this.activeAudio = null;
      this.activeObjectUrl = null;
      this.activeFadeTimer = null;
    }

    const objectUrl = URL.createObjectURL(blob);
    const audio = new Audio(objectUrl);
    audio.volume = fadeIn ? 0 : this.masterVolume;

    audio.addEventListener("ended", () => {
      if (
        this.activeAudio === audio &&
        this.activeTracks.length > 0 &&
        this.activeUrl === url &&
        this.playbackGeneration === generation
      ) {
        this.activeTrackIndex =
          (this.activeTrackIndex + 1) % this.activeTracks.length;
        const nextTrack = this.activeTracks[this.activeTrackIndex];
        if (nextTrack) {
          void this.loadAndPlay(nextTrack, url, true, generation);
        }
      }
    });

    this.activeAudio = audio;
    this.activeObjectUrl = objectUrl;
    await audio.play();

    if (this.playbackGeneration !== generation) return;

    if (fadeIn) {
      this.activeFadeTimer = this.fadeVolume(
        audio,
        0,
        this.masterVolume,
        FADE_MS,
        () => {
          if (this.activeAudio === audio) {
            this.activeFadeTimer = null;
          }
        }
      );
    }
  }

  private fadeVolume(
    audio: HTMLAudioElement,
    from: number,
    to: number,
    durationMs: number,
    onDone?: () => void
  ): number {
    let step = 0;
    const stepMs = Math.round(durationMs / FADE_STEPS);
    audio.volume = from;

    const timer = window.setInterval(() => {
      step++;
      const progress = Math.min(1, step / FADE_STEPS);
      audio.volume = Math.max(0, Math.min(1, from + (to - from) * progress));
      if (step >= FADE_STEPS) {
        window.clearInterval(timer);
        if (onDone) onDone();
      }
    }, stepMs);

    return timer;
  }

  private fadeOutAndCleanupAudio(
    audio: HTMLAudioElement,
    objectUrl: string | null,
    existingTimer: number | null,
    withFade: boolean
  ) {
    if (existingTimer !== null) {
      window.clearInterval(existingTimer);
    }

    const cleanup = () => {
      audio.pause();
      audio.currentTime = 0;
      audio.src = "";
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };

    if (!withFade) {
      cleanup();
      return;
    }

    this.fadeVolume(audio, audio.volume, 0, FADE_MS, cleanup);
  }

  // ---------- CLEANUP ----------
  private releaseCurrentPlayer(withFade: boolean) {
    if (this.activeAudio) {
      const oldAudio = this.activeAudio;
      const oldUrl = this.activeObjectUrl;
      const oldTimer = this.activeFadeTimer;
      this.activeAudio = null;
      this.activeObjectUrl = null;
      this.activeFadeTimer = null;
      this.fadeOutAndCleanupAudio(oldAudio, oldUrl, oldTimer, withFade);
    }

    if (this.activeWebview) {
      const oldWv = this.activeWebview;
      this.activeWebview = null;
      this.fadeOutAndRemoveWebview(oldWv, withFade);
    }
  }

  stopCurrent(withFade: boolean) {
    this.playbackGeneration++;
    this.releaseCurrentPlayer(withFade);

    this.activeUrl = null;
    this.activeLabel = "";
    this.activeSource = null;
    this.playbackState = "idle";
    this.activeTracks = [];
    this.activeTrackIndex = 0;

    this.syncAllUI();
  }

  onunload() {
    this.stopCurrent(false);
    this.fadingWebviews.forEach((wv) => wv.remove());
    this.fadingWebviews.clear();
  }
}

class TabletopAudioView extends ItemView {
  private playerEl: HTMLDivElement | null = null;
  private labelEl: HTMLDivElement | null = null;
  private historyListEl: HTMLOListElement | null = null;
  private clearHistoryBtn: HTMLButtonElement | null = null;
  private pauseBtn: HTMLButtonElement | null = null;
  private volumeSlider: HTMLInputElement | null = null;
  private toggleBtn: HTMLButtonElement | null = null;
  private stopBtn: HTMLButtonElement | null = null;
  private controlsEl: HTMLDivElement | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly plugin: TabletopAudioPlugin
  ) {
    super(leaf);
  }

  getViewType() {
    return PLAYER_VIEW_TYPE;
  }

  getDisplayText() {
    return "Audio player";
  }

  getIcon() {
    return "music";
  }

  async onOpen() {
    this.plugin.setPlayerView(this);
    this.contentEl.empty();
    this.contentEl.addClass("tta-player-view");

    this.playerEl = this.contentEl.createDiv({ cls: "tta-player-current" });
    this.labelEl = this.playerEl.createDiv({ cls: "tta-player-label" });

    this.controlsEl = this.playerEl.createDiv({ cls: "tta-player-controls" });

    this.pauseBtn = this.controlsEl.createEl("button", {
      cls: "tta-player-button",
      attr: { "aria-label": "Pause playback", title: "Pause / resume" },
    });
    this.pauseBtn.addEventListener("click", () => this.plugin.togglePause());

    this.volumeSlider = this.controlsEl.createEl("input", {
      cls: "tta-player-volume",
      attr: {
        type: "range",
        min: "0",
        max: "1",
        step: "0.05",
        "aria-label": "Volume",
        title: "Volume",
      },
    });
    this.volumeSlider.addEventListener("input", () => {
      this.plugin.setVolume(Number(this.volumeSlider?.value ?? 1));
    });

    this.toggleBtn = this.controlsEl.createEl("button", {
      cls: "tta-player-button tta-player-toggle",
    });
    this.toggleBtn.addEventListener("click", () => {
      this.plugin.setPlayerCollapsed(!this.plugin.isPlayerCollapsed());
    });

    this.stopBtn = this.controlsEl.createEl("button", {
      text: "Stop",
      cls: "tta-player-stop",
      attr: { title: "Stop playback" },
    });
    this.stopBtn.addEventListener("click", () => this.plugin.stopCurrent(true));

    const historySection = this.contentEl.createDiv({
      cls: "tta-player-history",
    });
    const historyHeader = historySection.createDiv({
      cls: "tta-player-history-header",
    });
    historyHeader.createEl("h3", {
      text: "Recently played",
      cls: "tta-player-history-title",
    });
    this.clearHistoryBtn = historyHeader.createEl("button", {
      text: "Clear",
      cls: "tta-player-history-clear",
      attr: { title: "Clear playback history" },
    });
    this.clearHistoryBtn.addEventListener("click", () =>
      this.plugin.clearPlaybackHistory()
    );
    this.historyListEl = historySection.createEl("ol", {
      cls: "tta-player-history-list",
    });

    this.updatePlayer(this.plugin.getPlayerState(), this.plugin.getVolume());
    this.updateHistory(this.plugin.getPlaybackHistory());
  }

  async onClose() {
    this.plugin.setPlayerView(null);
    this.contentEl.empty();
  }

  updatePlayer(state: PlayerState, volume: number) {
    if (
      !this.labelEl ||
      !this.pauseBtn ||
      !this.volumeSlider ||
      !this.toggleBtn ||
      !this.stopBtn
    ) {
      return;
    }

    if (state.playbackState === "idle") {
      this.labelEl.textContent = "Nothing playing";
    } else {
      const prefix =
        state.playbackState === "loading"
          ? "⏳ Loading: "
          : state.playbackState === "paused"
          ? "⏸ "
          : "♫ ";
      this.labelEl.textContent = `${prefix}${state.label}`;
    }

    this.pauseBtn.textContent =
      state.playbackState === "paused" ? "▶" : "⏸";
    this.pauseBtn.disabled =
      state.playbackState !== "playing" && state.playbackState !== "paused";
    this.pauseBtn.setAttribute(
      "aria-label",
      state.playbackState === "paused" ? "Resume playback" : "Pause playback"
    );
    this.volumeSlider.value = String(volume);
    this.stopBtn.disabled = state.playbackState === "idle";

    const collapsed = this.plugin.isPlayerCollapsed();
    this.playerEl?.classList.toggle("is-collapsed", collapsed);
    const toggleLabel = collapsed ? "Expand player" : "Minimize player";
    this.toggleBtn.textContent = collapsed ? "+" : "−";
    this.toggleBtn.title = toggleLabel;
    this.toggleBtn.setAttribute("aria-label", toggleLabel);
    this.toggleBtn.setAttribute("aria-expanded", String(!collapsed));
  }

  updateHistory(history: readonly PlaybackHistoryEntry[]) {
    if (!this.historyListEl || !this.clearHistoryBtn) return;

    this.historyListEl.empty();
    this.clearHistoryBtn.disabled = history.length === 0;

    if (history.length === 0) {
      this.historyListEl.createEl("li", {
        text: "No recently played audio",
        cls: "tta-player-history-empty",
      });
      return;
    }

    history.forEach((entry) => {
      const item = this.historyListEl?.createEl("li");
      const playButton = item?.createEl("button", {
        text: entry.label,
        cls: "tta-player-history-item",
        attr: { title: `Play ${entry.label} again` },
      });
      playButton?.addEventListener("click", () =>
        this.plugin.replayHistoryEntry(entry)
      );
    });
  }
}