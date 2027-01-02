---
title: Editing songs
---

# Editing songs

There are two ways to change a song:

- {@link BasicMIDI.modify} changes what you hear: presets, volumes, effects, the key and so on. It knows how the
  messages of GM, GS and XG work together, so use it whenever it has an option for what you need.
- {@link MIDITrack.addEvents} and {@link MIDITrack.deleteEvent} change single messages.

Both change the song itself. Use {@link BasicMIDI.copyFrom} first to keep the original.

## Changing what you hear

`modify` takes a list of changes, each one with the tick it starts at. A change at tick 0 is for the whole song:

```ts
import { MIDIControllers } from "spessasynth_core";

midi.modify([
    {
        ticks: 0,
        change: {
            channels: new Map([
                // The first channel plays a violin with a volume of 100
                [
                    0,
                    {
                        patch: {
                            program: 40,
                            bankMSB: 0,
                            bankLSB: 0,
                            isGMGSDrum: false
                        },
                        controllers: new Map([
                            [MIDIControllers.mainVolume, 100]
                        ])
                    }
                ],
                // The second channel is removed
                [1, "clear"]
            ])
        }
    }
]);
```

There are three things you can do with an option:

- Leave it out. The song keeps its own messages.
- Set a value. It replaces the messages of the song and is written again after everything that would reset it, so it
  stays the same until the end.
- Use `"clear"`. The messages of the song are removed and the default value plays.

{@link ModifyMIDIOptions} lists all options.

### In the middle of a song

A change with a later tick starts there, and the song before it stays as it is:

```ts
// From tick 9600 on the whole song is quieter
midi.modify([{ ticks: 9600, change: { midiParams: { volume: 0.7 } } }]);
```

{@link BasicMIDI.secondsToMIDITicks} gives the tick for a time in seconds.

Some options are decided once for the whole song, so they only work at tick 0 and throw an error after it:

- every `"clear"`
- `keyShift` and `fineTune` of a channel. `midiParams.keyShift` works at every tick
- more or fewer whole semitones in `midiParams.fineTune` of a channel
- `midiParams.rxChannel` of a channel
- `midiParams.system` and `fallbackReset`

### Transposing without the drums

`keyShift` moves the notes of a channel. Drums would play other instruments, so leave their channels out:

```ts
import { type ChannelModification, MIDI_DRUM_CHANNEL } from "spessasynth_core";

const channels = new Map<number, ChannelModification>();
for (const channel of midi.usedParts)
    if (channel % 16 !== MIDI_DRUM_CHANNEL)
        channels.set(channel, { keyShift: 2 });
midi.modify([{ ticks: 0, change: { channels } }]);
```

This is enough for most songs. GS and XG songs can play drums on other channels too, and only for a part of the song.
A snapshot of the synthesizer finds them on its own:

```ts
import { snapshotToModification } from "spessasynth_core";

synth.setSystemParameter("keyShift", 2);
midi.modify([snapshotToModification(synth.getSnapshot())]);
```

### Writing the settings of the synthesizer

{@link snapshotToModification} turns everything that is locked or changed in the synthesizer into a change for the
song. This is how you save a song the way it sounds after the user has picked other presets or muted a channel.

## Changing single messages

{@link MIDIUtils.fromAnalyzedMessage} writes the messages for a parameter, so you don't need to know their bytes:

```ts
import { MIDIUtils } from "spessasynth_core";

const messages = MIDIUtils.fromAnalyzedMessage(
    { type: "GS Reverb Param", parameter: "macro", value: 4 },
    { ticks: 9600, preferredSystem: "gs" }
);
```

{@link MIDIUtils.analyzeSysEx} does the opposite. It tells what a System Exclusive message of a song sets.

The events of a track are sorted by their ticks, so add the messages before the first event that comes later:

```ts
const index = track.events.findIndex((e) => e.ticks > 9600);
track.addEvents(index, messages);
midi.flush();
```

> **Important**
>
> Call {@link BasicMIDI.flush} when you are done. It updates everything that is read from the events, like the
> duration, the loop, the lyrics and the ports. You can't set these values yourself, except for {@link BasicMIDI.loop}.
> `flush` and `modify` detect the loop again, so change it after them.

## Example

```ts title='edit_midi_file.ts'
--8<-- "edit_midi_file.ts"
```
