const NOTES = "C-C#D-D#E-F-F#G-G#A-A#B-";
const EFFECTS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

interface XMSample {
    volume?: number;
    /**
     * From 0 to 255, 128 is the center.
     */
    pan?: number;
    /**
     * In 128ths of a semitone.
     */
    finetune?: number;
    relativeNote?: number;
    /**
     * The length in bytes, like the loop.
     */
    length?: number;
    /**
     * The first byte and the length of the loop. By default, the whole sample is looped.
     */
    loop?: [number, number];
    pingPong?: boolean;
    /**
     * Sample data in another format, with its bits of the type: 0x10 for 16 bits and 0x20 for stereo.
     * The length is only needed for packed data.
     */
    data?: { type: number; bytes: number[]; packed?: boolean };
}

interface XMEnvelope {
    /**
     * The ticks and the values from 0 to 64.
     */
    points: [number, number][];
    sustain?: number;
    loop?: [number, number];
}

interface XMInstrument {
    samples?: XMSample[];
    /**
     * The sample for each key.
     */
    keys?: (key: number) => number;
    volumeEnvelope?: XMEnvelope;
    panEnvelope?: XMEnvelope;
    /**
     * This much of 32768 is taken away on every tick after the note off.
     */
    fadeout?: number;
    /**
     * Type, sweep, depth and rate.
     */
    vibrato?: [number, number, number, number];
}

interface XMOptions {
    instruments?: XMInstrument[];
    orders?: number[];
    linear?: boolean;
    speed?: number;
    tempo?: number;
    /**
     * The parts that OpenMPT writes at the end of the file.
     */
    extensions?: [string, string][];
}

/**
 * Builds a Fast Tracker 2 module. Its samples are a looped square wave with 64 points in each period.
 * @param patterns The rows of each pattern, written like in Fast Tracker: `C-4 01 50 A04` is the note, the instrument,
 * the byte of the volume column and the effect. Dots leave something out, a `|` is between the channels.
 * A pattern has only the rows that are given.
 * @param options What differs from a module with linear slides and one sample at full volume.
 */
export function xmFile(
    patterns: string[][],
    {
        instruments = [{}],
        orders = [...patterns.keys()],
        linear = true,
        speed = 6,
        tempo = 125,
        extensions = []
    }: XMOptions = {}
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
    const channels = Math.max(
        ...patterns.flat().map((row) => row.split("|").length)
    );

    const envelopePoints = (envelope?: XMEnvelope) => {
        const points = envelope?.points ?? [];
        return [
            ...points.flat().flatMap((value) => word(value)),
            ...new Array<number>(48 - points.length * 4).fill(0)
        ];
    };
    const envelopeType = (envelope?: XMEnvelope) =>
        envelope
            ? 1 |
              (envelope.sustain === undefined ? 0 : 2) |
              (envelope.loop ? 4 : 0)
            : 0;
    const envelopeEnds = (envelope?: XMEnvelope) => [
        envelope?.sustain ?? 0,
        ...(envelope?.loop ?? [0, 0])
    ];

    return new Uint8Array([
        ...text("Extended Module: ", 17),
        ...text("Test module", 20),
        0x1a,
        ...text("Test", 20),
        ...word(0x1_04),
        ...long(276),
        ...word(orders.length),
        // It restarts at the first pattern
        ...word(0),
        ...word(channels),
        ...word(patterns.length),
        ...word(instruments.length),
        ...word(linear ? 1 : 0),
        ...word(speed),
        ...word(tempo),
        ...orders,
        ...new Array<number>(256 - orders.length).fill(0),
        ...patterns.flatMap((rows) => {
            const cells = rows.flatMap((row) => {
                const written = row.split("|");
                return Array.from({ length: channels }, (_, c) =>
                    cellBytes(written[c]?.trim() || "...")
                ).flat();
            });
            return [
                ...long(9),
                0,
                ...word(rows.length),
                ...word(cells.length),
                ...cells
            ];
        }),
        ...instruments.flatMap((instrument, i) => {
            const {
                samples = [{}],
                keys = () => 0,
                volumeEnvelope,
                panEnvelope,
                fadeout = 0,
                vibrato = [0, 0, 0, 0]
            } = instrument;
            const data = samples.map((sample) => sampleBytes(sample));
            return [
                ...long(263),
                ...text(`Instrument ${i + 1}`, 22),
                0,
                ...word(samples.length),
                ...long(40),
                ...Array.from({ length: 96 }, (_, key) => keys(key)),
                ...envelopePoints(volumeEnvelope),
                ...envelopePoints(panEnvelope),
                volumeEnvelope?.points.length ?? 0,
                panEnvelope?.points.length ?? 0,
                ...envelopeEnds(volumeEnvelope),
                ...envelopeEnds(panEnvelope),
                envelopeType(volumeEnvelope),
                envelopeType(panEnvelope),
                ...vibrato,
                ...word(fadeout),
                ...new Array<number>(22).fill(0),
                ...samples.flatMap((sample, s) => {
                    const { length = data[s].length } = sample;
                    const { loop = [0, length] } = sample;
                    return [
                        ...long(length),
                        ...long(loop[0]),
                        ...long(loop[1]),
                        sample.volume ?? 64,
                        (sample.finetune ?? 0) & 0xff,
                        (sample.data?.type ?? 0) |
                            (loop[1] > 0 ? (sample.pingPong ? 2 : 1) : 0),
                        sample.pan ?? 128,
                        (sample.relativeNote ?? 0) & 0xff,
                        sample.data?.packed ? 0xad : 0,
                        ...text(`Sample ${i + 1}.${s + 1}`, 22)
                    ];
                }),
                ...data.flat()
            ];
        }),
        // Song extensions have a size of two bytes
        ...extensions.flatMap(([id, string]) => [
            ...text(id, 4),
            ...(id.endsWith("PM")
                ? []
                : id === "AUTH"
                  ? word(string.length)
                  : long(string.length)),
            ...text(string, string.length)
        ])
    ]);
}

/**
 * The data of a sample, where each point is the difference to the one before.
 */
const sampleBytes = ({ length = 64, data }: XMSample) =>
    data?.bytes ??
    Array.from({ length }, (_, p) =>
        // From 0 to 64 at first, then between 64 and -64
        p === 0 ? 0x40 : p % 32 === 0 ? 0x80 : 0
    );

/**
 * Packs one cell like Fast Tracker does: a bit for each value that is there, or all five values.
 */
function cellBytes(cell: string) {
    const [note, number = "..", volume = "..", effect = "..."] = cell.split(
        " ",
        4
    );
    const values = [
        note === "..."
            ? 0
            : note === "==="
              ? 97
              : NOTES.indexOf(note.slice(0, 2)) / 2 + 12 * Number(note[2]) + 1,
        number === ".." ? 0 : Number(number),
        volume === ".." ? 0 : Number.parseInt(volume, 16),
        effect === "..." ? 0 : EFFECTS.indexOf(effect[0]),
        effect === "..." ? 0 : Number.parseInt(effect.slice(1), 16)
    ];
    if (values.every((value) => value > 0)) return values;
    let flags = 0x80;
    for (const [i, value] of values.entries()) if (value > 0) flags |= 1 << i;
    return [flags, ...values.filter((value) => value > 0)];
}
