# This is the tests' folder.

It contains focused tests and test assets for `spessasynth_core`.
Run all tests with `npm test`, or some of them with `npx vitest run <part of the path>`.
`npm run test:watch` keeps running and tests again after every change.

- `midi` - `BasicMIDI` parsing, creation, conversion, editor and other tests.
- `needs_files` - scripts to run by hand with your own MIDI files and sound banks, see its README.
- `soundbank` - sound bank related tests.
- `sound` - songs that play one feature each, grouped by what they play. `midi_test_maker.ts` writes them and `test_bank.ts` is the sound bank they play, made in code.
- `synth` - synthesizer behavior and voice allocation.
- `utils` - WAV file reading and writing, and reading the headers of the audio files that samples are stored in. `check.ts` has the functions that the tests use to report their results (`check`, `checkEqual`, `checkQuiet` for long loops and `finish`). `encode_vorbis.ts` and `it_file_builder.ts` make test files in code. `computing_time.ts` is for checks with a time limit.
- `files` - dump your various test files here, it is ignored in the repo! Some files required by `needs_files/vst` should be put here.
