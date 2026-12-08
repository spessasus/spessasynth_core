import type { WaveFormat, WaveWriteFormat } from "../types";

/**
 * Pcm.ts
 * purpose: converts between the sample formats of WAV files and 32-bit floats
 */

/**
 * The size of one sample point, in bytes.
 */
export const BYTES_PER_POINT: Record<WaveFormat, number> = {
    u8: 1,
    s16le: 2,
    s24le: 3,
    s32le: 4,
    f32le: 4,
    f64le: 8,
    alaw: 1
};

/**
 * The format that keeps the most of the given one when writing.
 */
export function getWriteFormat(format: WaveFormat) {
    switch (format) {
        case "alaw": {
            return "s16le";
        }
        case "s32le":
        case "f64le": {
            return "f32le";
        }
        default: {
            return format;
        }
    }
}

/**
 * Makes NaN and infinity 0, in place. Other values are kept, even huge ones from a damaged file.
 * Every decoder uses it, so a sample plays the same in every container.
 */
export function zeroNonFinite(points: Float32Array) {
    for (let i = 0; i < points.length; i++) {
        if (!Number.isFinite(points[i])) points[i] = 0;
    }
}

/**
 * Decodes sample points to 32-bit floats. An incomplete last point is ignored.
 * @param data The sample data, at any offset in its buffer.
 * @param format The format of the data.
 * @param channels The amount of interleaved channels.
 * @returns One array per channel.
 */
export function decodePCM(data: Uint8Array, format: WaveFormat, channels = 1) {
    const size = BYTES_PER_POINT[format];
    const length = Math.floor(data.length / (size * channels));
    const count = length * channels;
    // Typed arrays can only start at a multiple of their point size
    if (size !== 3 && data.byteOffset % size !== 0) data = new Uint8Array(data);
    const { buffer, byteOffset } = data;

    const audioData = new Array<Float32Array>();
    for (let c = 0; c < channels; c++) {
        const points = new Float32Array(length);
        audioData.push(points);
        switch (format) {
            case "u8": {
                for (let i = 0, p = c; i < length; i++, p += channels)
                    points[i] = (data[p] - 128) / 128;
                break;
            }

            case "s16le": {
                const s16 = new Int16Array(buffer, byteOffset, count);
                for (let i = 0, p = c; i < length; i++, p += channels)
                    points[i] = s16[p] / 32_768;
                break;
            }

            case "s24le": {
                for (let i = 0, b = c * 3; i < length; i++, b += channels * 3) {
                    // Shifted up by 8 bits to get the sign
                    points[i] =
                        ((data[b] << 8) |
                            (data[b + 1] << 16) |
                            (data[b + 2] << 24)) /
                        0x80_00_00_00;
                }
                break;
            }

            case "s32le": {
                const s32 = new Int32Array(buffer, byteOffset, count);
                for (let i = 0, p = c; i < length; i++, p += channels)
                    points[i] = s32[p] / 0x80_00_00_00;
                break;
            }

            case "f32le":
            case "f64le": {
                const floats =
                    format === "f32le"
                        ? new Float32Array(buffer, byteOffset, count)
                        : new Float64Array(buffer, byteOffset, count);
                // A 64-bit value that is too large for 32 bits becomes infinity here, so it counts as 0 too
                for (let i = 0, p = c; i < length; i++, p += channels)
                    points[i] = floats[p];
                zeroNonFinite(points);
                break;
            }

            case "alaw": {
                for (let i = 0, p = c; i < length; i++, p += channels) {
                    // https://en.wikipedia.org/wiki/G.711#A-law
                    // Every other bit is flipped, and the highest one is the sign
                    const value = (data[p] ^ 0x55) & 0x7f;
                    const exponent = value >> 4;
                    let mantissa = ((value & 0xf) << 4) + 8;
                    // An exponent above 0 adds a leading 1
                    if (exponent > 0)
                        mantissa = (mantissa + 256) << (exponent - 1);
                    points[i] = (data[p] > 127 ? mantissa : -mantissa) / 32_768;
                }
                break;
            }
        }
    }
    return audioData;
}

/**
 * Encodes 32-bit floats to sample points. Values that don't fit the format are limited.
 * @param audioData One array per channel, they get interleaved.
 * @param format The format to write.
 * @param output Where to write the points. It has to have the right size and can start at any offset in its buffer.
 * @param gain The gain to apply.
 */
export function encodePCM(
    audioData: Float32Array[],
    format: WaveWriteFormat,
    output = new Uint8Array(
        audioData.length * audioData[0].length * BYTES_PER_POINT[format]
    ),
    gain = 1
) {
    const step = audioData.length * BYTES_PER_POINT[format];
    // Silence is 128 here, and a shorter channel leaves some of it
    if (format === "u8") output.fill(128);
    for (const [c, channel] of audioData.entries()) {
        // The first channel sets the length
        const points = channel.subarray(0, audioData[0].length);
        let b = c * BYTES_PER_POINT[format];
        // Math.round, Math.min and Math.max are several times slower here
        switch (format) {
            case "u8": {
                const scale = gain * 128;
                for (let i = 0; i < points.length; i++, b += step) {
                    // NaN is silence, like in the other formats
                    let value =
                        (Math.floor(points[i] * scale + 0.5) || 0) + 128;
                    if (value > 255) value = 255;
                    else if (value < 0) value = 0;
                    output[b] = value;
                }
                break;
            }

            case "s16le": {
                const scale = gain * 32_768;
                for (let i = 0; i < points.length; i++, b += step) {
                    let value = Math.floor(points[i] * scale + 0.5);
                    if (value > 32_767) value = 32_767;
                    else if (value < -32_768) value = -32_768;
                    output[b] = value;
                    output[b + 1] = value >> 8;
                }
                break;
            }

            case "s24le": {
                const scale = gain * 8_388_608;
                for (let i = 0; i < points.length; i++, b += step) {
                    let value = Math.floor(points[i] * scale + 0.5);
                    if (value > 8_388_607) value = 8_388_607;
                    else if (value < -8_388_608) value = -8_388_608;
                    output[b] = value;
                    output[b + 1] = value >> 8;
                    output[b + 2] = value >> 16;
                }
                break;
            }

            case "f32le": {
                const view = new DataView(
                    output.buffer,
                    output.byteOffset,
                    output.length
                );
                for (let i = 0; i < points.length; i++, b += step) {
                    const value = points[i] * gain;
                    view.setFloat32(
                        b,
                        Number.isFinite(value) ? value : 0,
                        true
                    );
                }
                break;
            }
        }
    }
    return output;
}
