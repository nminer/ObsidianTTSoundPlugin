import { Notice, Platform, Plugin, requestUrl } from "obsidian";

type PlaybackState = "idle" | "loading" | "playing" | "paused";
type AudioSource = "tabletopaudio" | "dndsoundboard" | "ambientmixer";

type TtaWebview = HTMLElement & {
  src: string;
  executeJavaScript(script: string): Promise<unknown>;
};

const FADE_MS = 2000;
const FADE_STEPS = 20;

const DND_SOUNDBOARD_PLAY_SELECTOR = "main > button";
const AMBIENT_MIXER_PLAY_SELECTOR = "#StartPlayerButton";

export default class TabletopAudioPlugin extends Plugin {
  private activeUrl: string | null = null;
  private activeLabel = "";
  private activeSource: AudioSource | null = null;
  private playbackState: PlaybackState = "idle";
  private masterVolume = 1;

  // Global floating control bar
  private miniBar: HTMLDivElement | null = null;
  private miniBarLabel: HTMLSpanElement | null = null;
  private miniBarPauseBtn: HTMLButtonElement | null = null;
  private miniBarVolumeSlider: HTMLInputElement | null = null;
  private miniBarToggleBtn: HTMLButtonElement | null = null;
  private miniBarStopBtn: HTMLButtonElement | null = null;
  private miniBarCollapsed = false;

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
    this.createMiniBar();

    this.addCommand({
      id: "stop-tabletop-audio",
      name: "Stop Audio",
      callback: () => this.stopCurrent(true),
    });

    this.addCommand({
      id: "toggle-pause-tabletop-audio",
      name: "Pause / Resume Audio",
      callback: () => this.togglePause(),
    });

    this.registerMarkdownPostProcessor((element) => {
      const links = element.querySelectorAll("a.external-link");
      links.forEach((link) => {
        const href = link.getAttribute("href") || "";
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
        }
      });
    });
  }

  private createMiniBar() {
    const bar = document.createElement("div");
    bar.className = "tta-mini-bar is-hidden";

    const labelEl = document.createElement("span");
    labelEl.className = "tta-mini-bar-label";

    const pauseBtn = document.createElement("button");
    pauseBtn.className = "tta-mini-bar-btn";
    pauseBtn.textContent = "⏸";
    pauseBtn.title = "Pause / Resume";
    pauseBtn.addEventListener("click", () => this.togglePause());

    const volumeSlider = document.createElement("input");
    volumeSlider.type = "range";
    volumeSlider.className = "tta-mini-bar-volume";
    volumeSlider.min = "0";
    volumeSlider.max = "1";
    volumeSlider.step = "0.05";
    volumeSlider.value = String(this.masterVolume);
    volumeSlider.title = "Volume";
    volumeSlider.addEventListener("input", () => {
      this.masterVolume = parseFloat(volumeSlider.value);
      this.applyVolumeToActive();
    });

    const toggleBtn = document.createElement("button");
    toggleBtn.className = "tta-mini-bar-btn tta-mini-bar-toggle";
    toggleBtn.addEventListener("click", () => {
      this.setMiniBarCollapsed(!this.miniBarCollapsed);
    });

    const stopBtn = document.createElement("button");
    stopBtn.className = "tta-mini-bar-stop";
    stopBtn.textContent = "■ Stop";
    stopBtn.addEventListener("click", () => this.stopCurrent(true));

    bar.appendChild(labelEl);
    bar.appendChild(pauseBtn);
    bar.appendChild(volumeSlider);
    bar.appendChild(toggleBtn);
    bar.appendChild(stopBtn);
    document.body.appendChild(bar);

    this.miniBar = bar;
    this.miniBarLabel = labelEl;
    this.miniBarPauseBtn = pauseBtn;
    this.miniBarVolumeSlider = volumeSlider;
    this.miniBarToggleBtn = toggleBtn;
    this.miniBarStopBtn = stopBtn;
    this.setMiniBarCollapsed(false);
  }

  private setMiniBarCollapsed(collapsed: boolean) {
    this.miniBarCollapsed = collapsed;
    this.miniBar?.classList.toggle("is-collapsed", collapsed);

    if (this.miniBarToggleBtn) {
      const label = collapsed ? "Expand player" : "Minimize player";
      this.miniBarToggleBtn.textContent = collapsed ? "+" : "−";
      this.miniBarToggleBtn.title = label;
      this.miniBarToggleBtn.setAttribute("aria-label", label);
      this.miniBarToggleBtn.setAttribute(
        "aria-expanded",
        String(!collapsed)
      );
    }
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

    if (
      this.miniBar &&
      this.miniBarLabel &&
      this.miniBarPauseBtn &&
      this.miniBarStopBtn
    ) {
      if (this.playbackState === "idle" || !this.activeUrl) {
        this.miniBar.classList.add("is-hidden");
      } else {
        this.miniBar.classList.remove("is-hidden");
        const prefix =
          this.playbackState === "loading"
            ? "⏳ Loading: "
            : this.playbackState === "paused"
            ? "⏸ "
            : "♫ ";
        this.miniBarLabel.textContent = `${prefix}${this.activeLabel}`;
        this.miniBarPauseBtn.textContent =
          this.playbackState === "paused" ? "▶" : "⏸";
        this.miniBarPauseBtn.disabled = this.playbackState === "loading";
      }
    }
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

      if (source !== "tabletopaudio" && Platform.isMobile) {
        const siteName =
          source === "dndsoundboard" ? "D&D Soundboard" : "Ambient Mixer";
        new Notice(`${siteName} links are only supported on Obsidian desktop.`);
        return;
      }

      this.releaseCurrentPlayer(true);

      this.activeUrl = url;
      this.activeLabel = label;
      this.activeSource = source;
      this.playbackState = "loading";
      this.syncAllUI();

      if (source === "tabletopaudio") {
        void this.startTabletopPlayback(ttaIds, url);
      } else if (source === "dndsoundboard") {
        this.startHiddenWebview(
          url,
          DND_SOUNDBOARD_PLAY_SELECTOR,
          "persist:dndsoundboard",
          "D&D Soundboard"
        );
      } else {
        this.startHiddenWebview(
          url,
          AMBIENT_MIXER_PLAY_SELECTOR,
          "persist:ambientmixer",
          "Ambient Mixer"
        );
      }
    });

    return btn;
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

  private togglePause() {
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
    sourceName: string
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
        if (this.activeUrl !== url || this.activeWebview !== wv) return;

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

          if (!clicked) {
            console.warn(
              `${sourceName}: Could not find play button with selector:`,
              playSelector
            );
          }

          if (this.activeUrl === url) {
            this.playbackState = "playing";
            this.syncAllUI();
          }
        } catch (err) {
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

  private async startTabletopPlayback(ids: string[], url: string) {
    try {
      const tracks = await this.resolveTrackUrls(ids);
      if (tracks.length === 0) {
        console.error("No MP3 URLs resolved for IDs:", ids);
        this.stopCurrent(false);
        return;
      }

      if (this.activeUrl !== url) return;

      this.activeTracks = tracks;
      this.activeTrackIndex = 0;

      await this.loadAndPlay(tracks[0], url, true);

      if (this.activeUrl === url) {
        this.playbackState = "playing";
        this.syncAllUI();
      }
    } catch (err) {
      console.error("TTA playback error:", err);
      this.stopCurrent(false);
    }
  }

  private async loadAndPlay(mp3Url: string, url: string, fadeIn: boolean) {
    const res = await requestUrl({
      url: mp3Url,
      headers: { Referer: "https://tabletopaudio.com/" },
    });

    if (this.activeUrl !== url) return;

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

    const blob = new Blob([res.arrayBuffer], { type: "audio/mpeg" });
    const objectUrl = URL.createObjectURL(blob);
    const audio = new Audio(objectUrl);
    audio.volume = fadeIn ? 0 : this.masterVolume;

    audio.addEventListener("ended", () => {
      if (
        this.activeAudio === audio &&
        this.activeTracks.length > 0 &&
        this.activeUrl === url
      ) {
        this.activeTrackIndex =
          (this.activeTrackIndex + 1) % this.activeTracks.length;
        const nextTrack = this.activeTracks[this.activeTrackIndex];
        if (nextTrack) {
          void this.loadAndPlay(nextTrack, url, true);
        }
      }
    });

    this.activeAudio = audio;
    this.activeObjectUrl = objectUrl;
    await audio.play();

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

  private stopCurrent(withFade: boolean) {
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
    if (this.miniBar) {
      this.miniBar.remove();
      this.miniBar = null;
    }
  }
}