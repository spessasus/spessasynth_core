## This is the MIDI folder.

The code here is responsible for reading, writing, analyzing and editing MIDI files.
All public symbols are exported through `exports.ts`.

### Core classes

- `basic_midi.ts` - `BasicMIDI`, the MIDI representation.
- `midi_track.ts` - `MIDITrack`, a single track with its events, name, port and used channels.
- `midi_message.ts` - `MIDIMessage`, a single MIDI event.
- `enums.ts` - the message types, controllers and RPN/NRPN numbers.
- `types.ts` - the shared interfaces and types.
- `midi_constants.ts` - constants that the synthesizer uses too, like the drum channel and the default MIDI system.
- `midi_patch.ts` - `MIDIPatch`, selects a preset with a program, the bank numbers and the GM/GS drum flag.
- `midi_patch_tools.ts` - `MIDIPatchTools`, compares, sorts and finds patches.
- `bank_select_hacks.ts` - the ways GS, XG and GM2 select patches.
- `parameters/` - the channel, global and effect parameters that MIDI messages set, with their defaults.
- `rmidi_info.ts` - the RMIDI INFO chunk of each info field, for reading and writing.
- `drum_parameter_utils.ts` - `DrumParameterUtils`, the default per-note drum parameters.

### Reading

The `read/` directory.

- `midi.ts` - Standard MIDI File (SMF).
- `rmidi.ts` - RIFF MIDI (RMIDI), including the embedded sound bank and the INFO chunk.
- `xmf.ts` - Extensible Music Format (XMF).

Tracker modules are read in `src/tracker/`.

### Writing

The `write/` directory.

- `midi.ts` - Standard MIDI File (SMF).
- `rmidi.ts` - RIFF MIDI (RMIDI) with an embedded sound bank.
- `bank_offset/` - the bank offset correction of RMIDI files. It runs one `MIDIStateTracker` over the source with the
  embedded bank's preset lookup and one over the written stream, and makes every part select the picked preset at the
  new offset where the synth selects a preset (program changes, resets, part modes).
    - `correct_bank_offset.ts` - the steps of the correction in order, with how it works and its limits.
    - `bank_corrector.ts` - `BankCorrector`, corrects each event of the file.
    - `written_file.ts` - `WrittenFile`, follows what the written file selects and puts selections in.
    - `selection_messages.ts` - reads and writes the messages that select a preset.

### Messages

The `messages/` directory: what the bytes of a message mean. It analyzes and creates MIDI messages, `MIDIUtils` is its
public side. It knows nothing about the parts of a synth, `rules/` and everything below builds on it.

- `midi_utils.ts` - the public functions. Code in `src/` imports the internal ones from the files below.
- `messages.ts` - creates GS, XG and universal System Exclusives and the resets.
- `addresses.ts` - converts between channels, ports, part numbers and the GS and XG part addresses.
- `analyze.ts` - `analyzeSysEx`, the only System Exclusive decoder (the synth applies its results), RPN and NRPN,
  the MIDI system and the tempo of a message.
- `analyze_gm.ts`, `analyze_gs.ts`, `analyze_xg.ts` - the decoder of each manufacturer, with `analyze_shared.ts` for
  what they have in common.
- `encode.ts` - `fromAnalyzedMessage`, turns an analyzed message back into MIDI messages.
- `encode_channel_message.ts`, `encode_sysex.ts` - the two kinds of messages it writes.
- `drum_values.ts` - turns the data byte of a drum parameter into its value and back.
- `xg_effect_layout.ts` - reads and writes an XG effect parameter by the layout of its block.
- `analyzed_message.ts` - the types of the messages returned by the `MIDIUtils` analysis.
- `sysex_data.ts` - constants and the GS/XG System Exclusive address tables that both the analyzer and the encoder read
  (effect, drum and part parameter addresses, the XG effect block layouts, the XG and GS parameters the synth has no
  sound for). Addresses with their own value rules stay code.
- `xg_bulk_dump.ts` - the blocks of the XG parameter change tables and `splitXGBulkDump`, which splits an XG bulk dump
  into the parameter changes it stands for, the way S-YXG50 receives it (no byte count or checksum check, any
  parameter of a block may start it, the data stops at the block end). `analyzeSysEx` decodes each of them and joins
  the results.
- `roland_bulk_dump.ts` - `splitGSBulkDump`, which splits a GS bulk dump packet (SYSTEM/PATCH of groups A and B and
  DRUM SETUP of group A) into the real time messages it stands for, and `gsPacketDataEnd`, which finds where a
  packet's data ends (the checksum is not checked). `analyzeSysEx` decodes each message and joins the results.
- `system_rules.ts` - decides the system resets and which System Exclusives the synth accepts (`sysExAction`, in the
  synth's order).

### Rules

The `rules/` directory: what a part does with a message. The synth, the state tracker, the MIDI editor and the RMIDI
writer share these rules, so they can't drift apart.

- `part_rules.ts` - decides the bank selects and NRPN data entries (GM ignores the channel messages), program changes,
  drum parts, part modes, the values a part reset restores, the key shift of played notes, mono mode,
  which parts a drum setup reaches and which part SysEx entries have an equivalent channel message.
- `controller_rules.ts` - the controller defaults (`DEFAULT_MIDI_CONTROLLERS`, the RP-15 list and values), the channel
  reset actions, the 14-bit controller table and the parameter selection.
- `receive_rules.ts` - decides which channel and port a part receives (Rx CHANNEL and RX PORT) and builds the receive table
  (which parts receive each channel).

### MIDI tools

The `midi_tools/` directory: what works on a whole `BasicMIDI`.

- `midi_builder.ts` - `MIDIBuilder`, inherits from `BasicMIDI`. Used for building MIDI files from scratch.
- `midi_editor/` - `MIDIEditor`, the event-level editor behind `BasicMIDI.modify`.
- `parse_tracks.ts` - reads the events of a `BasicMIDI` and updates its loop points, lyrics, duration and so on (`flush`).
- `detect_ports.ts` - finds the ports of the tracks, the used parts and the number of channels.
- `port_tracker.ts` - `PortTracker` and `insertOnPort`, the MIDI port of each track and the wrap of MIDI Port events around a message for another port.
- `place_for_part.ts` - `placeForPart`, puts a message for one part where it reaches that part alone (its sole channel, part System Exclusive, a wrap for another port). `findPlaceForPart` and `putForPart` split it in two, so several messages can find their places before any goes in. Used by the RMIDI writer and the MIDI editor, each through its own `PartPlacer` (how events go in, and if a track can take MIDI Port events).
- `get_note_times.ts` - calculates the note times in seconds. Used by the web app's renderer to visualize them.
- `used_programs_and_keys.ts` - determines the presets and keys used by a MIDI file (`BasicMIDI.getUsedProgramsAndKeys`).
  It runs the `MIDIStateTracker` with the sound bank's preset lookup, counts every note for each part that receives
  it and resolves the GS user drum sets itself.
- `state_tracker/` - follows a whole file the way the synth plays it, through the rules in `rules/`. `rx_targets.ts`
  collects the channels each part could receive through Rx CHANNEL and RX PORT, which decide
  `BasicMIDI.midiChannelCount`.
    - `midi_state_tracker.ts` - `MIDIStateTracker` (internal), follows a `BasicMIDI` event by event like the synth
      does (part state, system), through the rules and the SysEx analyzer. It follows Rx CHANNEL and RX PORT, so a message
      reaches every part that receives its channel. Its class JSDoc lists the limits.
      `BasicMIDI` runs it when parsing for `usedParts` and `firstNoteOn`, the raw note ports
      (`playedDevicePorts`) decide `isMultiPort` and the silent ports of external playback.
    - `tracked_part.ts` - `TrackedPart`, the state the tracker keeps per part.
    - `tracker_channel.ts` - the voice message handlers (controllers, data entry, program change, notes).
    - `tracker_sysex.ts` - the System Exclusive acceptance and the analyzed entries.
    - `tracker_reset.ts` - the mirrored sequences: system reset, part reset, RP-15, set drums, part mode.
    - `part_parameters.ts` - the part parameter numbers the tracker reports as written (the 128 controllers, the
      channel MIDI parameters, the poly pressure, then the program). The external seek uses them to send kept values before a message that writes them again.
