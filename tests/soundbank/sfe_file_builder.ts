// Builds small SFe and SoundFont 2 files byte by byte, without the writer of the library.
// The bank has one preset and one instrument with a zone for every sample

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

const generator = (type: number, value: number) =>
    joinBytes(number(type, 2), number(value, 2));

export interface TestSampleHeader {
    /**
     * The addresses as the file stores them, including the top 32 bits that go to xdta.
     */
    start: number;
    end: number;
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
     * "unsound" leaves out the last of the nine sub-chunks.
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
        xdta = "none",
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
                      new Uint8Array(18)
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
