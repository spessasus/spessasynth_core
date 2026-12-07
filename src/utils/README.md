## This is the utility folder.

There are various utilities here used by the SpessaSynth library.

- `byte_functions` - low-level byte manipulation utilities.
- `audio_files` - everything about audio files: the WAV reader and writer, and the files that sound bank samples are stored in. The rest of core goes through the `AudioFiles` namespace in `audio_files.ts`, which reads their headers and length and decodes them. Supporting another format only needs changes here, and in the rules of the sound bank writers for what their format can carry.
    - `wav.ts` - reads and writes WAV files. The sound bank writers take the parts of a WAV file from here.
    - `deprecated.ts` - `audioToWav` and `wavToAudio`, the old names of the WAV functions, until 4.5.0.
    - `pcm.ts` - converts between the point formats of WAV files and floats. Sound bank code uses it for points too.
    - `vorbis.ts` - reads Ogg Vorbis streams. It's the only file that uses stb-vorbis.
- `midi_hacks.ts` - various MIDI bank select hacks.
