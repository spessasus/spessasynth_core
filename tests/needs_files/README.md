# Scripts that need your files

These scripts don't belong to the tests, because they need a MIDI file or a sound bank from your computer, or only measure how fast something is.
Run one with `npx tsx tests/needs_files/<folder>/<script>.ts` and the paths from the tables. Nearly all of them print what they need if a path is missing.

`vst` renders the test songs with VST plugins and has its own README.

## midi

| Script                        | Paths                  | What it does                                                                                                                   |
| ----------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `analyze_midi_data`           | MIDI file              | Prints the first note of each part, the selected parameters and what each system exclusive does                                |
| `display_message_finder_test` | folder, output folder  | Copies the MIDI files with GS or XG display messages to the output folder                                                      |
| `loop_detection_test`         | MIDI file              | Prints the loop points                                                                                                         |
| `midi_editor_cc_74_test`      | MIDI file, output file | Sets CC 74 (brightness) of every channel                                                                                       |
| `midi_editor_drums_on`        | MIDI file, output file | Turns the first channel into a drum channel                                                                                    |
| `midi_editor_effects_test`    | MIDI file, output file | Sets the GS reverb                                                                                                             |
| `midi_editor_midi_params`     | MIDI file, output file | Changes key, tuning, volume and pan. Most channels get a random tuning                                                         |
| `midi_editor_transpose_test`  | MIDI file, output file | Tunes every channel except the drums 65 cents higher                                                                           |
| `midi_editor_user_drum`       | MIDI file, output file | Plays the drums with a user drum set                                                                                           |
| `midi_loading_benchmark`      | MIDI file              | Measures how long it takes to parse and load a song                                                                            |
| `rmidi_date_detection_test`   | folder                 | Prints the creation date of each RMIDI file, as it is stored and as a date                                                     |
| `rmidi_tone_number`           | sound bank             | Writes `rmidi_tone_number.mid` with the bank inside. It selects sounds with a program change and with the GS TONE NUMBER SysEx |

## soundbank

| Script                        | Paths                   | What it does                                                          |
| ----------------------------- | ----------------------- | --------------------------------------------------------------------- |
| `instrument_flattener_tester` | sound bank, output file | Writes an SF2 file with one instrument for each preset                |
| `rf64_32_test`                | sound bank, output file | Converts a bank to SFe, reads that and writes it as SF2               |
| `rf64_test`                   | sound bank, output file | Converts a bank to SFe, reads that and writes it as SFe again         |
| `sf_date_detection_test`      | folder                  | Loads every sound bank under 2 GB and stops at one that can't be read |
| `sf_stats`                    | sound bank              | Counts the generators and modulators                                  |

## synth

| Script                      | Paths                                                  | What it does                                                                      |
| --------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `auto_allocate_voices_test` | sound bank, MIDI file                                  | Starts with a single voice, lets the synthesizer add more and writes `result.wav` |
| `curve_speed`               | none                                                   | Measures what custom modulator curves cost                                        |
| `new_channel_empty_test`    | MIDI file                                              | Plays a song without any sound bank and with one more channel                     |
| `performance_test`          | sound bank, MIDI file                                  | Measures how fast a song is rendered                                              |
| `performance_test_profile`  | `files/profile.sf2` and `files/profile.mid` next to it | The same with a CPU profile that Chrome can open                                  |
| `play_crash_note`           | sound bank                                             | Plays a crash cymbal on the speakers with `ffplay`                                |
