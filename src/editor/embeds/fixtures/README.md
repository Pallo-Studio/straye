# Rive test fixture

`digital_music_player.riv` is Rive's own example file, copied unmodified from
[rive-app/rive-wasm](https://github.com/rive-app/rive-wasm) at
`js/examples/_frameworks/spotify-player-app/static/digital_music_player.riv` (commit `da5a49797d`), where it is
published under the MIT License, Copyright (c) 2020-2021 Rive. NOTICE carries the licence.

What the tests and proofs rely on in it:

- artboard `V2`, 500 by 500, with one state machine, `State Machine 1`
- number inputs `volume` and `trackProgress`, triggers `nextTrackTrig` and `prevTrackTrig`, booleans `isPlaying` and
  four `knob N drag`
- the event `playbackEvent` (property `isPlaying`) when `isPlaying` changes, and `volumeAdjusted` (property `level`)
- a title that scrolls on its own, so two frames a moment apart differ
