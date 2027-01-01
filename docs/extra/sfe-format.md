---
title: SFe Format
---

# SFe Format

> **Note**
>
> SpessaSynth SFe (with a lowercase "e") is not SFE (with an uppercase "E") by the
> [SFE Team](https://sfe-team-was-taken.github.io/SFE/). Here, SFe always means the SpessaSynth format,
> and SFE only means the SFE Team's format. This is not an official specification of SFE.
>
> The two formats share a name and many ideas, and SpessaSynth SFe is heavily inspired by SFE. They are still
> different formats, so a bank made for one is not a valid bank for the other.
>
> SpessaSynth SFe grew out of
> [What SFe 4.0 should have been](https://github.com/spessasus/soundfont-proposals/blob/main/sfe4.md).

## The specification

The SFe 4.0 specification is no longer part of this documentation. It lives in its own repository,
[spessasynth_sfe](https://github.com/spessasus/spessasynth_sfe), together with the compliance test suite:

**[SpessaSynth SFe 4.0 specification](https://spessasus.github.io/spessasynth_sfe/spec.html)**

The section numbers below refer to that document.

## Using SFe in spessasynth_core

This section is informative and not part of the format.

> **Warning**
>
> At the time of writing, `spessasynth_core` is the only software that can read SFe files.
> Use SF2 or SF3 when other synthesizers need to load the bank.

- {@link SoundBankLoader.fromArrayBuffer} loads SFe files like any other bank. The loaded bank's
  {@link BasicSoundBank.type} is `"sfe"`.
- {@link BasicSoundBank.writeSFe} writes one, with {@link SFeWriteOptions}. Any bank can be written as SFe, no
  matter which format it was loaded from. The `rf64` option selects 64-bit chunk sizes, which are only needed for
  banks over 4 GB. It is off by default, and writing a larger bank without it throws an error.
- A sample keeps the data its file stores, and saving it as SFe writes it back unchanged. The exception is a WAV file
  in a format that SFe doesn't list but core can play (section 6.3): A-law becomes 16-bit, and 32-bit integers and
  64-bit floats become 32-bit floats. New audio ({@link BasicSample.setAudioData}) becomes 32-bit floats in SFe. For
  another format, give the sample a WAV file written with {@link AudioFiles.writeWAV} instead
  ({@link BasicSample.setRawData}). [Sample Data](sample-data.md) lists every format and what each writer does
  with it.
- A sample that core can't decode, such as one from a later version of the format, gets no voice, but its zone still
  ends the other voices of its exclusive class. Saving the bank as SFe or with {@link BasicSoundBank.writeSF3} writes it
  back unchanged, marked as compressed in SoundFont 3. That flag allows any kind of compression, so another player may
  be able to decode it. {@link BasicSoundBank.writeSF2} gets silence. DLS files keep the WAV files that they can carry,
  such as ADPCM, MP3 or stereo 8 and 16-bit PCM, and get silence for the rest. Such a sample from a SoundFont 3 or DLS file
  has a length of 0 if core can't read the length either, since only SFe stores it. Only data outside of the file is
  lost.
- A zone that is ignored because of the required flag of an unknown generator (section 7.1) isn't loaded, so saving the
  bank drops it. Its instrument or preset stays, even without zones.
- Banks of the SFE Team's format (the form type `sfen`) are read as SoundFont 2. Files made for the first drafts of SFe
  4.0 used that form type too, and they are rejected.
- The generators are listed in [Generator Types](generator-types.md), {@link GeneratorTypes} and
  {@link GeneratorLimits}.
- {@link BasicSoundBank.getSF2Losses} counts what a bank would lose when written as SoundFont 2.
- Core holds a voice for 30 ms before a note off ends it and for 70 ms before its exclusive class ends it (section
  8.1.6). It reads the envelope generators once, as that section allows.
- The bank model is SFe, so a SoundFont 2 file is read into it as section 9.2 describes, and written back as
  section 9.1 describes. Core always loads SoundFont 2 files in the extended compatibility mode of section 9.3 and has
  no SoundFont 2 compatibility mode. So every rule of the specification about playing a bank applies to them, as
  section 9.3 says. That includes the three rules that section 7.1 gives for SFe files only: the zero time rule,
  `sampleModes` as an enumeration and the wider `fineTune` and `exclusiveClass` ranges.
- A loop point before the start of a SoundFont 2 sample becomes 0 when the file is loaded, as in a conversion. Section
  9.3 keeps it before the start for playing, but core uses one bank for playing and saving, and SFe can't store it.
- The custom curves are in {@link BasicSoundBank.customCurves}, as {@link CustomCurve}s. A {@link ModulatorSource}
  uses one through its `curve`, so editing a curve with {@link CustomCurve.setPoints} changes every modulator using it.

```ts
const bank = SoundBankLoader.fromArrayBuffer(input);
const sfe = bank.writeSFe();
```
