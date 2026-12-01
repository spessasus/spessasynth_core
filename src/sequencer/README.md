## This is the sequencer's folder.

The code here is responsible for playing back the parsed MIDI sequence with the synthesizer.

- `sequencer.ts` - the core sequencer engine.
- `set_time_to.ts` - handles fast seek.
- `seek_external.ts` - the seek for external MIDI playback.
- `seek_end.ts` - where a seek stops and how it ends (the same boundary rule as playback).
- `song_timing.ts` - the event times and stop indexes of the loaded song.
- `load_new_sequence.ts` - loads a new sequence into the sequencer.
- `process_event.ts` - processes MIDI events during playback.
- `process_tick.ts` - processes a single sequencer tick (think of it like a rendering quantum of the sequencer).
