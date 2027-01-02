---
title: 4.5 Migration guide
---

# 4.5 Migration guide

SpessaSynth 4.5 changes a few parts of the API to make them more consistent. This page lists everything
you may need to change in code that was written for 4.4.

> **Note**
>
> Please report any inaccurate or missing changes.

## MIDI

### Loading songs

`BasicMIDI.fromArrayBuffer` and `BasicMIDI.fromFile` are removed. {@link SongLoader} loads every kind of song:
MIDI, RMIDI, XMF and the tracker modules (MOD, XM, S3M and IT). The arguments are the same.

- `BasicMIDI.fromArrayBuffer()` -> `SongLoader.fromArrayBuffer()`
- `BasicMIDI.fromFile()` -> `SongLoader.fromFile()`

### BasicMIDI

#### modify

Now takes a list of changes, each one with the tick it starts at. Use tick 0 for the whole song:

```ts
midi.modify(options);
```

changes into:

```ts
midi.modify([{ ticks: 0, change: options }]);
```

[Editing songs](editing-songs.md) explains what else it can do. A few options have changed:

- `midiParams.system` and `fallbackReset` no longer take `"gm"`, and `midiParams.system` can no longer be `"clear"`.
- The `keyShift` of a channel must be a whole number.
- The controllers 6, 38, 96 to 101 and 120 to 127 can't be locked or cleared. They set other parameters or are channel
  mode messages, so lock the parameter they set. The keys of `controllers` are a {@link LockableController}.

#### applySnapshot, preloadSynth

Both are removed, since songs no longer know about the synthesizer:

- `midi.applySnapshot(snapshot)` -> `midi.modify([snapshotToModification(snapshot)])`
- `midi.preloadSynth(synth)` -> `synth.preload(midi.getUsedProgramsAndKeys(synth.soundBankManager, 0))`

#### Read-only values

Everything that is read from the events is now read-only, for example `duration`, `tempoChanges`, `lyrics`,
`firstNoteOn`, `keyRange` and `portChannelOffsetMap`, and `name`, `port` and `channels` of a {@link MIDITrack}.
Change the events instead and call {@link BasicMIDI.flush}. `loop` and `bankOffset` can still be set.

#### portChannelOffsetMap

It now follows the port numbers and not the order in which the ports appear. A file with the ports 0 and 2 plays on the
channels 0-15 and 32-47 (before: 0-15 and 16-31). {@link BasicMIDI.midiChannelCount} tells how many channels a song needs.

#### writeRMIDI

- It no longer changes the song.
- Without `correctBankOffset`, a song now keeps its own bank offset if you don't give one (before: 0).

#### getUsedProgramsAndKeys

The velocities are now the ones the synthesizer plays, with the velocity sense of the channel.

### MIDITrack

`addEvents` and `pushEvents` now take a list:

- `track.pushEvents(a, b)` -> `track.pushEvents([a, b])`
- `track.addEvents(index, a, b)` -> `track.addEvents(index, [a, b])`

### Analyzed messages

The types are now in the {@link AnalyzedMessage} namespace and have shorter names:

- `AnalyzedMIDIMessage` -> `AnalyzedMessage.Any`
- `AnalyzedParameter` -> `AnalyzedMessage.Parameter`
- `AnalyzedSysExMessage` -> `AnalyzedMessage.SysEx`
- `GSReverbParameterMessage` -> `AnalyzedMessage.GSReverbParam`, and the other effects in the same way
- `GlobalMIDIParameterMessage` -> `AnalyzedMessage.GlobalMIDIParam`
- `ChannelMIDIParameterMessage` -> `AnalyzedMessage.ChannelMIDIParam`
- `ChannelDrumSetupMessage` -> `AnalyzedMessage.ChannelDrumSetup`
- `MapDrumSetupMessage` -> `AnalyzedMessage.MapDrumSetup`

Some results have changed too:

- Messages to a part have `part` instead of `channel`, because they reach the part whatever channel it receives.
- `User Drum Setup` has `key` instead of `midiNote`.
- `Map Drum Setup` also has the `system`.
- An unknown System Exclusive is `Other With Data` with its bytes (before: `Other`).

### MIDIUtils

All the `set...` functions are replaced with one, {@link MIDIUtils.fromAnalyzedMessage}. It takes the same object that
the analysis returns:

```ts
MIDIUtils.setGSReverbParameter(ticks, "level", 64);
```

changes into:

```ts
MIDIUtils.fromAnalyzedMessage(
    { type: "GS Reverb Param", parameter: "level", value: 64 },
    { ticks, preferredSystem: "gs" }
);
```

It always returns a list of messages.

- `MIDIUtils.deviceControlMessage(ticks, ...)` -> `MIDIMessage.systemExclusive(ticks, MIDIUtils.deviceControl(...))`
- The default `drumPitchStep` is 1 semitone (before: 0.5).
- `MIDIMessage.nonRegisteredParameter` and `MIDIBuilder.nonRegisteredParameter` write controller 38 before controller 6.

### MIDIPatchTools

`fromFullMIDIString` is removed. `fromMIDIString` reads the part before the first space, so it can be used instead.

## SpessaSynthProcessor

The MIDI port is now an option and not a channel offset. An offset of 16 is port 1:

- `processMessage(message, 16, { time })` -> `processMessage(message, { time, port: 1 })`
- `processMessages(messages, 16, { time })` -> `processMessages(messages, { time, port: 1 })`
- `systemExclusive(syx, 16)` -> `systemExclusive(syx, { port: 1 })`

### Synthesizer Snapshot

Snapshots have new required fields. Only code that builds a snapshot by hand has to add them:

- `ChannelSnapshot`: `lookupPatch`, `activeToneMap`, `rxPort` and `controllerMatrix`
- the MIDI parameters of a channel: `pitchOffsetFine` and `toneMap0`
- `SynthesizerSnapshot`: `xgVariationPartChannel` and `xgInsertionPartChannels`

## SpessaSynthSequencer

- The `midiMessage` event has `port` instead of `channelOffset`.
- `songs` and `isFinished` are read-only. Use `loadNewSongList` to change the songs.
- `playbackRate` throws an error for 0, negative and infinite values. Use `pause()` to stop a song.

## BasicSoundBank

These methods now take a list, and the `...List` methods are removed:

- `bank.addPresets(a, b)`, `bank.addPresetList([a, b])` -> `bank.addPresets([a, b])`
- the same for `addInstruments`, `addSamples` and `addCustomCurves`
- `zone.addModulators(a, b)` -> `zone.addModulators([a, b])`

### ModulatorCurve

`evaluate` and `buildTables` are removed. Use a {@link CustomCurve} for a curve of your own. The points of a `CustomCurve`
are at 128 times the 7-bit value, so 127 is 16256 and not 16384.

## Utilities

- `SpessaSynthCoreUtils.ConsoleColors` -> `ConsoleColors`. The byte readers are no longer exported.
- `audioToWav()` -> `AudioFiles.writeWAV()`
- `wavToAudio()` -> `AudioFiles.readWAV()`

`MIDIUtils`, `MIDIPatchTools`, `DrumParameterUtils` and `SoundBankLoader` are no longer classes. The calls stay the same,
but they can't be used with `extends`, `new` or as a type.
