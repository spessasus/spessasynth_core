/**
 * The Amiga periods of the notes C-1 to B-3, from the player of ProTracker 2.1A.
 */
export const MOD_PERIODS = [
    856, 808, 762, 720, 678, 640, 604, 570, 538, 508, 480, 453, 428, 404, 381,
    360, 339, 320, 302, 285, 269, 254, 240, 226, 214, 202, 190, 180, 170, 160,
    151, 143, 135, 127, 120, 113
];
const NOTES = [
    "C-",
    "C#",
    "D-",
    "D#",
    "E-",
    "F-",
    "F#",
    "G-",
    "G#",
    "A-",
    "A#",
    "B-"
];

interface MODSample {
    volume?: number;
    /**
     * In eighths of a semitone, from -8 to 7.
     */
    finetune?: number;
    /**
     * The length in sample points.
     */
    length?: number;
    /**
     * The first point and the length of the loop. By default, the whole sample is looped.
     */
    loop?: [number, number];
}

interface MODOptions {
    /**
     * The four letters that say how many channels there are.
     */
    tag?: string;
    channels?: number;
    samples?: MODSample[];
    /**
     * The patterns in the order they play, every pattern once by default.
     */
    orders?: number[];
    restart?: number;
}

/**
 * Builds a ProTracker module. All samples are a looped square wave with 64 points in each period.
 * @param patterns The first rows of each pattern, written like in ProTracker: `C-2 01 C20` is the note, the sample
 * and the effect. Dashes leave something out, a `|` is between the channels.
 * @param options What differs from a module with 4 channels and one sample at volume 64.
 */
export function modFile(
    patterns: string[][],
    {
        tag = "M.K.",
        channels = 4,
        samples = [{}],
        orders = patterns.map((_, i) => i),
        restart = 127
    }: MODOptions = {}
) {
    const patternSize = 64 * channels * 4;
    const lengths = samples.map(({ length = 64 }) => length);
    const file = new Uint8Array(
        1084 +
            patterns.length * patternSize +
            lengths.reduce((sum, length) => sum + length, 0)
    );
    const view = new DataView(file.buffer);
    const setText = (offset: number, text: string) => {
        file.set(new TextEncoder().encode(text), offset);
    };

    setText(0, "Test module");
    for (const [i, sample] of samples.entries()) {
        const { volume = 64, finetune = 0, loop = [0, lengths[i]] } = sample;
        const offset = 20 + i * 30;
        setText(offset, `Sample ${i + 1}`);
        // Lengths are in words of two bytes
        view.setUint16(offset + 22, lengths[i] / 2);
        file[offset + 24] = finetune & 0x0f;
        file[offset + 25] = volume;
        view.setUint16(offset + 26, loop[0] / 2);
        view.setUint16(offset + 28, loop[1] / 2);
    }
    file[950] = orders.length;
    file[951] = restart;
    file.set(orders, 952);
    setText(1080, tag);

    for (const [p, rows] of patterns.entries())
        for (const [r, row] of rows.entries())
            for (const [c, cell] of row.split("|").entries()) {
                const [note, sample = "--", effect = "000"] = cell
                    .trim()
                    .split(" ", 3);
                const period =
                    note === "---"
                        ? 0
                        : MOD_PERIODS[
                              NOTES.indexOf(note.slice(0, 2)) +
                                  12 * (Number(note[2]) - 1)
                          ];
                const number = sample === "--" ? 0 : Number(sample);
                const command = Number.parseInt(effect, 16);
                view.setUint32(
                    1084 + p * patternSize + (r * channels + c) * 4,
                    (((number & 0xf0) << 24) |
                        (period << 16) |
                        ((number & 0x0f) << 12) |
                        command) >>>
                        0
                );
            }

    let offset = 1084 + patterns.length * patternSize;
    for (const length of lengths)
        for (let i = 0; i < length; i++)
            file[offset++] = i % 64 < 32 ? 0x40 : 0xc0;
    return file;
}
