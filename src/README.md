## This is the source folder.

Every folder is one module with its own `README.md`, and everything public goes through its `exports.ts`.

- `utils` - byte reading and writing, audio files, logging.
- `midi` - MIDI files: reading, writing, analyzing and editing. Also the MIDI rules and parameters the synthesizer follows.
- `soundbank` - sound banks: SF2, SF3, SFe and DLS.
- `tracker` - tracker modules, converted to MIDI with a sound bank.
- `synthesizer` - makes the sound.
- `sequencer` - plays MIDI files with the synthesizer.

### Module order

A module only imports from the ones before it, types included. ESLint checks it.

- `utils` <- `midi` <- `soundbank` <- `synthesizer` <- `sequencer`
- `soundbank` <- `tracker`
- Inside `midi`: `messages/` <- `rules/` <- `midi_tools/`

When a module needs something from a later one, it declares a small interface with only what it needs,
like `CallableSoundBank` in `midi` or `SF2Channel` in `soundbank`.
