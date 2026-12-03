# XG DSP Effect Notice

**These effects are written by an LLM.** I do not have the skill or time to reverse them myself.
I have a rough idea of how they work, but they are very complex.
Only the DSP is written with LLM, blocks and the XG effect architecture is designed by me.

Proceed at your own discretion.

## LLM Description

Below is a description of how the implementation works, how it was made and what its limits are.
This is written by the LLM, not spessasus.

### What it is

Each type here is a native implementation of one XG effect type, modeled on the Yamaha MU2000.

It was made in two passes. First the effect programs of the S-YXG50 software synthesizer (`syxg50.dll`), which has
simpler versions of most types, were ported register by register. Then the types were measured on an emulated MU2000,
which runs the original firmware and effect programs, and rewritten from blocks with each parameter turned into a
physical law, so they run at any sample rate. The register port is not in the repository any more, it only served as the
guide to the structure. Where the two differ, the MU2000 decides.

The goal is to sound like the hardware, not to be bit exact. Every type is compared with the MU2000 (4362 checks at 44.1
and 48 kHz): band levels, frequency responses, delay taps, modulation rates and depths, decay times and harmonics. The
reverse engineering workspace is not part of the repository.

### Structure

- `xg_effect.ts`: `XGEffect`, the base of every type. It holds the 16 parameters (clamped to the MU2000's ranges), the
  type's defaults, the connection and the Dry/Wet gains. Each type implements `update` (parameters to block settings),
  `render` and `clear`.
- `conversion.ts`: the parameter laws in physical units, one section per family (EQ, delays, LFO and modulation,
  space, drive), each with its source.
- `levels.ts`: the input level of the types that clip and the Dry/Wet laws (balance and equal power).
- `enums.ts`: the blocks a type can run in, the Dry/Wet laws and how the dimensions of the shaped rooms decay.
- `effect_list.ts`: `XG_EFFECT_TYPES`, every type of each block.
- `blocks/`: the XG blocks, each rate independent. Delay lines on the 44.1 kHz grid (`tapped_line.ts`,
  `modulated_line.ts`), the density stages (`diffuser.ts`), the phaser chain (`allpass_chain.ts`), the input EQ
  (`input_eq.ts`) and the drive section (`drive_section.ts`, `clip_stack.ts`).
- `effects/`: one file per type or per family.
- `../../../dsp/`: the vendor-neutral blocks GS and XG share (its `README.md` has the file map).
- `../effect.ts` and the other files in `../`: the blocks that run the types (type select, sends, return, pan).

### Running at the host rate

- The MU2000 runs everything at 44.1 kHz. Here the types run at the host rate. A corner a parameter sets is prewarped,
  so it lands where the parameter says. Filters in a loop keep the prototype of the MU2000's design (see the shared
  README).
- Delay times and taps stay on the MU2000's 44.1 kHz grid. At other rates they are read through a first order all-pass
  read, or a band-limited read where its phase would add up (the feedback reads of the delays, the reverbs' pre delay
  lines, the early reflections, the choruses and flangers). The moving reads are linear between 44.1 kHz samples, like
  the MU2000's.
- The drives run their clip stack at twice the host rate below 44.1 kHz.
- A change of a delay time, pre delay or depth crossfades over 10 ms. The MU2000 jumps there.
- All types of a block share one delay memory, since only one runs at a time. Nothing is allocated while audio is
  rendered.

### Levels

A type's levels are relative to a unity THRU. In the insertion connection the output is dry plus wet, in the system
connection it is the wet signal. The blocks add the return, pan and sends, calibrated on the MU2000 so a part sent at
127 through a THRU comes back as loud as its dry signal.

The drives clip, so their input level matters. The MU2000 feeds a part 6 dB over its dry signal into an insertion effect
and takes it down again after, which the drives do with `INPUT_LEVEL`.

### Effect families

- EQs (`two_band_eq.ts`, `three_band_eq.ts`) and the input EQ most modulation types share.
- Delays (`delays.ts`): one line (DELAY L,C,R and L,R) or a line per side (ECHO, CROSS DELAY), with High Damp on the
  feedback.
- Choruses, celestes and flangers (`choruses.ts`): modulated delay lines. The triangle sweep is one-sided, the celestes
  have three taps per side.
- Symphonic (`symphonic.ts`), rotary speaker (`rotary_speaker.ts`), tremolo and auto pan (`tremolo.ts`).
- Phasers (`phasers.ts`) and auto wah (`auto_wah.ts`), both on the sweep base in `sweep_effect.ts`.
- Drives (`drives.ts`): DISTORTION, OVER DRIVE, AMP SIMULATOR, the noise gate.
- Reverbs (`reverbs.ts`): early reflections, density stages and a set of damped delay lines per type. The shaped rooms
  set their lengths from width, height and depth.
- Early reflections, gate reverbs and karaoke (`early_reflections.ts`).
- `thru.ts` and `no_effect.ts`.

### Known limits

- The MU2000's own types (pitch change, exciter, compressor, lo-fi and others) are not implemented. An unknown type uses
  the type with LSB 0, then THRU or NO EFFECT.
- Away from 44.1 kHz every tap of a reverb reads between samples, which makes the reverbs the most expensive types
  (about 450 ns per sample at 48 kHz, 2 % of one core).
- The MU2000 is silent for about 185 ms after a type select, here the new type starts at once. A block that changes its
  part starts empty, while the MU2000 carries its echo over.
- The MU2000's fixed point errors at low levels and the start burst of its 3-band EQ are not reproduced.
- Away from 44.1 kHz, the top octave differs a little where no native filter follows the MU2000's.
