import { createOggEncoder } from "wasm-media-encoders";
import { joinBytes } from "../soundbank/sfe_file_builder";

/**
 * Encodes audio to an Ogg Vorbis file. The same audio always gives the same file.
 * @param channels The audio of each channel, one or two of the same length.
 * @param sampleRate The sample rate in Hertz.
 * @param serialNumber Every stream in a chained file needs its own number.
 */
export async function encodeVorbis(
    channels: Float32Array[],
    sampleRate = 44_100,
    serialNumber = 1
) {
    const encoder = await createOggEncoder();
    encoder.configure({
        channels: channels.length === 1 ? 1 : 2,
        sampleRate,
        // The default of ffmpeg
        vbrQuality: 3,
        oggSerialNo: serialNumber
    });
    // The encoder writes to the same memory again, so its first result is copied
    const start = encoder.encode(channels).slice();
    return joinBytes(start, encoder.finalize());
}

/**
 * Encodes one second of a square wave to an Ogg Vorbis file.
 * @param channels The number of channels, one or two.
 * @param level The highest point of the wave.
 * @param serialNumber Every stream in a chained file needs its own number.
 */
export function encodeSquareWave(
    channels: number,
    level: number,
    serialNumber?: number
) {
    const wave = Float32Array.from({ length: 44_100 }, (_, i) =>
        Math.floor(i / 50) % 2 === 0 ? level : -level
    );
    return encodeVorbis(
        new Array<Float32Array>(channels).fill(wave),
        44_100,
        serialNumber
    );
}
