# Sound Crimes

**Terrible design. Exceptional engineering.**

Sound Crimes is a Manifest V3 Chrome extension for independent speed, pitch and stereo cathedral reverb. YouTube is the primary target. Click **COMMIT CRIME** on the tab you want to process. The popup can close while the effects keep running. All processing happens on your device.

## Load the extension

1. Open `chrome://extensions` in Chrome 116 or later and turn on **Developer mode**.
2. Click **Load unpacked** and select this project's `dist/` folder.
3. Open a tab with audio or video, start playback, open Sound Crimes and click **COMMIT CRIME**. Chrome may show its tab-capture indicator while the extension is active.
4. Use **STOP THE CRIME** to release the capture and restore the original playback rate and tab audio. **UNDO MY CRIMES** sets the three controls back to neutral and keeps the session active.

Settings stay with the tab for the current Chrome session. Custom presets survive browser restarts. Saving a custom preset under the same name replaces it. The six included presets use the starting values from the brief.

## Build from source

Requires Node.js 22.12 or newer.

```sh
npm ci
npm run build
```

`npm run dev` rebuilds source changes into `dist/`. Reload the unpacked extension in Chrome after rebuilding. Restart the watcher after changes under `public/`. `npm run typecheck` runs the TypeScript compiler without writing files. The original 16-pixel icon and all four PNG sizes can be regenerated with `python3 scripts/icons.py`.

`src/media/` controls HTML media, `src/background/` owns capture and tab sessions, `src/audio/` contains the graph and AudioWorklets, and `src/popup/` contains the interface, visualizer and presets. Set `homepage_url` in `public/manifest.json` to the repository's GitHub URL once it exists to display the footer link.

## Audio design

| Stage | Implementation |
| --- | --- |
| Speed | Controls the HTML media timeline via Chrome's `playbackRate` with `preservesPitch = true`. Chrome handles audio/video clocking and tempo correction. Speed is 0.50–1.50× in 0.01× steps. |
| Pitch | Signalsmith Stretch 1.3.2 compiled to WebAssembly in a stereo AudioWorklet. The worklet returns one frame per input frame and smoothly follows pitch changes from −12.0 to +12.0 semitones in 0.1 steps. It uses a 48 ms analysis window, a 12 ms hop and split computation. |
| Reverb | Web Audio convolution with a locally packaged stereo measurement of York Minster from OpenAIR. A 22 ms pre-delay, 180 Hz high-pass and 5.8 kHz low-pass shape the wet signal. The slider ramps the send and trims the dry level gradually. Existing tails decay when the send is reduced to zero. |
| Output | A stereo-linked, 3 ms look-ahead sample-peak limiter runs only with pitch or reverb active or while tails decay. The ceiling is approximately −0.3 dBFS. With both effects at zero and any tail finished, capture is routed at unity gain through the bypass. The popup's analyser taps the final signal and disconnects when the popup closes. |

Signalsmith provides a maintained spectral pitch shifter under the MIT license and a browser WASM build. Its Web Audio package ships the DSP, which this project wraps to smooth pitch changes on the render thread and idle the processor at zero shift. The build is locked to that package version and checks the module layout before extracting the upstream WASM factory. SoundTouchJS also offers worklets and WSOLA, which is a credible option for tempo adjustment. WSOLA and resampling would require taking on sample management and tempo/pitch coordination that Chrome already handles for HTML media. A separate phase vocoder was considered, but Signalsmith already supplies a maintained spectral implementation with chunked computation and stereo operation. The Signalsmith tonal mapping cap is set to 8 kHz. Its formant controls were considered and are left at defaults pending listening comparisons with speech and full mixes. [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch) · [SoundTouchJS](https://github.com/cutterbl/SoundTouchJS) · [Chrome pitch preservation](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/preservesPitch)

The tab is captured after user activation and played back by an offscreen document. This keeps audio alive after the popup closes and gives one routing path per captured tab. The speed controller uses the ordinary media DOM, with no page-world hook required. The popup gets a short spectrum or waveform sample only while open. Tabs stay independent and the last capture releases the offscreen document. Chrome's action grant scopes access to the tab and origin you activated. The extension has no persistent host permissions. [Chrome tab capture documentation](https://developer.chrome.com/docs/extensions/reference/api/tabCapture) · [Chrome offscreen capture guide](https://developer.chrome.com/docs/extensions/how-to/web-platform/screen-capture)

### Compatibility and trade-offs

- Pitch and reverb apply to the entire captured tab mix. Speed applies to accessible HTML audio and video elements, including same-origin frames and open shadow roots. Embedded cross-origin players, Web Audio apps and real-time media streams can provide capture audio without exposing a controllable media timeline.
- Same-origin navigation and player replacement can retain the session. When a tab changes origins or closes, the extension releases capture. Invoke it again on the new site if you want effects there.
- Chrome controls capture latency and the quality of native speed correction. Signalsmith adds a fixed analysis delay while shifting pitch, plus the limiter's short delay when effects are engaged. Slight lip-sync offset can be visible, particularly in speech. The pitch worklet uses a one-to-one frame rate to avoid accumulating delay over time.
- Chrome may restrict capture of protected or privileged content. Sound Crimes stops when it detects an encrypted HTML media element it can observe. Protected streams in inaccessible frames may be silent or blocked by Chrome.
- The extension does not record audio or send it anywhere. It uses no backend, analytics, accounts or telemetry. Chrome session storage holds temporary tab settings. Local extension storage holds the presets you save.

## Listening checklist

The build is ready for manual listening and browser checks. Listening quality, sync and long-session performance have not been verified.

- **Neutral, speed and pitch.** Compare the bypass at 1.00× / 0.0 st / 0% with the untreated tab. A 440 Hz tone at 0.75× and 0 st should remain near 440 Hz. With reverb at zero, test +12, −12 and fine steps. Expect approximately 880 Hz at +12 and 220 Hz at −12 without a tempo change. Try pitch at multiple speeds.
- **Stereo, speech and instruments.** Use a stereo track with identifiable left and right sounds, dry speech and a percussive instrumental. Listen for channel collapse, metallic vocals, smeared transients and visible lip-sync offset at ordinary settings.
- **Reverb and headroom.** Try a short percussion hit at 65% and turn the send to zero during its decay. Listen for a smooth tail, clear dry attack and noise-free slider movement. Try dense, loudly mastered stereo music at high effect settings and listen for distortion or excessive gain reduction.
- **Music combinations.** Try 0.95× / −2 st / 40%, 0.85× / −3 st / 65%, 0.75× / 0 st / 50% and 1.25× / +2 st / 20%. Sweep all three controls while playing. Refine the presets after listening.
- **Chrome lifecycle.** On YouTube, close and reopen the popup, switch tracks, seek, pause and resume, reload on the same origin, and play for an extended session. Use a second tab with different settings, try a protected or restricted page, and turn processing off on both tabs. Check that the original speed and audio return and the capture indicators disappear.

## Credits

The York Minster impulse response was recorded by Damian T. Murphy at the University of York's Audiolab and published by OpenAIR under CC BY 4.0. The packaged 48 kHz, 24-bit stereo response removes the first 90 ms and retains seven seconds of the room with short fades. The extension ships the attribution and the Signalsmith MIT notice. [OpenAIR project](https://www.york.ac.uk/physics-engineering-technology/research/communication-technologies/projects/open-acoustic-impulse-response-library/) · [York Minster recording](https://webfiles.york.ac.uk/OPENAIR/IRs/york-minster/stereo/) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [Bundled notices](public/THIRD-PARTY.txt)
