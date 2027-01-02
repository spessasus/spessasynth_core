const NOTES = "C-C#D-D#E-F-F#G-G#A-A#B-";

interface S3MSample {
    volume?: number;
    /**
     * The rate at which C-4 plays.
     */
    c2Speed?: number;
    /**
     * The length in sample points.
     */
    length?: number;
    /**
     * The first point and the one after the last of the loop. By default, the whole sample is looped.
     */
    loop?: [number, number];
    /**
     * Sample data in another format, with its flags: 2 for stereo and 4 for 16 bits.
     * The length is only needed for packed data.
     */
    data?: { flags: number; bytes: number[]; packed?: boolean };
    /**
     * An instrument for the AdLib chip instead of a sample.
     */
    adLib?: boolean;
}

interface S3MOptions {
    samples?: S3MSample[];
    orders?: number[];
    /**
     * The type of each channel, 0 to 7 are on the left and 8 to 15 on the right.
     */
    channels?: number[];
    /**
     * The pan of each channel from 0 to 15.
     */
    pans?: number[];
    stereo?: boolean;
    signed?: boolean;
    /**
     * The version of Scream Tracker that saved the file.
     */
    version?: number;
    flags?: number;
    globalVolume?: number;
    speed?: number;
    tempo?: number;
}

/**
 * Builds a Scream Tracker 3 module. Its samples are a looped square wave with 64 points in each period.
 * @param patterns The first rows of each pattern, written like in Scream Tracker: `C-4 01 32 D04` is the note, the
 * instrument, the volume and the effect. Dots leave something out, a `|` is between the channels.
 * @param options What differs from a stereo module with one sample at full volume and only channels on the left.
 */
export function s3mFile(
    patterns: string[][],
    {
        samples = [{}],
        orders = [...patterns.keys()],
        channels = Array.from(
            {
                length: Math.max(
                    1,
                    ...patterns.flat().map((row) => row.split("|").length)
                )
            },
            (_, i) => i
        ),
        pans,
        stereo = true,
        signed = false,
        version = 0x13_20,
        flags = 0,
        globalVolume = 64,
        speed = 6,
        tempo = 125
    }: S3MOptions = {}
) {
    const text = (string: string, length: number) => {
        const bytes = new Uint8Array(length);
        bytes.set(new TextEncoder().encode(string));
        return [...bytes];
    };
    const word = (value: number) => [value & 0xff, value >> 8];
    const long = (value: number) => [
        ...word(value & 0xff_ff),
        ...word(value >>> 16)
    ];
    // Everything starts at a multiple of 16 bytes
    const pad = (bytes: number[]) => [
        ...bytes,
        ...new Array<number>(-bytes.length & 15).fill(0)
    ];

    const patternBytes = patterns.map((rows) => {
        const packed = Array.from({ length: 64 }, (_, r) => [
            ...(rows[r] ?? "")
                .split("|")
                .flatMap((cell, c) => cellBytes(cell.trim() || "...", c)),
            0
        ]).flat();
        return pad([...word(packed.length + 2), ...packed]);
    });
    const data = samples.map((sample) =>
        pad(
            sample.data?.bytes ??
                Array.from({ length: sample.length ?? 64 }, (_, p) =>
                    p % 64 < 32 ? 0xc0 : 0x40
                )
        )
    );
    const headerSize = pad(
        new Array<number>(
            0x60 + orders.length + 2 * (samples.length + patterns.length) + 32
        ).fill(0)
    ).length;
    let offset = headerSize + 80 * samples.length;
    const place = (bytes: number[]) => {
        const start = offset / 16;
        offset += bytes.length;
        return start;
    };
    const patternPlaces = patternBytes.map((bytes) => place(bytes));
    const samplePlaces = data.map((bytes) => place(bytes));

    return new Uint8Array([
        ...pad([
            ...text("Test module", 28),
            0x1a,
            16,
            0,
            0,
            ...word(orders.length),
            ...word(samples.length),
            ...word(patterns.length),
            ...word(flags),
            ...word(version),
            ...word(signed ? 1 : 2),
            ...text("SCRM", 4),
            globalVolume,
            speed,
            tempo,
            stereo ? 0xb0 : 0x30,
            0,
            pans ? 252 : 0,
            ...new Array<number>(10).fill(0),
            ...Array.from({ length: 32 }, (_, c) => channels[c] ?? 255),
            ...orders,
            ...samples.flatMap((_, i) => word((headerSize + 80 * i) / 16)),
            ...patternPlaces.flatMap((start) => word(start)),
            ...Array.from({ length: 32 }, (_, c) =>
                pans?.[c] === undefined ? 0 : 0x20 | pans[c]
            )
        ]),
        ...samples.flatMap((sample, i) => {
            const bytes = sample.data?.bytes.length ?? 64;
            const sampleFlags = sample.data?.flags ?? 0;
            const length =
                sample.length ??
                bytes / (sampleFlags & 2 ? 2 : 1) / (sampleFlags & 4 ? 2 : 1);
            const { loop = [0, length] } = sample;
            return [
                sample.adLib ? 2 : 1,
                ...new Array<number>(12).fill(0),
                0,
                ...word(samplePlaces[i]),
                ...long(length),
                ...long(loop[0]),
                ...long(loop[1]),
                sample.volume ?? 64,
                0,
                sample.data?.packed ? 4 : 0,
                sampleFlags | (loop[1] > 0 ? 1 : 0),
                ...long(sample.c2Speed ?? 8363),
                ...new Array<number>(12).fill(0),
                ...text(`Sample ${i + 1}`, 28),
                ...text("SCRS", 4)
            ];
        }),
        ...patternBytes.flat(),
        ...data.flat()
    ]);
}

function cellBytes(cell: string, channel: number) {
    const [note, number = "..", volume = "..", effect = "..."] = cell.split(
        " ",
        4
    );
    const bytes = [channel];
    if (note !== "..." || number !== "..") {
        bytes[0] |= 32;
        bytes.push(
            note === "..."
                ? 255
                : note === "^^^"
                  ? 254
                  : (Number(note[2]) << 4) |
                    (NOTES.indexOf(note.slice(0, 2)) / 2),
            number === ".." ? 0 : Number(number)
        );
    }
    if (volume !== "..") {
        bytes[0] |= 64;
        bytes.push(Number(volume));
    }
    if (effect !== "...") {
        bytes[0] |= 128;
        bytes.push(
            effect.codePointAt(0)! - 64,
            Number.parseInt(effect.slice(1), 16)
        );
    }
    return bytes.length > 1 ? bytes : [];
}
