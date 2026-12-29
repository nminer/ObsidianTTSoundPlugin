# Tabletop Audio Player

Play Tabletop Audio playlists, D&D Soundboard shared mixes, and Ambient Mixer soundscapes from links in your Obsidian notes. The plugin turns supported links into inline play buttons and provides a compact player in the right sidebar.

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

Add a regular Markdown link to a supported audio page in a note. In Reading view, supported links become inline play buttons.

### Tabletop Audio playlists

Link to a Tabletop Audio page with one or more numeric sound IDs in its query string:

```markdown
[Night in the Woods](https://tabletopaudio.com/index.html?536&535)
```

Click the inline **▶ Night in the Woods** button to start the playlist. The IDs play in the order they appear in the URL, so `?536&535` plays sound `536` and then sound `535`.

For a single sound:

```markdown
[Forest](https://tabletopaudio.com/index.html?536)
```

### Local audio files

Link to an audio file stored inside your vault. Both wikilinks and Markdown links are supported:

```markdown
[[Audio/forest.mp3|Forest ambience]]
[Rain ambience](Audio/rain.ogg)
```

MP3, WAV, OGG, M4A, and FLAC files become play buttons in Reading view. Local audio uses the same sidebar player controls, looping, and playback history as other sounds. The plugin resolves and reads these files through the current vault; absolute paths to files outside the vault are not supported.

### D&D Soundboard shared mixes

Copy a **share mix** link from D&D Soundboard and add it to your note. Share links use the `dndsoundboard.com/listen/` address, followed by the mix code:

```markdown
[Dark Woods](https://dndsoundboard.com/listen/JBSYAH)
```

Click the inline button to load the shared mix and join its playback. D&D Soundboard links are supported on Obsidian desktop only; they are not available on mobile.

### Ambient Mixer soundscapes

Add a link to an Ambient Mixer soundscape page. For example:

```markdown
[The Perfect Storm](https://weather.ambient-mixer.com/the-perfect-storm)
```

In Reading view, click the inline **▶ The Perfect Storm** button to load and start the soundscape. Ambient Mixer links are supported on Obsidian desktop only; they are not available on mobile.

## Playback controls

The **Audio Player** view is available in the right sidebar. It shows the current sound and provides:

- **Pause / resume** — use the ⏸ button to pause and ▶ to resume.
- **Volume** — drag the slider to adjust playback volume, including down to silence.
- **Minimize / expand** — select **−** to hide the track name, pause, and volume controls, leaving the expand control and **Stop** button. Select **+** to restore the controls.
- **Stop** — select **Stop** to stop playback.

The view opens in the right sidebar when the plugin loads. If you close it, reopen it with the **Open audio player** command. The inline button also toggles playback: selecting the currently playing link stops it; selecting a different link starts that one. You can also use **Pause / resume audio** and **Stop audio** from the Command palette.

### Playback history

The player lists the 10 most recently started links, newest first. Select a history entry to play it again. Each play is kept as its own entry, including repeats. Tabletop Audio entries represent the playlist link; D&D Soundboard and Ambient Mixer entries represent the shared mix or soundscape link; local audio entries represent the vault file. Select **Clear** to empty the history. The list is kept in memory for the current Obsidian session and resets when Obsidian closes.

## Fades and looping

Playback fades in when a sound starts. When switching links, the new audio fades in as the previous audio fades out, creating a brief crossfade. Stopping fades the current audio out.

Tabletop Audio playlists advance automatically when each sound finishes. After the last sound, playback returns to the first and continues looping. A single-sound link also repeats. D&D Soundboard mixes and Ambient Mixer soundscapes play according to their respective sites' players.

## Notes

- An internet connection is required. The plugin retrieves playlist data and audio from Tabletop Audio when you start playback. D&D Soundboard mixes and Ambient Mixer soundscapes load from their respective websites.
- Use Tabletop Audio links that include numeric sound IDs in the query string, D&D Soundboard share links with a `/listen/<mix-code>` path, Ambient Mixer soundscape links, or supported audio-file links inside the vault. Other links are not converted into play buttons.
- D&D Soundboard and Ambient Mixer playback loads the linked page in an embedded browser view, so each site handles its own mix content and playback.
