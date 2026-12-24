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

## Sound tests

`sound/<group>_test.ts` plays every song in `sound/songs/<group>` and compares its loudness with the text in `sound/expected/<group>`.
It looks at 9 frequency bands of both channels, four times a second. Differences up to 0.5 dB are fine.

- A failed test says which part of the song changed. If that is what you wanted, run it again with `-u` and commit the new text.
- `npm run test:sound -- <commit>` plays the songs with the code of that commit and with the current code.
  It lists what changed and writes both versions of the changed songs to `sound/output`, so you can listen to them.
  Without a commit it takes the last one. `--group <name>` plays only one group.
  With `--exact` it also fails when only the samples changed, for work that must not change the sound at all.
- GitHub does the same for each group in the `Sound` jobs, against the target branch of a pull request or the last push.
  A red one only means that the sound changed. The table and the WAV files are on the page of the run.
- A new song is one more file in a group. The first run stores its loudness.
  With `export const customVibrato = true` it plays with the synthesizer's own vibrato, which is off by default.
  With `export const everyInterpolation = true` it is played once with every interpolation type.
- The songs in `sound/songs/bank` test what a sound bank can do. They describe their own sounds with `bank_test_maker.ts`, and `test_bank.ts` has a line for each of these songs, so the sounds get into the bank.
- A new group is a folder with songs, a line in `sound/groups.ts` that says which effects its songs play with, and a `<group>_test.ts`.
