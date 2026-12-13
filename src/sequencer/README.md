## This is the sequencer's folder.

The code here is responsible for playing back the parsed MIDI sequence with the synthesizer.

- `sequencer.ts` - the core sequencer engine.
- `set_time_to.ts` - the entry point of a seek, it counts the position change and calls `seek.ts`.
- `seek.ts` - the seek, for the synthesizer and for external MIDI playback. It follows the file with the MIDI state
  tracker and keeps the values whose last write is all that matters (controllers, pitch wheels, pressures and
  GS/XG/universal parameter SysEx) in their original form, everything else goes out in file order. A message the
  tracker can't follow sends everything kept first. The synthesizer knows nothing about the seek.
- `seek_target_synth.ts`, `seek_target_external.ts` - where a seek sends its messages: the synthesizer (through the
  playback dispatch, the note state set at the end) or the external output (`midiMessage` events, CC 84 at the end).
- `kept_values.ts` - the values the seek keeps. They go out in write order before a message sent at once that
  writes them again, and at the end. A kept value is dropped only by a reset, a later write of the same key, or a
  message sent at once that rewrites its parameter on every part the value reaches (the superseded skip).
- `seek_end.ts` - where a seek stops and how it ends (the same boundary rule as playback).
- `song_timing.ts` - the event times and stop indexes of the loaded song.
- `load_new_sequence.ts` - loads a new sequence into the sequencer.
- `process_event.ts` - processes MIDI events during playback, and decides the port external playback sends a SysEx on.
- `process_tick.ts` - processes a single sequencer tick (think of it like a rendering quantum of the sequencer).
