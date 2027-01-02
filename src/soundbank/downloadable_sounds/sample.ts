import { DLSVerifier } from "./dls_verifier";
import { WaveSample } from "./wave_sample";
import { RIFFChunk } from "../../utils/riff_chunk";
import { getStringBytes } from "../../utils/byte_functions/string";
import {
    encodeLegacyText,
    readInfoText
} from "../../utils/byte_functions/utf8";
import { SpessaLog } from "../../utils/loggin";
import { ConsoleColors } from "../../utils/other";
import { BYTES_PER_POINT } from "../../utils/audio_files/pcm";
import {
    getFormatChunks,
    getWAVLength,
    readChunks,
    readWAVInfo,
    type WAVInfo
} from "../../utils/audio_files/wav";
import * as AudioFiles from "../../utils/audio_files/audio_files";
import { SampleTypes } from "../enums";
import type { BasicSoundBank } from "../basic_soundbank/basic_soundbank";
import { BasicSample } from "../basic_soundbank/basic_sample";
import { getPCMData } from "../sample_data";

/**
 * Gets the chunks of a wave as they are, except for the rate. DLS has no other place for the rate of a sample,
 * so the sample's rate replaces the one of the file, and the average bytes per second change with it.
 */
function keepWave(wav: WAVInfo, sampleRate: number) {
    const fmt = wav.fmt.slice();
    const view = new DataView(fmt.buffer);
    view.setUint32(4, sampleRate, true);
    if (wav.sampleRate > 0) {
        const average = (view.getUint32(8, true) * sampleRate) / wav.sampleRate;
        view.setUint32(8, Math.min(0xff_ff_ff_ff, Math.round(average)), true);
    }
    return {
        formatChunks: [
            RIFFChunk.write("fmt ", fmt),
            ...(wav.fact ? [RIFFChunk.write("fact", wav.fact)] : [])
        ],
        data: wav.data,
        silent: false
    };
}

export class DownloadableSoundsSample extends DLSVerifier {
    public waveSample = new WaveSample();
    public name = "Unnamed sample";
    /**
     * The sample rate from the `fmt ` chunk. It is read even for a format that can't be decoded,
     * or for a wave without its `data` chunk.
     */
    public sampleRate = 44_100;
    /**
     * A sample written as a single silent point can't loop. That happens when it has no data,
     * or data that can't be decoded and that DLS can't carry either.
     */
    public canLoop = true;
    /**
     * The chunks of the `wave` list to write.
     */
    private chunks = new Array<Uint8Array>();
    /**
     * The WAV file of a `wave` list that was read. The list holds the same chunks as a WAV file,
     * which ignores `wsmp` and `INFO`. A sample made for writing has only its chunks.
     */
    private file?: Uint8Array;
    /**
     * The length of a wave that was read without its data. Such a sample has no file and no chunks.
     */
    private lengthWithoutData?: number;

    /**
     * Reads a `wave` list.
     * @param waveChunk The list.
     * @param sampleData If the wave is kept. Without it, the sample gets only the rate and the length of the wave.
     */
    public static read(waveChunk: RIFFChunk, sampleData = true) {
        const chunks = this.verifyAndReadList(waveChunk, "wave");
        const sample = new DownloadableSoundsSample();

        // Read sample name
        const waveInfo = RIFFChunk.findListType(chunks, "INFO");
        if (waveInfo) {
            let infoChunk = RIFFChunk.read(waveInfo.data);
            while (
                infoChunk.header !== "INAM" &&
                waveInfo.data.currentIndex < waveInfo.data.length
            ) {
                infoChunk = RIFFChunk.read(waveInfo.data);
            }
            if (infoChunk.header === "INAM") {
                sample.name = readInfoText(infoChunk.data).trim();
            }
        }

        // Read wave sample
        const wsmpChunk = chunks.find((c) => c.header === "wsmp");
        if (wsmpChunk) {
            sample.waveSample = WaveSample.read(wsmpChunk);
        }

        let wav;
        if (sampleData) {
            // The chunks are views into the file, so they are copied once here
            const file = RIFFChunk.writeParts("RIFF", [
                getStringBytes("WAVE"),
                waveChunk.data.subarray(4)
            ]);
            sample.file = file;
            // So writing it gives the same list
            sample.chunks = [file.subarray(12)];
            wav = AudioFiles.inspect(file);
            // The reason is logged when it's played
            if (AudioFiles.getFormat(file) === "other")
                SpessaLog.warn(
                    `Sample ${sample.name} plays as silence: Core can't play its wave.`
                );
        } else {
            // Nothing of the wave is kept, so its headers are read in place
            wav = readWAVInfo(readChunks(waveChunk.data, 4));
            sample.lengthWithoutData =
                wav.kind === "wav" ? (getWAVLength(wav) ?? 0) : 0;
        }
        if (wav.kind === "wav" || wav.kind === "damaged")
            sample.sampleRate = wav.sampleRate ?? sample.sampleRate;
        return sample;
    }

    public static fromSFSample(sample: BasicSample) {
        const { formatChunks, data, silent } = this.getWave(sample);
        const waveSample = WaveSample.fromSFSample(sample);
        if (silent) waveSample.loops.length = 0;
        // The name is encoded like the INFO text of the bank
        const inam = RIFFChunk.writeParts("INAM", [
            encodeLegacyText(sample.name),
            new Uint8Array(1)
        ]);
        const dlsSample = new DownloadableSoundsSample();
        // The order of gm.dls and other DLS files. DLS 2.2 gives two other orders
        dlsSample.chunks = [
            ...formatChunks,
            waveSample.write(),
            ...RIFFChunk.getParts("data", [data]),
            RIFFChunk.write("INFO", inam, false, true)
        ];
        dlsSample.name = sample.name;
        dlsSample.sampleRate = sample.sampleRate;
        dlsSample.waveSample = waveSample;
        dlsSample.canLoop = !silent;
        return dlsSample;
    }

    /**
     * Gets the chunks of a sample's wave. Audio that plays keeps its points if they are 8 or 16-bit PCM or A-law,
     * and becomes 16-bit otherwise, since the oscillator plays only 8 and 16-bit PCM (DLS 2.2)
     * and native DirectMusic refused 24-bit and float waves.
     * A wave that core can't play is kept as it is if DLS can carry it, such as ADPCM, MP3 or stereo 16-bit PCM,
     * since other programs may play it. Anything else becomes one silent point.
     * @returns The `fmt ` and `fact` chunks, the sample data and if the sample was written as one silent point.
     */
    private static getWave(sample: BasicSample) {
        const rawData = sample.getRawData();
        const info = rawData && AudioFiles.inspect(rawData);
        const format = rawData && AudioFiles.getFormat(rawData);
        const carried =
            info?.kind === "wav" &&
            (info.tag === 1
                ? info.bits === 8 || info.bits === 16
                : info.tag !== 3)
                ? info
                : undefined;
        // Data that core can't decode isn't tried
        if (carried && format === "other")
            return keepWave(carried, sample.sampleRate);
        // 8-bit samples stay 8-bit and A-law keeps its points, the rest becomes 16-bit
        const points = getPCMData(
            sample,
            format === "u8" || format === "alaw" ? format : "s16le"
        );
        // Also kept when its format decodes but decoding fails, such as a length too long to hold in memory
        if (carried && points.silent)
            return keepWave(carried, sample.sampleRate);
        return {
            formatChunks: getFormatChunks(
                points.format,
                1,
                sample.sampleRate,
                points.data.length / BYTES_PER_POINT[points.format]
            ),
            data: points.data,
            silent: points.silent
        };
    }

    public toSFSample(soundBank: BasicSoundBank) {
        // DLS allows tuning to be a SHORT (32767 max), while SF uses BYTE (with 99 max -99 min)
        // Clamp it down and change root key if needed
        let originalKey = this.waveSample.unityNote;
        let pitchCorrection = this.waveSample.fineTune;
        const samplePitchSemitones = Math.trunc(pitchCorrection / 100);

        originalKey += samplePitchSemitones;
        pitchCorrection -= samplePitchSemitones * 100;

        let loopStart = 0;
        let loopEnd = 0;
        const loop = this.waveSample.loops[0];
        if (loop) {
            loopStart = loop.loopStart;
            loopEnd = loop.loopStart + loop.loopLength;
        }

        const sample = new BasicSample(
            this.name,
            this.sampleRate,
            originalKey,
            pitchCorrection,
            SampleTypes.monoSample,
            loopStart,
            loopEnd
        );
        if (this.lengthWithoutData === undefined) {
            // The chunks of a sample made for writing form a WAV file just like a list that was read
            const file =
                this.file ??
                RIFFChunk.writeParts("RIFF", [
                    getStringBytes("WAVE"),
                    ...this.chunks
                ]);
            sample.setRawData(file, AudioFiles.getLength(file) ?? 0);
        } else {
            // A wave read without its data gives the sample its length only
            sample.setRawData(new Uint8Array(0), this.lengthWithoutData);
            sample.releaseData();
        }
        soundBank.addSamples([sample]);
    }

    public write() {
        SpessaLog.info(
            `%cSaved %c${this.name}%c successfully!`,
            ConsoleColors.recognized,
            ConsoleColors.value,
            ConsoleColors.recognized
        );
        return RIFFChunk.getParts("wave", this.chunks, false, true);
    }
}
