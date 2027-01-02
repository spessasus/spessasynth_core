## This is the tracker folder.

The code here converts tracker modules (MOD, XM, S3M, IT) to MIDI with an embedded sound bank.
It uses both the MIDI and the sound bank folders, so neither of them imports from it.
All public symbols are exported through `exports.ts`.

- `song_loader.ts` - `SongLoader`, loads any song into a `BasicMIDI`: SMF, RMIDI, XMF and the tracker modules.
- `load_tracker_module.ts` - detects the module format and runs the conversion.
- `tracker_module.ts` - `TrackerModule`, the base class of all formats.
- `tracker_sound_bank.ts` - `TrackerSampleBank`, one SF2 preset per sample, plus presets for the sample variants created when the playback needs them.
- `tracker_channel.ts` - `TrackerChannel`, the playback state of a channel and the effects shared between formats.
- `tracker_midi_track.ts` - `TrackerMIDITrack`, writes the MIDI events of a channel.
- `tracker_pattern.ts` - `TrackerPattern`, the pattern data.
- `types.ts` - the format-agnostic samples, instruments and envelopes.
- `protracker.ts` - ProTracker MOD (also the base of the XM format).
- `fasttracker.ts` - Fast Tracker 2 XM.
- `screamtracker.ts` - Scream Tracker 3 S3M (shared effect memory).
- `impulsetracker.ts` - Impulse Tracker IT.

To add a new tracker format, extend `TrackerModule` (or an existing format) and add its detection to
`load_tracker_module.ts`.
