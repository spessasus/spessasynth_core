# Shared effect DSP

The vendor-neutral blocks that the GS (`../gs/implementation/dsp/`) and XG (`../xg/implementation/dsp/`) effects are
built from. Internal, never exported through any `exports.ts`.

- `first_order_filter.ts`: `FirstOrderFilter`, a bilinear first order section (passes, shelves, pole/zero, the
  one-pole damp of a hardware rate), and `prewarp`, `prototypeCorner`, `allpassCoefficient`, `FLUSH`.
- `svf_section.ts`: `SVFSection`, the second order section: a topology preserving state variable filter with its
  output mixed into the zeros, so a design that changes while audio plays does not pop. Its designs are peaking
  bands, pole/zero pairs and any analog prototype.
- `state_variable_filter.ts`: a hardware's Chamberlin state variable filter turned into its analog prototype
  (`StateVariableFilter`), and its band pass swept every sample (`ChamberlinBandPass`), both `SVFSection`s.
- `delay_line.ts`: `DelayLine` with direct, linear, band-limited (`readSinc`, `readSincRow` for a fixed delay) and
  Lagrange reads. `kaiser.ts` is the window of the band-limited reads.
- `fixed_read.ts`: `FixedRead`, a read at a fixed delay. Between samples it is flat in level, either through a first
  order Thiran all-pass (the cheap one) or band-limited (exact in phase, for reads that add up coherently or go around
  a strong loop).
- `grid_read.ts`: `GridRead`, a read on the grid of a hardware's rate, linear between its samples like the hardware's,
  that a position (an LFO, a window) can move.
- `faded_read.ts`: `FadedRead` and `FadedGridRead`, a `FixedRead` and a `GridRead` that crossfade over 10 ms when their
  delay changes: the delay taps of the GS and XG lines.
- `delay_memory.ts`: `DelayMemory`, the memory one effect block shares between its types.
- `lfo.ts`: the LFO phase ramp and its shapes (parabolic sine, raised cosine, bent triangle, `wrapPhase`).
- `oversampler.ts`: the 2x half band around a nonlinearity.

Rules for what lives here:

- Physical units only (Hz, seconds, dB, Q, gains), no vendor parameter numbers and no vendor sample rate constant.
- A law that replicates a filter or a read of a hardware running at a fixed rate takes that rate as an argument
  (`referenceRate`, the grid `step` of `GridRead`), so the same block serves 32 kHz (GS) and 44.1 kHz (XG).
- A block moves here when both vendors use it or it is a basic primitive. Everything else stays with its vendor.

The rate rule: a corner a parameter sets (an EQ band, a shelf, a high or low pass) is prewarped
at the host rate, so it lands where the parameter says. A filter that replicates a hardware's fixed design or sits
in a loop (damping, a Chamberlin filter, the all-passes of a phaser, a one-pole damp) keeps the analog prototype of
that design at the hardware's rate (`setDamp`, `prototypeCorner`, `allpassCoefficient`, `StateVariableFilter`,
`ChamberlinBandPass`). The hardware's own design compresses toward its Nyquist, and in a loop a prewarped corner
would add its difference on every pass.
