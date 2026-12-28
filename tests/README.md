# This is the tests' folder.

`npm test` runs all tests, which takes one to two minutes. They need no files of yours, because all songs, sound banks and samples are made in code.

- `midi` - reading, writing, converting and editing MIDI files, and the tables of system exclusive messages.
- `sequencer` - playback, seeking, loops, ports and the song list.
- `soundbank` - reading, writing and converting SFe, SoundFont and DLS files.
- `synth` - what the synthesizer does with its messages. `sfe` has the rules of the SFe specification and `xg_effects` all XG effect types.
- `tracker` - how MOD, S3M, XM and IT modules become a MIDI song with a sound bank. The expected values come from the documents of the formats, and from OpenMPT where they aren't clear.
- `sound` - songs that play one feature each, see [Sound tests](#sound-tests).
- `utils` - what several tests use, with tests of its own.
- `needs_files` - scripts to run by hand with your own MIDI files and sound banks, see [its README](needs_files/README.md).
- `files` - dump your various test files here, it is ignored in the repo! Some files required by `needs_files/vst` should be put here.

## Running tests

- `npm test` - all tests.
- `npm test -- tests/midi` - the files with this text in their path. Write `tests/sound/` with the slash, or it runs `tests/soundbank` too.
- `npm test -- tests/midi/smf_read_write_test.ts -t "part of the name"` - only the tests with this text in their name.
- `npm run test:watch` - keeps running and tests again after every change.

At most 3 files run at the same time, so the computer stays usable.

## Writing a test

The tests use [Vitest](https://vitest.dev). Every file ending in `_test.ts` in the folders above is found on its own, except in `needs_files`.
A new folder next to them has to be added in `vitest.config.js` and in `.github/workflows/pr-checks.yml`.

- A test is about one thing, and its name says what happens: `test("a reset turns it off", ...)`.
- Make the data in code. No test may read a file that isn't in the repo, and there are no binary files in it.
- Write the test first and look at it failing. A test that has never failed might not check anything.
- `expect(a).toBeNear(b, tolerance)` is our own. It is for anything measured, like a level in dB.
- `toEqual` compares typed arrays and written files by their values. In plain Vitest, two different files would be equal.

`utils` has the parts that most tests are made of:

- `render_bank.ts` - `makeBank` makes a sound bank with one sample, `synthWith` a synthesizer that plays it, and `renderLeft` the sound of some events.
- `measure_audio.ts` - the level, the frequency, and where a sound starts and ends.
- `midi_file.ts` - `midiFile` makes a song with ports, notes and markers. The messages that turn on GM, GM2, GS and XG are there too.
- `run_sequencer.ts` - plays songs with a sequencer, to a synthesizer or to an external output.
- `bank_of_patches.ts` - a sound bank with a preset for each patch you name, to see which one plays.
- `read_back.ts` and `sf2_file.ts` - write a sound bank and read it again, or look at the bytes of the file.
- `modulators.ts` - short ways to make modulators.
- `encode_vorbis.ts` and `it_file_builder.ts` - Ogg Vorbis samples and Impulse Tracker files.
- `tracker_files` - a builder for each module format, and `playModule`, which reads the sample, pitch, volume and pan of every tick back from the converted song.
- `describe_message.ts` - MIDI messages as text, so a failed test can be read.
- `warnings_of.ts` - the warnings that some code logs.
- `computing_time.ts` - for checks with a time limit. It doesn't count the time in which other programs run.

## Sound tests

`sound/<group>_test.ts` plays every song in `sound/songs/<group>` and compares its loudness with the text in `sound/expected/<group>`.
It looks at 9 frequency bands of both channels, four times a second. Differences up to 0.5 dB are fine.
`midi_test_maker.ts` writes the songs, and `test_bank.ts` is the sound bank that they play.

### When a sound test fails

It says which part of the song changed, and by how much.

- If you didn't want to change the sound, you found a bug.
- If you did, run `npm test -- tests/sound/<group>_test.ts -u` and commit the new text. The `-u` has to be the last word.

To hear the difference, use `npm run test:sound -- <commit>`. It plays the songs with the code of that commit and with the current code,
lists what changed and writes both versions of the changed songs to `sound/output`.

- Without a commit it takes the last one, so it shows what your uncommitted changes do.
- `--group <name>` plays only one group.
- `--exact` also fails when only the samples changed, for work that must not change the sound at all.
- A commit from before SFe 4 can't read the test bank, so every song shows an error with it.

### Adding a song

A new song is one more file in a group. The first run stores its loudness, so listen to it before you commit the text.

- With `export const customVibrato = true` it plays with the synthesizer's own vibrato, which is off by default.
- With `export const everyInterpolation = true` it is played once with every interpolation type.
- The songs in `sound/songs/bank` test what a sound bank can do. They describe their own sounds with `bank_test_maker.ts`, and `test_bank.ts` has a line for each of these songs, so the sounds get into the bank.
- A new group is a folder with songs, a line in `sound/groups.ts` that says which effects its songs play with, and a `<group>_test.ts`.

## On GitHub

Two workflows run for pull requests and for pushes to `master` and the version branches.

- `PR checks` runs the same tests as `npm test`, in four jobs. A red one means that something is broken, or that the stored text of a sound is missing or old.
- `Sound changes` runs when something in `src` or `tests/sound` changed. It plays the songs with the new code and with the target branch of the pull request, or with the push before. There is one job for each group.
  A red one only means that the sound of this group changed. That's fine if it was the plan, and a hint if it wasn't.
  The table and the WAV files of the changed songs are on the page of the run.
