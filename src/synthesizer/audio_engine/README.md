## This is the synthesis engine folder.

The code here is responsible for generating sound and managing the synthesis engine state.

- `channel` - a single MIDI channel (part) implementation.
- `effects` - the audio effects: Reverb, Chorus, Delay, Insertion.
- `parameters` - the Global MIDI and System parameters.
- `system_exclusive` - applies the System Exclusive messages read by `MIDIUtils.analyzeSysEx` (locks, events, setters).
- `voice` - a single voice structure.
