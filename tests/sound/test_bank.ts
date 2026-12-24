import {
    BasicInstrument,
    BasicPreset,
    BasicSample,
    BasicSoundBank,
    CustomCurve,
    GeneratorTypes,
    Modulator,
    SampleTypes
} from "../../src";
import { splitmix32 } from "../../src/utils/other";
import { encodeVorbis } from "../utils/encode_vorbis";
import {
    type Generators,
    hertz,
    seconds,
    SONG_BANK_MSB
} from "./bank_test_maker";
import { song as bankEnvelopes } from "./songs/bank/bank_envelopes";
import { song as bankFilter } from "./songs/bank/bank_filter";
import { song as bankSFe } from "./songs/bank/bank_sfe";
import { song as bankSplits } from "./songs/bank/bank_splits";

const SAMPLE_RATE = 44_100;

const LOOP: Generators = { sampleModes: 1 };

/**
 * Creates a sample. Its loop is the whole sample.
 */
function createSample(name: string, originalKey: number, data: Float32Array) {
    const sample = new BasicSample(
        name,
        SAMPLE_RATE,
        originalKey,
        0,
        SampleTypes.monoSample,
        0,
        data.length
    );
    sample.setAudioData(data, SAMPLE_RATE);
    return sample;
}

/**
 * Creates a wave of 220 Hz (key 57) from its overtones. It holds 11 whole periods, so the loop doesn't click.
 * @param name The name of the sample.
 * @param level The level of an overtone, 1 is the note itself.
 */
function createWave(name: string, level: (overtone: number) => number) {
    const data = Float32Array.from({ length: 2205 }, (_, i) => {
        let point = 0;
        for (let n = 1; n <= 100; n++)
            point += level(n) * Math.sin((2 * Math.PI * 11 * n * i) / 2205);
        return 0.5 * point;
    });
    return createSample(name, 57, data);
}

/**
 * Creates a sample that plays once.
 * @param name The name of the sample.
 * @param length The length in seconds, the last 10 ms fade out.
 * @param getPoint The sample point at a time in seconds.
 */
function createHit(
    name: string,
    length: number,
    getPoint: (time: number) => number
) {
    const data = Float32Array.from(
        { length: Math.round(length * SAMPLE_RATE) },
        (_, i) => {
            const time = i / SAMPLE_RATE;
            return getPoint(time) * Math.min(1, (length - time) / 0.01);
        }
    );
    return createSample(name, 57, data);
}

function addZone(
    instrument: BasicInstrument,
    sample: BasicSample,
    generators: Generators
) {
    const zone = instrument.createZone(sample);
    zone.setGenerator(GeneratorTypes.releaseVolEnv, seconds(0.1));
    for (const [name, value] of Object.entries(generators))
        zone.setGenerator(
            GeneratorTypes[name as keyof typeof GeneratorTypes],
            value
        );
    return zone;
}

/**
 * Creates the sound bank of the songs. It has every GM program and two drum kits, all made in code,
 * and it is the same every time.
 *
 * A song that needs another sound gets a new preset at a free bank number.
 * Changing a sound changes the stored loudness of all songs that play it.
 */
export async function makeTestBank() {
    // One sample is compressed and silent until its decoder is ready
    await BasicSoundBank.ready;
    const bank = new BasicSoundBank();
    bank.soundBankInfo.name = "Test bank";

    // Samples
    const random = splitmix32(1);
    const white = Float32Array.from(
        { length: SAMPLE_RATE },
        () => 2 * random() - 1
    );
    const noise = createSample("noise", 60, white);
    // Without the low part
    const metal = createSample(
        "metal",
        60,
        white.map((point, i) => 0.5 * (point - white.at(i - 1)!))
    );
    const saw = createWave("saw", (n) => 1 / n);
    const square = createWave("square", (n) => (n % 2) / n);
    const organ = createWave("organ", (n) => [0, 1, 0.5, 0.35][n] ?? 0);
    const left = createWave("slow L", (n) => (n % 2 === 0 ? 0.3 : 1) / n);
    const right = createWave("slow R", (n) => (n % 2 === 0 ? 1 : 0.3) / n);
    left.setLinkedSample(right, SampleTypes.leftSample);
    const pluck = createHit("pluck", 0.8, (time) => {
        let point = 0;
        for (let n = 1; n <= 20; n++)
            point +=
                (Math.exp(-(3 + 2 * n) * time) / n) *
                Math.sin(2 * Math.PI * 220 * n * time);
        return 0.5 * point;
    });
    pluck.setRawData(
        await encodeVorbis([pluck.getAudioData()], SAMPLE_RATE),
        pluck.sampleLength
    );
    // Both fall in pitch
    const kick = createHit(
        "kick",
        0.35,
        (time) =>
            0.9 *
            Math.exp(-12 * time) *
            Math.sin(2 * Math.PI * (50 * time + 3 * (1 - Math.exp(-30 * time))))
    );
    const tom = createHit(
        "tom",
        0.5,
        (time) =>
            0.9 *
            Math.exp(-8 * time) *
            Math.sin(
                2 * Math.PI * (110 * time + 2 * (1 - Math.exp(-20 * time)))
            )
    );
    const snare = createHit(
        "snare",
        0.3,
        (time) =>
            Math.exp(-18 * time) *
            (0.5 * white[Math.round(time * SAMPLE_RATE)] +
                0.4 * Math.sin(2 * Math.PI * 185 * time))
    );
    // Three tones, one after another. The middle one is the loop and fades out
    const parts = createHit("parts", 1.2, (time) => {
        const [level, frequency] =
            time < 0.3
                ? [0.5, 220]
                : time < 0.8
                  ? [0.9 - time, 440]
                  : [0.3, 880];
        return level * Math.sin(2 * Math.PI * frequency * time);
    });
    parts.loopStart = 0.3 * SAMPLE_RATE;
    parts.loopEnd = 0.8 * SAMPLE_RATE;
    bank.addSamples([
        noise,
        metal,
        saw,
        square,
        organ,
        left,
        right,
        pluck,
        kick,
        tom,
        snare,
        parts
    ]);

    const addInstrument = (
        name: string,
        ...zones: [sample: BasicSample, generators: Generators][]
    ) => {
        const instrument = new BasicInstrument();
        instrument.name = name;
        for (const [sample, generators] of zones)
            addZone(instrument, sample, generators);
        bank.addInstruments([instrument]);
        return instrument;
    };
    const addPreset = (
        name: string,
        instrument: BasicInstrument,
        program: number,
        bankMSB = 0,
        bankLSB = 0
    ) => {
        const preset = new BasicPreset(bank);
        preset.name = name;
        preset.program = program;
        preset.bankMSB = bankMSB;
        preset.bankLSB = bankLSB;
        preset.createZone(instrument);
        bank.addPresets([preset]);
        return preset;
    };

    // The 128 programs
    const slowEnvelope: Generators = {
        ...LOOP,
        attackVolEnv: seconds(0.3),
        releaseVolEnv: seconds(0.6)
    };
    const plucks = addInstrument("pluck", [pluck, {}]);
    const organs = addInstrument("organ", [organ, LOOP]);
    const squares = addInstrument("square", [square, LOOP]);
    const moving = addInstrument("moving", [
        saw,
        {
            ...LOOP,
            releaseVolEnv: seconds(0.3),
            initialFilterFc: hertz(500),
            initialFilterQ: 100,
            modEnvToFilterFc: 3600,
            attackModEnv: seconds(0.1),
            decayModEnv: seconds(0.5),
            sustainModEnv: 600,
            releaseModEnv: seconds(0.3),
            delayVibLFO: seconds(0.2),
            freqVibLFO: hertz(5.5),
            vibLfoToPitch: 30,
            freqModLFO: hertz(3),
            modLfoToVolume: 40
        }
    ]);
    const programs = new Array<BasicInstrument>(128)
        .fill(
            addInstrument("noise", [
                noise,
                { ...LOOP, initialFilterFc: hertz(1500), initialFilterQ: 200 }
            ])
        )
        .fill(plucks, 0, 16)
        .fill(organs, 16, 24)
        .fill(plucks, 24, 32)
        .fill(
            addInstrument("bass", [
                saw,
                { ...LOOP, initialFilterFc: hertz(600) }
            ]),
            32,
            40
        )
        .fill(
            addInstrument(
                "slow",
                [left, { ...slowEnvelope, pan: -500 }],
                [right, { ...slowEnvelope, pan: 500 }]
            ),
            40,
            56
        )
        .fill(moving, 56, 64)
        .fill(squares, 64, 88)
        .fill(organs, 72, 80)
        .fill(addInstrument("saw", [saw, LOOP]), 81, 82)
        .fill(moving, 88, 96)
        .fill(plucks, 104, 112);
    for (const [program, instrument] of programs.entries())
        addPreset(`${instrument.name} ${program}`, instrument, program);

    // The other banks that the songs select. Each is a pulse of another width, so a wrong bank can be heard.
    // A saw minus the same saw a bit later is a pulse. One period has 200 points
    const points = saw.getAudioData();
    for (const [bankMSB, bankLSB, program, width] of [
        [1, 0, 80, 67],
        [1, 1, 80, 50],
        [8, 1, 80, 40],
        [16, 3, 80, 33],
        [0, 6, 80, 28],
        [0, 66, 80, 25],
        [1, 0, 81, 22],
        [0, 3, 81, 20],
        // One for each GS map
        [0, 1, 82, 45],
        [0, 2, 82, 25],
        [0, 3, 82, 12]
    ]) {
        const name = `pulse ${bankMSB}:${bankLSB}:${program}`;
        const pulse = createSample(
            name,
            57,
            points.map((point, i) => 0.5 * (point - points.at(i - width)!))
        );
        bank.addSamples([pulse]);
        addPreset(
            name,
            addInstrument(name, [pulse, LOOP]),
            program,
            bankMSB,
            bankLSB
        );
    }

    // The sounds that come with a song
    for (const { bankLSB, sounds } of [
        bankEnvelopes,
        bankFilter,
        bankSplits,
        bankSFe
    ]) {
        for (const [program, { name, zones }] of sounds.entries()) {
            const instrument = addInstrument(name);
            for (const zone of zones) {
                const {
                    sample,
                    keys,
                    velocities,
                    modulators = [],
                    ...generators
                } = zone;
                const added = addZone(
                    instrument,
                    bank.samples.find((s) => s.name === sample)!,
                    generators
                );
                if (keys) added.keyRange = keys;
                if (velocities) added.velRange = velocities;
                // Copies, because a modulator belongs to one zone only and the bank can be made again
                added.addModulators(
                    ...modulators.map((m) => Modulator.copyFrom(m))
                );
                bank.addCustomCurves(
                    modulators
                        .map((m) => m.primarySource.curve)
                        .filter((curve) => curve instanceof CustomCurve)
                );
            }
            addPreset(name, instrument, program, SONG_BANK_MSB, bankLSB);
        }
    }

    // The drum kits
    const kit = addInstrument("kit");
    const addDrum = (
        keys: number[],
        sample: BasicSample,
        generators: Generators = {}
    ) => {
        for (const key of keys) {
            const zone = addZone(kit, sample, {
                scaleTuning: 0,
                ...generators
            });
            zone.keyRange = { min: key, max: key };
        }
    };
    const addMetal = (
        keys: number[],
        length: number,
        generators: Generators = {}
    ) => {
        addDrum(keys, metal, {
            ...LOOP,
            decayVolEnv: seconds(length),
            sustainVolEnv: 1000,
            ...generators
        });
    };
    addDrum([35, 36], kick);
    addDrum([38, 40], snare);
    for (const [i, key] of [41, 43, 45, 47, 48, 50].entries())
        addDrum([key], tom, { coarseTune: 2 * i - 5 });
    // Crash and ride
    addMetal([49, 57], 3);
    addMetal([51, 59], 1.5, { coarseTune: 7 });
    // The hi-hats cut each other
    addMetal([42, 44], 0.4, { exclusiveClass: 1 });
    addMetal([46], 1, { exclusiveClass: 1 });
    // No kit at the programs 64 and 65, it would hide the user drum sets of the synthesizer
    for (const program of [0, 16, 25]) {
        const preset = addPreset(`kit ${program}`, kit, program);
        preset.isGMGSDrum = true;
        if (program > 0)
            preset.zones[0].setGenerator(GeneratorTypes.coarseTune, 5);
    }

    bank.flush();
    return bank;
}
