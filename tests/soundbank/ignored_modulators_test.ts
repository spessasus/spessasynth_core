// Assertion tests for the modulators that a reader ignores (SFe 4.0, section 7.4). They stay in the bank with the
// Destination "invalid", don't replace any other modulator and aren't written to SF2.
import { describe, expect, test } from "vitest";
import {
    type GeneratorType,
    GeneratorTypes,
    IndexedByteArray,
    MIDIControllers,
    Modulator,
    ModulatorCurveTypes,
    ModulatorSource,
    type ModulatorTransformType
} from "../../src";
import { MOD_BYTE_SIZE } from "../../src/soundbank/basic_soundbank/modulator";
import { readModulators } from "../../src/soundbank/soundfont/read/modulators";
import { writeWord } from "../../src/utils/byte_functions/little_endian";
import { RIFFChunk } from "../../src/utils/riff_chunk";
import { fromCC, linearCC } from "../utils/modulators";
import { readBackSF2, readBackSFe } from "../utils/read_back";
import { makeBank, sineSample } from "../utils/render_bank";

const {
    exclusiveClass,
    fineTune,
    initialAttenuation,
    invalid,
    keyRange,
    pan,
    startAddrsOffset
} = GeneratorTypes;
const { expression, mainVolume } = MIDIControllers;

describe("reading ignores a modulator with", () => {
    interface RawModulator {
        source?: number;
        destination?: number;
        amountSource?: number;
        transform?: number;
    }
    const CC = 0x80;
    function isIgnored(
        {
            source = CC | 5,
            destination = fineTune,
            amountSource = 0,
            transform = 0
        }: RawModulator,
        isSFe = true
    ) {
        const data = new IndexedByteArray(2 * MOD_BYTE_SIZE);
        for (const word of [source, destination, 100, amountSource, transform])
            writeWord(data, word);
        data.currentIndex = 0;
        const chunk = new RIFFChunk("imod", data.length, data);
        return readModulators(chunk, isSFe)[0].destination === invalid;
    }

    test("nothing special isn't one of them", () => {
        expect(isIgnored({})).toBe(false);
        for (const cc of [1, 5, 7, 31, 64, 97, 102, 119])
            expect(isIgnored({ source: CC | cc }), `CC ${cc}`).toBe(false);
        // The absolute value
        expect(isIgnored({ transform: 2 })).toBe(false);
    });

    const LINK = 127;
    for (const [name, modulator] of [
        ["a link as its source", { source: LINK }],
        ["a link as its amount source", { amountSource: LINK }],
        ["a link as its destination", { destination: 0x80_00 | fineTune }],
        ["the unknown curve type 5", { source: (5 << 10) | CC | 5 }],
        ["the unknown transform 1", { transform: 1 }],
        ["the unknown transform 7", { transform: 7 }],
        ["the unused destination 14", { destination: 14 }],
        ["the unknown destination 92", { destination: 92 }],
        ["the unknown destination 32767", { destination: 0x7f_ff }],
        ["CC 6 as its amount source", { amountSource: CC | 6 }]
    ] satisfies [string, RawModulator][])
        test(name, () => {
            expect(isIgnored(modulator)).toBe(true);
        });

    // SF2 calls them illegal or reserved for LSB controllers (section 8.2.1)
    for (const cc of [0, 6, 32, 33, 38, 43, 63, 98, 101, 120, 127])
        test(`CC ${cc} as its source`, () => {
            expect(isIgnored({ source: CC | cc })).toBe(true);
        });

    test("a link in an SF2 file", () => {
        expect(isIgnored({ source: LINK }, false)).toBe(true);
    });
});

describe("an ignored modulator doesn't replace the default one", () => {
    // Without the link or the transform it would turn the volume (CC 7) off
    const volume = (link: 0 | 127, transform: number) =>
        new Modulator(
            new ModulatorSource(
                mainVolume,
                ModulatorCurveTypes.concave,
                true,
                false,
                true
            ),
            new ModulatorSource(link),
            initialAttenuation,
            0,
            transform as ModulatorTransformType
        );
    const amountsOf = (modulator: Modulator, readBack: typeof readBackSFe) => {
        const bank = makeBank(sineSample(), {}, (zone) => {
            zone.addModulators([modulator]);
        });
        const [voice] = readBack(bank).presets[0].getVoiceParameters(60, 100);
        return voice.modulators
            .filter(
                (m) =>
                    m.destination === initialAttenuation &&
                    m.primarySource.isController(mainVolume)
            )
            .map((m) => m.transformAmount);
    };

    for (const [format, readBack] of [
        ["SFe", readBackSFe],
        ["SF2", readBackSF2]
    ] as const) {
        test(`with a link, in ${format}`, () => {
            expect(amountsOf(volume(127, 0), readBack)).toEqual([960]);
        });

        test(`with an unknown transform, in ${format}`, () => {
            expect(amountsOf(volume(0, 5), readBack)).toEqual([960]);
        });
    }

    test("and a valid one does", () => {
        expect(amountsOf(volume(0, 0), readBackSFe)).toEqual([0]);
    });
});

// Without this they could work again in an SF2 player
describe("writing SF2 leaves out", () => {
    const toDestination = (destination: GeneratorType) =>
        fromCC(expression, destination, 100);
    const destinationsIn = (list: readonly Modulator[]) =>
        list.map((m) => m.destination);
    const bank = makeBank(sineSample(), {}, (zone, b) => {
        zone.addModulators([
            toDestination(invalid),
            new Modulator(
                linearCC(expression),
                new ModulatorSource(),
                pan,
                100,
                1 as ModulatorTransformType
            ),
            toDestination(keyRange),
            toDestination(exclusiveClass)
        ]);
        b.defaultModulators = [...b.defaultModulators, toDestination(invalid)];
    });
    bank.presets[0].zones[0].addModulators([
        toDestination(exclusiveClass),
        toDestination(startAddrsOffset),
        toDestination(pan)
    ]);
    const read = readBackSF2(bank);

    test("the invalid ones of an instrument zone", () => {
        const [{ modulators }] = read.instruments[0].zones;
        expect(destinationsIn(modulators)).toEqual([exclusiveClass]);
    });

    test("the ones of a preset zone that only an instrument can have", () => {
        const [{ modulators }] = read.presets[0].zones;
        expect(destinationsIn(modulators)).toEqual([pan]);
    });

    test("the invalid ones of the default modulators", () => {
        expect(destinationsIn(read.defaultModulators)).not.toContain(invalid);
        expect(destinationsIn(read.defaultModulators)).toContain(pan);
    });

    // The default modulator of CC 71 is the lost one
    test("them without counting them as lost", () => {
        expect(bank.getSF2Losses()).toMatchObject({
            modulators: 0,
            defaultModulators: 1
        });
    });
});
