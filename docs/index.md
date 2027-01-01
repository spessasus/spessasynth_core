---
title: Welcome to the spessasynth_core documentation!
---

# Welcome to the spessasynth_core documentation!

<p align='center'>
<img src='https://raw.githubusercontent.com/spessasus/SpessaSynth/refs/heads/master/src/website/spessasynth_logo_rounded.png' width='300' alt='SpessaSynth logo'>
</p>

You've reached the central documentation for the spessasynth_core library, a powerful SF2/DLS/MIDI TypeScript/JavaScript library.

_If you're looking for the SpessaSynth web app, it can be found [here](https://spessasus.github.io/SpessaSynth)._

> **DANGER**
>
> SpessaSynth below `4.4.0` is no longer supported!
> Please consider updating to get the best performance and latest features.
>
> A migration guide for 4.5.0 can be found [here](extra/4-5-migration-guide.md).

## Table of contents

### Getting Started

- [Getting started with `spessasynth_core`](getting-started/index.md)

### Main Classes

- {@link SpessaSynthProcessor} - Responsible for generating sound.
- {@link SpessaSynthSequencer} - Responsible for playing MIDI sequences.
- {@link SoundBankLoader} - Responsible for loading SF2, SF3 and DLS files.
- {@link BasicSoundBank} - Represents a sound bank with samples, which can be used by {@link SpessaSynthProcessor}.
- {@link BasicMIDI} - Represents a MIDI sequence, which can be used by {@link SpessaSynthSequencer}.
- {@link SongLoader} - Loads MIDI files and tracker modules as {@link BasicMIDI}.

### Other Useful API Docs

- [MIDI Implementation](extra/midi-implementation.md) - A MIDI Implementation chart for `spessasynth_core`'s
  synthesizer. This describes all the features of the synthesis engine.
- [Modulator Information](extra/modulator-information.md) - Information on `spessasynth_core`'s SF2 modulator implementation.
- [Generator Types](extra/generator-types.md) - All SF2 generators, with their limits and default values.
- [SFe Format](extra/sfe-format.md) - Using the SFe sound bank format in `spessasynth_core`, with a link to its
  specification.
- [Sample Data](extra/sample-data.md) - What a sample holds, how it's loaded and played, which formats play, and what
  each sound bank writer does with them.
- [Kinds Of Parameters](extra/kinds-of-parameters.md) - `spessasynth_core`'s parameters explained.
- {@link SpessaLog Console Output} - How to control `spessasynth_core`'s console output.
- {@link MIDIUtils MIDI Utilities} - Useful MIDI SysEx utilities.
- {@link MIDIBuilder Writing MIDI files} - How to create MIDI files from scratch.
- {@link AudioFiles Wave files} - How to write WAV files from PCM audio data and read them back.

### Extra Info

- [SF2 RMIDI Extension Specification](https://github.com/spessasus/sf2-rmidi-specification) - The specification for the
  SF2 RMIDI format that spessasynth supports.
- [Multi-Port files explained](extra/about-multi-port.md) - Explanation of the Multi-Port MIDI feature.
- [The DLS Conversion problem](extra/dls-conversion-problem.md) - The limits of converting between SF2 and DLS.
- [Converting between formats](extra/converting-between-formats.md) - How to convert between various file
  formats.
- [Contributing to `spessasynth_core`](extra/developer-docs.md)

> **Tip**
>
> If you encounter any errors in this documentation, please [**open an issue!**](https://github.com/spessasus/spessasynth_core/issues)
