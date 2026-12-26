# Tabletop Audio Player

Play Tabletop Audio soundboards and playlists from links in your Obsidian notes. The plugin turns supported links into inline play buttons and provides a floating mini player for playback controls.

## Install

### From the Obsidian community plugin browser

If the plugin is listed in the community plugins browser:

1. In Obsidian, open **Settings → Community plugins**.
2. Select **Browse**, search for **Tabletop Audio Player**, and install it.
3. Enable the plugin.

### Manual install

If it is not listed in the browser, install a release manually:

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest GitHub release](https://github.com/nminer/ObsidianTTSoundPlugin/releases).
2. Create `<your-vault>/.obsidian/plugins/tabletop-audio-player/` if it does not already exist.
3. Put the three downloaded files in that folder.
4. In Obsidian, open **Settings → Community plugins**, reload the installed plugins if needed, and enable **Tabletop Audio Player**.

## Use

Add a regular Markdown link to a Tabletop Audio page whose query string contains one or more numeric sound IDs. For example:

```markdown
[Night in the Woods](https://tabletopaudio.com/index.html?536&535)
```

In the rendered note, the link becomes an inline **▶ Night in the Woods** button. Click it to start the playlist. The numeric IDs play in the order they appear in the URL, so `?536&535` plays sound `536` and then sound `535`.

You can also link to one sound:

```markdown
[Forest](https://tabletopaudio.com/index.html?536)
```

## Playback controls

When audio is loading or playing, a mini player appears near the bottom-right of the Obsidian window. It shows the playlist label and provides:

- **Pause / resume** — use the ⏸ button to pause and ▶ to resume.
- **Volume** — drag the slider to adjust playback volume, including down to silence.
- **Stop** — select **■ Stop** to stop playback.

The inline button also toggles playback: selecting the currently playing playlist stops it; selecting a different playlist starts that one. You can also use the Obsidian commands **Pause / Resume Tabletop Audio** and **Stop Tabletop Audio** from the Command palette.

## Fades and looping

Playback fades in when a sound starts. When moving to another playlist, the new sound fades in as the previous sound fades out, creating a brief crossfade. Stopping fades the current sound out.

Playlists advance automatically when each sound finishes. After the last sound, playback returns to the first and continues looping. A single-sound link also repeats.

## Notes

- An internet connection is required. The plugin retrieves the sound list and audio from Tabletop Audio when you start playback.
- Use links to `tabletopaudio.com` that include numeric sound IDs in the query string; unrelated Tabletop Audio links are not converted into play buttons.
- The plugin only sends requests to Tabletop Audio to load playback data and audio.
