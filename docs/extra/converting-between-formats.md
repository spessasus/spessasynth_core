---
title: Converting between various file formats
---

# Converting between various file formats

This guide demonstrates how to convert various file formats using `spessasynth_core`.
Whether you're working with SoundFont files (SF2, SF3),
Downloadable Sounds (DLS), or MIDI-related formats (RMI, MIDI), these examples will help you perform conversions.

> **Important**
>
> In the examples, the input file binary is an `ArrayBuffer` named `input`,
> and the output file binary is named `output`.
> All the classes used are imported from `spessasynth_core` like this:
>
> ```ts
> import {
>     AudioFiles,
>     BasicMIDI,
>     BasicSoundBank,
>     SongLoader,
>     SoundBankLoader
> } from "spessasynth_core";
> ```

## SF2 To SF3

> **Note**
>
> `encodeVorbis` stands for your own function that encodes 32-bit float audio into an Ogg Vorbis stream, such as a
> WebAssembly build of libvorbis. Core doesn't include one. SF3 allows other kinds of compression too. Core also plays
> FLAC and A-law, and the loop below keeps them as they are, since they are compressed already. Only Ogg Vorbis is
> official in SF3, so [Sample Data](sample-data.md) says which programs play the rest and how to encode them too.

```ts
const sfont = SoundBankLoader.fromArrayBuffer(input);
for (const sample of sfont.samples) {
    // Compressed samples are kept as they are, FLAC and A-law too, and an encoder can't use a rate of 0.
    // A sample with fewer than 2 points plays as silence anyway
    if (
        AudioFiles.isCompressed(sample.getRawData()) ||
        sample.sampleRate === 0 ||
        sample.sampleLength < 2
    )
        continue;
    try {
        sample.setRawData(
            await encodeVorbis(sample.getAudioData(), sample.sampleRate),
            sample.sampleLength
        );
    } catch (error) {
        // The sample stays as it is
        console.warn(`Failed to compress ${sample.name}:`, error);
    }
}
const output = sfont.writeSF3();
```

> **Tip**
>
> {@link BasicSample.getAudioData} returns the sample's own data. Pass a copy (`.slice()`) if your encoder transfers
> the array to a worker. If your encoder doesn't support a sample rate, resample the audio first. Then pass the new
> length to `setRawData` and set the new rate and loop points. The length must not be longer than the stream, and a
> libvorbis stream holds every point it was given.

## SF3 To SF2

```ts
// writeSF2 decodes every sample, and compressed data needs the decoder
await BasicSoundBank.ready;
const sfont = SoundBankLoader.fromArrayBuffer(input);
const output = sfont.writeSF2();
```

## SF2 To SFe

```ts
const sfont = SoundBankLoader.fromArrayBuffer(input);
const output = sfont.writeSFe();
```

> **Note**
>
> The bank model is SFe, so an SF2 file is converted when it is loaded (see
> [section 9.2 of the SFe specification](https://spessasus.github.io/spessasynth_sfe/spec.html#92-conversion-from-soundfont-2)) and converted back when it is
> written as SF2 ([section 9.1](https://spessasus.github.io/spessasynth_sfe/spec.html#91-conversion-to-soundfont-2)). An SF2 file that is loaded and written
> again changes once, and nothing after that. An attenuation value (SF2 stores 2.5 times the centibels) may change by
> one unit. A send of the default form with a file amount above 200 comes back as 200. A `sampleModes` of 4 comes back
> as 1, and any other value outside 0 to 3 as 0.
>
> A bank that is written as SF2 and loaded again changes too. The amount of a send of the default form becomes a
> multiple of 5 and at most 1000, so 503 becomes 505. The amount of a mod wheel vibrato that follows the Modulation
> Depth Range becomes a multiple of 32, limited to -32736 to 32736. A mod wheel vibrato without the range and with an
> amount from -1023 to 1023 comes back with the range and 32 times the amount. What section 9.1 drops is gone, unless
> the bank was written without `DMOD`, because loading then gives the whole list of section 7.3 back. An alternating
> loop (`sampleModes` 4) comes back as a forward loop. Use
> {@link BasicSoundBank.getSF2Losses} to see what a bank loses when written as SF2.

## DLS To SF2

```ts
const sfont = SoundBankLoader.fromArrayBuffer(input);
const output = sfont.writeSF2();
```

## SF2 To DLS

Make sure to read about [the DLS conversion problem](dls-conversion-problem.md).

```ts
const sfont = SoundBankLoader.fromArrayBuffer(input);
const output = sfont.writeDLS();
```

## RMI To MIDI

```ts
const rmid = SongLoader.fromArrayBuffer(input);
const output = rmid.writeMIDI();
```

## RMI To SF2/SF3

```ts
const rmid = SongLoader.fromArrayBuffer(input);
if (!rmid.embeddedSoundBank) {
    throw new Error("This RMI file does not contain a sound bank!");
}
const sfont = SoundBankLoader.fromArrayBuffer(rmid.embeddedSoundBank);
// SF3 keeps the compressed samples, A-law too, and SF2 decodes them
const output = sfont.samples.some((s) =>
    AudioFiles.isCompressed(s.getRawData())
)
    ? sfont.writeSF3()
    : sfont.writeSF2();
```

## SF2/DLS + MIDI To RMI

This uses two inputs, `input1` for MIDI and `input2` for the sound bank.

```ts
const mid = SongLoader.fromArrayBuffer(input1);
const sfont = SoundBankLoader.fromArrayBuffer(input2);
// Compress the samples and use writeSF3 to save space (see SF2 To SF3)
const sfontBinary = sfont.writeSF2();
const output = mid.writeRMIDI(sfontBinary, {
    soundBank: sfont,
    // Adjust this if necessary
    bankOffset: 0,
    // All the values below are examples, showing how to copy MIDI data to the RMI file
    metadata: {
        name: mid.getName(),
        copyright: mid.getExtraMetadata().join("\n"),
        engineer: sfont.soundBankInfo.engineer
    },
    // Recommended for self-contained files
    correctBankOffset: true
});
```

### With only a few presets

An RMI file doesn't have to contain every preset of its song. It can have a few special ones, and the rest plays with the
sound bank of the player. For example, the bank below has its own presets in bank 1, and the song selects bank 1 for them
and bank 0 for the normal GM presets:

```ts
const mid = SongLoader.fromArrayBuffer(input1);
const sfont = SoundBankLoader.fromArrayBuffer(input2);
const output = mid.writeRMIDI(sfont.writeSF2(), {
    soundBank: sfont,
    // The song selects the right banks already
    correctBankOffset: false
});
```

`correctBankOffset` has to be off here. It makes the song use only the presets of the embedded bank, so every preset that
isn't in there would be replaced with one that is.

Without the correction, the song keeps the bank offset it was loaded with ({@link BasicMIDI.bankOffset}), which is 0 for
MIDI files. Set `bankOffset` to write another one.

## Tracker module (MOD/XM/S3M/IT) To RMI

`SongLoader` loads tracker modules as MIDI files with an embedded sound bank. The bank is written as SFe, since SF2 can't store
the gain modulators that keep the level of resonant filters.

```ts
const mid = SongLoader.fromArrayBuffer(input);
const output = mid.writeRMIDI(mid.embeddedSoundBank!, {
    // The presets of the converted sound bank are already in the right banks
    correctBankOffset: false
});
```

## DLS RMI To SF2 RMI

```ts
const dlsRMID = SongLoader.fromArrayBuffer(input);
if (!dlsRMID.embeddedSoundBank) {
    throw new Error("This RMI file does not contain a sound bank!");
}
const sfont = SoundBankLoader.fromArrayBuffer(dlsRMID.embeddedSoundBank);
const sfontBinary = sfont.writeSF2();
// The existing RMIDI metadata is kept. Only the provided fields get overwritten
const output = dlsRMID.writeRMIDI(sfontBinary, {
    soundBank: sfont,
    metadata: {
        engineer: sfont.soundBankInfo.engineer,
        // Either use the embedded date or today
        creationDate: dlsRMID.getRMIDInfo("creationDate") ?? new Date()
    },
    // The file selects the right banks already, so it stays as it is and keeps its bank offset
    correctBankOffset: false
});
```
