# This is the tests' folder.

It contains focused tests and test assets for `spessasynth_core`.
Run a test with `npx tsx <path>`. It exits with code 1 if a check failed.

- `midi` - `BasicMIDI` parsing, creation, conversion, editor and other tests.
- `midi_file` - test MIDI file generation and a MIDI test framework + wav rendering comparison framework.
- `needs_files` - scripts to run by hand with your own MIDI files and sound banks, see its README.
- `soundbank` - sound bank related tests.
- `synth` - synthesizer behavior, voice allocation, and performance tests.
- `utils` - WAV file reading and writing, and reading the headers of the audio files that samples are stored in. `check.ts` has the functions that the tests use to report their results (`check`, `checkEqual`, `checkQuiet` for long loops and `finish`).
- `files` - dump your various test files here, it is ignored in the repo! Some files required by `midi_file` should be put here.
