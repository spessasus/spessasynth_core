## This is the MIDI editor folder.

The code here is responsible for `MIDIEditor`, the event-level editor behind `BasicMIDI.modify`.
It follows the file with a state tracker (the source tracker) and the edited file with another one (the output tracker), and rewrites or inserts events.
A scan before the walk finds the facts that need the future, so the walk never edits anything behind itself.

- `midi_editor.ts` - the class itself: parses the options. `apply()` adds a missing reset, scans the file, builds the edit context (with both trackers) and runs the walk.
- `edit_options.ts` - parses the modify options once (channel changes, cleared channels, requested effects, the GM replacement).
- `channel_status.ts` - creates the tracked state of each channel, the drum map a part has in the edited file, plus the N/RPN selection records a reset starts with.
- `edit_rules.ts` - what one event of the file becomes (kept, deleted or written again), decided from the file and the options only. The scan and the walk both act on it. Also creates and feeds the source tracker.
- `edit_scan.ts` - the scan before the walk: the meaningful resets, where a cleared system's setup goes, the N/RPN selections to delete, the fine tune halves to join and the tracks a setup can't write a port event on. Also whether the setup needs a reset.
- `missing_reset.ts` - finds where the added reset goes at the start of the first track.
- `types.ts` - `ModifyMIDIOptions` and the other modification types, plus the internal channel tracking and the edit context.
- `event_cursor.ts` - `EventCursor`, the position in `BasicMIDI.iterate` with the inserts and deletes around the current event. It passes the events of each step to the output tracker in output order.
- `handle_event.ts` - passes every event of the file to the source tracker, then handles it (notes, program changes, controllers, ...) and passes SysEx on.
- `sysex.ts` - handles system exclusive messages: the locked ones, resets, SysEx program changes and bulk dumps.
- `controller_change.ts` - controller changes, Reset All Controllers, the channel parameter messages and the inserted N/RPN selection.
- `locks.ts` - checks if the options lock a drum or User Drum Set parameter.
- `first_note_on.ts` - inserts the locked channel state before a channel's first note, follows the XG drum setup of a kept program change for a part whose drum map the editor follows.
- `reset.ts` - replaces or deletes the system resets, tracks them and writes the setup after the meaningful ones.
- `generate_setup.ts` - writes the full setup (parameters, effects, User Drum Sets) after a reset, for the port it goes on.

The handlers are plain functions. They get the edit context (`EditContext`: the file, the cursor, the parsed options, the channel states, the source tracker, the output tracker and the scan)
or only the parts they need, and call each other directly.
