const NOTES = "C-C#D-D#E-F-F#G-G#A-A#B-";
const NO_NOTES: Record<string, number> = { "===": 255, "^^^": 254, "~~~": 253 };
// The first volume column value of each letter
const COLUMN: Record<string, number> = {
    v: 0,
    a: 65,
    b: 75,
    c: 85,
    d: 95,
    e: 105,
    f: 115,
    p: 128,
    g: 193,
    h: 203
};

interface ITSample {
    name?: string;
    volume?: number;
    globalVolume?: number;
    /**
     * From 0 to 64, it's not used by default.
     */
    pan?: number;
    length?: number;
    /**
     * The first point and the one after the last. By default, the whole sample is looped.
     */
    loop?: [number, number];
    sustainLoop?: [number, number];
    pingPong?: boolean;
    sustainPingPong?: boolean;
    /**
     * The sample rate of C-5.
     */
    c5Speed?: number;
    /**
     * Speed, depth, rate and waveform.
     */
    vibrato?: [number, number, number, number];
    /**
     * Sample data in another format: its flags, the byte that says how to convert it, and the bytes.
     */
    data?: { flags: number; convert: number; bytes: number[] };
}

interface ITEnvelope {
    /**
     * The ticks and the values, 0 to 64 for the volume and -32 to 32 for the others.
     */
    points: [number, number][];
    loop?: [number, number];
    sustainLoop?: [number, number];
    carry?: boolean;
}

interface ITInstrument {
    volume?: number;
    /**
     * From 0 to 64, it's not used by default.
     */
    pan?: number;
    /**
     * What a new note does to this one: 0 cut, 1 continue, 2 note off, 3 fade.
     */
    newNoteAction?: number;
    /**
     * What counts as a duplicate: 0 nothing, 1 the note, 2 the sample, 3 the instrument.
     */
    duplicateCheck?: number;
    /**
     * What happens to it: 0 cut, 1 note off, 2 fade.
     */
    duplicateAction?: number;
    /**
     * This much of 1024 is taken away on every tick.
     */
    fadeout?: number;
    pitchPanSeparation?: number;
    pitchPanCenter?: number;
    randomVolume?: number;
    randomPan?: number;
    cutoff?: number;
    resonance?: number;
    /**
     * The note (from 0) and the sample that a key plays. By default, all play the sample with the number of the instrument.
     */
    keys?: (key: number) => [number, number];
    volumeEnvelope?: ITEnvelope;
    panEnvelope?: ITEnvelope;
    pitchEnvelope?: ITEnvelope;
    /**
     * The pitch envelope with this moves the filter.
     */
    filterEnvelope?: ITEnvelope;
}

interface ITOptions {
    samples?: ITSample[];
    /**
     * Without them, the numbers in the patterns are samples.
     */
    instruments?: ITInstrument[];
    /**
     * The patterns in the order they play. 254 is a marker and 255 the end.
     */
    orders?: number[];
    linearSlides?: boolean;
    oldEffects?: boolean;
    compatibleGxx?: boolean;
    globalVolume?: number;
    mixVolume?: number;
    tempo?: number;
    /**
     * The pan of the channels, 32 is the center.
     */
    pans?: number[];
    channelVolumes?: number[];
    /**
     * The macros SF0 and Z80.
     */
    macros?: [string, string];
    /**
     * The versions of the tracker that made the file, and of the one that it is compatible with.
     */
    versions?: [number, number];
    /**
     * What OpenMPT adds behind everything else.
     */
    extensions?: number[];
}

/**
 * Builds an Impulse Tracker module. Its samples are a looped square wave with 64 points in each period.
 * @param patterns The first rows of each pattern, written like in Impulse Tracker: `C-5 01 v32 D04` is the note, the
 * instrument, the volume column and the effect. Dots leave something out, a `|` is between the channels.
 * The volume column has a letter in front, with `v` for the volume and `p` for the pan.
 * @param options What differs from a module with one sample at full volume.
 */
export function itFile(patterns: string[][], options: ITOptions = {}) {
    const {
        samples = [{}],
        instruments = [],
        orders = [...patterns.keys(), 255],
        linearSlides = true,
        oldEffects = false,
        compatibleGxx = false,
        globalVolume = 128,
        mixVolume = 48,
        tempo = 125,
        pans = [],
        channelVolumes = [],
        macros,
        versions = [0x2_14, 0x2_00],
        extensions = []
    } = options;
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

    const header = [
        ...text("IMPM", 4),
        ...text("Test module", 28),
        ...word(orders.length),
        ...word(instruments.length),
        ...word(samples.length),
        ...word(patterns.length),
        ...versions.flatMap((version) => word(version)),
        // Always stereo
        ...word(
            1 |
                (instruments.length > 0 ? 4 : 0) |
                (linearSlides ? 8 : 0) |
                (oldEffects ? 0x10 : 0) |
                (compatibleGxx ? 0x20 : 0)
        ),
        ...word(macros ? 8 : 0),
        // The speed is 6 and the pan separation full
        globalVolume,
        mixVolume,
        6,
        tempo,
        128,
        0,
        // No message
        ...new Array<number>(10).fill(0),
        ...Array.from({ length: 64 }, (_, i) => pans[i] ?? 32),
        ...Array.from({ length: 64 }, (_, i) => channelVolumes[i] ?? 64),
        ...orders
    ];
    // The macros are 9 general ones, then SF0 to SFF and Z80 to ZFF, with 32 letters each
    const macroBytes = macros
        ? [
              ...text("", 9 * 32),
              ...text(macros[0], 16 * 32),
              ...text(macros[1], 128 * 32)
          ]
        : [];

    // Everything after the header has its offset in there
    const parts = new Array<number[]>();
    const tableLength =
        (instruments.length + samples.length + patterns.length) * 4;
    let end = header.length + tableLength + macroBytes.length;
    const add = (part: number[]) => {
        parts.push(part);
        end += part.length;
        return end - part.length;
    };
    const instrumentOffsets = instruments.map((instrument, i) =>
        add(instrumentBytes(instrument, i + 1))
    );
    const patternOffsets = patterns.map((rows) => {
        // Impulse Tracker doesn't store empty patterns
        if (rows.length === 0) return 0;
        const packed = packRows(rows);
        // Every pattern has 64 rows
        return add([
            ...word(packed.length),
            ...word(64),
            ...long(0),
            ...packed
        ]);
    });
    const sampleOffsets = samples.map((sample, i) => {
        const { length = 64, loop = [0, length] } = sample;
        const {
            flags = 0,
            convert = 1,
            bytes = Array.from({ length }, (_, p) =>
                p % 64 < 32 ? 0x40 : 0xc0
            )
        } = sample.data ?? {};
        // The data comes after the header with its 80 bytes
        const headerOffset = add([
            ...text("IMPS", 17),
            sample.globalVolume ?? 64,
            1 |
                flags |
                (loop[1] > 0 ? 0x10 : 0) |
                (sample.sustainLoop ? 0x20 : 0) |
                (sample.pingPong ? 0x40 : 0) |
                (sample.sustainPingPong ? 0x80 : 0),
            sample.volume ?? 64,
            ...text(sample.name ?? `Sample ${i + 1}`, 26),
            convert,
            sample.pan === undefined ? 0 : sample.pan | 0x80,
            ...long(length),
            ...long(loop[0]),
            ...long(loop[1]),
            ...long(sample.c5Speed ?? 8363),
            ...(sample.sustainLoop ?? [0, 0]).flatMap((point) => long(point)),
            ...long(end + 80),
            ...(sample.vibrato ?? [0, 0, 0, 0])
        ]);
        add(bytes);
        return headerOffset;
    });
    return new Uint8Array([
        ...header,
        ...[...instrumentOffsets, ...sampleOffsets, ...patternOffsets].flatMap(
            (offset) => long(offset)
        ),
        ...macroBytes,
        ...parts.flat(),
        ...extensions
    ]);

    function instrumentBytes(instrument: ITInstrument, number: number) {
        const {
            keys = (key) => [key, number],
            volumeEnvelope,
            panEnvelope,
            pitchEnvelope,
            filterEnvelope,
            cutoff,
            resonance,
            pan = 0x80
        } = instrument;
        const envelope = (from?: ITEnvelope, flags = 0) => {
            const bytes = new Uint8Array(82);
            if (!from) return [...bytes];
            const { points, loop, sustainLoop, carry } = from;
            bytes.set([
                1 |
                    flags |
                    (loop ? 2 : 0) |
                    (sustainLoop ? 4 : 0) |
                    (carry ? 8 : 0),
                points.length,
                ...(loop ?? [0, 0]),
                ...(sustainLoop ?? [0, 0]),
                ...points.flatMap(([tick, value]) => [
                    value & 0xff,
                    ...word(tick)
                ])
            ]);
            return [...bytes];
        };
        return [
            ...text("IMPI", 17),
            instrument.newNoteAction ?? 0,
            instrument.duplicateCheck ?? 0,
            instrument.duplicateAction ?? 0,
            ...word(instrument.fadeout ?? 0),
            (instrument.pitchPanSeparation ?? 0) & 0xff,
            instrument.pitchPanCenter ?? 60,
            instrument.volume ?? 128,
            pan,
            instrument.randomVolume ?? 0,
            instrument.randomPan ?? 0,
            ...word(0),
            ...word(0),
            ...text(`Instrument ${number}`, 26),
            cutoff === undefined ? 0 : cutoff | 0x80,
            resonance === undefined ? 0 : resonance | 0x80,
            ...long(0),
            ...Array.from({ length: 120 }, (_, key) => keys(key)).flat(),
            ...envelope(volumeEnvelope),
            ...envelope(panEnvelope),
            ...envelope(
                pitchEnvelope ?? filterEnvelope,
                filterEnvelope && 0x80
            ),
            ...long(0)
        ];
    }
}

/**
 * Packs rows like Impulse Tracker does: a value that a channel had before is not written again.
 */
function packRows(rows: string[]) {
    const bytes = new Array<number>();
    const last = Array.from({ length: 64 }, () => ({
        mask: -1,
        values: ["", "", "", ""]
    }));
    for (const row of rows) {
        for (const [c, cell] of row.split("|").entries()) {
            const [note, number = "..", volume = "...", effect = ".00"] = (
                cell.trim() || "..."
            ).split(" ", 4);
            const values = [
                note === "..."
                    ? []
                    : [
                          NO_NOTES[note] ??
                              NOTES.indexOf(note.slice(0, 2)) / 2 +
                                  12 * Number(note[2])
                      ],
                number === ".." ? [] : [Number(number)],
                volume === "..."
                    ? []
                    : [COLUMN[volume[0]] + Number(volume.slice(1))],
                effect === ".00"
                    ? []
                    : [
                          "@ABCDEFGHIJKLMNOPQRSTUVWXYZ".indexOf(effect[0]),
                          Number.parseInt(effect.slice(1), 16)
                      ]
            ];
            const channel = last[c];
            let mask = 0;
            const written = new Array<number>();
            for (const [i, value] of values.entries()) {
                if (value.length === 0) continue;
                const text = value.join(",");
                if (text === channel.values[i]) mask |= 0x10 << i;
                else {
                    mask |= 1 << i;
                    written.push(...value);
                }
                channel.values[i] = text;
            }
            if (mask === 0) continue;
            bytes.push(
                ...(mask === channel.mask ? [c + 1] : [(c + 1) | 0x80, mask]),
                ...written
            );
            channel.mask = mask;
        }
        bytes.push(0);
    }
    // The other rows are empty
    return [...bytes, ...new Array<number>(64 - rows.length).fill(0)];
}
