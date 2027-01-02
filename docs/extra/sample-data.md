---
title: Sample Data
---

# Sample Data

This page follows the data of a sample through `spessasynth_core`: what a {@link BasicSample} holds, what loading puts
into it, which formats play, and what each sound bank writer does with them.

## What a sample holds

A {@link BasicSample} holds one of these:

- **Raw data**, the data as a file stores it. It is either 16-bit points, as SoundFont 2 stores them, or a whole file,
  such as a WAV file, a FLAC stream or an Ogg Vorbis stream. Loading a bank gives the samples raw data, and so does
  {@link BasicSample.setRawData}.
- **New audio**, 32-bit floats set with {@link BasicSample.setAudioData}, such as edited audio.
- **No data**, after {@link BasicSample.releaseData} or when the bank was loaded without sample data.

Raw data is decoded to 32-bit floats when the sample plays or when {@link BasicSample.getAudioData} is called. The sample
keeps the decoded copy, so it is in one of these states:

| State                          | `getRawData()` | `isDecoded` | `getAudioData()`                     |
| ------------------------------ | -------------- | ----------- | ------------------------------------ |
| Raw data                       | The data       | No          | Decodes the data and keeps the copy  |
| Raw data with a decoded copy   | The data       | Yes         | The copy                             |
| Raw data that failed to decode | The data       | No          | Throws an error without trying again |
| New audio                      | `undefined`    | Yes         | The audio                            |
| No data                        | `undefined`    | No          | Throws an error                      |

- {@link BasicSample.releaseDecoded} drops the decoded copy, and the sample decodes again when it's needed. New audio is
  never dropped, since there's nothing to decode it from.
- A failure is logged once. The sample tries again only after it gets new data.
- {@link BasicSample.hasData} is false only for a sample without data.
- {@link BasicSample.sampleLength} is set together with the data, and it stays when the data is released.

The sample doesn't know the format of its data. {@link AudioFiles.getFormat} reads it from the headers, and each writer
decides what its own format can store.

```ts
const rawData = sample.getRawData();
const format = rawData ? AudioFiles.getFormat(rawData) : undefined;
```

> **Warning**
>
> Don't change raw data in place. Core reads the headers of an array only once, and the decoded copy stays as it was.
> Give {@link BasicSample.setRawData} a new array instead.

## Loading

Loading keeps the data as the file stores it:

- **SoundFont 2**: 16-bit points. The `sm24` chunk with the lower 8 bits of 24-bit samples is ignored.
  A ROM sample, whose audio is on a sound card and not in the file, becomes an ordinary silent sample of the same length.
- **SoundFont 3**: compressed samples keep their data, usually an Ogg Vorbis stream, and get their length from it. The
  other samples are 16-bit points.
- **SFe**: every sample keeps its container with the length that the file stores. A container that doesn't lie inside
  the `smpl` chunk becomes empty data with a length of 0.
- **DLS**: each `wave` list becomes a WAV file with the same chunks. The rate comes from its `fmt ` chunk and the length
  from the file.
- **SF2Pack**: the samples are decoded while loading, so they hold new audio.
- **Tracker modules**: the sound bank of a module holds 16-bit points.

Two {@link SoundBankLoadOptions} change that:

- `sampleData: false` loads the samples without data. They keep their parameters and their length.
- `copySampleData: false` makes the data a view into the loaded file, which then stays in memory as long as any sample
  does. DLS always copies.

Loading logs a warning for each sample with data that core can't play. SoundFont files also get one for a sample with a
rate of 0.

## Raw data types

The bank model is SFe, so raw data is one of three types, depending on whether SFe 4.0 lists its format (section 6.3)
and whether core can play it. Each {@link AudioFileFormat} belongs to one type.

| Type                     | Formats                                           | Data                                                                                                                                           | Plays          | Written to SFe                                                                          |
| ------------------------ | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | --------------------------------------------------------------------------------------- |
| SFe formats              | `u8`, `s16le`, `s24le`, `f32le`, `flac`, `vorbis` | 16-bit points, mono WAV files with 8, 16 or 24-bit integers or 32-bit floats, mono FLAC streams with 8, 16 or 24 bits, mono Ogg Vorbis streams | Yes            | Unchanged. 16-bit points become a 16-bit WAV file                                       |
| Other formats core plays | `alaw`, `s32le`, `f64le`                          | Mono WAV files with A-law, 32-bit integers or 64-bit floats                                                                                    | Yes            | Converted to the closest format SFe lists: A-law to 16-bit, the others to 32-bit floats |
| Unknown data             | `other`                                           | Anything else, such as WAV files in other formats (ADPCM, MP3), files with more than one channel, damaged files                                | No, as silence | Unchanged, as SFe allows for data that a writer can't decode                            |

- A WAV file may use `WAVE_FORMAT_EXTENSIBLE`. Its `SubFormat` decides the format then, and a file whose `fmt ` chunk is
  too short to hold it is damaged.
- A file with more than one channel is unknown data even when core could decode its format, because SFe plays it as
  silence.
- A-law becomes 16-bit without losing anything. 32-bit integers keep 24 bits as floats, and 64-bit floats keep the
  precision of 32-bit floats.
- A damaged FLAC or Ogg Vorbis stream plays the part that can be decoded, and the rest of the sample is silent.
- When core learns to decode a new format, such as ADPCM, that format moves from unknown data to the other formats core
  plays.

## Playing

A sample decodes its raw data the first time it plays, at the note-on, and keeps the decoded copy. The whole sample is
decoded at once. To do that work before playing, call {@link BasicSample.getAudioData} first. Ogg Vorbis can't be decoded
before {@link BasicSoundBank.ready} resolves.

{@link SynthProcessorOptions.decodedSampleBudget} limits the decoded data that the synthesizer keeps. Over it, the
samples played least recently drop their decoded copy and decode again when they play.

### Samples that play as silence

A sample that plays as silence starts no voice, but its zone still ends the other voices of its exclusive class
(SFe 4.0, section 6.3). That happens when:

- its data is unknown data,
- its data can't be decoded after all, such as an Ogg Vorbis stream that is damaged from the start,
- it has no data,
- it has fewer than 2 points,
- its sample rate is 0.

The writers keep the data of a sample that core can't decode like unknown data, as far as their format allows: SF3 and
SFe keep it unchanged, DLS keeps it if it can carry it, and SF2 gets silence. A sample without data gets silence
everywhere. What happens to a sample with a rate of 0 is under Lengths and rates.

## Writing

Each writer keeps what its format can store and converts the rest. `tests/soundbank/sample_formats_test.ts` checks
every row of this table.

- **unchanged**: the same bytes. A DLS wave keeps its `data` chunk and its format, and gets the rate of the sample,
  since DLS has no other place for it. A `WAVE_FORMAT_EXTENSIBLE` wave gets the plain `fmt ` chunk of its format.
- **16-bit**: 16-bit points in SF2 and SF3, a 16-bit WAV file in SFe and DLS.
- **32-bit float**: a WAV file of 32-bit floats.
- **silence**: one silent point, without a loop.

| Data                                       | Type                     | Plays | SF2       | SF3       | SFe          | DLS       |
| ------------------------------------------ | ------------------------ | ----- | --------- | --------- | ------------ | --------- |
| 16-bit points                              | SFe formats              | Yes   | unchanged | unchanged | 16-bit       | 16-bit    |
| Mono WAV, 8-bit                            | SFe formats              | Yes   | 16-bit    | 16-bit    | unchanged    | unchanged |
| Mono WAV, 16-bit                           | SFe formats              | Yes   | 16-bit    | 16-bit    | unchanged    | unchanged |
| Mono WAV, 24-bit                           | SFe formats              | Yes   | 16-bit    | 16-bit    | unchanged    | 16-bit    |
| Mono WAV, 32-bit float                     | SFe formats              | Yes   | 16-bit    | 16-bit    | unchanged    | 16-bit    |
| Mono FLAC                                  | SFe formats              | Yes   | 16-bit    | unchanged | unchanged    | 16-bit    |
| Mono Ogg Vorbis                            | SFe formats              | Yes   | 16-bit    | unchanged | unchanged    | 16-bit    |
| Mono WAV, A-law                            | Other formats core plays | Yes   | 16-bit    | unchanged | 16-bit       | unchanged |
| Mono WAV, 32-bit integer                   | Other formats core plays | Yes   | 16-bit    | 16-bit    | 32-bit float | 16-bit    |
| Mono WAV, 64-bit float                     | Other formats core plays | Yes   | 16-bit    | 16-bit    | 32-bit float | 16-bit    |
| WAV in another format, such as ADPCM       | Unknown data             | No    | silence   | unchanged | unchanged    | unchanged |
| WAV with two channels, 8 or 16-bit         | Unknown data             | No    | silence   | unchanged | unchanged    | unchanged |
| WAV with two channels, A-law               | Unknown data             | No    | silence   | unchanged | unchanged    | unchanged |
| WAV with two channels, other PCM or floats | Unknown data             | No    | silence   | unchanged | unchanged    | silence   |
| Ogg Vorbis or FLAC with two channels       | Unknown data             | No    | silence   | unchanged | unchanged    | silence   |
| Damaged file, or another kind such as MP3  | Unknown data             | No    | silence   | unchanged | unchanged    | silence   |
| New audio                                  |                          | Yes   | 16-bit    | 16-bit    | 32-bit float | 16-bit    |
| No data                                    |                          | No    | silence   | silence   | silence      | silence   |

- SF2 decodes everything to 16-bit, and gets silence for what core can't play.
- SF3 keeps compressed data and converts the rest like SF2.
- SFe keeps everything except the other formats core plays, which it converts.
- DLS keeps 8-bit, 16-bit and A-law data. It converts the other formats core plays to 16-bit, since the DLS 2.2
  oscillator plays only 8 and 16-bit PCM. A WAV file that core can't play is kept if DLS can carry it: 8 or 16-bit PCM
  with any number of channels, or any format that is neither PCM nor floats, such as A-law, ADPCM or MP3. Other
  programs may play those. The rest gets silence.
- Writing 24-bit, 32-bit or 64-bit data as 16-bit loses precision, 24-bit FLAC too.
  {@link BasicSoundBank.getSF2Losses} counts such samples, and the ones that SF2 gets as silence.

### Compressed data

{@link AudioFiles.isCompressed} tells if raw data is compressed: an Ogg Vorbis or FLAC stream, an A-law WAV file, or
unknown data, which may hold any kind of compression. SoundFont 3 files store compressed data unchanged and the rest as
16-bit points.

> **Warning**
>
> SoundFont 3 officially stores only Ogg Vorbis. FluidSynth 2.6 decodes the other compressed data with libsndfile, so it
> plays A-law, FLAC and some unknown data, such as ADPCM, with a warning that it isn't officially supported. Other
> programs may play only Ogg Vorbis. FluidSynth refuses the whole bank when it can't load a sample, such as one with two
> channels. To get Ogg Vorbis only, encode the A-law and FLAC samples too: skip only the samples whose format is
> `vorbis` or `other` in the loop of [Converting between formats](converting-between-formats.md).

### New audio in another format

New audio is written as 32-bit floats in SFe and as 16-bit elsewhere. To store it in another format, such as 24-bit,
give the sample a WAV file written with {@link AudioFiles.writeWAV} (see {@link BasicSample.setRawData}).

## Lengths and rates

- SFe stores the length of every sample. Audio beyond it is cut, and missing points are zeros, however many there are.
  Core decodes the whole sample, so a long length takes as much memory as a stream that long would. There is no limit
  on the length. If there isn't enough memory for it, the decoding fails and the sample plays as silence.
- SF2 stores 16-bit points, so the length is the number of points. Points past the end of the `smpl` chunk are zeros,
  as in SFe 4.0, section 9.3. Writing SF2 fills the missing points with zeros.
- A loop point past the end of a sample keeps its place. Writing SF2 stores it as it is, even past the end of the
  `smpl` chunk.
- SF3 and DLS don't store a length. Core reads it from the file: the `data` chunk of a WAV file, its `fact` chunk for
  formats such as MP3, the blocks of ADPCM, the header of a FLAC stream, or the packets of an Ogg Vorbis stream. A sample
  whose length core can't read has a length of 0.
- Since DLS stores no length, writing DLS fills the missing points with zeros too. A-law with missing points becomes
  16-bit there, since core can't encode A-law.
- SF3 keeps compressed data without its length, so a stream that SFe cuts plays in full there, and one with missing
  points plays only the points it has.
- SoundFont files store the rate in the sample header and ignore the rate inside a container. DLS stores it only in the
  `fmt ` chunk of the wave, so a wave that DLS keeps gets the rate of the sample there.
- A sample with a rate of 0 plays as silence. SF2 doesn't allow that rate, so SF2 and SF3 get silence with a rate of
  44100 Hz, while SFe and DLS keep its data and the rate of 0.
