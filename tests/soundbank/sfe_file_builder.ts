// Builds small SFe and SoundFont 2 files byte by byte, without the writer of the library.
// The bank has one preset and one instrument with a zone for every sample
import { AudioFiles, type SampleRawData } from "../../src";

const ascii = (text: string, length = text.length) => {
    const bytes = new Uint8Array(length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.codePointAt(i)!;
    return bytes;
};

const number = (value: number, bytes: number) => {
    const out = new Uint8Array(bytes);
    for (let i = 0; i < bytes; i++) {
        out[i] = value % 256;
        value = Math.floor(value / 256);
    }
    return out;
};

export function joinBytes(...parts: Uint8Array[]) {
    const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
    let offset = 0;
    for (const p of parts) {
        out.set(p, offset);
        offset += p.length;
    }
    return out;
}

/**
 * The length of a container in sample points, read here so the tests don't check the reader against itself.
 * A WAV file has the size of its data chunk, an Ogg stream the position of its last page. Anything else has 0.
 */
const containerLength = (container: Uint8Array) => {
    const view = new DataView(
        container.buffer,
        container.byteOffset,
        container.byteLength
    );
    const text = (at: number) =>
        String.fromCharCode(...container.subarray(at, at + 4));
    let length = 0;
    if (text(0) === "RIFF") {
        let pointSize = 0;
        for (let at = 12; at + 8 <= container.length;) {
            const size = view.getUint32(at + 4, true);
            if (text(at) === "fmt ")
                pointSize =
                    (view.getUint16(at + 22, true) / 8) *
                    view.getUint16(at + 10, true);
            if (text(at) === "data" && pointSize > 0)
                length = Math.floor(
                    Math.min(size, container.length - at - 8) / pointSize
                );
            at += 8 + size + (size % 2);
        }
    }
    for (let at = 0; text(at) === "OggS";) {
        // Without a packet that ends on the page, all bits are set
        if (view.getUint32(at + 6, true) !== 0xff_ff_ff_ff)
            length = view.getUint32(at + 6, true);
        const segments = container.subarray(
            at + 27,
            at + 27 + container[at + 26]
        );
        at +=
            27 +
            segments.length +
            segments.reduce((sum, size) => sum + size, 0);
    }
    return length;
};

const generator = (type: number, value: number) =>
    joinBytes(number(type, 2), number(value, 2));

export interface TestSampleHeader {
    /**
     * The addresses as the file stores them, including the top 32 bits that go to xdta.
     */
    start: number;
    end: number;
    /**
     * The length in xdta, by default the one of the container.
     */
    length?: number;
    loopStart?: number;
    loopEnd?: number;
    rate?: number;
    type?: number;
    link?: number;
    name?: string;
}

export interface TestFileOptions {
    magic?: "RIFF" | "RIFS";
    form?: string;
    major?: number;
    minor?: number;
    /**
     * More chunks for the INFO list.
     */
    info?: [string, Uint8Array][];
    /**
     * "unsound" leaves out the last of the nine sub-chunks. SFe files have a sound one by default, others have none.
     */
    xdta?: "none" | "sound" | "unsound";
    smpl: Uint8Array;
    /**
     * Bytes between the smpl sub-chunk and the pdta list.
     */
    sm24?: Uint8Array;
    samples: TestSampleHeader[];
}

/**
 * Builds the file.
 */
export function buildTestFile(options: TestFileOptions) {
    const {
        magic = "RIFF",
        form = "SFe4",
        major = form === "sfbk" ? 2 : 4,
        minor = 0,
        info = [],
        xdta = form === "SFe4" ? "sound" : "none",
        smpl,
        sm24,
        samples
    } = options;
    const chunk = (id: string, ...parts: Uint8Array[]) => {
        const data = joinBytes(...parts);
        return joinBytes(
            ascii(id),
            number(data.length, magic === "RIFS" ? 8 : 4),
            data,
            new Uint8Array(data.length % 2)
        );
    };
    const list = (type: string, ...parts: Uint8Array[]) =>
        chunk("LIST", ascii(type), ...parts);

    // The pdta records, or the xdta ones that hold the top halves
    const hydra = (top: boolean) => {
        const lowBits = 0x1_00_00_00_00;
        const shdr = samples.map((s, i) => {
            const name = s.name ?? `sample ${i}`;
            return top
                ? joinBytes(
                      ascii(name.slice(20, 40), 20),
                      number(Math.floor(s.start / lowBits), 4),
                      number(Math.floor(s.end / lowBits), 4),
                      new Uint8Array(8),
                      number(
                          form === "SFe4"
                              ? (s.length ??
                                    containerLength(
                                        smpl.subarray(s.start, s.end)
                                    ))
                              : 0,
                          4
                      ),
                      new Uint8Array(6)
                  )
                : joinBytes(
                      ascii(name.slice(0, 20), 20),
                      number(s.start % lowBits, 4),
                      number(s.end % lowBits, 4),
                      number(s.loopStart ?? 0, 4),
                      number(s.loopEnd ?? 0, 4),
                      number(s.rate ?? 44_100, 4),
                      number(60, 1),
                      number(0, 1),
                      number(s.link ?? 0, 2),
                      number(s.type ?? 1, 2)
                  );
        });
        const bag = (gen: number) =>
            top
                ? new Uint8Array(4)
                : joinBytes(number(gen, 2), new Uint8Array(2));
        const modulatorEnd = new Uint8Array(top && form === "SFe4" ? 16 : 10);
        const header = (name: string, rest: number, index = 0) =>
            joinBytes(
                ascii(top ? "" : name, 20),
                number(0, rest),
                number(top ? 0 : index, 2)
            );
        return [
            chunk(
                "phdr",
                header("preset", 4),
                new Uint8Array(12),
                header("EOP", 4, 1),
                new Uint8Array(12)
            ),
            chunk("pbag", bag(0), bag(1)),
            chunk("pmod", modulatorEnd),
            chunk(
                "pgen",
                ...(top ? [] : [generator(41, 0)]),
                new Uint8Array(4)
            ),
            chunk(
                "inst",
                header("instrument", 0),
                header("EOI", 0, samples.length)
            ),
            chunk(
                "ibag",
                ...samples.map((_, i) => bag(i)),
                bag(samples.length)
            ),
            chunk("imod", modulatorEnd),
            chunk(
                "igen",
                ...(top ? [] : samples.map((_, i) => generator(53, i))),
                new Uint8Array(4)
            ),
            chunk("shdr", ...shdr, new Uint8Array(46))
        ];
    };

    const file = [
        list(
            "INFO",
            chunk("ifil", number(major, 2), number(minor, 2)),
            chunk("isng", ascii("SFe 4", 6)),
            chunk("INAM", ascii("Test", 6)),
            chunk("DMOD", new Uint8Array(10)),
            ...info.map(([id, data]) => chunk(id, data)),
            ...(xdta === "none"
                ? []
                : [
                      list(
                          "xdta",
                          ...hydra(true).slice(0, xdta === "sound" ? 9 : 8)
                      )
                  ])
        ),
        list(
            "sdta",
            chunk("smpl", smpl),
            ...(sm24 ? [chunk("sm24", sm24)] : [])
        ),
        list("pdta", ...hydra(false))
    ];
    return chunk(magic, ascii(form), ...file).buffer;
}

/**
 * A mono WAV file with one format chunk and the given sample data.
 */
export function buildWAV(
    tag: number,
    bits: number,
    data: Uint8Array,
    options: {
        channels?: number;
        extensible?: boolean;
        // Cuts the format chunk to this size, for a damaged file
        formatSize?: number;
        dataSize?: number;
        before?: Uint8Array;
    } = {}
) {
    const { channels = 1, extensible = false, before } = options;
    const format = joinBytes(
        number(extensible ? 0xff_fe : tag, 2),
        number(channels, 2),
        // The rate of the container is ignored
        number(12_345, 4),
        number((12_345 * bits * channels) / 8, 4),
        number((bits * channels) / 8, 2),
        number(bits, 2),
        ...(extensible
            ? [
                  number(22, 2),
                  number(bits, 2),
                  number(4, 4),
                  number(tag, 2),
                  new Uint8Array(14)
              ]
            : [])
    ).subarray(0, options.formatSize);
    return joinBytes(
        ascii("RIFF"),
        // The size of the RIFF chunk is ignored too
        number(0, 4),
        ascii("WAVEfmt "),
        number(format.length, 4),
        format,
        before ?? new Uint8Array(0),
        ascii("data"),
        number(options.dataSize ?? data.length, 4),
        data
    );
}

/**
 * What AudioFiles.inspect() reads from data that has to be a WAV file.
 */
export function inspectWAV(data: SampleRawData | undefined) {
    const info = AudioFiles.inspect(data ?? new Uint8Array(0));
    if (info.kind !== "wav") throw new Error(`This is ${info.kind}.`);
    return info;
}

/**
 * Joins containers into one smpl chunk, each one at an even offset.
 */
export function packContainers(containers: Uint8Array[]) {
    const headers = new Array<TestSampleHeader>();
    const parts = new Array<Uint8Array>();
    let offset = 0;
    for (const c of containers) {
        headers.push({ start: offset, end: offset + c.length });
        parts.push(c, new Uint8Array(c.length % 2));
        offset += c.length + (c.length % 2);
    }
    return { smpl: joinBytes(...parts), headers };
}
