import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import type { BasicSoundBank } from "../../basic_soundbank/basic_soundbank";
import type { ProgressFunction } from "../../types";
import { RIFFChunk } from "../../../utils/riff_chunk";
import type { BasicSample } from "../../basic_soundbank/basic_sample";
import { getPCMData } from "../../sample_data";
import * as AudioFiles from "../../../utils/audio_files/audio_files";
import {
    BYTES_PER_POINT,
    getWriteFormat
} from "../../../utils/audio_files/pcm";
import { getWAVHeader } from "../../../utils/audio_files/wav";
import { sf2AllowsRate } from "../sf2_compatibility";
import type { SampleAddress, SoundFontWriteFormat } from "./types";

/*
Sdta structure:

LIST chunk
- "sdta" ASCII string
- smpl chunk
- - raw data, or the containers in an SFe file
 */

/**
 * Gets the data of a sample in parts, so it does not have to be copied.
 * @param sample The sample.
 * @param format The format of the file.
 * @returns The parts, the length to store, if the sample is stored as a whole file
 * and if it was written as one silent point.
 */
function getSampleParts(sample: BasicSample, format: SoundFontWriteFormat) {
    const rawData = sample.getRawData();
    const isSFe = format === "sfe";
    // Not even compressed data is kept, since the rate can't be stored
    if (!isSFe && !sf2AllowsRate(sample))
        return {
            parts: [new Uint8Array(2)],
            length: 1,
            inBytes: false,
            silent: true
        };
    // A container written unchanged keeps its length (SFe 4.0, section 6.3)
    // eslint-disable-next-line unicorn/no-unnecessary-parameters -- It takes rawData where it is narrowed to a Uint8Array
    const unchanged = (file: Uint8Array) => ({
        parts: [file],
        length: sample.sampleLength,
        inBytes: true,
        silent: false
    });
    // SFe lists only some WAV formats (section 6.3). A sample that core plays in another one is converted
    // To the closest format that SFe lists: A-law to 16-bit, 32-bit integers and 64-bit floats to 32-bit floats
    const stored =
        rawData instanceof Uint8Array
            ? AudioFiles.getFormat(rawData)
            : undefined;
    const convertTo =
        isSFe &&
        stored !== undefined &&
        stored !== "vorbis" &&
        stored !== "flac" &&
        stored !== "other" &&
        getWriteFormat(stored) !== stored
            ? getWriteFormat(stored)
            : undefined;
    // SFe stores every other sample as a whole file. SF3 stores compressed data of any kind as it is.
    // That includes data that core can't decode (such as ADPCM): the SF3 flag allows any kind of compression,
    // So another program may be able to play it, as FluidSynth does with ADPCM.
    // SF3 has no sample length, so a stream that was cut in SFe plays in full there.
    // A-law stays A-law in SF3 too. It is a compression, and 16-bit points would take twice the space.
    // Only Ogg Vorbis is official in SF3, so whoever needs it encodes A-law and FLAC first
    if (
        rawData instanceof Uint8Array &&
        !convertTo &&
        (isSFe || (format === "sf3" && AudioFiles.isCompressed(rawData)))
    )
        return unchanged(rawData);

    // 16-bit points stay 16-bit in SFe, new audio is stored as floats
    const pcmFormat =
        convertTo ??
        (!isSFe || rawData instanceof Int16Array ? "s16le" : "f32le");
    const { data, silent } = getPCMData(sample, pcmFormat);
    // A file in a format that core decodes can still fail, such as one with a length too long to hold in memory.
    // SF3 keeps it unchanged like other data it can't convert, and SFe too, as section 6.3 allows for a sample
    // That can't be decoded
    if (
        silent &&
        rawData instanceof Uint8Array &&
        (format === "sf3" || convertTo)
    )
        return unchanged(rawData);
    const length = data.length / BYTES_PER_POINT[pcmFormat];
    if (!isSFe) return { parts: [data], length, inBytes: false, silent };
    return {
        parts: [
            getWAVHeader(
                data.length,
                pcmFormat,
                1,
                sample.sampleRate,
                0,
                `Sample "${sample.name}"`
            ),
            data
        ],
        length,
        inBytes: true,
        silent
    };
}

export function getSDTA(
    bank: BasicSoundBank,
    format: SoundFontWriteFormat,
    rf64: boolean,
    progressFunction?: ProgressFunction
) {
    // The samples are converted before they are placed, because SF3 puts a WAV file that can't be decoded
    // With the compressed samples instead of the PCM ones
    const written = bank.samples.map((s, index) => {
        const result = getSampleParts(s, format);
        progressFunction?.((index + 1) / bank.samples.length);
        SpessaLog.info(
            `%cWrote sample %c${index + 1}. ${s.name}%c of %c${bank.samples.length}.`,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info,
            ConsoleColors.recognized
        );
        return result;
    });
    // In SF3 files the PCM samples come first, as FluidSynth's SoundFont 3 format asks.
    // The other formats keep the order of the bank
    const indexes = [...bank.samples.keys()];
    const order = [
        ...indexes.filter((i) => !written[i].inBytes),
        ...indexes.filter((i) => written[i].inBytes)
    ];

    const sampleData: Uint8Array[] = [];
    const addresses = new Array<SampleAddress>(bank.samples.length);
    let offset = 0;

    for (const index of order) {
        const { parts, length, inBytes, silent } = written[index];
        const size = parts.reduce((sum, p) => sum + p.length, 0);

        /* 6.1 Sample Data Format in the smpl Sub-chunk
        Each sample is followed by a minimum of forty-six zero
        valued sample data points. These zero valued data points are necessary to guarantee that any reasonable upward pitch shift
        using any reasonable interpolator can loop on zero data at the end of the sound.
        This doesn't apply to sf3 and SFe tho
         */
        for (const part of parts) sampleData.push(part);
        const pointSize = inBytes ? 1 : 2;
        const start = offset / pointSize;
        // A loop point before the start can't be stored (SFe 4.0, section 9).
        // A silent sample is written as one point, and its loop would point past it.
        // In SF2 that plays the next sample, and SFe reads the point back as a real sample that keeps the loop.
        // A loop point past the end of the sample is written as it is, even past the end of smpl.
        // SFe and compressed SF3 samples keep the loop relative, the others count from the start of smpl
        // https://www.fluidsynth.org/wiki/SoundFont3Format
        const sample = bank.samples[index];
        const [loopStart, loopEnd] = (
            silent ? [0, 0] : [sample.loopStart, sample.loopEnd]
        ).map((point) =>
            Math.min(0xff_ff_ff_ff, Math.max(0, point) + (inBytes ? 0 : start))
        );
        addresses[index] = {
            start,
            end: (offset + size) / pointSize,
            inBytes,
            length,
            silent,
            loopStart,
            loopEnd
        };
        // PCM samples get the 46 zero points.
        // SFe stores every container at an even offset, with a pad byte after an odd one (SFe 4.0, section 6.3).
        // SF3 streams come after all PCM samples, so they don't need it, but get it the same way
        const pad = inBytes ? size % 2 : 92;
        if (pad) sampleData.push(new Uint8Array(pad));
        offset += size + pad;
    }

    const smpl = RIFFChunk.getParts("smpl", sampleData, rf64);
    return {
        sdta: RIFFChunk.getParts("sdta", smpl, rf64, true),
        addresses
    };
}
