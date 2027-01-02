// The names of presets, instruments, samples and curves. SFe stores UTF-8 with at most 40 bytes (SFe 4.0, section 5.6),
// The first 20 in pdta and the rest in xdta. SF2 has one byte for each character if they fit Latin-1
import { describe, expect, test } from "vitest";
import {
    type BasicSoundBank,
    CustomCurve,
    SoundBankCloner,
    SoundBankLoader
} from "../../src";
import { readBackSF2, readBackSFe } from "../utils/read_back";
import { makeBank, sineSample } from "../utils/render_bank";

/**
 * A bank where the preset, the instrument, the sample and the curve have the same name.
 */
function bankNamed(name: string) {
    const bank = makeBank(sineSample());
    bank.addCustomCurves([
        new CustomCurve(
            [
                { x: 0, y: 0 },
                { x: 16_384, y: 16_384 }
            ],
            name
        )
    ]);
    bank.presets[0].name = name;
    bank.instruments[0].name = name;
    bank.samples[0].name = name;
    return bank;
}

// SF2 has no curves
const sf2Names = (bank: BasicSoundBank) =>
    [bank.presets[0], bank.instruments[0], bank.samples[0]].map((e) => e.name);

// The curves of the default modulators are in front of the added one
const sfeNames = (bank: BasicSoundBank) => [
    ...sf2Names(bank),
    bank.customCurves[bank.customCurves.length - 1].name
];

/**
 * Loads a file after every place with the first bytes got the second ones.
 */
function loadChanged(file: ArrayBuffer, from: string, to: number[]) {
    const copy = file.slice(0);
    const bytes = new Uint8Array(copy);
    const search = Buffer.from(copy);
    for (let at = search.indexOf(from); at !== -1;) {
        bytes.set(to, at);
        at = search.indexOf(from, at + 1);
    }
    return SoundBankLoader.fromArrayBuffer(copy);
}

const four = (name: string) => [name, name, name, name];
const three = (name: string) => [name, name, name];

describe("SFe names", () => {
    for (const [what, name, expected] of [
        ["outside ASCII are kept", "Flöte ♪ 日本 🎹", "Flöte ♪ 日本 🎹"],
        [
            "can have a character in both halves",
            `${"a".repeat(19)}é and more`,
            `${"a".repeat(19)}é and more`
        ],
        [
            "can have 40 bytes",
            `${"日".repeat(12)}abcd`,
            `${"日".repeat(12)}abcd`
        ],
        [
            "are cut in front of a character that doesn't fit",
            `${"a".repeat(38)}日`,
            "a".repeat(38)
        ]
    ])
        test(what, () => {
            expect(sfeNames(readBackSFe(bankNamed(name)))).toEqual(
                four(expected)
            );
        });

    test("are UTF-8 in the file, and continue in xdta", () => {
        const file = Buffer.from(bankNamed(`${"a".repeat(19)}é`).writeSFe());
        const first = Buffer.from([...Buffer.from("a".repeat(19)), 0xc3]);
        const second = Buffer.from([0xa9, ...new Uint8Array(19)]);
        // The list with xdta is in front of pdta
        const xdta = file.indexOf("xdta");
        const pdta = file.indexOf("pdta");
        for (const chunk of ["phdr", "inst", "shdr"]) {
            const x = file.indexOf(chunk, xdta) + 8;
            const p = file.indexOf(chunk, pdta) + 8;
            expect(file.subarray(p, p + 20), chunk).toEqual(first);
            expect(file.subarray(x, x + 20), chunk).toEqual(second);
        }
    });

    test("show a replacement character for invalid bytes", () => {
        const bank = loadChanged(
            bankNamed("Cafe").writeSFe(),
            "Cafe",
            [0x43, 0x61, 0x66, 0xe9]
        );
        expect(sfeNames(bank)).toEqual(four("Caf\u{FFFD}"));
    });
});

describe("SF2 names", () => {
    test("are read as UTF-8 if they are valid, and as Latin-1 otherwise", () => {
        const file = bankNamed("Cafe_").writeSF2();
        for (const end of [[0xc3, 0xa9], [0xe9]])
            expect(
                sf2Names(
                    loadChanged(file, "Cafe_", [
                        0x43,
                        0x61,
                        0x66,
                        ...end,
                        ...(end.length === 1 ? [0] : [])
                    ])
                )
            ).toEqual(three("Café"));
    });

    test("are Latin-1 if they fit", () => {
        const bank = bankNamed("Café");
        const file = Buffer.from(bank.writeSF2());
        expect(file.includes(Buffer.from("Café", "latin1"))).toBe(true);
        expect(file.includes("Café")).toBe(false);
        expect(sf2Names(readBackSF2(bank))).toEqual(three("Café"));
    });

    // The low byte of a character above U+00FF could be 0 and end the name
    test("are UTF-8 if they don't fit Latin-1, so nothing is lost", () => {
        for (const name of ["Ālpha é 日本", "日本 🎹"])
            expect(sf2Names(readBackSF2(bankNamed(name)))).toEqual(three(name));
    });

    // Without extended limits only the first 20 bytes are written, and half a character would make all of it unreadable
    test("in UTF-8 are cut in front of a character that doesn't fit", () => {
        const bank = bankNamed("日".repeat(15));
        for (const [writeExtendedLimits, length] of [
            [false, 6],
            [true, 13]
        ] as const)
            expect(
                sf2Names(
                    SoundBankLoader.fromArrayBuffer(
                        bank.writeSF2({ writeExtendedLimits })
                    )
                )
            ).toEqual(three("日".repeat(length)));
    });

    test("of more than 20 bytes but not characters are kept whole", () => {
        const name = "日".repeat(10);
        expect(sf2Names(readBackSF2(bankNamed(name)))).toEqual(three(name));
    });

    test("in Latin-1 have 20 characters, or 40 with extended limits", () => {
        const bank = bankNamed("é".repeat(50));
        for (const [writeExtendedLimits, length] of [
            [false, 20],
            [true, 40]
        ] as const)
            expect(
                sf2Names(
                    SoundBankLoader.fromArrayBuffer(
                        bank.writeSF2({ writeExtendedLimits })
                    )
                )
            ).toEqual(three("é".repeat(length)));
    });
});

test("copies of a long name outside ASCII are still different in an SFe file", () => {
    const bank = bankNamed("é".repeat(20));
    const cloner = new SoundBankCloner(bank, { reuseByName: false });
    cloner.clonePreset(bank.presets[0]);
    cloner.clonePreset(bank.presets[0]);
    expect(readBackSFe(bank).presets.map((p) => p.name)).toEqual([
        "é".repeat(20),
        `${"é".repeat(18)}-1`,
        `${"é".repeat(18)}-2`
    ]);
});
