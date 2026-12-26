import { Plugin, requestUrl } from "obsidian";

type PlaybackState = "idle" | "loading" | "playing" | "paused";

const FADE_MS = 2000;
const FADE_STEPS = 20;

export default class TabletopAudioPlugin extends Plugin {
  private activeUrl: string | null = null;
  private activeLabel = "";
  private playbackState: PlaybackState = "idle";
  private masterVolume = 1;

  // Global floating control bar
  private miniBar: HTMLDivElement | null = null;
  private miniBarLabel: HTMLSpanElement | null = null;
  private miniBarPauseBtn: HTMLButtonElement | null = null;
  private miniBarVolumeSlider: HTMLInputElement | null = null;
  private miniBarStopBtn: HTMLButtonElement | null = null;

  // Audio playback (one session per track so tracks can overlap during crossfades)
  private activeAudio: HTMLAudioElement | null = null;
  private activeObjectUrl: string | null = null;
  private activeTracks: string[] = [];
  private activeTrackIndex = 0;
  private activeFadeTimer: number | null = null;
  private trackCache: Map<string, string> = new Map();

  async onload() {
    this.createMiniBar();

    this.addCommand({
      id: "stop-tabletop-audio",
      name: "Stop Tabletop Audio",
      callback: () => this.stopCurrent(true),
    });

    this.addCommand({
      id: "toggle-pause-tabletop-audio",
      name: "Pause / Resume Tabletop Audio",
      callback: () => this.togglePause(),
    });

    this.registerMarkdownPostProcessor((element) => {
      const links = element.querySelectorAll("a.external-link");
      links.forEach((link) => {
        const href = link.getAttribute("href") || "";
        const ids = this.extractTrackIds(href);
        if (ids.length > 0) {
          const label = link.textContent?.trim() || "Tabletop Audio";
          const cleanUrl = href.replace(/^http:/, "https:");
          const btn = this.createPlayButton(label, cleanUrl, ids);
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

    const stopBtn = document.createElement("button");
    stopBtn.className = "tta-mini-bar-stop";
    stopBtn.textContent = "■ Stop";
    stopBtn.addEventListener("click", () => this.stopCurrent(true));

    bar.appendChild(labelEl);
    bar.appendChild(pauseBtn);
    bar.appendChild(volumeSlider);
    bar.appendChild(stopBtn);
    document.body.appendChild(bar);

    this.miniBar = bar;
    this.miniBarLabel = labelEl;
    this.miniBarPauseBtn = pauseBtn;
    this.miniBarVolumeSlider = volumeSlider;
    this.miniBarStopBtn = stopBtn;
  }

  private applyVolumeToActive() {
    if (this.activeAudio) {
      if (this.activeFadeTimer !== null) {
        window.clearInterval(this.activeFadeTimer);
        this.activeFadeTimer = null;
      }
      this.activeAudio.volume = this.masterVolume;
    }
  }

  private togglePause() {
    if (this.playbackState === "playing") {
      this.activeAudio?.pause();
      this.playbackState = "paused";
      this.syncAllUI();
    } else if (this.playbackState === "paused") {
      this.activeAudio
        ?.play()
        .catch((err) => console.error("TTA resume error:", err));
      this.playbackState = "playing";
      this.syncAllUI();
    }
  }

  private syncAllUI() {
    const buttons = document.querySelectorAll<HTMLButtonElement>(".tta-play-button");
    buttons.forEach((btn) => {
      const label = btn.dataset.label || "Tabletop Audio";
      const isCurrent = this.activeUrl !== null && btn.dataset.url === this.activeUrl;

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

    if (this.miniBar && this.miniBarLabel && this.miniBarPauseBtn && this.miniBarStopBtn) {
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
        this.miniBarPauseBtn.textContent = this.playbackState === "paused" ? "▶" : "⏸";
        this.miniBarPauseBtn.disabled = this.playbackState === "loading";
      }
    }
  }

  private extractTrackIds(url: string): string[] {
    try {
      const parsed = new URL(url.replace(/^http:/, "https:"));
      if (!parsed.hostname.includes("tabletopaudio.com")) return [];
      const query = parsed.search.replace(/^\?/, "");
      return query.split("&").filter((part) => /^\d+$/.test(part));
    } catch {
      return [];
    }
  }

  private createPlayButton(
    label: string,
    url: string,
    ids: string[]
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
      void (async () => {
        if (this.activeUrl === url && this.playbackState !== "idle") {
          this.stopCurrent(true);
          return;
        }

        this.releaseCurrentPlayer(true);

        this.activeUrl = url;
        this.activeLabel = label;
        this.playbackState = "loading";
        this.syncAllUI();

        await this.startPlayback(ids, url);
      })();
    });

    return btn;
  }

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

      const entryRegex = /song_(\d+)\s*:\s*\{[^}]*?mp3\s*:\s*e\s*\+\s*"([^"]+\.mp3)"/g;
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

  private async startPlayback(ids: string[], url: string) {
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

      await this.loadAndPlay(tracks[0]!, url, true);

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
  }

  private stopCurrent(withFade: boolean) {
    this.releaseCurrentPlayer(withFade);

    this.activeUrl = null;
    this.activeLabel = "";
    this.playbackState = "idle";
    this.activeTracks = [];
    this.activeTrackIndex = 0;

    this.syncAllUI();
  }

  onunload() {
    this.stopCurrent(false);
    if (this.miniBar) {
      this.miniBar.remove();
      this.miniBar = null;
    }
  }
}