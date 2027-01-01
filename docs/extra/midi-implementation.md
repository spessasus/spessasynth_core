---
title: MIDI Implementation
---

# MIDI Implementation

This page describes what messages {@link SpessaSynthProcessor} can receive.
The supported standards are:

- MIDI 1.0 Protocol
- General MIDI Level 1
- General MIDI Level 2
- Roland GS
- Yamaha XG

> **Tip**
>
> [Here is a useful resource about the MIDI standard. It's in Japanese, but all the PDFs are in English.](https://amei.or.jp/midistandardcommittee/RP&CAj.html)

## Supported MIDI Messages

Below is the list of supported MIDI messages.

| Message           | Supported? | Notes                                                                                                                   |
| ----------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------- |
| Note On           | ✔️         | [More info](#overlapping-notes)                                                                                         |
| Note Off          | ✔️         | Does not support note off velocity (Per SF2 specification) [More info](#overlapping-notes)                              |
| Poly Pressure     | ✔️         | Recognized, but no default behavior (Per SF2 specification). It has to be defined with modulators or System Exclusives. |
| Controller Change | ✔️         | [More info](#default-supported-controllers)                                                                             |
| Program Change    | ✔️         | More info: {@link MIDIPatch}                                                                                            |
| Channel Pressure  | ✔️         | Recognized, but no default behavior. It has to be defined with modulators or System Exclusives.                         |
| Pitch Wheel       | ✔️         | Controlled by Pitch Wheel Range. [More info](#per-note-pitch-wheel).                                                    |
| System Exclusive  | ✔️         | [More info](#system-exclusives)                                                                                         |
| Time Code         | ❌         | Not Applicable                                                                                                          |
| Song Position     | ❌         | Not Applicable                                                                                                          |
| Song Select       | ❌         | Not Applicable                                                                                                          |
| Tune Request      | ❌         | Not Applicable                                                                                                          |
| MIDI Clock        | ❌         | Not Applicable                                                                                                          |
| MIDI Start        | ❌         | Not Applicable                                                                                                          |
| MIDI Continue     | ❌         | Not Applicable                                                                                                          |
| MIDI Stop         | ❌         | Not Applicable                                                                                                          |
| Active Sense      | ❌         | Not Applicable                                                                                                          |
| System Reset      | ✔️         | This message can only be received via live MIDI input, as 0xFF in MIDI files means a meta message.                      |

### Per-Note Pitch Wheel

As of 4.1.0 SpessaSynth supports per-note Pitch Wheel as a part of the MIDI 2.0 specification.
Per-note mode is activated through the API and deactivated on channel or system reset.

> **Note**
>
> This is API-only, there are no MIDI messages that allow for changing it for now.

## Controllers

### Default Supported Controllers

Below is the list of controllers supported by default.

> **Note**
>
> Any MIDI CC may affect synthesis through modulators,
> but the controllers below have built-in behavior or default modulators.

Legend for the "Type" column:

- SF2 - Support for this controller is provided by an SF2 default modulator, can be disabled via DMOD.
- Extended - Support for this controller is provided by a non-SF2 default modulator, can be disabled via DMOD.
- Engine - Support for this controller is provided with a custom behavior, _cannot_ be disabled via DMOD.

> **Note**
>
> For exact values of the modulators, see [default modulators](modulator-information.md#default-modulators)

| CC#                  | Controller Name                     | Type     | Behavior                                                                                                                                                                                                           |
| -------------------- | ----------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0                    | Bank Select                         | Engine   | Changes the bank number that is used in Program Change. More info: {@link MIDIPatch}                                                                                                                               |
| 1                    | Modulation Wheel                    | SF2      | Controls the vibrato for the given patch. Its depth follows RPN 5 through the Modulation Depth Range source.                                                                                                       |
| 5                    | Portamento Time                     | Engine   | Controls the portamento time. [More info](#portamento-implementation)                                                                                                                                              |
| 6                    | Data Entry MSB                      | Engine   | Sets the selected RPN or NRPN to the given value. Upper 7 bits. [More info](#parameter-numbers)                                                                                                                    |
| 7                    | Main Volume                         | SF2      | Changes the channel's volume.                                                                                                                                                                                      |
| 10                   | Pan                                 | SF2      | Controls the channel's stereo pan.                                                                                                                                                                                 |
| 11                   | Expression                          | SF2      | Changes the channel's volume, similarly to Main Volume, but independent of it.                                                                                                                                     |
| 32                   | Bank Select LSB                     | Engine   | Changes the bank number that is used in Program Change. More info: {@link MIDIPatch}                                                                                                                               |
| 33 - 63 excluding 38 | Controller LSB values               | Engine   | Stored, but without an effect. They do not change CC 1 - 31, and a modulator can not use them as sources (SoundFont 2 section 8.2.1).                                                                              |
| 38                   | Data Entry LSB                      | Engine   | Sets the selected RPN to the given value. Lower 7 bits. Only the SoundFont2 and AWE32 NRPNs use it. [More info](#parameter-numbers)                                                                                |
| 64                   | Sustain Pedal                       | Engine   | Holds the Note Off messages until the pedal is off, then stops them all at once.                                                                                                                                   |
| 65                   | Portamento On/Off                   | Engine   | Controls if the portamento is enabled or not. [More info](#portamento-implementation)                                                                                                                              |
| 67                   | Soft Pedal                          | Extended | Lowers the low-pass filter cutoff frequency.                                                                                                                                                                       |
| 71                   | Filter Resonance                    | Extended | Controls the filter resonance of the given patch.                                                                                                                                                                  |
| 72                   | Release Time                        | Extended | Controls the release time for the given patch.                                                                                                                                                                     |
| 73                   | Attack Time                         | Extended | Controls the attack time for the given patch.                                                                                                                                                                      |
| 74                   | Brightness                          | Extended | Controls the brightness (lowpass frequency) of the given patch.                                                                                                                                                    |
| 75                   | Decay time                          | Extended | Controls the decay time for the given patch.                                                                                                                                                                       |
| 84                   | Portamento Control                  | Engine   | Sets the key the next note glides from. Forces portamento once, even if portamento is off. The key persists across channel reset, but a pending forced glide is cancelled. [More info](#portamento-implementation) |
| 91                   | Reverb Depth                        | SF2      | Controls the reverb effect send for the given channel. [More info](https://spessasus.github.io/spessasynth_sfe/spec.html#102-effects-send-amounts)                                                                 |
| 93                   | Chorus Depth                        | SF2      | Controls the chorus effect for the given channel. [More info](https://spessasus.github.io/spessasynth_sfe/spec.html#102-effects-send-amounts)                                                                      |
| 94                   | Variation Depth                     | Extended | In GS mode, it controls the delay effect for the given channel.[^1] [More info](https://spessasus.github.io/spessasynth_sfe/spec.html#73-default-modulators)                                                       |
| 98                   | Non-Registered Parameter Number LSB | Engine   | Selects the LSB of the Non-Registered Parameter Number. [More info](#supported-non-registered-parameters)                                                                                                          |
| 99                   | Non-Registered Parameter Number MSB | Engine   | Selects the MSB of the Non-Registered Parameter Number. [More info](#supported-non-registered-parameters)                                                                                                          |
| 100                  | Registered Parameter Number LSB     | Engine   | Selects the LSB of the Registered Parameter Number. [More info](#supported-registered-parameters)                                                                                                                  |
| 101                  | Registered Parameter Number MSB     | Engine   | Selects the MSB of the Registered Parameter Number. [More info](#supported-registered-parameters)                                                                                                                  |
| 120                  | All Sound Off                       | Engine   | Immediately terminates all active voices, disregarding their release time.                                                                                                                                         |
| 121                  | Reset All Controllers               | Engine   | Resets controllers to their default values according to the [RP-15 recommended practice.](https://amei.or.jp/midistandardcommittee/Recommended_Practice/e/rp15.pdf)                                                |
| 123                  | All Notes Off                       | Engine   | Stops all notes, respecting their release time.                                                                                                                                                                    |
| 124 or 125           | Omni mode On/Off                    | Engine   | Stops all notes, respecting their release time.                                                                                                                                                                    |
| 126 or 127           | Poly/Mono Mode On/Off               | Engine   | Setting the corresponding controller to any value acts as All Notes Off, then switches the Poly mode on or off. [More info](#polymono-implementation)                                                              |

[^1]: In XG mode it controls the variation send level instead (only when variation connection is set to "system").

### Default Controller Values

> **Important**
>
> "Reset All Controllers" (CC#121) is implemented according
> to [RP-15 recommended practice.](https://amei.or.jp/midistandardcommittee/Recommended_Practice/e/rp15.pdf)

Below are all the controller values which are not zero when the controllers are reset.

| CC Number | Name                                | Reset Value                              |
| --------- | ----------------------------------- | ---------------------------------------- |
| 0         | Bank Select                         | 121 when the synthesizer is in GM2 mode. |
| 7         | Main Volume                         | 100                                      |
| 8         | Balance                             | 64                                       |
| 10        | Pan                                 | 64                                       |
| 11        | Expression                          | 127                                      |
| 71        | Timbre Harmonic Content             | 64                                       |
| 72        | Release Time                        | 64                                       |
| 73        | Attack Time                         | 64                                       |
| 74        | Brightness                          | 64                                       |
| 75        | Decay Time                          | 64                                       |
| 76        | Vibrato Rate                        | 64                                       |
| 77        | Vibrato Depth                       | 64                                       |
| 78        | Vibrato Delay                       | 64                                       |
| 81        | General Purpose Controller 6        | 64                                       |
| 83        | General Purpose Controller 8        | 64                                       |
| 91        | Reverb Send                         | 40                                       |
| 98        | Non-Registered Parameter Number LSB | 127 (NULL)                               |
| 99        | Non-Registered Parameter Number MSB | 127 (NULL)                               |
| 100       | Registered Parameter Number LSB     | 127 (NULL)                               |
| 101       | Registered Parameter Number MSB     | 127 (NULL)                               |

### Parameter Numbers

#### Supported Registered Parameters

Below is the list of currently implemented Registered Parameters.

| RPN MSB | RPN LSB | Name                     | Explanation                                                                                                         | Default                      |
| ------- | ------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| 0       | 0       | Pitch Wheel Range        | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.pitchWheelRange `pitchWheelRange`}                      | 2 semitones                  |
| 0       | 1       | Channel Fine Tuning      | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.fineTune `fineTune`}                                    | 0 cents                      |
| 0       | 2       | Channel Coarse Tuning    | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.keyShift `keyShift`}                                    | 0 keys                       |
| 0       | 5       | Channel Modulation Depth | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.modulationDepth `modulationDepth`}                      | Default SF2 depth (50 cents) |
| 127     | 127     | Reset parameters         | Resets the selected RPN/NRPN to NULL (unspecified state). All data entries in this state are recognized as ignored. | N.A.                         |

Drum channels ignore the fine and the coarse tuning. The exception is XG, where the coarse tuning (and so XG NOTE SHIFT and GS PITCH KEY SHIFT) is played as a pitch shift of that many semitones, without moving the key number.

#### Supported Non-Registered Parameters

Below is the list of currently implemented Non-Registered Parameters.
Their value is the Data Entry MSB (CC#6). The Data Entry LSB (CC#38) has no effect on them, like on the Sound Canvas.

rr: Drum MIDI note number (0 - 127)

| NRPN MSB | NRPN LSB | Name                 | Explanation                                                                                                                       | Default                                                    |
| -------- | -------- | -------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 0x01     | 0x08     | Vibrato Rate         | Alias to MIDI CC#76. (Vibrato Rate) Also see [custom vibrato.](#custom-vibrato)                                                   | 64                                                         |
| 0x01     | 0x09     | Vibrato Depth        | Alias to MIDI CC#77. (Vibrato Depth) Also see [custom vibrato.](#custom-vibrato)                                                  | 64                                                         |
| 0x01     | 0x0A     | Vibrato Delay        | Alias to MIDI CC#78. (Vibrato Delay) Also see [custom vibrato.](#custom-vibrato)                                                  | 64                                                         |
| 0x01     | 0x20     | TVF Filter Cutoff    | Alias to MIDI CC#74. (Brightness)                                                                                                 | 64                                                         |
| 0x01     | 0x21     | TVF Filter Resonance | Alias to MIDI CC#71. (Filter resonance)                                                                                           | 64                                                         |
| 0x01     | 0x63     | EG Attack Time       | Alias to MIDI CC#73. (Attack Time)                                                                                                | 64                                                         |
| 0x01     | 0x64     | EG Decay Time        | Alias to MIDI CC#75. (Decay Time)                                                                                                 | 64                                                         |
| 0x01     | 0x66     | EG Release Time      | Alias to MIDI CC#72. (Release Time)                                                                                               | 64                                                         |
| 0x18     | rr       | Drum Pitch           | Controls the pitch of the drum instrument. [More info](#drum-pitch-coarse-implementation)                                         | 0                                                          |
| 0x19     | rr       | Drum Pitch Fine      | Controls the pitch of the drum instrument in cents (XG only)                                                                      | 0                                                          |
| 0x1A     | rr       | Drum Level           | Controls how loud the drum instrument is.                                                                                         | 120 (normal)                                               |
| 0x1C     | rr       | Drum Pan             | Controls the absolute pan position of the drum instrument. 0 is random. 64 leaves the channel pan unchanged (additive of channel) | 64 (no override)                                           |
| 0x1D     | rr       | Drum Reverb          | Controls the reverb level of the drum instrument. (multiplicative of channel)                                                     | 0 for kick drums, otherwise 127.                           |
| 0x1E     | rr       | Drum Chorus          | Controls the chorus level of the drum instrument. (multiplicative of channel)                                                     | 0, or on XG reset: 0 for kick drums, otherwise 127.        |
| 0x1F     | rr       | Drum Variation       | Controls the variation level of the drum instrument.[^2] (multiplicative of channel)                                              | 0 (none), or on XG reset: 0 for kick drums, otherwise 127. |

[^2]: This controls the delay level in GS/GM mode. In XG mode, it controls the variation send level (only when variation connection is set to "system").

##### Custom Vibrato

> **Note**
>
> This only applies when the {@link GlobalSystemParameter.customVibrato} is enabled.

The NRPN vibrato messages have special behavior.
On synth start and reset it is disabled.
Any value other than 64 received for any of the states activates it with the default settings:

- depth = 50 cents
- rate = 8 Hz
- delay = 0.6s

After which any changes received through the NRPN (including the one that triggered it) are processed.

Calculation for the specific NRPN parameters are as follows (value is the data entry MSB value from 0 to 127):

- Rate: `Hz = (value / 64) * 8`
- Depth: `cents = value / 2`
- Delay: `seconds = value / 64 / 3`

> **Note**
>
> Custom vibrato NRPNs are ignored when the channel's controller matrix is active
> (for example after GS `*CONTROL` or XG controller-depth messages),
> when {@link ChannelSystemParameter.nrpnParamLock} is set,
> and when the data value is 64 (which leaves the vibrato off).

This behavior has existed since the beginning of this program as a way to enhance Touhou Project MIDI files,
the original target of SpessaSynth.

**It is disabled for any channel that has CC#1 (Mod Wheel) set to anything other than 0.**
This can be useful as setting CC#1 to something like 1 (which is usually imperceptible),
will disable the extra vibrato for this channel when it is globally enabled.

##### SoundFont2 NRPN

As of 3.26.15, SpessaSynth supports the standard SF2 NRPN implementation,
as defined in Section 9.6 of the SoundFont2.04 specification.

The value is applied when the Data Entry MSB (CC#6) arrives, together with the last Data Entry LSB (CC#38) that was sent.
So the LSB has to come first: CC#99, CC#98, CC#38, CC#6.

##### AWE32 NRPN Compatibility Layer

As of 3.26.11, SpessaSynth supports emulation of the AWE32 NRPN generator modification.
The implementation is similar to FluidSynth's emulation,
as it has been tested and found relatively accurate to the sound cards.
Here are some useful resources about this:

- [AWE32 Frequently Asked Questions](http://archive.gamedev.net/archive/reference/articles/article445.html)
- [AWE32 Developer's Information Pack](https://github.com/user-attachments/files/15757220/adip301.pdf)
- [S. Christian Collins's AWE32 MIDI Conversion Repository](https://github.com/mrbumpy409/AWE32-midi-conversions)
- [S. Christian Collins's AWE32 NRPN Filter Tests](https://github.com/mrbumpy409/SoundFont-Spec-Test/tree/main/NRPN%20test%20-%20filter)
- [FluidSynth AWE32 NRPN implementation](https://www.fluidsynth.org/wiki/FluidFeatures#nrpn-control-change-implementation-chart)

There are a few differences from FluidSynth's implementation:

- LSB 16 overrides the `fineTune` generator instead of emitting a pitch-wheel event.
- Effect generators get overridden directly rather than passing through the modulator.
- Filter cutoff and Q have been tuned slightly differently.

## Supported Bank Selection Systems

See {@link MIDIPatch} for more information.
The full selection algorithm is in section 11.2 of the [SFe specification](https://spessasus.github.io/spessasynth_sfe/spec.html#112-preset-selection).

### GM

General MIDI (Level 1).

Bank Select (CC#0 and CC#32) and NRPN are ignored, as the General MIDI specification asks.
GM2, GS and XG receive them. GS and XG System Exclusives are still received, like on every Sound Canvas
and XG device it was checked on. The bank parameters of a part System Exclusive
(GS TONE NUMBER and TONE MAP NUMBER, XG BANK SELECT MSB and LSB) are written directly in GM too.
A program change uses the bank the channel already has, like the Yamaha devices.
Everything else works like GS.

> **Note**
>
> Limits, where the devices differ from each other and the model follows one of them (verified on hardware):
>
> - The hardware does this with per-part receive switches: GM System On turns off Rx.BANK SELECT and Rx.NRPN
>   (XG: Rcv BANK SELECT and Rcv NRPN) on every part, the other resets turn them on, and GS and XG System Exclusives
>   can set them per part in any mode. The switches are not modeled, their messages are ignored, so a GM file
>   that turns them back on for a part still has its bank selects and NRPN ignored there.
> - On the SC-8850 and SC-VA a TONE NUMBER message doesn't change the bank a later program change uses.
>   Here it does, like on the SC-88, SC-88Pro and SC-55mkII.
> - In GM, a program change on a Roland device plays the capital tone (bank 0).
>   Here it keeps the stored bank, like on the Yamaha devices.
> - GM2 System On turns NRPN off on the SC-8850 and SC-VA. Here it stays on, like on the Yamaha devices.
> - GS exit is ignored by the SC-55, SC-55mkII, SC-8850 and SC-VA. Here it is a GS reset, like on the SC-88 and SC-88Pro.
> - The original SC-55 is not modeled: versions 1.00 to 1.21 keep receiving bank selects and NRPN in GM mode,
>   version 2.00 keeps receiving bank selects, and every version ignores CC#32 in every mode.

> **Note**
>
> The MIDI editor turns a GM file into a GS one, where bank selects and NRPN that GM ignored are received,
> so such a file can sound different after it was edited. The RMIDI writer also turns GM into GS.
> It corrects the bank selects, but the NRPN that GM ignored are received there too.

### GS

Roland GS, default.

Bank MSB processed directly, LSB is ignored, unless a direct match is found.
System Exclusive messages can be used to turn a channel into a drum channel.

### GM2

General MIDI Level 2.

Bank LSB and MSB are processed.
Default bank MSB is 121 instead of 0.
Channel 10 starts with bank MSB 120 and turns melodic with bank MSB 121.
Bank MSB 120 (GM2 drums) or 127 (XG drums) turns a channel into a drum channel
(126 SFX drums only match by direct preset match).
Drums will be selected according to the [XG Validity Test](#xg-validity-test)

### XG

Yamaha XG.

Bank LSB and MSB are processed.
Bank MSB 120 or 127 turns a channel into a drum channel
(126 SFX drums only match by direct preset match, except on channel 10 which cannot become melodic:
there a bank MSB of 126 without a direct match falls back to drums, and any bank MSB other than 120, 126 and 127 is ignored).
Drums will be selected according to the [XG Validity Test](#xg-validity-test)

#### XG Validity Test

Each sound bank is validated for XG compatibility.
That is, contains only allowed program numbers in the XG standard for the drum presets.
This is done because some sound bank set the bank MSB of 127 for Roland MT presets.

If a sound bank fails to meet that check, the synthesizer prefers any available XG drums first,
then any drum preset, falling back to the first preset if no drums exist.
In practice this means the GM/GS drum presets will be used instead when they exist.

## System Exclusives

Below is the list of currently implemented System Exclusive messages.
The synthesizer reads them through {@link MIDIUtils.analyzeSysEx}, so the analyzer recognizes exactly these.

General rules:

- A message whose device ID is neither `7F` nor the synthesizer's {@link GlobalSystemParameter.deviceID `deviceID`}
  is ignored (the default `-1` accepts every device ID).
- A GS or XG message needs its whole address and first data byte (all 7-bit), or it is ignored.
  A parameter that takes more than one data byte needs all of them. GS data ends at the checksum,
  the last 7-bit byte before `F7` (or before the next `F0` when a file leaves `F7` out).
  A checksum above `7F` ends the data by itself.
- The effect messages are skipped while their effect is locked, the drum setup messages while
  {@link GlobalSystemParameter.drumLock `drumLock`} is on and the User Drum Set messages while
  {@link GlobalSystemParameter.userDrumLock `userDrumLock`} is on.
  Global and channel MIDI parameters follow their own locks. Display data and names always go through.

Jump to the links:

- [Roland GS](#roland-gs)
- [Yamaha XG](#yamaha-xg)
- [Decoded, not played](#decoded-not-played)
- [Universal MIDI System Exclusive](#universal-midi-system-exclusive)
- [Other](#other)

### Roland GS

SpessaSynth has great support for the GS standard, including effects.
Below are the supported Roland GS messages.

#### Display Data

All Roland messages with model ID `45` (Sound Canvas display, including the SC-8850 160x64 display) are recognized, whatever their address.
A {@link SynthesizerEvent.displayMessage `displayMessage`} event will be emitted with the System Exclusive data.

#### System Parameters

These are global parameters, affecting the entire synthesizer.

| Name                           | Description                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SYSTEM MODE SET (SC-88+ Reset) | Resets the synthesizer and sets the Global MIDI Parameter {@link GlobalMIDIParameter.system `system`} to `gs`. Value `00` (`Single Module Mode`) and `01` (`Double Module Mode`) are accepted, any other value is ignored. Both modes have 32 parts and the mode set doesn't change the channel count, create the channels for block B with {@link SpessaSynthProcessor.createMIDIChannel}. |
| CHANNEL MSG RX PORT            | Address `00 01 bb`: part `bb` (its high nibble the port in the sender's group of 4 ports, its low nibble the GS part number) listens to port `vv` (`0-3`) of the group, its Rx. channel moves to the same channel number there. Other values are ignored. A locked Rx. channel keeps the port too, and resets restore it. Measured on hardware.                                             |

> Rx. CHANNEL, RX PORT and the XG RECEIVE CHANNEL NUMBER change which channel a part receives. The parts of the library that follow them are listed in [What follows Rx](about-multi-port.md#what-follows-rx).

#### Patch Common Parameters

These are global parameters, affecting the entire synthesizer.

##### System

| Name             | Description                                                                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MASTER TUNE      | Sets the Global MIDI Parameter {@link GlobalMIDIParameter.fineTune `fineTune`}.                                                                                  |
| MASTER VOLUME    | Sets the Global MIDI Parameter {@link GlobalMIDIParameter.volume `volume`}.                                                                                      |
| MASTER KEY-SHIFT | Sets the Global MIDI Parameter {@link GlobalMIDIParameter.keyShift `keyShift`}.                                                                                  |
| MASTER PAN       | Sets the Global MIDI Parameter {@link GlobalMIDIParameter.pan `pan`}. Data `0` is hard left like `1`.                                                            |
| MODE SET         | GS Reset. Resets the synthesizer and sets the Global MIDI Parameter {@link GlobalMIDIParameter.system `system`} to `gs`. Value `7F` (GS exit) is a GS reset too. |
| PATCH NAME       | A {@link SynthesizerEvent.displayMessage `displayMessage`} event is always emitted with the System Exclusive data, whatever the locks. The name is not decoded.  |

##### Reverb

| Name                        | Description                                                                                                                                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| REVERB MACRO                | Sets all Reverb Processor parameters to a predefined value. All GS macros are supported. Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf), page 81. Macro 8 is [Spessa 1](#reverb-1). |
| REVERB CHARACTER            | Sets the Reverb Processor property {@link GSReverbProcessor.character `character`}. Character 8 is [Spessa 1](#reverb-1).                                                                                                      |
| REVERB PRE-LPF              | Sets the Reverb Processor property {@link GSReverbProcessor.preLowpass `preLowpass`}.                                                                                                                                          |
| REVERB LEVEL                | Sets the Reverb Processor property {@link GSReverbProcessor.level `level`}.                                                                                                                                                    |
| REVERB TIME                 | Sets the Reverb Processor property {@link GSReverbProcessor.time `time`}.                                                                                                                                                      |
| REVERB DELAY FEEDBACK       | Sets the Reverb Processor property {@link GSReverbProcessor.delayFeedback `delayFeedback`}.                                                                                                                                    |
| REVERB PREDELAY TIME        | Sets the Reverb Processor property {@link GSReverbProcessor.preDelayTime `preDelayTime`}.                                                                                                                                      |
| REVERB SEND LEVEL TO CHORUS | Listed in the SC-55 manual only. Read as the ignored parameter `reverbSendToChorus`, the synthesizer has no such send.                                                                                                         |

##### Chorus

| Name                        | Description                                                                                                                                                                                  |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CHORUS MACRO                | Sets all Chorus Processor parameters to a predefined value. All GS macros are supported. Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf), page 83. |
| CHORUS PRE-LPF              | Sets the Chorus Processor property {@link GSChorusProcessor.preLowpass `preLowpass`}.                                                                                                        |
| CHORUS LEVEL                | Sets the Chorus Processor property {@link GSChorusProcessor.level `level`}.                                                                                                                  |
| CHORUS FEEDBACK             | Sets the Chorus Processor property {@link GSChorusProcessor.feedback `feedback`}.                                                                                                            |
| CHORUS DELAY                | Sets the Chorus Processor property {@link GSChorusProcessor.delay `delay`}.                                                                                                                  |
| CHORUS RATE                 | Sets the Chorus Processor property {@link GSChorusProcessor.rate `rate`}.                                                                                                                    |
| CHORUS DEPTH                | Sets the Chorus Processor property {@link GSChorusProcessor.depth `depth`}.                                                                                                                  |
| CHORUS SEND LEVEL TO REVERB | Sets the Chorus Processor property {@link GSChorusProcessor.sendLevelToReverb `sendLevelToReverb`}.                                                                                          |
| CHORUS SEND LEVEL TO DELAY  | Sets the Chorus Processor property {@link GSChorusProcessor.sendLevelToDelay `sendLevelToDelay`}.                                                                                            |

##### Delay

| Name                       | Description                                                                                                                                                                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DELAY MACRO                | Sets all Delay Processor parameters to a predefined value. All GS macros are supported. Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf), page 85. |
| DELAY PRE-LPF              | Sets the Delay Processor property {@link GSDelayProcessor.preLowpass `preLowpass`}.                                                                                                         |
| DELAY TIME CENTER          | Sets the Delay Processor property {@link GSDelayProcessor.timeCenter `timeCenter`}.                                                                                                         |
| DELAY TIME RATIO LEFT      | Sets the Delay Processor property {@link GSDelayProcessor.timeRatioLeft `timeRatioLeft`}.                                                                                                   |
| DELAY TIME RATIO RIGHT     | Sets the Delay Processor property {@link GSDelayProcessor.timeRatioRight `timeRatioRight`}.                                                                                                 |
| DELAY LEVEL CENTER         | Sets the Delay Processor property {@link GSDelayProcessor.levelCenter `levelCenter`}.                                                                                                       |
| DELAY LEVEL LEFT           | Sets the Delay Processor property {@link GSDelayProcessor.levelLeft `levelLeft`}.                                                                                                           |
| DELAY LEVEL RIGHT          | Sets the Delay Processor property {@link GSDelayProcessor.levelRight `levelRight`}.                                                                                                         |
| DELAY LEVEL                | Sets the Delay Processor property {@link GSDelayProcessor.level `level`}.                                                                                                                   |
| DELAY FEEDBACK             | Sets the Delay Processor property {@link GSDelayProcessor.feedback `feedback`}.                                                                                                             |
| DELAY SEND LEVEL TO REVERB | Sets the Delay Processor property {@link GSDelayProcessor.sendLevelToReverb `sendLevelToReverb`}.                                                                                           |

##### Equalizer

| Name         | Description                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------- |
| EQ LOW FREQ  | Sets the Equalizer Processor property {@link GSEqualizerProcessor.lowFrequency `lowFrequency`}.   |
| EQ LOW GAIN  | Sets the Equalizer Processor property {@link GSEqualizerProcessor.lowGain `lowGain`}.             |
| EQ HIGH FREQ | Sets the Equalizer Processor property {@link GSEqualizerProcessor.highFrequency `highFrequency`}. |
| EQ HIGH GAIN | Sets the Equalizer Processor property {@link GSEqualizerProcessor.highGain `highGain`}.           |

##### EFX

| Name                     | Description                                                                                                                                                                |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EFX TYPE                 | Sets the type of the insertion effect. See [supported insertion effects](#currently-implemented-insertion-effects).                                                        |
| EFX PARAMETER 1-20       | Sets the parameters of the insertion effect.                                                                                                                               |
| EFX SEND LEVEL TO REVERB | Sets the amount of signal sent from the insertion effect to the reverb effect.                                                                                             |
| EFX SEND LEVEL TO CHORUS | Sets the amount of signal sent from the insertion effect to the chorus effect.                                                                                             |
| EFX SEND LEVEL TO DELAY  | Sets the amount of signal sent from the insertion effect to the delay effect.                                                                                              |
| EFX CONTROL SOURCE 1/2   | Sets the controller that modulates the type's controlled parameters: control change 1-95, channel aftertouch or pitch bend. Only the parts with EFX assigned control them. |
| EFX CONTROL DEPTH 1/2    | Sets how far the control sources move their parameters, -100% to +100% of the full range.                                                                                  |
| EFX SEND EQ SWITCH       | Routes the insertion effect output through the equalizer (any value but `0`, the default) or straight to the output (`0`). A type change turns it back on.                 |

#### Patch Part Parameters

Part (channel) parameters set a specific parameter for a specific channel.

> **Warning**
>
> GS can refer up to 32 channels from each pair of ports A/B, `0x40` reaches the parts of the port the message arrives on
> and `0x50` ("BLOCK B") the other port of the pair. From ports C and D (positions 2 and 3 of each group of 4 ports)
> `0x50` messages are ignored. XG part numbers and Rcv CHANNEL count from the group of 4 ports (`group * 64 + n`).
>
> Parts above the current channel count are discarded. To avoid this, add more channels to the synthesizer.

| Name                              | Description                                                                                                                                                                                                                                                                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TONE NUMBER                       | Bank MSB and Program Change in one message. The bank is written in GM mode too. With one data byte only the bank is set.                                                                                                                                                                                                            |
| Rx. CHANNEL                       | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.rxChannel `rxChannel`} to a channel on the port the part receives (its RX PORT). `10` and above is OFF.                                                                                                                                                                 |
| MONO/POLY MODE                    | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.polyMode `polyMode`}. See [poly/mono implementation](#polymono-implementation).                                                                                                                                                                                         |
| ASSIGN MODE                       | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.assignMode `assignMode`}.                                                                                                                                                                                                                                               |
| USE FOR RHYTHM PART               | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.drumMap `drumMap`} and turns any channel into a drum channel if the value is not `0`.[^3]                                                                                                                                                                               |
| PITCH KEY SHIFT                   | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.keyShift `keyShift`}.                                                                                                                                                                                                                                                   |
| PITCH OFFSET FINE                 | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.pitchOffsetFine `pitchOffsetFine`}, in Hz from -12 to 12 in steps of 0.1. Drum parts ignore it.                                                                                                                                                                         |
| PART LEVEL                        | Aliased to MIDI CC#7 (Main Volume).                                                                                                                                                                                                                                                                                                 |
| VELOCITY SENSE DEPTH              | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.velocitySenseDepth `velocitySenseDepth`}.                                                                                                                                                                                                                               |
| VELOCITY SENSE OFFSET             | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.velocitySenseOffset `velocitySenseOffset`}.                                                                                                                                                                                                                             |
| PART PANPOT                       | Aliased to MIDI CC#10 (Pan), except value `0` enables random pan for every new voice on that channel.                                                                                                                                                                                                                               |
| CC1 CONTROLLER NUMBER             | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.cc1 `cc1`}.                                                                                                                                                                                                                                                             |
| CC2 CONTROLLER NUMBER             | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.cc2 `cc2`}.                                                                                                                                                                                                                                                             |
| CHORUS SEND LEVEL                 | Aliased to MIDI CC#93 (Chorus Depth).                                                                                                                                                                                                                                                                                               |
| REVERB SEND LEVEL                 | Aliased to MIDI CC#91 (Reverb Depth).                                                                                                                                                                                                                                                                                               |
| PITCH FINE TUNE                   | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.fineTune `fineTune`}.                                                                                                                                                                                                                                                   |
| DELAY SEND LEVEL                  | Aliased to MIDI CC#94 (Variation Depth).                                                                                                                                                                                                                                                                                            |
| TONE MODIFY1 (Vibrato rate)       | Aliased to MIDI CC#76 (Vibrato Rate).                                                                                                                                                                                                                                                                                               |
| TONE MODIFY2 (Vibrato depth)      | Aliased to MIDI CC#77 (Vibrato Depth).                                                                                                                                                                                                                                                                                              |
| TONE MODIFY3 (TVF Cutoff Freq)    | Aliased to MIDI CC#74 (Brightness).                                                                                                                                                                                                                                                                                                 |
| TONE MODIFY4 (TVF Resonance)      | Aliased to MIDI CC#71 (Filter Resonance).                                                                                                                                                                                                                                                                                           |
| TONE MODIFY5 (TVF&TVA Env.attack) | Aliased to MIDI CC#73 (Attack Time).                                                                                                                                                                                                                                                                                                |
| TONE MODIFY6 (TVF&TVA Env.decay)  | Aliased to MIDI CC#75 (Decay Time).                                                                                                                                                                                                                                                                                                 |
| TONE MODIFY7 (TVA Env.release)    | Aliased to MIDI CC#72 (Release Time).                                                                                                                                                                                                                                                                                               |
| TONE MODIFY8 (Vibrato delay)      | Aliased to MIDI CC#78 (Vibrato Delay).                                                                                                                                                                                                                                                                                              |
| SCALE TUNING                      | Treated like MTS octave tuning, tunes an octave in cents. Tuning is repeated for all octaves.                                                                                                                                                                                                                                       |
| \* CONTROL                        | See [Patch Part Parameters (Controllers)](#patch-part-parameters-controllers) for more details.                                                                                                                                                                                                                                     |
| TONE MAP NUMBER                   | Aliased to MIDI CC#32 (Bank Select LSB), but written in GM mode too.                                                                                                                                                                                                                                                                |
| TONE MAP-0 NUMBER                 | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.toneMap0 `toneMap0`}, the map bank LSB 0 selects on a melodic part in GS and GM. The part's next program change puts it in effect, like CC#32. The MIDI resets keep the map in effect and drop a value no program change used. Drum parts and a locked CC#32 ignore it. |
| EQ ON/OFF                         | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.eqEnabled `eqEnabled`}.                                                                                                                                                                                                                                                 |
| PART EFX ASSIGN                   | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.efxAssign `efxAssign`}.                                                                                                                                                                                                                                                 |

[^3]: Unlike with Sound Canvases, there's no limit to drum channels the synthesizer can have. The Drum Map number is stored in Channel MIDI Parameter {@link ChannelMIDIParameter.drumMap `drumMap`}, the same value that XG PART MODE sets. In GS and GM, every message resets the bank MSB to 0 and selects program 0, also one that repeats the value. The bank LSB (tone map) stays. In XG and GM2 the message acts as XG PART MODE.

#### Patch Part Parameters (Controllers)

All of them are supported! At least, in theory.
These define how a controller affects the sound.
See page 198 of the SC-88Pro Manual.
This is implemented as a controller matrix stage that scales each cell onto the range from the manual and applies
amplitude linearly. The changes apply to sounding notes too. [More info](#controller-matrix)

There are two special cases that are directly aliased to Channel MIDI Parameters:

- MOD LFO1 PITCH DEPTH - Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.modulationDepth `modulationDepth`} to about 5 times the value in cents, so the default 10 is 50 cents. It is stored like RPN 5 with the 14-bit value `v = round(6.4 * value)`.
- BEND PITCH CONTROL - Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.pitchWheelRange `pitchWheelRange`}, from 0 to 24. A value below the center sets the range to 0, so the wheel does nothing.

#### Drum Setup Parameters

The following messages tune individual drum instruments.
A drum instrument is defined as a single MIDI key in the drum preset.
These search for a matching drum channel with the correct `drumMap` Channel MIDI Parameter.

| Name                | Description                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DRUM MAP NAME       | A {@link SynthesizerEvent.displayMessage `displayMessage`} event is always emitted with the System Exclusive data, whatever the locks. The name is not decoded. |
| PLAY NOTE NUMBER    | Relative pitch tuning of the instrument. [More info](#drum-pitch-coarse-implementation)                                                                         |
| LEVEL               | The drum's loudness. Normalized against 120 as `gain = (data / 120) ^ 2`.                                                                                       |
| ASSIGN GROUP NUMBER | This overrides the `exclusiveClass` generator, defining custom exclusive notes.                                                                                 |
| PANPOT              | Pan position of the instrument, except value `0` enables random panning for every note. Value `64` leaves the channel pan unchanged (additive of channel).      |
| REVERB SEND LEVEL   | Reverb send level of the instrument. (multiplicative of channel)                                                                                                |
| CHORUS SEND LEVEL   | Chorus send level of the instrument. (multiplicative of channel)                                                                                                |
| Rx. NOTE OFF        | Enabling this (as it is disabled by default) forces the drum instrument to immediately terminate when it receives a Note Off.                                   |
| Rx. NOTE ON         | Disabling this prevents the drum instrument from receiving Note On events.                                                                                      |
| DELAY SEND LEVEL    | Delay send level of the instrument. (multiplicative of channel)                                                                                                 |

#### User Drum set

The following messages create a custom drum set, by setting which key from which drum set is bound to a specific key in the user drum set.
Then the parameters above may also be applied to the key.
Changes to a set are heard only after the next program change that selects it, like on the Sound Canvas VA.
The two sets are the presets of programs 64 and 65 (bank MSB 0, bank LSB 0). A request for program 64 or 65 on a GM or GS
drum channel finds them with any bank MSB and any bank LSB except 1, like the Sound Canvas: the SC-55 map (bank LSB 1)
has no user drum sets, the other maps do. They are never found in XG and GM2. A drum preset of a sound bank at the same
program hides the user drum set.
They are only listed once a sound bank with presets is loaded.

| Name                   | Description                                                                                                                                                | Parameter Name     |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| USER DRUM MAP NAME     | Exactly the same behavior as DRUM MAP NAME. Only sets 1 and 2 (`21 00 kk`, `21 10 kk`).                                                                    | N.A.               |
| PLAY NOTE NUMBER       | Relative pitch tuning of the instrument. [More info](#drum-pitch-coarse-implementation)                                                                    | `pitchCoarse`      |
| LEVEL                  | The drum's loudness. Normalized against 120 as `gain = (data / 120) ^ 2`.                                                                                  | `level`            |
| ASSIGN GROUP NUMBER    | This overrides the `exclusiveClass` generator, defining custom exclusive notes.                                                                            | `assignGroup`      |
| PANPOT                 | Pan position of the instrument, except value `0` enables random panning for every note. Value `64` leaves the channel pan unchanged (additive of channel). | `pan`              |
| REVERB SEND LEVEL      | Reverb send level of the instrument. (multiplicative of channel)                                                                                           | `reverbSend`       |
| CHORUS SEND LEVEL      | Chorus send level of the instrument. (multiplicative of channel)                                                                                           | `chorusSend`       |
| Rx. NOTE OFF           | Enabling this (as it is disabled by default) forces the drum instrument to immediately terminate when it receives a Note Off.                              | `rxNoteOff`        |
| Rx. NOTE ON            | Disabling this prevents the drum instrument from receiving Note On events.                                                                                 | `rxNoteOn`         |
| DELAY SEND LEVEL       | Delay send level of the instrument. (multiplicative of channel)                                                                                            | `variationSend`    |
| SOURCE DRUM SET# (MAP) | Bank LSB number of the source drum set for this key. (GS map)                                                                                              | `sourceDrumSet`    |
| (PG#: Program number)  | The program number of the source drum set for this key.                                                                                                    | `program`          |
| SOURCE NOTE NUMBER     | The MIDI note number of the source drum set for this key.                                                                                                  | `sourceNoteNumber` |

#### Bulk Dump

Bulk dump messages set many parameters in one message.
Sound Canvases send them when asked for a dump, and some files contain them in place of program changes and controllers.

SpessaSynth reads each packet on its own as the real time messages above that it stands for, with the same results from
the same port, so the packets may arrive over several ticks.
The bank and program of a part come after the other parameters of the packet, so the part mode is set before the kit or
tone is selected. Layout and values were verified on 88emu.

| Block                         | Address                | Description                                                                                                                                                          |
| ----------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SYSTEM/PATCH (with EXTENSION) | `48 xx xx`, `58 xx xx` | Master tune, volume, key shift and pan, the patch name, reverb, chorus and delay, EQ, EFX and the 16 part records, including the controllers and the part extension. |
| DRUM SETUP                    | `49 xx xx`             | The drum setup parameters of both drum maps, including the map names.                                                                                                |
| USER DRUM SET                 | `29 xx xx`             | The User Drum Set parameters, see below.                                                                                                                             |

`4x` is group A (the `40` and `41` messages) and `58` is group B (the block B messages `50`, which reach the
other port of the pair A/B). Group B leaves out the common block and the EFX and EQ header, as the synthesizer has one
set of them. Group B DRUM SETUP (`59 xx xx`) is not supported: the drum maps have no port, so its `51` messages would
edit the maps of every port, and a full dump would overwrite the group A maps with the group B ones.
The voice reserve (PARTIAL RESERVE, SC-55 and SC-55mkII only) and the undocumented bytes of the dump are left out too.
Only the single message `40 01 10` decodes the voice reserve (see [Decoded, not played](#decoded-not-played)).
The checksum isn't checked, like in the real time messages. It only marks the end of the data.
A packet that holds only such bytes, cuts a parameter of more than one byte (such as the bank and program of a part) or
holds a value the real time message would ignore is ignored as a whole.
A part's TONE MAP NUMBER in the extension acts like CC 32: it is used at the part's next program change.
SETUP (`08 xx xx`), USER TONE (`28 xx xx`), USER EFX (`2A xx xx`), USER PATCH (`2B xx xx`) and the SC-8850 groups C and
D (`68` to `79`) are not supported.

User Drum Set packets (`29 dp kk`, set `d`, packet `p`) carry one byte per key, starting at key `kk` (real units always send `00`).
Packets `0` to `A` set the parameters in the table above in order, except packet `6`, which holds both Rx flags:
bit 0 is Rx NOTE OFF, bit 4 is Rx NOTE ON, and bit 3 is ignored. Packet `B` is the 12 character name of the set,
which emits a {@link SynthesizerEvent.displayMessage `displayMessage`} event like USER DRUM MAP NAME.
The checksum of a packet isn't checked either.

### Yamaha XG

SpessaSynth has great support for the XG standard, including effect routing.
Below are the supported Yamaha XG System Exclusive messages.

#### System parameters

These are global parameters, affecting the entire synthesizer.

| Name                | Description                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| MASTER TUNE         | Sets the Global MIDI Parameter {@link GlobalMIDIParameter.fineTune `fineTune`}.                                |
| MASTER VOLUME       | Sets the Global MIDI Parameter {@link GlobalMIDIParameter.volume `volume`}.                                    |
| MASTER ATTENUATOR   | Sets the Global MIDI Parameter {@link GlobalMIDIParameter.volume `volume`} with an inverted value.             |
| MASTER TRANSPOSE    | Sets the Global MIDI Parameter {@link GlobalMIDIParameter.keyShift `keyShift`}                                 |
| XG SYSTEM ON        | Resets the synthesizer and sets the Global MIDI Parameter {@link GlobalMIDIParameter.system `system`} to `xg`. |
| ALL PARAMETER RESET | Resets the synthesizer and sets the Global MIDI Parameter {@link GlobalMIDIParameter.system `system`} to `xg`. |

#### Reverb, chorus, and variation block (EFFECT 1)

All reverb, chorus, and variation parameter addresses are recognized.
Selecting an unimplemented reverb or chorus type silences the block (NO EFFECT),
while an unimplemented variation type falls back to the "THRU" processor.
See [currently implemented XG effects](#currently-implemented-xg-effects).

Variation can act like a system effect (reverb, chorus), being global with sends for each channel,
or like an insertion effect, routing all audio of a single channel through it.

| Name                      | Description                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| REVERB TYPE               | Sets the reverb block type. Unknown types are silent (NO EFFECT).                                                                                                                                |
| REVERB PARAMETER 1-16     | Type-specific reverb parameters.                                                                                                                                                                 |
| REVERB RETURN             | Output level of the reverb block. `0` is silence, `64` is normal, `127` is double volume.                                                                                                        |
| REVERB PAN                | Stereo panning of the reverb block. `1` is hard left, `64` is center, `127` is hard right.                                                                                                       |
| CHORUS TYPE               | Sets the chorus block type. Unknown types are silent (NO EFFECT).                                                                                                                                |
| CHORUS PARAMETER 1-16     | Type-specific chorus parameters.                                                                                                                                                                 |
| CHORUS RETURN             | Output level of the chorus block. `0` is silence, `64` is normal, `127` is double volume.                                                                                                        |
| CHORUS PAN                | Stereo panning of the chorus block. `1` is hard left, `64` is center, `127` is hard right.                                                                                                       |
| SEND CHORUS TO REVERB     | Amount of chorus output sent to the reverb block. Heard even at chorus return `0`.                                                                                                               |
| VARIATION TYPE            | Sets the variation block type. Unknown types pass dry (THRU).                                                                                                                                    |
| VARIATION PARAMETER 1-10  | Type-specific variation parameters, two-byte.                                                                                                                                                    |
| VARIATION PARAMETER 11-16 | Type-specific variation parameters, single-byte.                                                                                                                                                 |
| VARIATION RETURN          | Output level of the variation block. `0` is silence, `64` is normal, `127` is double volume. Ignored in insertion mode.                                                                          |
| VARIATION PAN             | Stereo panning of the variation block. `1` is hard left, `64` is center, `127` is hard right. Ignored in insertion mode.                                                                         |
| SEND VARIATION TO REVERB  | Amount of variation output sent to the reverb block.                                                                                                                                             |
| SEND VARIATION TO CHORUS  | Amount of variation output sent to the chorus block.                                                                                                                                             |
| VARIATION CONNECTION      | `0: INSERTION` routes a single part through the block (like EFFECT 2), `1: SYSTEM` feeds it via sends like reverb and chorus. Only the lowest bit is read, so `02` is insertion and `7F` system. |
| VARIATION PART            | The part (channel) routed through the block in insertion mode. `127` (OFF) disables the block. Ignored in system mode.                                                                           |

The `MW`/`BEND`/`CAT`/`AC1`/`AC2` VARIATION CONTROL DEPTHs are not recognized.

#### Insertion effect (EFFECT 2)

Currently, there are four insertion blocks (`n` is the insertion effect number), each routing a single part straight through the effect.

Unknown types use THRU.

| Name                            | Description                                                                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| INSERTION EFFECT TYPE           | Sets the insertion block type.                                                                                                  |
| INSERTION EFFECT PARAMETER 1-16 | Type-specific parameters. Parameters 1-10 use the single-byte form, or the two-byte form when the value needs the upper 7 bits. |
| INSERTION EFFECT PART           | The part (channel) routed through the block. `127` (OFF) disables the block.                                                    |

The `MW`/`BEND`/`CAT`/`AC1`/`AC2` INSERTION CONTROL DEPTHs are not recognized.

#### Part Setup

Part (channel) parameters set a specific parameter for a specific channel.

> **Warning**
>
> XG part (channel) number may range from 0 to 63.
>
> Parts above the current channel count are discarded. To avoid this, add more channels to the synthesizer.

| Name                           | Description                                                                                                                                                                                                              |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| BANK SELECT MSB                | Aliased to MIDI CC#0 (Bank Select), but written in GM mode too.                                                                                                                                                          |
| BANK SELECT LSB                | Aliased to MIDI CC#32 (Bank Select LSB), but written in GM mode too.                                                                                                                                                     |
| PROGRAM CHANGE                 | Same as a MIDI Program Change on that part's channel.                                                                                                                                                                    |
| RECEIVE CHANNEL NUMBER         | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.rxChannel `rxChannel`}. The channel is counted from the first port of the group of 4 ports the message arrives on, `00-3F`. `7F` is OFF, `40-7E` is ignored. |
| POLY/MONO MODE                 | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.polyMode `polyMode`}. See [poly/mono implementation](#polymono-implementation).                                                                              |
| SAME NOTE NUMBER KEY ON ASSIGN | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.assignMode `assignMode`}.                                                                                                                                    |
| PART MODE                      | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.drumMap `drumMap`} and turns any channel into a drum channel if the value is not `0`.[^4]                                                                    |
| NOTE SHIFT                     | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.keyShift `keyShift`}.                                                                                                                                        |
| VOLUME                         | Aliased to MIDI CC#7 (Main Volume).                                                                                                                                                                                      |
| VELOCITY SENSE DEPTH           | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.velocitySenseDepth `velocitySenseDepth`}.                                                                                                                    |
| VELOCITY SENSE OFFSET          | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.velocitySenseOffset `velocitySenseOffset`}.                                                                                                                  |
| PAN                            | Aliased to MIDI CC#10 (Pan), except value `0` enables random pan for every new voice on that channel.                                                                                                                    |
| DRY LEVEL                      | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.dryLevel `dryLevel`}.                                                                                                                                        |
| CHORUS                         | Aliased to MIDI CC#93 (Chorus Depth).                                                                                                                                                                                    |
| REVERB                         | Aliased to MIDI CC#91 (Reverb Depth).                                                                                                                                                                                    |
| VARIATION                      | Aliased to MIDI CC#94 (Variation Depth).                                                                                                                                                                                 |
| VIBRATO RATE                   | Aliased to MIDI CC#76 (Vibrato Rate).                                                                                                                                                                                    |
| VIBRATO DEPTH                  | Aliased to MIDI CC#77 (Vibrato Depth).                                                                                                                                                                                   |
| VIBRATO DELAY                  | Aliased to MIDI CC#78 (Vibrato Delay).                                                                                                                                                                                   |
| FILTER CUTOFF                  | Aliased to MIDI CC#74 (Brightness).                                                                                                                                                                                      |
| FILTER RESONANCE               | Aliased to MIDI CC#71 (Filter Resonance).                                                                                                                                                                                |
| EG ATTACK TIME                 | Aliased to MIDI CC#73 (Attack Time).                                                                                                                                                                                     |
| EG DECAY TIME                  | Aliased to MIDI CC#75 (Decay Time).                                                                                                                                                                                      |
| EG RELEASE TIME                | Aliased to MIDI CC#72 (Release Time).                                                                                                                                                                                    |
| AC1 CONTROLLER NUMBER          | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.cc1 `cc1`}.                                                                                                                                                  |
| AC2 CONTROLLER NUMBER          | Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.cc2 `cc2`}.                                                                                                                                                  |
| PORTAMENTO SWITCH              | Aliased to MIDI CC#65 (Portamento On/Off), as a switch. Data `1` is ON (CC 127), anything else is OFF (CC 0).                                                                                                            |
| PORTAMENTO TIME                | Aliased to MIDI CC#5 (Portamento Time).                                                                                                                                                                                  |

[^4]: In XG, the conventional drum channel (9 within each 16-channel group) cannot be switched back to melodic mode. Switching to drums re-initializes the kit, resetting the program to 0, while switching back to melodic keeps the program. When switching to drums, a channel whose bank MSB is already 120 or 127 keeps it and selects nothing, unless it was not a drum channel before, then it selects program 0. USE FOR RHYTHM PART sets the same value and acts the same way in XG and GM2, and so does PART MODE in GS. In GM both act like USE FOR RHYTHM PART in GS. After a system reset the value is 0, except on channel 10 where it is 2 in XG and 1 otherwise.

#### Patch Part Controller Depths

All of them are supported! At least, in theory (excluding HPF which is marked as `(NOT USED)`)
These define how a controller affects the sound.
Examples:

- MW PITCH CONTROL
- MW FILTER CONTROL
- PAT AMPLITUDE CONTROL
- AC2 LFO AMOD DEPTH

See pages 42 and 43 of the XG specification.
This is implemented as a controller matrix stage that scales each cell onto the range from the manual and applies
amplitude in decibels. The LFO depths drive the vibrato LFO.
[More info](#controller-matrix)

There are two special cases that are directly aliased to Channel MIDI Parameters:

- MW LFO PMOD DEPTH - Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.modulationDepth `modulationDepth`} to about 5 times the value in cents, at most 200, so the default 10 is 50 cents. It is stored like RPN 5 with the 14-bit value `v = round(6.4 * min(value, 40))`.
- BEND PITCH CONTROL - Sets the Channel MIDI Parameter {@link ChannelMIDIParameter.pitchWheelRange `pitchWheelRange`}, from 0 to 24. A value below the center sets the range to 0, so the wheel does nothing.

#### Drum Setup

The following messages tune individual drum instruments.
A drum instrument is defined as a single MIDI key in the drum preset.

Edits are applied to every channel whose PART MODE matches the drum setup number,
stored in the Channel MIDI Parameter {@link ChannelMIDIParameter.drumMap `drumMap`}.
DRUM SETUP 1 edits the parts in `DRUMS1` mode (the drum channel's mode after XG reset), DRUM SETUP 2 edits `DRUMS2` parts and so on.
A part in `NORMAL` mode that selects a drum kit with Bank Select MSB `127` (or `120`, or `126` for the SFX kit)
and a Program Change switches to `DRUMS2` (decided by the bank alone, even if the sound bank lacks the kit),
and a melodic voice switches a `DRUMS2` part back to `NORMAL` (also when `DRUMS2` was set with PART MODE).
The drum channel (part 10) keeps `DRUMS1`, and a part set to plain `DRUM` mode (which no drum setup edits) is left alone.
Verified on hardware.

| Name            | Description                                                                                                                                                |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PITCH COARSE    | Relative pitch tuning of the instrument. [More info](#drum-pitch-coarse-implementation)                                                                    |
| PITCH FINE      | Cent tuning for the drum instrument.                                                                                                                       |
| LEVEL           | Normalizes loudness as `gain = (data / 120) ^ 2`.                                                                                                          |
| ALTERNATE GROUP | Overrides the `exclusiveClass` generator for that drum instrument.                                                                                         |
| PAN             | Pan position of the instrument, except value `0` enables random panning for every note. Value `64` leaves the channel pan unchanged (additive of channel). |
| REVERB SEND     | Reverb send level of the instrument. (multiplicative of channel)                                                                                           |
| CHORUS SEND     | Chorus send level of the instrument. (multiplicative of channel)                                                                                           |
| VARIATION SEND  | Variation send level of the instrument. (multiplicative of channel)                                                                                        |
| Rcv NOTE OFF    | Enabling this (as it is disabled by default) forces the drum instrument to immediately terminate when it receives a Note Off.                              |
| Rcv NOTE ON     | Disabling this prevents the drum instrument from receiving Note On events.                                                                                 |

#### Display Data

| Name           | Description                                                                                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Display Letter | The text that XG MIDIs display on the device. A {@link SynthesizerEvent.displayMessage `displayMessage`} event will be emitted with the System Exclusive data. |
| Display Bitmap | Dot matrix display data for the XG devices. A {@link SynthesizerEvent.displayMessage `displayMessage`} event will be emitted with the System Exclusive data.   |

#### Bulk Dump

An XG bulk dump (`43 0n 4C bh bl ah am al data... sum`) holds a block of the XG parameter change tables. The XG spec
v1.32 (page 19) has it start at the block's first address with the block's TOTAL SIZE as the byte count.
SpessaSynth reads it as the parameter changes it stands for (`43 1n 4C`), one per parameter, with the same results
from the same port. A display letters or bitmap block is one {@link SynthesizerEvent.displayMessage `displayMessage`}
event with that parameter change. The device ID {@link GlobalSystemParameter.deviceID `deviceID`} `0x1n` also
takes the dumps of device `n`.

The dump is received like S-YXG50 receives it (verified on S-YXG50):

- The byte count and the checksum are never checked. The data runs from the address to the byte before F7, and that
  last byte is the checksum.
- The dump may start at any parameter of a block. The data fills the parameters from there and stops at the end of
  the block. Bytes after the block's last parameter are ignored and never reach the next block.
- A parameter of more than one byte that the data cuts off is left out, the parameters before it are kept.
- The PART MODE of a MULTI PART dump applies first, so the dump's bank and program stay as they are.
- A dump that starts on no block, past the block's last address or on the second byte of a parameter (such as
  `02 01 41`, the variation type LSB) is ignored as a whole.

A dump that holds a value the parameter change would ignore is ignored as a whole too.
The parameters of a dump that are decoded and not played (see [Decoded, not played](#decoded-not-played)) come out
as {@link AnalyzedMessage.UnsupportedParam `Unsupported Param`} results, like their single messages do.

### Decoded, not played

{@link MIDIUtils.analyzeSysEx} decodes these parameters of the GS and XG specifications to an
{@link AnalyzedMessage.UnsupportedParam `Unsupported Param`} result, but the synthesizer has no sound for them and passes them by.
They are decoded so a file keeps them: the MIDI editor and the state tracker treat them like any other part or system
entry, and the encoder writes them back as they came. A part parameter reaches its part like the played ones.
The receive switches (Rx. PROGRAM CHANGE, Rx. CONTROL CHANGE, Rx. PANPOT and the rest), KEYBOARD RANGE and NOTE LIMIT
are decoded only, the synthesizer has no receive switches.

#### Roland GS

The Rx. switches, KEYBOARD RANGE and Rx. BANK SELECT are part parameters at `40 1x xx` (and the same at `50 1x xx` for the other port of the pair A/B).
OUTPUT ASSIGN is at `40 4x 21`, PARTIAL RESERVE and REVERB SEND LEVEL TO CHORUS are system parameters.

| Parameter                                                                                                                     | Address            |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| PARTIAL RESERVE (16 bytes, one for each part. Only the SC-55 and SC-55mkII honor it, a bulk dump leaves it out)               | `40 01 10`         |
| REVERB SEND LEVEL TO CHORUS (SC-55 only)                                                                                      | `40 01 36`         |
| Rx. PITCH BEND, Rx. CHANNEL PRESSURE, Rx. PROGRAM CHANGE, Rx. CONTROL CHANGE, Rx. POLY PRESSURE, Rx. NOTE MESSAGE             | `40 1x 03` to `08` |
| Rx. RPN, Rx. NRPN, Rx. MODULATION, Rx. VOLUME, Rx. PANPOT, Rx. EXPRESSION, Rx. HOLD1, Rx. PORTAMENTO, Rx. SOSTENUTO, Rx. SOFT | `40 1x 09` to `12` |
| KEYBOARD RANGE LOW and HIGH                                                                                                   | `40 1x 1D`, `1E`   |
| Rx. BANK SELECT, Rx. BANK SELECT LSB                                                                                          | `40 1x 23`, `24`   |
| OUTPUT ASSIGN (the synthesizer has one output)                                                                                | `40 4x 21`         |

#### Yamaha XG

`nn` is the part, `3n rr` is the drum setup n for the note rr.

| Block                            | Parameters                                                                                                                                                             | Address                                    |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Variation controller depths      | MW, BEND, CAT, AC1 and AC2 CONTROL DEPTH                                                                                                                               | `02 01 5C` to `60`                         |
| MULTI EQ                         | TYPE, and GAIN, FREQUENCY and Q of the 5 bands and SHAPE of band 1 and 5                                                                                               | `02 40 00` to `14`                         |
| Insertion controller depths      | MW, BEND, CAT, AC1 and AC2 CONTROL DEPTH of insertion effect 1 to 4                                                                                                    | `03 0n 0D` to `11`                         |
| Part                             | ELEMENT RESERVE, DETUNE, NOTE LIMIT LOW and HIGH, the Rx. switches (PITCH BEND to BANK SELECT)                                                                         | `08 nn 00`, `09`, `0F`, `10`, `30` to `40` |
| Part pitch EG and limits         | PITCH EG INITIAL LEVEL, ATTACK TIME, RELEASE LEVEL, RELEASE TIME, VELOCITY LIMIT LOW and HIGH, BEND PITCH LOW CONTROL, FILTER EG DEPTH                                 | `08 nn 69` to `6E`, `70`, `71`             |
| Part EQ                          | BASS, TREBLE, MID BASS and MID TREBLE gain, frequency and Q, BASS and TREBLE SHAPE                                                                                     | `08 nn 72` to `7F`                         |
| Multi part for VL                | NOTE ASSIGN, NOTE FILTER and the controller number and depth of the 10 VL controllers (pressure, embouchure, tonguing, scream, breath, growl, throat formant and more) | `09 nn 00`, `02` to `16`                   |
| Part output and high pass filter | OUTPUT SELECT, HIGH PASS FILTER CUTOFF and RESONANCE, and the high pass filter depths of MW, BEND, CAT, PAT, AC1 and AC2                                               | `0A nn 10`, `20` to `27`                   |
| A/D part                         | INPUT GAIN, BANK SELECT, PROGRAM NUMBER, Rx. CHANNEL, VOLUME, PAN, DRY LEVEL, the chorus, reverb and variation sends, the Rx. switches, AC1 and AC2 controller numbers | `10 nn xx`                                 |
| A/D mono and stereo mode         | MONO/STEREO                                                                                                                                                            | `11 00 00`                                 |
| Drum setup                       | KEY ASSIGN, FILTER CUTOFF and RESONANCE, EG ATTACK, DECAY1 and DECAY2, EQ (all bands), OUTPUT SELECT, HIGH PASS FILTER, VELOCITY SENSE, the source drum kit            | `3n rr 08` to `70`                         |
| Plugin board                     | PART ASSIGN of the MU1000 and MU2000 boards (board type tt, serial number nn)                                                                                          | `70 tt nn`                                 |

### Universal MIDI System Exclusive

SpessaSynth has good support for the Universal MIDI System Exclusives, including General MIDI 2 and Device Control messages.
Below are the supported Universal System Exclusive messages.

#### Device Control

| Name                 | Description                                                                     |
| -------------------- | ------------------------------------------------------------------------------- |
| Master Volume        | Sets the Global MIDI Parameter {@link GlobalMIDIParameter.volume `volume`}.     |
| Master Balance       | Sets the Global MIDI Parameter {@link GlobalMIDIParameter.pan `pan`}.           |
| Master Fine-Tuning   | Sets the Global MIDI Parameter {@link GlobalMIDIParameter.fineTune `fineTune`}. |
| Master Coarse Tuning | Sets the Global MIDI Parameter {@link GlobalMIDIParameter.keyShift `keyShift`}. |

#### Global Parameter Control

These set the GS reverb and chorus, so they follow the GS reverb and chorus locks.

| Name           | Description                                                                                                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reverb Type    | Sets all Reverb Processor parameters to a predefined value. All GS macros are supported. Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf), page 81. |
| Reverb Time    | Sets the Reverb Processor property {@link GSReverbProcessor.time `time`}.                                                                                                                    |
| Chorus Type    | Sets all Chorus Processor parameters to a predefined value. All GS macros are supported. Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf), page 83. |
| Mod Rate       | Sets the Chorus Processor property {@link GSChorusProcessor.rate `rate`}.                                                                                                                    |
| Mod Depth      | Sets the Chorus Processor property {@link GSChorusProcessor.depth `depth`}.                                                                                                                  |
| Feedback       | Sets the Chorus Processor property {@link GSChorusProcessor.feedback `feedback`}.                                                                                                            |
| Send to Reverb | Sets the Chorus Processor property {@link GSChorusProcessor.sendLevelToReverb `sendLevelToReverb`}.                                                                                          |

#### General MIDI

| Name          | Description                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| GM System Off | Resets the synthesizer and sets the Global MIDI Parameter {@link GlobalMIDIParameter.system `system`} to `gs`.  |
| GM1 System On | Resets the synthesizer and sets the Global MIDI Parameter {@link GlobalMIDIParameter.system `system`} to `gm`.  |
| GM2 System On | Resets the synthesizer and sets the Global MIDI Parameter {@link GlobalMIDIParameter.system `system`} to `gm2`. |

#### MIDI Tuning Standard

Below are the supported messages for the MTS.
All changes apply immediately, even for non-realtime messages.
The Bulk Tuning Dump is only accepted as non-realtime and the Single Note Tuning Change only as realtime.
The other messages, including the bank variant of the Single Note Tuning Change, are accepted as both.

| Name                          | Description                                                   |
| ----------------------------- | ------------------------------------------------------------- |
| Bulk Tuning Dump              | Tuning dump for all 128 notes.                                |
| Scale Octave Tuning (1 byte)  | Tunes an octave in cents. Tuning is repeated for all octaves. |
| Scale Octave Tuning (2 bytes) | Tunes an octave in cents. Tuning is repeated for all octaves. |
| Single Note Tuning Change     | Tunes a single note. The bank variant is also supported.[^5]  |

[^5]: Note that this can theoretically be used as per-note Pitch Wheel.

### Other

Messages that are not part of the standards above.

| Name                                       | Description                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Port Select (Falcosoft MIDI Player)        | `F0 F5 pp F7`. Selects port `pp` (1-based, `00` is treated as port 1) for live input: every later message sent through `processMessage` arrives on this port instead of its own, and the port's channels are created when missing. Resets keep it. A port select in a MIDI file or a direct `systemExclusive` call does nothing, and external playback doesn't send it. |
| Roland MT-32 Master Volume (Model ID `16`) | `F0 41 dd 16 12 10 00 16 vv cs F7`, emitted by Falcosoft MIDI Player. Sets the Global MIDI Parameter {@link GlobalMIDIParameter.volume `volume`} to `vv / 100`. Other addresses with model ID `16` are ignored.                                                                                                                                                         |

## Implementation Details

### Controller Matrix

The GS and XG System Exclusive messages that route controllers to pitch, cutoff, amplitude and the LFOs (the
"controller matrix") are handled by a small stage of the engine. They do not use generators or modulators.

Each cell is scaled linearly onto the range its manual gives, multiplied by its source and summed per destination:

| Destination         | Range (GS and XG)                | Applied as                                       |
| ------------------- | -------------------------------- | ------------------------------------------------ |
| Pitch               | -24 to +24 semitones (0x28-0x58) | cents added to the pitch                         |
| Cutoff              | -9600 to +9600 cents             | cents added to the cutoff, before `maxFilterFc`  |
| Amplitude           | -100 to +100 %                   | GS: linear, XG: -96 dB to +6 dB                  |
| LFO rate (GS)       | -10 to +10 Hz                    | added to the LFO frequency, 0 Hz stops the LFO   |
| LFO pitch depth     | 0 to 600 cents                   | added to the zone's depth                        |
| LFO filter depth    | 0 to 2400 cents                  | added to the zone's depth                        |
| LFO amplitude depth | 0 to 100 %                       | GS: linear, XG: a swing from the level to -96 dB |

- Centered cells scale `(value - 64) / 64` onto the range, the LFO depths `value / 127`.
- The sources go from 0 to 1, and the pitch wheel from -1 to 1. There is no clamp on the sums.
- LFO 1 is the Vibrato LFO and LFO 2 is the Modulation LFO. XG drives only the Vibrato LFO. The depths play at
  full strength from the note on, and the zone's LFO delay and fade only hold back the zone's own depths.
- The pitch bend to pitch cells are the pitch bend range (RPN 0), from 0 to 24 semitones. They act through the pitch
  wheel modulators.
- The modulation wheel to LFO 1 pitch depth cell (GS MOD LFO1 PITCH DEPTH, XG MW LFO PMOD DEPTH) is not a matrix
  cell. It sets the modulation depth (RPN 5) to about 5 times its value in cents, and the last of the two that is received
  applies. The bank reads it through the Modulation Depth Range modulator source, which the default CC 1 to
  `vibLfoToPitch` modulator has as its amount source. A modulator without that source does not follow it.
- The assignable controller cells follow the controller number currently assigned to them.

### Overlapping Notes

As of 4.3.6 SpessaSynth supports overlapping MIDI notes (for example two consecutive Note On messages and two Note Off messages after),
matching the behavior of Sound Canvases and XG synthesizers.
Although overlapping notes are not technically permitted by the MIDI standard, some files [use them anyway](https://github.com/spessasus/spessasynth_core/issues/13).

The implementation is FIFO - First In, First Out.
The first voice that started playing on the note will be stopped upon receiving the Note Off.
This behavior is tracked independently per channel.

The following example describes the behavior:

1. Program Change to 80 - Square Wave.
2. Note On 60, Square Wave starts playing.
3. Program Change to 81 - Saw Wave.
4. Note On 60, Saw Wave starts playing on top of Square Wave.
5. Note Off 60, Square Wave stops playing, only Saw Wave sounds.
6. Note Off 60, Saw Wave stops playing.

### Poly/Mono Implementation

SpessaSynth's poly/mono mode implementation works like the GS implementation.
This is regardless of the current MIDI system.

#### Poly Mode

Poly Mode is regular playback, multiple notes are allowed on the channel.
It is the default mode on all channels.

#### Mono Mode

Mono Mode allows only a single note on the channel.
A Note On for a different pitch will immediately terminate the previously tracked mono note,
also when that note is already in its release, like the Sound Canvas.
Releasing a note while another one is held will retrigger the highest currently held note,
with the velocity of the last Note On.
The tracked note is forgotten on a switch between poly and mono mode, a forced stop and a reset.
A drum channel ignores Mono Mode and always plays as in Poly Mode, as the SC-88Pro and SC-8850 manuals describe.
The `polyMode` parameter still reports the mode that was set.

### Portamento Implementation

SpessaSynth attempts to recreate the old Sound Canvas/Yamaha XG portamento behavior.

That is:

- Portamento Time is only 7-bit. (only CC#5 is processed)
- Setting Portamento Control (CC#84) overrides the current from key and forces portamento on the next Note On that can apply portamento, regardless of CC#65 (Portamento On/Off) being enabled.
- If Portamento is on (CC#65 >= 64), the note glides from the previous note.
- For XG, the initial key to glide from is 60, for other systems there's no initial glide.
- Portamento is applied only when the channel is not a drum channel, the previous note is valid (`>= 0`), differs from the new note, and the portamento time is non-zero.
- Portamento Time depends on the distance of the keys. The rate is constant so the time scales linearly with distance.
  The final calculation is `portamentoSeconds = portamentoTimeToSeconds(cc5, keyDistance)`.
- The rate comes from a table measured on the original Sound Canvas firmware,
  with one rate for every CC#5 value. All systems use it. For example, gliding over 40 semitones takes
  0.54 s at CC#5 = 32, 2.16 s at 64, 8.64 s at 96 and 40 s at 120.
- The details of the `portamentoTimeToSeconds` function [can be found here.](https://github.com/spessasus/spessasynth_core/blob/master/src/synthesizer/audio_engine/channel/portamento_time.ts)

### Drum Pitch Coarse Implementation

Relative pitch tuning of the drum instrument has special handling.
Precision depends on the mode:

For XG: The drum tuning resolution is 100 cents, i.e. a semitone.

For GS: It depends on the bank LSB number (MSB and drum map are ignored for this detection):

- Bank LSB value of 1 indicates an SC-55 preset, the resolution is 100 cents, i.e. a semitone
- Any other value is treated as SC-88 or higher, where the resolution (for whatever reason) is 50 cents.

> **Note**
>
> NRPN drum pitch uses base 64 (`pitch = data - 64`), while GS SysEx `PLAY NOTE NUMBER` uses base 60.

> **Note**
>
> The MIDI analysis (`MIDIUtils`) and `BasicMIDI.modify` count every step as a semitone, since a message doesn't tell
> the bank LSB of its part. For a part with 50 cent steps, a pitch of 4 there plays as 2 semitones.

## GS Effects

SpessaSynth's GS effects are modeled after the Sound Canvas line.
There are currently 4 system effect processors and the insertion processors,
below are their built-in, default implementations.

> **Note**
>
> These effects are disabled in XG mode.

### System Effects

Note that all four can be replaced with custom effect processors.
The XG effect blocks can likewise be replaced, see [XG effects](#xg-effects).

#### Reverb

Modeled on the reverb of Sound Canvas VA, whose structure and coefficients were read from its engine and compared
with the emulated SC-88Pro. Most characters agree with it within about 1 dB, but Hall 1 and Hall 2 differ between
the two, and the code follows Sound Canvas VA there.

Characters 0-5 share one structure: a pre delay, a diffuser of four allpass filters and two independent tanks
(allpass, delay, allpass, delay, with a damping lowpass in the feedback). Each output sums four taps spread over both
tanks. The characters differ in the delay lengths, the taps and the damping.
Reverb time sets the feedback of the tanks and stops growing at 108.

Character 6 uses a single delay line with inverted feedback, while character 7 also takes its left output from the
middle of the line, which makes the repeats alternate. The delay time is 0.4 to 445 ms.
Delay feedback stops growing at 95.

Character 8 is a SpessaSynth extension:
The pre v4.4.11 GS Reverb, a
[Dattorro reverb](https://github.com/khoin/DattorroReverbNode/), tuned as Hall 2.
Reverb macro 8 (`Spessa 1`) selects it with the settings of Hall 2.

#### Chorus

Implemented using one delay line with two reads that a triangle LFO moves in opposite directions.
The first read is the left output and the feedback, the second one is the right output.
Rate is 0.122 Hz per step, delay 0.1875 ms per step and depth 0.156 ms per step.
The reads interpolate linearly between samples.

#### Delay

Implemented using a single delay line with three taps (center, left, right).
The center tap feeds back and goes to both outputs, the left and right taps only go to their output.
The send to reverb takes the center tap once.

#### Input stage

Reverb, chorus and delay all start with a DC blocker and the pre-LPF, a first order lowpass.
The sends between them (chorus to reverb, chorus to delay, delay to reverb) are taken before the effect's level.

#### Equalizer

Implemented using two first order shelving filters (low and high) per channel, designed with the bilinear transform
at the corner frequency. A cut is the exact inverse of the matching boost.
The shapes were measured on the SC-88Pro: the high corners are the manual's 3 kHz and 6 kHz,
but the low ones sit at 225 Hz and 425 Hz instead of 200 Hz and 400 Hz.

Only the parts with EQ ON/OFF enabled and the insertion effect (with EFX SEND EQ SWITCH on) pass through it.
The reverb, chorus and delay outputs do not.

### Insertion Effects

SpessaSynth implements the SC-88Pro insertion effect set (EFX) as native effects modeled on Sound Canvas VA's
effect programs. They were checked against those programs and, where the two differ, against the SC-88Pro.

### Currently implemented insertion effects

All 64 SC-88Pro types and `THRU`:

- Basic: `THRU`, `STEREO-EQ`, `SPECTRUM`, `ENHANCER`, `HUMANIZER`
- Distortion and dynamics: `OVERDRIVE`, `DISTORTION`, `COMPRESSOR`, `LIMITER`
- Modulation: `PHASER`, `AUTO WAH`, `ROTARY`, `STEREO FLANGER`, `STEP FLANGER`, `TREMOLO`, `AUTO PAN`
- Chorus: `HEXA CHORUS`, `TREMOLO CHORUS`, `STEREO CHORUS`, `SPACE D`, `3D CHORUS`
- Delay and reverb: `STEREO DELAY`, `MODULATION DELAY`, `3 TAP DELAY`, `4 TAP DELAY`, `TM CTRL DELAY`, `REVERB`,
  `GATE REVERB`, `3D DELAY`
- Pitch: `2 PITCH SHIFTER`, `FB P.SHIFTER`
- Other: `3D AUTO`, `3D MANUAL`, `LO-FI 1`, `LO-FI 2`
- Series combinations: `OD->CHORUS`, `OD->FLANGER`, `OD->DELAY`, `DS->CHORUS`, `DS->FLANGER`, `DS->DELAY`,
  `EH->CHORUS`, `EH->FLANGER`, `EH->DELAY`, `CHO->DELAY`, `FL->DELAY`, `CHO->FLANGER`
- Parallel combinations: `CHO/DELAY`, `FL/DELAY`, `CHO/FLANGER`, `OD1/OD2`, `OD/ROTARY`,
  `OD/PHASER`, `OD/AUTOWAH`, `PH/ROTARY`, `PH/AUTOWAH`
- Multis: `ROTARY MULTI`, `GTR MULTI 1`-`3`, `CLEAN GT MULTI 1`/`2`, `BASS MULTI`, `RHODES MULTI`, `KEYBOARD MULTI`

Unknown types pass the signal dry (`THRU`).

## XG Effects

SpessaSynth's XG effect routing is fully in place: system sends, post-insertion channel processing,
variation system/insertion dual mode and four EFFECT 2 blocks.

Each effect can have a type which has its own DSP processor.

> **Note**
>
> These effects are only active in XG mode.

### System Effects

Applies to: Reverb, Chorus, Variation in System mode.

These effects behave similarly to their GS counterparts, respecting channel send values and having them routed globally.

### Insertion Effects

Applies to: Insertion (EFFECT2), Variation in Insertion mode.

These effects behave similarly to GS insertion, but they only apply to one part (channel). Multiple insertions may be applied to a part, chaining the effects.

### Variation

Variation is a unique effect which can function both as a System Effect and as an Insertion Effect.
The behavior depends on "VARIATION CONNECTION" which defaults to "INSERTION" and can be changed to "SYSTEM".

### Currently implemented XG effects

- `NO EFFECT` - silence in the reverb, chorus and variation blocks.
- `THRU` - passes dry. Also used as the fallback:
  unknown variation types and unknown EFFECT 2 types pass dry,
  while unknown reverb and chorus types are silent (`NO EFFECT`).
- Reverb block: `HALL 1`/`2`, `HALL M`/`L`, `ROOM 1`/`2`/`3`,
  `ROOM S`/`M`/`L`, `STAGE 1`/`2`, `PLATE`, `GM PLATE`,
  `WHITE ROOM`, `TUNNEL`, `CANYON` and `BASEMENT`.
  Other LSB values use the type with LSB `00`.
  All reverb parameters except Dry/Wet are recognized and clamped to their XG ranges.
- Chorus block: `CHORUS 1`-`4`, `GM CHORUS 1`-`4`, `FB CHORUS`,
  `CELESTE 1`-`4`, `FLANGER 1`-`3` and `GM FLANGER`.
  Other LSB values use the type with LSB `00`.
  Parameters 1 to 9 are recognized and clamped to their XG ranges, which ignores the others in this block.
- Variation block and EFFECT 2 (insertion) blocks: every reverb type of the reverb block,
  `CHORUS 1`-`4`, `CELESTE 1`-`4`, `FLANGER 1`-`3`, `EARLY REF 1`/`2`, `GATE REVERB`, `REVERSE GATE`,
  `DELAY L,C,R`, `DELAY L,R`, `ECHO`, `CROSS DELAY`, `KARAOKE 1`-`3`,
  `SYMPHONIC`, `ROTARY SPEAKER`, `TREMOLO`, `AUTO PAN`, `PHASER 1`/`2`,
  `DISTORTION`, `OVER DRIVE`, `AMP SIMULATOR`, `3-BAND EQ`, `2-BAND EQ`
  and `AUTO WAH`. Other LSB values use the type with LSB `00`.
  In the insertion mode, Dry/Wet (parameter 10) is used. In the system mode the output is fully wet.

A selected type starts at once with its default parameters. Selecting the type a block already has does nothing, unless
its parameters were edited.

## Notes
