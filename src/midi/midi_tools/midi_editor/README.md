## This is the MIDI editor folder.

The code here is responsible for `MIDIEditor`, the event-level editor behind `BasicMIDI.modify`.
It follows the file with a state tracker (the source tracker) and the edited file with another one (the output tracker), and rewrites or inserts events.
A channel modification is a change to the part at that channel, with Rx CHANNEL and RX PORT followed like in the synth. Parts that receive one channel get the lead part's notes (the part at the channel's own address) and their own difference as part messages.
A scan before the walk finds the facts that need the future, so the walk never edits anything behind itself.

- `midi_editor.ts` - the class itself: parses the modifications. `apply()` adds a missing reset, scans the file, builds the edit context (with both trackers) and runs the walk.
- `edit_steps.ts` - joins the modifications into steps, sorted by tick. Each step has all options in effect from its tick on, the lock units it changes and the changed part of the setup. Also throws for the options that only work at tick 0, and for a fine tune that changes by whole semitones after it.
- `start_steps.ts` - starts the steps during the walk. The changes of a step go in at its own tick, before the first voice message there or the first event after it.
- `blocked_controllers.ts` - the controllers the editor refuses to lock or clear, and the check that throws for them.
- `edit_options.ts` - parses the options of a step (channel changes, cleared channels, requested effects, the GM replacement).
- `part_status.ts` - creates the edit state of each part, works out what a part has to play from the options and the file (`wantedKit` for the drum map and the patch, `wantedTune` for the tuning), whether a part plays drums in the edited file and the key shift of its notes.
- `edit_rules.ts` - what one event of the file becomes (kept, deleted or written again), decided from the file and the options, and for a map drum setup the drum maps of the edited file. The scan and the walk both act on it. Also creates and feeds the source tracker.
- `edit_scan.ts` - the scan before the walk: the meaningful resets, where a cleared system's setup goes, the N/RPN selections to delete, the fine tune halves to join and the tracks a setup can't write a port event on. Also whether the setup needs a reset.
- `types.ts` - `MIDIModification`, `ModifyMIDIOptions` and the other modification types, plus the internal part state and the edit context.
- `event_cursor.ts` - `EventCursor`, the position in `BasicMIDI.iterate` with the inserts and deletes around the current event. It passes the events of each step to the output tracker in output order: an event inserted before the current event at once, then the current event, so the locks it wrote can go right after it, each one passed at once too. Each event goes with the part and the lock unit it was written for, if it carries one part's value (a lock, a corrected fine tune). It also counts per track if MIDI Port events can go in.
- `handle_event.ts` - handles every event of the file after the source tracker got it (notes, program changes, controllers, ...) and passes SysEx on. Writes every lock unit of a part right before its first note after a reset.
- `sysex.ts` - handles system exclusive messages: the locked ones, resets, SysEx program changes and bulk dumps. A rewritten dump goes back as its kept entries, the poly mode and bank selects as part SysEx only.
- `controller_change.ts` - controller changes, the channel parameter messages, the corrected fine tune and the inserted N/RPN selection.
- `lock_units.ts` - the lock units: each lock the options put on a part, written as a whole. Which units a part has, in write order, and which written part parameter opens which unit. Also looks up what the options set for a drum parameter.
- `unit_form.ts` - the messages of each lock unit, worked out from the options. Also checks the locked values when the options are parsed.
- `write_for_part.ts` - finds a place for the messages of one lock unit with `findPlaceForPart` and writes them. The drum map and the patch are one unit (`writeKit`), which writes only what the part doesn't have in the output.
- `open_units.ts` - which lock units of a part still wait to be written, and when they are tried. `tryUnit` is the only way one goes in: at the part's first note (the only try that may use a channel the part shares), right before an event that reaches the part in the output while the unit is open, or right after an event that wrote the parameter in the output (a write back: Reset All Controllers, a program change over a locked patch or over locked drums, another part's lock on a shared channel, the part's earlier lock, or a map's drum setup over a locked drum key). A unit nothing could carry stays open until the routing or the track changes.
- `reset.ts` - replaces or deletes the system resets, tracks them and writes the setup after the meaningful ones.
- `generate_setup.ts` - writes the full setup (parameters, effects, User Drum Sets) after a reset, for the port it goes on.

The handlers are plain functions. They get the edit context (`EditContext`: the file, the cursor, the steps and the parsed options of the current one, the part states, the note shifts of each channel, the source tracker, the output tracker, the placer, the lock state and the scan)
or only the parts they need, and call each other directly.
