## This is the SoundFont and DLS parsing library.

The code here is responsible for parsing the SoundFont2/DLS file and
providing an easy way to get the data out.

- `sound_bank_loader.ts` is the entry point to loading sound bank files (`SoundBankLoader`), its default options are in `sound_bank_load_options.ts`.

- `sample_data.ts` handles the raw data of samples: its decoded audio and the points for writing files. The files themselves are read by `AudioFiles` in `src/utils/audio_files/`.

- `basic_soundbank` folder contains the classes that represent a sound bank file.

- `soundfont` folder contains the code for reading and writing SoundFont files (SF2, SF3 and SFe).

- `downloadable_sounds` folder contains the code for reading and writing a `.dls` file (and converting it into a BasicSoundBank representation).
