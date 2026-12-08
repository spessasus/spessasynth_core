// MIDI behavior tests
// Covers the Modulation Depth Range source and the SF2 conversion of the mod wheel vibrato
// Also preset modulators to instrument-only generators, CC 10 of 0 and start on release with ignoreNoteOff
// Also the GM mode, bank select and NRPN in GM, GM2 channel 10, the XG drum part protect and All Notes Off
// Also the XG and GS alias fixes, the XG MW LFO PMOD DEPTH cap and the default controller values
// Also the part mode messages, XG channel 10 with the bank MSB 126, the GS system mode set and the depth aliases
// Also the User Drum Set, cut off drum System Exclusive messages and locked drum kits
import { readFileSync } from "node:fs";
import {
    BasicInstrument,
    BasicPreset,
    BasicSoundBank,
    type GeneratorType,
    GeneratorTypes,
    type MIDIController,
    MIDIControllers,
    MIDIUtils,
    Modulator,
    ModulatorControllerSources,
    ModulatorSource,
    SoundBankLoader,
    SpessaLog,
    SPESSASYNTH_DEFAULT_MODULATORS,
    SpessaSynthProcessor
} from "../../../src";
import {
    check,
    finish,
    levelDb,
    makeBank,
    noiseSample,
    note,
    QUANTUM,
    render,
    sf2RoundTrip,
    sfeRoundTrip,
    sineSample
} from "./sfe_test_utils";

const SAMPLE_RATE = 44_100;

const vibrato = (setup: (synth: SpessaSynthProcessor) => void) => {
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    return (async () => {
        synth.soundBankManager.addSoundBank(makeBank(sineSample()), "main");
        await synth.ready;
        synth.noteOn(0, 69, 100);
        // Full mod wheel, both bytes
        synth.controllerChange(0, MIDIControllers.modulationWheel, 127);
        synth.controllerChange(0, MIDIControllers.modulationWheelLSB, 127);
        setup(synth);
        const left = new Float32Array(QUANTUM);
        const right = new Float32Array(QUANTUM);
        synth.process(left, right, 0, QUANTUM);
        const voice = synth.voices.find((v) => v.isActive);
        return voice?.modulatedGenerators[GeneratorTypes.vibLfoToPitch] ?? NaN;
    })();
};

const rpn5 = (synth: SpessaSynthProcessor, msb: number) => {
    synth.controllerChange(0, MIDIControllers.registeredParameterMSB, 0);
    synth.controllerChange(0, MIDIControllers.registeredParameterLSB, 5);
    synth.controllerChange(0, MIDIControllers.dataEntryMSB, msb);
    synth.controllerChange(0, MIDIControllers.dataEntryLSB, 0);
};

console.info("Modulation Depth Range source:");
const def = await vibrato(() => undefined);
check(
    Math.abs(def - 50) <= 1,
    `the default range gives 50 cents at full mod wheel (${def})`
);
const rpn1 = await vibrato((s) => rpn5(s, 1));
check(
    Math.abs(rpn1 - 100) <= 1,
    `RPN 5 of 1 semitone gives 100 cents (${rpn1})`
);
const rpn16 = await vibrato((s) => rpn5(s, 16));
check(
    Math.abs(rpn16 - 1600) <= 2,
    `RPN 5 of 16 semitones is full, 1600 cents (${rpn16})`
);
const rpn24 = await vibrato((s) => rpn5(s, 24));
check(
    Math.abs(rpn24 - 1600) <= 2,
    `RPN 5 above 16 semitones is clamped (${rpn24})`
);
const rpn0 = await vibrato((s) => rpn5(s, 0));
check(rpn0 === 0, `RPN 5 of 0 gives no vibrato (${rpn0})`);
// A sounding voice follows the change
const live = await vibrato(() => undefined);
check(Math.abs(live - 50) <= 1, "sanity");
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    synth.soundBankManager.addSoundBank(makeBank(sineSample()), "main");
    await synth.ready;
    synth.noteOn(0, 69, 100);
    synth.controllerChange(0, MIDIControllers.modulationWheel, 127);
    const left = new Float32Array(QUANTUM);
    const right = new Float32Array(QUANTUM);
    synth.process(left, right, 0, QUANTUM);
    rpn5(synth, 2);
    synth.process(left, right, 0, QUANTUM);
    const v =
        synth.voices.find((x) => x.isActive)?.modulatedGenerators[
            GeneratorTypes.vibLfoToPitch
        ] ?? NaN;
    check(
        Math.abs(v - 198) <= 2,
        `a sounding voice follows RPN 5 (${v}, 200 cents at wheel 127/128)`
    );
}

const defaultVib = SPESSASYNTH_DEFAULT_MODULATORS.find((m) =>
    m.primarySource.isController(MIDIControllers.modulationWheel)
);
check(
    defaultVib?.secondarySource.index ===
        ModulatorControllerSources.modulationDepthRange &&
        defaultVib.transformAmount === 1600 &&
        defaultVib.destination === GeneratorTypes.vibLfoToPitch,
    "the default modulator is CC 1 to vibLfoToPitch, amount source 17, amount 1600"
);

console.info("SF2 conversion:");
const ccOne = (
    amount: number,
    depth: boolean,
    dest: GeneratorType = GeneratorTypes.vibLfoToPitch
) =>
    new Modulator(
        new ModulatorSource(MIDIControllers.modulationWheel, 0, true),
        depth
            ? new ModulatorSource(
                  ModulatorControllerSources.modulationDepthRange
              )
            : new ModulatorSource(),
        dest,
        amount
    );
const zoneMods = (bank: BasicSoundBank) =>
    bank.instruments[0].zones[0].modulators;
const zoneBank = (mods: Modulator[]) => {
    const bank = makeBank(sineSample());
    bank.instruments[0].zones[0].setModulators(mods);
    return bank;
};

// A plain SF2 style modulator is written as it is and gets the source when read
const plain = sf2RoundTrip(zoneBank([ccOne(50, false)]));
const readPlain = zoneMods(plain)[0];
check(
    zoneMods(plain).length === 1 &&
        readPlain.secondarySource.index ===
            ModulatorControllerSources.modulationDepthRange &&
        !readPlain.secondarySource.isCC &&
        readPlain.transformAmount === 1600,
    "an SF2 CC 1 vibrato of 50 reads as amount source 17 and amount 1600"
);
const readModLfo = zoneMods(
    sf2RoundTrip(zoneBank([ccOne(-1023, false, GeneratorTypes.modLfoToPitch)]))
)[0];
check(
    readModLfo.transformAmount === -1023 * 32 &&
        readModLfo.secondarySource.index ===
            ModulatorControllerSources.modulationDepthRange,
    "modLfoToPitch with the limit amount -1023 is converted too"
);
const readTooBig = zoneMods(sf2RoundTrip(zoneBank([ccOne(1100, false)])))[0];
check(
    readTooBig.transformAmount === 1100 &&
        readTooBig.secondarySource.index ===
            ModulatorControllerSources.noController,
    "an amount above 1023 is left alone"
);
const readOther = zoneMods(
    sf2RoundTrip(zoneBank([ccOne(50, false, GeneratorTypes.fineTune)]))
)[0];
check(
    readOther.transformAmount === 50 &&
        readOther.secondarySource.index ===
            ModulatorControllerSources.noController,
    "another destination is left alone"
);

// Writing
const depthBank = zoneBank([ccOne(1600, true)]);
const losses = depthBank.getSF2Losses();
const written = zoneMods(sf2RoundTrip(depthBank))[0];
check(
    written.transformAmount === 1600 &&
        written.secondarySource.index ===
            ModulatorControllerSources.modulationDepthRange,
    "CC 1 with the range at 1600 round trips through SF2"
);
check(
    losses.modulators === 0,
    `the loss report counts nothing for it (${losses.modulators})`
);
const rounded = zoneMods(sf2RoundTrip(zoneBank([ccOne(1650, true)])))[0];
check(
    rounded.transformAmount === 52 * 32,
    `an amount of 1650 is written as 52 (${rounded.transformAmount / 32})`
);
check(
    zoneBank([ccOne(1650, true)]).getSF2Losses().modulators === 1,
    "an amount that does not read back is counted as lost"
);
const rangePrimary = new Modulator(
    new ModulatorSource(ModulatorControllerSources.modulationDepthRange),
    new ModulatorSource(),
    GeneratorTypes.vibLfoToPitch,
    1600
);
const rangeOther = new Modulator(
    new ModulatorSource(MIDIControllers.expression, 0, true),
    new ModulatorSource(ModulatorControllerSources.modulationDepthRange),
    GeneratorTypes.vibLfoToPitch,
    1600
);
const dropBank = zoneBank([rangePrimary, rangeOther]);
check(
    dropBank.getSF2Losses().modulators === 2,
    "the loss report counts the two that SF2 can not store"
);
check(
    zoneMods(sf2RoundTrip(dropBank)).length === 0,
    "a modulator with the range as its source or with another primary is dropped"
);
check(
    zoneBank([ccOne(1600, true)]).getSF2Losses().defaultModulators === 0,
    "the unchanged default list loses nothing"
);

// The default list
const unchanged = sf2RoundTrip(makeBank(sineSample()));
const vib = unchanged.defaultModulators.find((m) =>
    m.primarySource.isController(MIDIControllers.modulationWheel)
);
check(
    unchanged.defaultModulators.length ===
        SPESSASYNTH_DEFAULT_MODULATORS.length &&
        vib?.transformAmount === 1600 &&
        vib.secondarySource.index ===
            ModulatorControllerSources.modulationDepthRange,
    "an unchanged default list is not written and reads back whole"
);
const changed = makeBank(sineSample());
changed.defaultModulators = changed.defaultModulators.filter(
    (m) => m.destination !== GeneratorTypes.pan
);
const changedBack = sf2RoundTrip(changed);
const vib2 = changedBack.defaultModulators.find((m) =>
    m.primarySource.isController(MIDIControllers.modulationWheel)
);
// The pan modulator removed, and CC 71 to filterQOffset is SFe only (SF2 drops it, the reader does not add it back)
check(
    changedBack.defaultModulators.length ===
        SPESSASYNTH_DEFAULT_MODULATORS.length - 2 &&
        vib2?.transformAmount === 1600,
    "a changed default list keeps the mod wheel vibrato at 1600"
);

console.info("Preset modulators to instrument-only generators:");
const lateNote = note(0, 0.2);
const ignoreMod = () =>
    new Modulator(
        new ModulatorSource(),
        new ModulatorSource(),
        GeneratorTypes.ignoreNoteOff,
        // The source is just under 1 and the result is truncated, so 2 gives 1
        2
    );
const presetBank = makeBank(sineSample());
presetBank.presets[0].zones[0].addModulators(ignoreMod());
presetBank.flush();
const presetGlobalBank = makeBank(sineSample());
presetGlobalBank.presets[0].globalZone.addModulators(ignoreMod());
presetGlobalBank.flush();
const instrumentBank = makeBank(sineSample(), {}, (zone) =>
    zone.addModulators(ignoreMod())
);
const ignoredLevelRender = await render(presetBank, lateNote, 1);
const ignoredLevel = levelDb(ignoredLevelRender.left, 0.5, 1);
const ignoredGlobalLevelRender = await render(presetGlobalBank, lateNote, 1);
const ignoredGlobalLevel = levelDb(ignoredGlobalLevelRender.left, 0.5, 1);
const appliedLevelRender = await render(instrumentBank, lateNote, 1);
const appliedLevel = levelDb(appliedLevelRender.left, 0.5, 1);
check(
    appliedLevel > -30,
    `the same modulator in an instrument zone applies (${appliedLevel.toFixed(1)} dB)`
);
check(
    ignoredLevel < -90,
    `a preset zone modulator to ignoreNoteOff is ignored (${ignoredLevel.toFixed(1)} dB)`
);
check(
    ignoredGlobalLevel < -90,
    `a global preset zone modulator is ignored too (${ignoredGlobalLevel.toFixed(1)} dB)`
);
const flat = presetBank.presets[0].toFlattenedInstrument();
check(
    flat.zones.every((z) =>
        z.modulators.every(
            (m) => m.destination !== GeneratorTypes.ignoreNoteOff
        )
    ),
    "flattening a preset leaves the modulator out"
);

console.info("CC 10:");
const panValue = async (value: number) => {
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    synth.soundBankManager.addSoundBank(makeBank(sineSample()), "main");
    await synth.ready;
    synth.controllerChange(0, MIDIControllers.pan, value);
    return synth.midiChannels[0].midiControllers[MIDIControllers.pan] >> 7;
};
check((await panValue(0)) === 0, "CC 10 of 0 is stored as 0 (no 0 as 1 rule)");
check((await panValue(1)) === 1, "CC 10 of 1 is 1");
check((await panValue(100)) === 100, "CC 10 of 100 is 100");
{
    // GS PART PANPOT 0 stays random pan
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    // F0 41 10 42 12 40 11 1C 00 cs F7 (channel 1 is part 2 in GS addressing)
    const body = [0x40, 0x11, 0x1c, 0x00];
    const sum = body.reduce((a, b) => a + b, 0);
    const cs = (128 - (sum % 128)) % 128;
    synth.systemExclusive([0x41, 0x10, 0x42, 0x12, ...body, cs, 0xf7]);
    check(
        synth.midiChannels[1].midiParameters.randomPan === true ||
            synth.midiChannels[0].midiParameters.randomPan === true,
        "GS PART PANPOT of 0 still means random pan"
    );
}

console.info("Start on release with ignoreNoteOff:");
const startOnRelease = makeBank(sineSample(), {
    [GeneratorTypes.sampleModes]: 2,
    [GeneratorTypes.ignoreNoteOff]: 1
});
const sor = await render(startOnRelease, note(0, 0.1), 0.5);
check(
    levelDb(sor.left, 0.15, 0.5) < -90,
    "the sample never starts after the note off"
);
check(sor.voicesAtEnd === 0, `the voice ends (${sor.voicesAtEnd} left)`);
const plainSor = makeBank(sineSample(), {
    [GeneratorTypes.sampleModes]: 2,
    [GeneratorTypes.releaseVolEnv]: 0
});
const sorPlain = await render(plainSor, note(0, 0.1), 0.5);
check(
    levelDb(sorPlain.left, 0.1, 0.2) > -40,
    "without ignoreNoteOff the sample starts at the note off"
);

console.info("SFe default modulators:");
const noDefaults = makeBank(sineSample());
noDefaults.defaultModulators = [];
check(
    sfeRoundTrip(noDefaults).defaultModulators.length === 0,
    "an SFe DMOD with only the terminal record means no default modulators"
);

console.info("Default controller values and modulators:");
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    const bank = makeBank(sineSample(), {
        [GeneratorTypes.initialFilterFc]: 6000
    });
    synth.soundBankManager.addSoundBank(bank, "main");
    await synth.ready;
    const channel = synth.midiChannels[0];
    check(
        channel.midiControllers[MIDIControllers.brightness] >> 7 === 64,
        "CC 74 starts at 64"
    );
    check(
        channel.midiControllers[MIDIControllers.reverbDepth] >> 7 === 40,
        "CC 91 starts at 40"
    );
    const brightness = SPESSASYNTH_DEFAULT_MODULATORS.find((m) =>
        m.primarySource.isController(MIDIControllers.brightness)
    );
    check(
        brightness?.transformAmount === 4800 &&
            brightness.destination === GeneratorTypes.initialFilterFc,
        "the default CC 74 modulator has the amount 4800"
    );
    const reverb = SPESSASYNTH_DEFAULT_MODULATORS.find((m) =>
        m.primarySource.isController(MIDIControllers.reverbDepth)
    );
    check(
        reverb?.transformAmount === 1000 &&
            reverb.destination === GeneratorTypes.reverbEffectsSend,
        "the default CC 91 modulator has the amount 1000"
    );
    const generator = (type: GeneratorType) =>
        synth.voices.find((v) => v.isActive)?.modulatedGenerators[type] ?? NaN;
    const left = new Float32Array(QUANTUM);
    const right = new Float32Array(QUANTUM);
    synth.noteOn(0, 69, 100);
    synth.process(left, right, 0, QUANTUM);
    check(
        Math.abs(generator(GeneratorTypes.initialFilterFc) - 6000) <= 1,
        `the cutoff is untouched at CC 74 of 64 (${generator(GeneratorTypes.initialFilterFc)})`
    );
    check(
        Math.abs(generator(GeneratorTypes.reverbEffectsSend) - 312) <= 1,
        `the default CC 91 of 40 sends 312 (${generator(GeneratorTypes.reverbEffectsSend)})`
    );
    synth.controllerChange(0, MIDIControllers.brightness, 127);
    synth.process(left, right, 0, QUANTUM);
    check(
        Math.abs(generator(GeneratorTypes.initialFilterFc) - 10_800) <= 2,
        `CC 74 of 127 raises the cutoff by the full 4800 cents, 127 is the end (${generator(GeneratorTypes.initialFilterFc)})`
    );
    synth.controllerChange(0, MIDIControllers.brightness, 0);
    synth.process(left, right, 0, QUANTUM);
    check(
        generator(GeneratorTypes.initialFilterFc) === 1200,
        `CC 74 of 0 lowers it by the full 4800 cents, the sum has no 1500 limit (${generator(GeneratorTypes.initialFilterFc)})`
    );
}

console.info("XG alias fixes:");
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    const sf = readFileSync("tests/files/sound_bank/gm.sf2");
    synth.soundBankManager.addSoundBank(
        SoundBankLoader.fromArrayBuffer(
            sf.buffer.slice(sf.byteOffset, sf.byteOffset + sf.byteLength)
        ),
        "main"
    );
    await synth.ready;
    const channel = synth.midiChannels[0];
    synth.systemExclusive([0x43, 0x10, 0x4c, 0x08, 0x00, 0x14, 77, 0xf7]);
    check(
        channel.midiControllers[MIDIControllers.variationDepth] >> 7 === 77,
        "XG 08 pp 14 sets CC 94"
    );
    // MW LFO PMOD DEPTH: a range of 5 * value cents, at most 200
    const pmod = (value: number) => {
        synth.systemExclusive([
            0x43,
            0x10,
            0x4c,
            0x08,
            0x00,
            0x20,
            value,
            0xf7
        ]);
        return channel.midiParameters.modulationDepth;
    };
    check(pmod(10) === 50, `MW LFO PMOD DEPTH 10 is 50 cents (${pmod(10)})`);
    check(pmod(40) === 200, `MW LFO PMOD DEPTH 40 is 200 cents (${pmod(40)})`);
    check(
        pmod(100) === 200,
        `MW LFO PMOD DEPTH 100 is capped at 200 cents (${pmod(100)})`
    );
    check(
        pmod(127) === 200,
        `MW LFO PMOD DEPTH 127 is capped at 200 cents (${pmod(127)})`
    );
}

console.info("GS and RP-015 fixes:");
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE);
    const sf = readFileSync("tests/files/sound_bank/gm.sf2");
    synth.soundBankManager.addSoundBank(
        SoundBankLoader.fromArrayBuffer(
            sf.buffer.slice(sf.byteOffset, sf.byteOffset + sf.byteLength)
        ),
        "main"
    );
    await synth.ready;
    const channel = synth.midiChannels[0];
    synth.systemExclusive([
        0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x06, 0x00, 0x3a, 0xf7
    ]);
    check(
        synth.midiParameters.pan === -1,
        `GS master pan 0 is -1 (${synth.midiParameters.pan})`
    );
    // Reset All Controllers clears the LSB too
    channel.controllerChange(MIDIControllers.modulationWheel, 100);
    channel.controllerChange(33, 50);
    channel.controllerChange(MIDIControllers.expression, 90);
    channel.controllerChange(43, 30);
    channel.controllerChange(MIDIControllers.resetAllControllers, 0);
    check(
        channel.midiControllers[1] === 0,
        `CC 121 puts CC 1 to 0 with its LSB (${channel.midiControllers[1]})`
    );
    check(
        channel.midiControllers[11] === 127 << 7,
        `CC 121 puts CC 11 to 127 with LSB 0 (${channel.midiControllers[11]})`
    );
    // RPN 0 reaches a sounding voice
    channel.noteOn(60, 100);
    channel.pitchWheel(16_383);
    const voice = synth.voices.find((v) => v.isActive && v.channel === 0);
    const before = voice?.modulatedGenerators[GeneratorTypes.fineTune];
    channel.controllerChange(MIDIControllers.registeredParameterMSB, 0);
    channel.controllerChange(MIDIControllers.registeredParameterLSB, 0);
    channel.controllerChange(MIDIControllers.dataEntryMSB, 12);
    const after = voice?.modulatedGenerators[GeneratorTypes.fineTune];
    check(
        before !== undefined &&
            after !== undefined &&
            after > 1100 &&
            before < 250,
        `a sounding voice follows RPN 0 (${before} to ${after})`
    );
}

console.info(
    "GM mode, GM2 channel 10, XG drum part protect and All Notes Off:"
);
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE);
    const sf = readFileSync("tests/files/sound_bank/gm.sf2");
    synth.soundBankManager.addSoundBank(
        SoundBankLoader.fromArrayBuffer(
            sf.buffer.slice(sf.byteOffset, sf.byteOffset + sf.byteLength)
        ),
        "main"
    );
    await synth.ready;
    const gs = (address: number[], data: number[]) => {
        const body = [...address, ...data];
        const checksum = (128 - (body.reduce((x, y) => x + y, 0) % 128)) % 128;
        synth.systemExclusive([
            0x41,
            0x10,
            0x42,
            0x12,
            ...body,
            checksum,
            0xf7
        ]);
    };
    const xg = (address: number[], data: number[]) =>
        synth.systemExclusive([0x43, 0x10, 0x4c, ...address, ...data, 0xf7]);
    const channel = synth.midiChannels[0];
    const render = (quanta: number) => {
        for (let i = 0; i < quanta; i++)
            synth.process(new Float32Array(128), new Float32Array(128));
    };

    // GM mode
    synth.systemExclusive([0x7e, 0x7f, 0x09, 0x01, 0xf7]);
    check(synth.midiParameters.system === "gm", "GM1 on sets the GM mode");
    channel.controllerChange(MIDIControllers.bankSelect, 8);
    channel.controllerChange(MIDIControllers.bankSelectLSB, 3);
    channel.programChange(5);
    check(
        channel.patch.bankMSB === 0 && channel.patch.bankLSB === 0,
        `GM ignores bank selects (${channel.patch.bankMSB}:${channel.patch.bankLSB})`
    );
    channel.controllerChange(MIDIControllers.nonRegisteredParameterMSB, 1);
    channel.controllerChange(MIDIControllers.nonRegisteredParameterLSB, 0x20);
    channel.controllerChange(MIDIControllers.dataEntryMSB, 100);
    check(
        channel.midiControllers[MIDIControllers.brightness] >> 7 === 64,
        "GM ignores NRPN"
    );
    channel.controllerChange(MIDIControllers.registeredParameterMSB, 0);
    channel.controllerChange(MIDIControllers.registeredParameterLSB, 0);
    channel.controllerChange(MIDIControllers.dataEntryMSB, 7);
    check(
        channel.midiParameters.pitchWheelRange === 7,
        `GM keeps RPN (${channel.midiParameters.pitchWheelRange})`
    );
    gs([0x40, 0x11, 0x19], [33]);
    check(
        channel.midiControllers[MIDIControllers.mainVolume] >> 7 === 33,
        "GM receives the GS part level"
    );
    xg([0x08, 0x00, 0x0b], [44]);
    check(
        channel.midiControllers[MIDIControllers.mainVolume] >> 7 === 44,
        "GM receives the XG volume"
    );
    synth.systemExclusive([0x7f, 0x7f, 0x04, 0x01, 0x00, 0x40, 0xf7]);
    check(
        Math.abs(synth.midiParameters.volume - 8192 / 16_383) < 0.001,
        "GM keeps the universal master volume"
    );
    gs([0x40, 0x00, 0x7f], [0x00]);
    check(synth.midiParameters.system === "gs", "a GS reset leaves GM");
    synth.systemExclusive([0x7e, 0x7f, 0x09, 0x01, 0xf7]);
    xg([0x00, 0x00, 0x7e], [0x00]);
    check(synth.midiParameters.system === "xg", "XG system on leaves GM");

    // XG drum part protect
    const ten = synth.midiChannels[9];
    ten.controllerChange(MIDIControllers.bankSelect, 0);
    check(
        ten.patch.bankMSB === 127,
        `XG channel 10 ignores the bank MSB 0 (${ten.patch.bankMSB})`
    );
    ten.controllerChange(MIDIControllers.bankSelect, 126);
    check(
        ten.patch.bankMSB === 126,
        `XG channel 10 receives the bank MSB 126 (${ten.patch.bankMSB})`
    );

    // GM2 channel 10
    synth.systemExclusive([0x7e, 0x7f, 0x09, 0x03, 0xf7]);
    check(
        ten.patch.bankMSB === 120 && ten.drumChannel,
        `GM2 channel 10 starts at 120 as drums (${ten.patch.bankMSB})`
    );
    ten.controllerChange(MIDIControllers.bankSelect, 121);
    ten.programChange(0);
    check(
        ten.patch.bankMSB === 121 && !ten.drumChannel,
        `GM2 channel 10 turns melodic with 121 (${ten.patch.bankMSB})`
    );

    // All Notes Off with the pedal
    gs([0x40, 0x00, 0x7f], [0x00]);
    const first = synth.midiChannels[0];
    first.controllerChange(MIDIControllers.sustainPedal, 127);
    first.noteOn(60, 100);
    render(20);
    first.controllerChange(MIDIControllers.allNotesOff, 0);
    render(20);
    const held = synth.voices.filter((v) => v.isActive && v.channel === 0);
    check(
        held.length > 0 && held.every((v) => v.isHeld && !v.isInRelease),
        `All Notes Off with the pedal down holds the voices (${held.length})`
    );
    first.controllerChange(MIDIControllers.sustainPedal, 0);
    render(20);
    check(
        synth.voices
            .filter((v) => v.isActive && v.channel === 0)
            .every((v) => v.isInRelease),
        "the pedal going up releases them"
    );
    first.noteOn(62, 100);
    render(5);
    first.controllerChange(MIDIControllers.allNotesOff, 0);
    render(20);
    check(
        synth.voices
            .filter((v) => v.isActive && v.channel === 0 && v.midiNote === 62)
            .every((v) => v.isInRelease),
        "All Notes Off without the pedal releases"
    );
}

console.info("Bank select and NRPN in GM:");
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false
    });
    await synth.ready;
    const gmOn = () => synth.systemExclusive([0x7e, 0x7f, 0x09, 0x01, 0xf7]);
    const one = synth.midiChannels[0];
    const two = synth.midiChannels[1];
    const brightness = (c: (typeof synth.midiChannels)[number]) =>
        c.midiControllers[MIDIControllers.brightness] >> 7;
    // NRPN 01 20 (TVF cutoff) writes the brightness controller
    const cutoff = (c: number, value: number) => {
        synth.controllerChange(c, MIDIControllers.nonRegisteredParameterMSB, 1);
        synth.controllerChange(
            c,
            MIDIControllers.nonRegisteredParameterLSB,
            0x20
        );
        synth.controllerChange(c, MIDIControllers.dataEntryMSB, value);
    };
    // Bank 8:3 by CC 0 and CC 32
    const bank = (c: number) => {
        synth.controllerChange(c, MIDIControllers.bankSelect, 8);
        synth.controllerChange(c, MIDIControllers.bankSelectLSB, 3);
    };

    // GM ignores NRPN and bank selects. The receive switch messages (GS Rx.NRPN and Rx.BANK SELECT,
    // XG Rcv NRPN and Rcv BANK SELECT) are not modeled, they don't turn the reception back on
    gmOn();
    cutoff(0, 100);
    check(brightness(one) === 64, `GM ignores NRPN (${brightness(one)})`);
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x11, 0x0a, [1]));
    synth.systemExclusive(MIDIUtils.xg(0x08, 0x01, 0x37, [1]));
    cutoff(0, 100);
    cutoff(1, 100);
    check(
        brightness(one) === 64 && brightness(two) === 64,
        `GS Rx.NRPN and XG Rcv NRPN are ignored, GM still ignores NRPN (${brightness(one)}, ${brightness(two)})`
    );
    bank(0);
    check(
        one.patch.bankMSB === 0 && one.patch.bankLSB === 0,
        `GM ignores bank selects (${one.patch.bankMSB}:${one.patch.bankLSB})`
    );
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x11, 0x23, [1]));
    synth.systemExclusive(MIDIUtils.xg(0x08, 0x01, 0x40, [1]));
    bank(0);
    bank(1);
    check(
        one.patch.bankMSB === 0 &&
            one.patch.bankLSB === 0 &&
            two.patch.bankMSB === 0 &&
            two.patch.bankLSB === 0,
        `GS Rx.BANK SELECT and XG Rcv BANK SELECT are ignored, GM still ignores CC 0 and CC 32 (${one.patch.bankMSB}:${one.patch.bankLSB}, ${two.patch.bankMSB}:${two.patch.bankLSB})`
    );

    // GS, XG and GM2 receive both, the switch messages don't turn them off
    for (const [name, reset] of [
        ["GS", MIDIUtils.reset(0, "gs").data],
        ["XG", MIDIUtils.reset(0, "xg").data],
        ["GM2", new Uint8Array([0x7e, 0x7f, 0x09, 0x03, 0xf7])]
    ] as const) {
        synth.systemExclusive(reset);
        synth.systemExclusive(MIDIUtils.gs(0x40, 0x11, 0x0a, [0]));
        synth.systemExclusive(MIDIUtils.gs(0x40, 0x11, 0x23, [0]));
        synth.systemExclusive(MIDIUtils.xg(0x08, 0x00, 0x37, [0]));
        synth.systemExclusive(MIDIUtils.xg(0x08, 0x00, 0x40, [0]));
        cutoff(0, 30);
        synth.controllerChange(0, MIDIControllers.bankSelect, 16);
        synth.controllerChange(0, MIDIControllers.bankSelectLSB, 3);
        check(
            brightness(one) === 30 &&
                one.patch.bankMSB === 16 &&
                one.patch.bankLSB === 3,
            `${name} receives bank select and NRPN (${brightness(one)}, ${one.patch.bankMSB}:${one.patch.bankLSB})`
        );
    }

    // The bank SysEx are direct parameter writes that GM receives (verified on hardware)
    gmOn();
    // GS tone number (bank MSB 8, program 48) and tone map (bank LSB 3)
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x11, 0x00, [8, 48]));
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x41, 0x00, [3]));
    check(
        one.patch.bankMSB === 8 &&
            one.patch.bankLSB === 3 &&
            one.patch.program === 48 &&
            one.midiControllers[MIDIControllers.bankSelect] >> 7 === 8,
        `GM receives the GS tone number and tone map banks (${one.patch.bankMSB}:${one.patch.bankLSB}:${one.patch.program})`
    );
    // A program change uses the stored bank (the Yamaha behavior)
    synth.controllerChange(0, MIDIControllers.bankSelect, 16);
    synth.programChange(0, 49);
    check(
        one.patch.bankMSB === 8 &&
            one.patch.bankLSB === 3 &&
            one.patch.program === 49,
        `CC 0 is ignored in GM and a program change keeps the stored bank (${one.patch.bankMSB}:${one.patch.bankLSB}:${one.patch.program})`
    );
    synth.systemExclusive(MIDIUtils.xg(0x08, 0x01, 0x01, [64]));
    synth.systemExclusive(MIDIUtils.xg(0x08, 0x01, 0x02, [28]));
    synth.controllerChange(1, MIDIControllers.bankSelect, 0);
    synth.programChange(1, 0);
    check(
        two.patch.bankMSB === 64 && two.patch.bankLSB === 28,
        `GM receives the XG bank select SysEx, CC 0 is ignored (${two.patch.bankMSB}:${two.patch.bankLSB})`
    );

    // GS exit (40 00 7F 7F) is a GS reset, not GM (verified on hardware)
    gmOn();
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x00, 0x7f, [0x7f]));
    bank(0);
    check(
        synth.midiParameters.system === "gs" && one.patch.bankMSB === 8,
        `GS exit resets to GS, bank selects are received again (${synth.midiParameters.system}, ${one.patch.bankMSB})`
    );
}

console.info("Part mode, bank MSB 126, system mode set and depth aliases:");
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE);
    const sf = readFileSync("tests/files/sound_bank/gm.sf2");
    synth.soundBankManager.addSoundBank(
        SoundBankLoader.fromArrayBuffer(
            sf.buffer.slice(sf.byteOffset, sf.byteOffset + sf.byteLength)
        ),
        "main"
    );
    await synth.ready;
    const gs = (address: number[], data: number[]) => {
        const body = [...address, ...data];
        const checksum = (128 - (body.reduce((x, y) => x + y, 0) % 128)) % 128;
        synth.systemExclusive([
            0x41,
            0x10,
            0x42,
            0x12,
            ...body,
            checksum,
            0xf7
        ]);
    };
    const xg = (address: number[], data: number[]) =>
        synth.systemExclusive([0x43, 0x10, 0x4c, ...address, ...data, 0xf7]);
    const ten = synth.midiChannels[9];

    // XG channel 10 with the bank MSB 126 stays on drums
    xg([0x00, 0x00, 0x7e], [0x00]);
    ten.controllerChange(MIDIControllers.bankSelect, 126);
    ten.programChange(0);
    check(
        ten.drumChannel && ten.preset?.isDrum === true,
        `XG channel 10 with the bank MSB 126 stays a drum channel (${ten.preset?.name})`
    );
    const first = synth.midiChannels[0];
    first.controllerChange(MIDIControllers.bankSelect, 126);
    first.programChange(0);
    check(!first.drumChannel, "XG channel 1 with the bank MSB 126 is melodic");
    // GM2 has no such rule
    synth.systemExclusive([0x7e, 0x7f, 0x09, 0x03, 0xf7]);
    ten.controllerChange(MIDIControllers.bankSelect, 126);
    ten.programChange(0);
    check(
        !ten.drumChannel,
        "GM2 channel 10 with the bank MSB 126 and no match is melodic"
    );

    // Part mode value after a reset
    xg([0x00, 0x00, 0x7e], [0x00]);
    check(
        ten.midiParameters.drumMap === 2 &&
            synth.midiChannels[0].midiParameters.drumMap === 0,
        `the part mode value after an XG reset is 2 on channel 10 and 0 elsewhere (${ten.midiParameters.drumMap})`
    );
    synth.systemExclusive([0x7e, 0x7f, 0x09, 0x03, 0xf7]);
    check(
        ten.midiParameters.drumMap === 1,
        `the part mode value after a GM2 reset is 1 on channel 10 (${ten.midiParameters.drumMap})`
    );
    gs([0x40, 0x00, 0x7f], [0x00]);
    check(
        ten.midiParameters.drumMap === 1,
        `the part mode value after a GS reset is 1 on channel 10 (${ten.midiParameters.drumMap})`
    );

    // USE FOR RHYTHM PART in XG
    xg([0x00, 0x00, 0x7e], [0x00]);
    gs([0x40, 0x10, 0x15], [0x00]);
    check(
        ten.drumChannel && ten.patch.bankMSB === 127,
        "USE FOR RHYTHM PART 0 cannot make XG channel 10 melodic"
    );
    check(
        ten.midiParameters.drumMap === 2,
        `the refused value is not stored (${ten.midiParameters.drumMap})`
    );
    gs([0x40, 0x12, 0x15], [0x01]);
    const two = synth.midiChannels[1];
    check(
        two.drumChannel && two.patch.bankMSB === 127,
        `USE FOR RHYTHM PART 1 makes an XG channel a drum channel (${two.patch.bankMSB})`
    );
    gs([0x40, 0x12, 0x15], [0x00]);
    check(
        !two.drumChannel && two.patch.bankMSB === 0,
        "USE FOR RHYTHM PART 0 makes it melodic again"
    );

    // USE FOR RHYTHM PART in GM2
    synth.systemExclusive([0x7e, 0x7f, 0x09, 0x03, 0xf7]);
    gs([0x40, 0x12, 0x15], [0x01]);
    check(
        two.drumChannel && two.patch.bankMSB === 120 && !two.patch.isGMGSDrum,
        `USE FOR RHYTHM PART 1 in GM2 sets the bank MSB 120 (${two.patch.bankMSB})`
    );
    two.controllerChange(MIDIControllers.bankSelect, 121);
    two.programChange(0);
    check(
        !two.drumChannel && two.patch.bankMSB === 121,
        "GM2 CC 0 of 121 then a Program Change is melodic, the drum flag does not stay"
    );

    // PART MODE keeps the kit bank 120 in XG
    xg([0x00, 0x00, 0x7e], [0x00]);
    const three = synth.midiChannels[2];
    three.controllerChange(MIDIControllers.bankSelect, 120);
    three.programChange(0);
    xg([0x08, 0x02, 0x07], [0x01]);
    check(
        three.patch.bankMSB === 120 && three.drumChannel,
        `XG PART MODE keeps the bank MSB 120 (${three.patch.bankMSB})`
    );

    // Coarse tuning of an XG drum channel is a pitch shift, the fine tuning is ignored
    const tuning = () =>
        (ten as unknown as { currentTuning: number }).currentTuning;
    const rpn = (lsb: number, msb: number) => {
        ten.controllerChange(MIDIControllers.registeredParameterMSB, 0);
        ten.controllerChange(MIDIControllers.registeredParameterLSB, lsb);
        ten.controllerChange(MIDIControllers.dataEntryMSB, msb);
        ten.controllerChange(MIDIControllers.dataEntryLSB, 0);
    };
    rpn(2, 66);
    check(
        tuning() === 200,
        `XG drum channel plays the coarse tuning as a pitch shift (${tuning()} cents)`
    );
    rpn(2, 64);
    rpn(1, 100);
    check(
        tuning() === 0,
        `XG drum channel ignores the fine tuning (${tuning()} cents)`
    );
    synth.systemExclusive([0x7e, 0x7f, 0x09, 0x03, 0xf7]);
    rpn(2, 66);
    check(
        tuning() === 0,
        `a GM2 drum channel ignores the coarse tuning (${tuning()} cents)`
    );

    // SYSTEM MODE SET
    xg([0x00, 0x00, 0x7e], [0x00]);
    first.controllerChange(MIDIControllers.mainVolume, 30);
    synth.systemExclusive([
        0x41, 0x10, 0x42, 0x12, 0x00, 0x00, 0x7f, 0x02, 0x7f, 0xf7
    ]);
    check(
        synth.midiParameters.system === "xg" &&
            first.midiControllers[MIDIControllers.mainVolume] >> 7 === 30,
        "SYSTEM MODE SET 02 does not reset"
    );
    synth.systemExclusive([
        0x41, 0x10, 0x42, 0x12, 0x00, 0x00, 0x7f, 0x00, 0x01, 0xf7
    ]);
    check(
        synth.midiParameters.system === "gs" &&
            first.midiControllers[MIDIControllers.mainVolume] >> 7 === 100,
        "SYSTEM MODE SET 00 resets to GS"
    );
    xg([0x00, 0x00, 0x7e], [0x00]);
    first.controllerChange(MIDIControllers.mainVolume, 30);
    synth.systemExclusive([
        0x41, 0x10, 0x42, 0x12, 0x00, 0x00, 0x7f, 0x01, 0x00, 0xf7
    ]);
    check(
        synth.midiParameters.system === "gs" &&
            first.midiControllers[MIDIControllers.mainVolume] >> 7 === 100,
        "SYSTEM MODE SET 01 resets to GS"
    );

    // The depth aliases store what RPN 5 stores for v = round(6.4 * value)
    const reference = synth.midiChannels[3];
    const viaRPN = (v: number) => {
        reference.controllerChange(MIDIControllers.registeredParameterMSB, 0);
        reference.controllerChange(MIDIControllers.registeredParameterLSB, 5);
        reference.controllerChange(MIDIControllers.dataEntryMSB, v >> 7);
        reference.controllerChange(MIDIControllers.dataEntryLSB, v & 127);
        return reference.midiParameters.modulationDepth;
    };
    let wrong = 0;
    for (let value = 0; value < 128; value++) {
        gs([0x40, 0x21, 0x04], [value]);
        if (
            first.midiParameters.modulationDepth !==
            viaRPN(Math.round(6.4 * value))
        )
            wrong++;
    }
    check(
        wrong === 0,
        `GS MOD LFO1 PITCH DEPTH stores what RPN 5 stores for round(6.4 * value) (${wrong} wrong)`
    );
    wrong = 0;
    xg([0x00, 0x00, 0x7e], [0x00]);
    for (let value = 0; value < 128; value++) {
        xg([0x08, 0x00, 0x20], [value]);
        if (
            first.midiParameters.modulationDepth !==
            viaRPN(Math.round(6.4 * Math.min(value, 40)))
        )
            wrong++;
    }
    check(
        wrong === 0,
        `XG MW LFO PMOD DEPTH stores what RPN 5 stores for round(6.4 * min(value, 40)) (${wrong} wrong)`
    );
    xg([0x08, 0x00, 0x20], [127]);
    check(
        first.midiParameters.modulationDepth === viaRPN(256),
        `XG MW LFO PMOD DEPTH is capped at v = 256 (${first.midiParameters.modulationDepth})`
    );
}

console.info(
    "GM part mode, GS unchanged part mode, user drum sets and snapshots:"
);
{
    SpessaLog.warnEnabled = false;
    const sample = sineSample();
    // A bank with programs 0 and 1 melodic and, when asked, GM/GS and XG drum presets
    const bankWith = (drums: boolean, ownKit64 = false) => {
        const bank = new BasicSoundBank();
        bank.addSamples([sample]);
        const instrument = new BasicInstrument();
        instrument.name = "i";
        instrument.createZone(sample);
        bank.addInstruments([instrument]);
        const add = (
            name: string,
            program: number,
            bankMSB: number,
            isGMGSDrum: boolean
        ) => {
            const preset = new BasicPreset(bank);
            preset.name = name;
            preset.program = program;
            preset.bankMSB = bankMSB;
            preset.isGMGSDrum = isGMGSDrum;
            preset.createZone(instrument);
            bank.addPresets([preset]);
        };
        add("M0", 0, 0, false);
        add("M1", 1, 0, false);
        add("M0_126", 0, 126, false);
        if (drums) {
            add("GMD0", 0, 0, true);
            add("GMD1", 1, 0, true);
            add("XGD0", 0, 127, false);
        }
        if (ownKit64) add("OWN64", 64, 0, true);
        bank.flush();
        return bank;
    };
    const create = async (bank: BasicSoundBank) => {
        const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
            effectsEnabled: false,
            eventsEnabled: false
        });
        synth.soundBankManager.addSoundBank(bank, "main");
        await synth.ready;
        return synth;
    };
    const modes = {
        gm: [0x7e, 0x7f, 0x09, 0x01, 0xf7],
        gs: [0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0x00, 0x41, 0xf7],
        gm2: [0x7e, 0x7f, 0x09, 0x03, 0xf7],
        xg: [0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7]
    };
    // Part index 0 is channel 10
    // eslint-disable-next-line unicorn/no-unnecessary-parameters -- Keeps the channel to part address mapping readable, mirrors xgPart
    const gsPart = (channel: number, value: number) => [
        0x41,
        0x10,
        0x42,
        0x12,
        0x40,
        0x10 | (channel === 9 ? 0 : channel < 9 ? channel + 1 : channel),
        0x15,
        value,
        0,
        0xf7
    ];
    const xgPart = (channel: number, value: number) => [
        0x43,
        0x10,
        0x4c,
        0x08,
        channel,
        0x07,
        value,
        0xf7
    ];

    // GM receives both part mode messages, like the hardware (verified on hardware for GS and XG messages in GM).
    // In GM they act like the GS one, the XG part mode with the same map then changes nothing
    {
        const synth = await create(bankWith(true));
        synth.systemExclusive(modes.gm);
        const channel = synth.midiChannels[2];
        channel.programChange(1);
        synth.systemExclusive(gsPart(2, 1));
        synth.systemExclusive(xgPart(2, 1));
        check(
            channel.drumChannel &&
                channel.preset?.name === "GMD0" &&
                channel.midiParameters.drumMap === 1,
            `GM receives USE FOR RHYTHM PART and PART MODE (${channel.preset?.name})`
        );
    }

    // GS, an unchanged part mode value selects nothing
    {
        const synth = await create(bankWith(true));
        synth.systemExclusive(modes.gs);
        const channel = synth.midiChannels[2];
        synth.systemExclusive(gsPart(2, 1));
        channel.programChange(1);
        synth.systemExclusive(gsPart(2, 1));
        check(
            channel.drumChannel && channel.preset?.name === "GMD1",
            `an unchanged GS part mode value keeps the program (${channel.preset?.name})`
        );
        synth.systemExclusive(gsPart(2, 2));
        check(
            channel.preset?.name === "GMD0",
            `a changed value selects program 0 (${channel.preset?.name})`
        );
    }

    // User drum sets
    {
        const synth = await create(bankWith(true, true));
        synth.systemExclusive(modes.gs);
        const drums = synth.midiChannels[9];
        drums.programChange(64);
        check(
            drums.preset?.name === "OWN64",
            `a preset of the bank at program 64 hides the user drum set (${drums.preset?.name})`
        );
    }
    {
        const synth = await create(bankWith(true));
        synth.systemExclusive(modes.gs);
        const drums = synth.midiChannels[9];
        drums.programChange(64);
        check(
            drums.preset?.name === "User Drum Set 1",
            `program 64 on a GS drum channel gives the user drum set (${drums.preset?.name})`
        );
        drums.controllerChange(MIDIControllers.bankSelectLSB, 1);
        drums.programChange(64);
        check(
            drums.preset?.name !== "User Drum Set 1",
            `the SC-55 map (bank LSB 1) has no user drum set (${drums.preset?.name})`
        );
        // The SC-88 and SC-88Pro maps have them (measured on 88emu), testcase: FADED88.mid
        for (const lsb of [2, 3]) {
            drums.controllerChange(MIDIControllers.bankSelectLSB, lsb);
            drums.programChange(64);
            check(
                drums.preset?.name === "User Drum Set 1",
                `bank LSB ${lsb} gives the user drum set (${drums.preset?.name})`
            );
        }
        drums.controllerChange(MIDIControllers.bankSelectLSB, 0);
        // Drum parts ignore the bank MSB
        drums.controllerChange(MIDIControllers.bankSelect, 1);
        drums.programChange(65);
        check(
            drums.preset?.name === "User Drum Set 2",
            `bank MSB 1 still gives the user drum set (${drums.preset?.name})`
        );
        drums.controllerChange(MIDIControllers.bankSelect, 0);
        synth.systemExclusive(modes.xg);
        drums.programChange(64);
        check(
            !drums.preset?.name.startsWith("User"),
            `XG never gets a user drum set (${drums.preset?.name})`
        );
        synth.systemExclusive(modes.gm2);
        drums.programChange(64);
        check(
            !drums.preset?.name.startsWith("User"),
            `GM2 never gets a user drum set (${drums.preset?.name})`
        );
    }

    // SFe revision: 14-bit controllers, Mono/Poly On, XG channel 10 bank 120 and the drum fallback below 49
    {
        const bank = bankWith(true);
        for (const [name, program, bankMSB] of [
            ["XGD40", 40, 127],
            ["XGD56", 56, 127],
            ["GM2D58", 58, 120]
        ] as const) {
            const preset = new BasicPreset(bank);
            preset.name = name;
            preset.program = program;
            preset.bankMSB = bankMSB;
            preset.isGMGSDrum = false;
            preset.createZone(bank.instruments[0]);
            bank.addPresets([preset]);
        }
        bank.flush();
        const synth = await create(bank);
        synth.systemExclusive(modes.gs);
        const ch = synth.midiChannels[0];

        // CC 1 to 31 and CC 33 to 63 are independent controllers (11.3)
        ch.controllerChange(MIDIControllers.modulationWheelLSB, 5);
        ch.controllerChange(MIDIControllers.modulationWheel, 10);
        check(
            ch.midiControllers[MIDIControllers.modulationWheel] === 10 << 7 &&
                ch.midiControllers[MIDIControllers.modulationWheelLSB] ===
                    5 << 7,
            `CC 1 leaves CC 33 alone (${ch.midiControllers[MIDIControllers.modulationWheel]}, ${ch.midiControllers[MIDIControllers.modulationWheelLSB]})`
        );
        ch.controllerChange(MIDIControllers.modulationWheelLSB, 7);
        check(
            ch.midiControllers[MIDIControllers.modulationWheel] === 10 << 7,
            `CC 33 does not change CC 1 (${ch.midiControllers[MIDIControllers.modulationWheel]})`
        );

        // Mono and Poly On act as All Notes Off, so the sustain pedal holds the notes (11.5)
        ch.programChange(0);
        ch.controllerChange(MIDIControllers.sustainPedal, 127);
        ch.noteOn(60, 100);
        synth.process(new Float32Array(128), new Float32Array(128));
        ch.controllerChange(MIDIControllers.polyModeOn, 0);
        synth.process(new Float32Array(128), new Float32Array(128));
        check(
            ch.voiceCount > 0 && ch.midiParameters.polyMode,
            `Poly On releases like All Notes Off, the pedal holds the voice (${ch.voiceCount} voices)`
        );
        ch.controllerChange(MIDIControllers.monoModeOn, 0);
        check(
            !ch.midiParameters.polyMode,
            "Mono On switches the channel to mono after the notes off"
        );
        ch.controllerChange(MIDIControllers.polyModeOn, 0);
        ch.controllerChange(MIDIControllers.sustainPedal, 0);

        // Drum fallback 3.1.3: a drum preset with the same program only below 49 (11.2.3)
        const ten = synth.midiChannels[9];
        ten.programChange(40);
        check(
            ten.preset?.name === "XGD40",
            `a GS drum request for program 40 falls back to the XG kit at 40 (${ten.preset?.name})`
        );
        ten.programChange(56);
        check(
            ten.preset?.name === "GMD0",
            `a GS drum request for program 56 skips the XG kit at 56 (${ten.preset?.name})`
        );
        // A kit at bank MSB 120 (GM2) numbers its kits like GS, so it counts at any program
        ten.programChange(58);
        check(
            ten.preset?.name === "GM2D58",
            `a GS drum request for program 58 takes the MSB 120 kit at 58 (${ten.preset?.name})`
        );

        // XG channel 10 accepts the bank MSB 120, 126 and 127 only (11.2.2)
        synth.systemExclusive(modes.xg);
        ten.controllerChange(MIDIControllers.bankSelect, 120);
        check(
            ten.patch.bankMSB === 120,
            `XG channel 10 accepts the bank MSB 120 (${ten.patch.bankMSB})`
        );
        ten.controllerChange(MIDIControllers.bankSelect, 1);
        check(
            ten.patch.bankMSB === 120,
            `XG channel 10 ignores the bank MSB 1 (${ten.patch.bankMSB})`
        );
    }

    // Rule 3.2.2: a drum preset with the same program above 48 only counts in GM2, which numbers its kits like GS
    {
        const bank = bankWith(true);
        const preset = new BasicPreset(bank);
        preset.name = "GMD56";
        preset.program = 56;
        preset.isGMGSDrum = true;
        preset.createZone(bank.instruments[0]);
        bank.addPresets([preset]);
        bank.flush();
        const synth = await create(bank);
        const ten = synth.midiChannels[9];
        synth.systemExclusive(modes.gm2);
        ten.programChange(56);
        check(
            ten.preset?.name === "GMD56",
            `GM2 drum program 56 falls back to the GS kit at 56 (${ten.preset?.name})`
        );
        synth.systemExclusive(modes.xg);
        ten.programChange(56);
        check(
            ten.preset?.name !== "GMD56",
            `XG drum program 56 does not take the GS kit at 56 (${ten.preset?.name})`
        );
    }

    // A bank with no drum preset
    {
        const synth = await create(bankWith(false));
        synth.systemExclusive(modes.gs);
        const ten = synth.midiChannels[9];
        check(
            !ten.drumChannel && ten.preset?.isDrum === false,
            `channel 10 after a GS reset plays a melodic preset (${ten.preset?.name})`
        );
        const three = synth.midiChannels[2];
        synth.systemExclusive(gsPart(2, 1));
        synth.systemExclusive(modes.gs);
        check(
            !three.patch.isGMGSDrum && three.midiParameters.drumMap === 0,
            "a system reset clears the drum flag set by USE FOR RHYTHM PART"
        );
    }

    // Snapshots
    {
        const synth = await create(bankWith(true));
        synth.systemExclusive(modes.gs);
        synth.midiChannels[9].programChange(1);
        const snapshot = synth.getSnapshot();
        synth.systemExclusive(modes.gm);
        synth.applySnapshot(snapshot);
        check(
            synth.midiChannels[9].drumChannel &&
                synth.midiChannels[9].preset?.name === "GMD1",
            "a drum channel snapshot restores the drum channel on a bank with drums"
        );
        const bare = await create(bankWith(false));
        bare.applySnapshot(snapshot);
        check(
            !bare.midiChannels[9].drumChannel &&
                bare.midiChannels[9].preset?.isDrum === false,
            "a drum channel snapshot is not a drum channel on a bank without drums"
        );
    }

    // XG channel 10 with the bank MSB 126
    {
        const synth = await create(bankWith(true));
        synth.systemExclusive(modes.xg);
        const ten = synth.midiChannels[9];
        ten.controllerChange(MIDIControllers.bankSelect, 126);
        ten.programChange(0);
        check(
            ten.preset?.name === "M0_126" && !ten.drumChannel,
            `XG channel 10 with an exact match at the bank MSB 126 is melodic (${ten.preset?.name})`
        );
        ten.programChange(1);
        check(
            ten.drumChannel && ten.preset?.isDrum === true,
            `XG channel 10 with the bank MSB 126 and no match is a drum channel (${ten.preset?.name})`
        );
    }
}

// A reset does not replay the channel mode messages, so a mono channel goes back to poly without a flip through the mode messages
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    const channel = synth.midiChannels[0];
    channel.controllerChange(MIDIControllers.monoModeOn, 1);
    const calls = new Array<string>();
    const original = channel.setMIDIParameter;
    (channel as { setMIDIParameter: typeof original }).setMIDIParameter = (
        ...args: Parameters<typeof original>
    ) => {
        calls.push(`${args[0]}=${String(args[1])}`);
        original.apply(channel, args);
    };
    synth.reset("gs");
    const modeCalls = calls.filter((c) => c.startsWith("polyMode"));
    check(
        !modeCalls.includes("polyMode=false") &&
            channel.midiParameters.polyMode,
        `a reset brings back poly mode without replaying CC 126 (${modeCalls.join(", ")})`
    );
}

// A program change that finds no preset still sends programChange, with an empty name
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false
    });
    await synth.ready;
    // No sound bank, so nothing is found for any selection
    synth.onMissingPreset = () => undefined;
    const events = new Array<{ name: string; program: number }>();
    synth.onEventCall = (e) => {
        if (e.type === "programChange") events.push(e.data);
    };
    const channel = synth.midiChannels[0];
    channel.controllerChange(MIDIControllers.bankSelect, 5);
    channel.programChange(42);
    check(
        events.length === 1 &&
            events[0].name === "" &&
            events[0].program === 42 &&
            channel.preset === undefined,
        `a program change with no preset sends an empty name (${JSON.stringify(events)})`
    );
}

// A drum channel ignores mono mode, like the Sound Canvas: a new drum note does not cut the previous one
{
    const bank = makeBank(sineSample(), {
        [GeneratorTypes.releaseVolEnv]: 1200
    });
    bank.presets[0].isGMGSDrum = true;
    bank.flush();
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    synth.soundBankManager.addSoundBank(bank, "main");
    await synth.ready;
    const drums = synth.midiChannels[9];
    drums.controllerChange(MIDIControllers.monoModeOn, 1);
    drums.noteOn(49, 100);
    drums.noteOff(49);
    drums.noteOn(42, 100);
    // A killed voice fades within about 15 ms, the release here is 2 s
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    for (let q = 0; q < 35; q++) synth.process(left, right);
    const crash = synth.voices.find(
        (v) => v.isActive && v.channel === 9 && v.midiNote === 49
    );
    check(
        crash !== undefined && !drums.midiParameters.polyMode,
        "in mono mode a drum note keeps ringing after the next drum note"
    );
}

// The pitch wheel is kept a whole 0 to 16383, it indexes the 14-bit source table
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    const channel = synth.midiChannels[0];
    channel.pitchWheel(16_384);
    const high = channel.midiParameters.pitchWheel;
    channel.pitchWheel(8192.6);
    const fraction = channel.midiParameters.pitchWheel;
    channel.pitchWheel(-5);
    const low = channel.midiParameters.pitchWheel;
    check(
        high === 16_383 && fraction === 8193 && low === 0,
        `pitch wheel values outside 0 to 16383 or fractional are clamped and rounded (${high}, ${fraction}, ${low})`
    );
}

// A User Drum message for a set that doesn't exist is ignored instead of crashing
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    // Level 80 for key 60
    const userDrum = (set: number) =>
        MIDIUtils.gs(0x21, (set << 4) | 0x02, 60, [80]);
    let crashed = false;
    try {
        for (let set = 2; set < 8; set++) synth.systemExclusive(userDrum(set));
    } catch {
        crashed = true;
    }
    const sets = synth.soundBankManager.userDrumSets;
    // The two real sets stay unchanged
    const untouched =
        sets[0].keyParams[60].level !== 80 &&
        sets[1].keyParams[60].level !== 80;
    synth.systemExclusive(userDrum(1));
    check(
        !crashed && untouched && sets[1].keyParams[60].level === 80,
        "User Drum messages for sets 2 to 7 are ignored, set 1 still works"
    );

    // Bulk dumps hold one byte for each of the 128 keys. Longer ones are cut
    crashed = false;
    try {
        synth.systemExclusive(
            MIDIUtils.gs(0x29, 0x01, 0, new Array<number>(129).fill(80))
        );
    } catch {
        crashed = true;
    }
    check(
        !crashed && sets[0].keyParams[127].level === 80,
        "a User Drum bulk dump with more than 128 keys is cut instead of crashing"
    );

    // The same for the analysis of a song, which runs before it is played
    const analyzed = (set: number) =>
        MIDIUtils.analyzeSysEx(userDrum(set))[0].type;
    check(
        analyzed(1) === "User Drum Setup" &&
            [2, 3, 4, 5, 6, 7].every(
                (set) => analyzed(set) === "Other With Data"
            ),
        "the MIDI analysis ignores them too"
    );
}

console.info("User Drum Set and drum System Exclusive fixes:");
// A GS kit at program 0 that plays the sine below key 40 and the noise from 40 up,
// And a melodic preset at program 25
const kitBank = new BasicSoundBank();
{
    const low = sineSample();
    const high = noiseSample();
    kitBank.addSamples([low, high]);
    const kitInstrument = new BasicInstrument();
    kitInstrument.name = "kit";
    kitInstrument.createZone(low).keyRange = { min: 0, max: 39 };
    kitInstrument.createZone(high).keyRange = { min: 40, max: 127 };
    const melodicInstrument = new BasicInstrument();
    melodicInstrument.name = "melodic";
    melodicInstrument.createZone(low);
    kitBank.addInstruments([kitInstrument, melodicInstrument]);
    const kit = new BasicPreset(kitBank);
    kit.name = "Kit";
    kit.isGMGSDrum = true;
    kit.createZone(kitInstrument);
    const melodic = new BasicPreset(kitBank);
    melodic.name = "Melodic 25";
    melodic.program = 25;
    melodic.createZone(melodicInstrument);
    kitBank.addPresets([kit, melodic]);
    kitBank.flush();
}
const createWithKit = async () => {
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false
    });
    synth.soundBankManager.addSoundBank(kitBank, "main");
    await synth.ready;
    return synth;
};
const XG_ON = [0x43, 0x10, 0x4c, 0x00, 0x00, 0x7e, 0x00, 0xf7];

// A cut off message or a key byte above 127 would read past the 128 keys and stop playback
{
    const synth = await createWithKit();
    const drums = synth.midiChannels[9];
    const userDrum = synth.soundBankManager.userDrumSets[0];
    const ignored = (
        name: string,
        message: number[],
        level: () => number,
        expected: number
    ) => {
        let error = "";
        try {
            synth.systemExclusive(message);
        } catch (error_) {
            error = String(error_);
        }
        check(
            error === "" && level() === expected,
            `${name} is ignored (${error || level()})`
        );
    };
    const drumLevel = () => drums.drumParams[36].level;
    const gsDefault = drumLevel();
    ignored(
        "a GS Drum Setup message for key 128",
        MIDIUtils.gs(0x41, 0x02, 0x80, [100]),
        drumLevel,
        gsDefault
    );
    ignored(
        "a GS Drum Setup message cut off at the key",
        [0x41, 0x10, 0x42, 0x12, 0x41, 0x02, 0xf7],
        drumLevel,
        gsDefault
    );
    ignored(
        "a GS Drum Setup message cut off before the data",
        [0x41, 0x10, 0x42, 0x12, 0x41, 0x02, 36],
        drumLevel,
        gsDefault
    );
    ignored(
        "a GS Drum Setup message cut off before the data and closed with F7",
        [0x41, 0x10, 0x42, 0x12, 0x41, 0x02, 36, 0xf7],
        drumLevel,
        gsDefault
    );
    const userLevel = () => userDrum.keyParams[36].level;
    const userDefault = userLevel();
    ignored(
        "a GS User Drum message for key 128",
        MIDIUtils.gs(0x21, 0x02, 0x80, [100]),
        userLevel,
        userDefault
    );
    ignored(
        "a GS User Drum message cut off at the key",
        [0x41, 0x10, 0x42, 0x12, 0x21, 0x02, 0xf7],
        userLevel,
        userDefault
    );
    ignored(
        "a GS User Drum message cut off before the data",
        [0x41, 0x10, 0x42, 0x12, 0x21, 0x02, 36],
        userLevel,
        userDefault
    );
    ignored(
        "a GS User Drum message cut off before the data and closed with F7",
        [0x41, 0x10, 0x42, 0x12, 0x21, 0x02, 36, 0xf7],
        userLevel,
        userDefault
    );
    synth.systemExclusive(XG_ON);
    const xgDefault = drumLevel();
    ignored(
        "an XG Drum Setup message for key 128",
        [0x43, 0x10, 0x4c, 0x30, 0x80, 0x02, 100, 0xf7],
        drumLevel,
        xgDefault
    );
    ignored(
        "an XG Drum Setup message cut off before the data",
        [0x43, 0x10, 0x4c, 0x30, 36, 0x02],
        drumLevel,
        xgDefault
    );
    ignored(
        "an XG Drum Setup message cut off before the data and closed with F7",
        [0x43, 0x10, 0x4c, 0x30, 36, 0x02, 0xf7],
        drumLevel,
        xgDefault
    );
    const volume = () => synth.midiParameters.volume;
    // Only the address and the first data byte are checked.
    // A wrong checksum, a doubled F7 or a next message joined without F7 still sets the value
    for (const [name, message] of [
        [
            "with a checksum above 127",
            [0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04, 100, 0xbc, 0xf7]
        ],
        [
            "closed with two F7 bytes",
            [0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04, 100, 0x3c, 0xf7, 0xf7]
        ],
        [
            "joined with the next message",
            [0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x04, 100, 0x3c, 0xf0, 0x41]
        ]
    ] as const) {
        synth.systemExclusive([...message]);
        check(
            Math.abs(volume() - 100 / 127) < 1e-9,
            `a GS Master Volume message ${name} is applied (${volume()})`
        );
        synth.systemExclusive(MIDIUtils.gs(0x40, 0x00, 0x04, [127]));
    }
    const volumeDefault = volume();
    ignored(
        "an XG Master Volume message cut off before the data and closed with F7",
        [0x43, 0x10, 0x4c, 0x00, 0x00, 0x04, 0xf7],
        volume,
        volumeDefault
    );
    // A parameter request has no data byte, so it is ignored without being called cut off
    const logs = new Array<string>();
    const functions = SpessaLog.logFunctions;
    SpessaLog.logFunctions = {
        ...functions,
        info: (...args: unknown[]) => {
            logs.push(args.join(" "));
        }
    };
    SpessaLog.setLogLevel(true, false, false);
    synth.systemExclusive([0x43, 0x30, 0x4c, 0x00, 0x00, 0x04, 0xf7]);
    SpessaLog.setLogLevel(false, false, false);
    SpessaLog.logFunctions = functions;
    check(
        volume() === volumeDefault &&
            logs.length === 1 &&
            !logs[0].includes("Cut off"),
        `an XG parameter request is ignored and not logged as cut off (${logs.join(" | ")})`
    );
}

// The name packet of a User Drum Set bulk dump holds one name, not one per key
{
    const synth = await createWithKit();
    let messages = 0;
    synth.onEventCall = (e) => {
        if (e.type === "displayMessage") messages++;
    };
    const name = Array.from("User Drum Set 1 ", (c) => c.charCodeAt(0));
    synth.systemExclusive(MIDIUtils.gs(0x29, 0x0b, 0x00, name));
    check(
        messages === 1,
        `a User Drum Set name dump sends one display message (${messages})`
    );
}

// The User Drum lock only keeps MIDI from editing the set, selecting it still applies its values
{
    const synth = await createWithKit();
    synth.systemExclusive(MIDIUtils.gs(0x21, 0x02, 36, [30]));
    synth.setSystemParameter("userDrumLock", true);
    synth.programChange(9, 64);
    const level = synth.midiChannels[9].drumParams[36].level;
    check(
        synth.midiChannels[9].preset?.name === "User Drum Set 1" &&
            level === 30,
        `with the User Drum lock on, selecting the set applies its level (${level})`
    );
}

// The drum lock keeps MIDI from changing the channel's drum parameters, a selected User Drum Set included
{
    const synth = await createWithKit();
    synth.systemExclusive(MIDIUtils.gs(0x21, 0x02, 36, [30]));
    synth.systemExclusive(MIDIUtils.gs(0x41, 0x02, 36, [77]));
    const before = synth.midiChannels[9].drumParams[36].level;
    synth.setSystemParameter("drumLock", true);
    synth.setSystemParameter("userDrumLock", true);
    synth.programChange(9, 64);
    const level = synth.midiChannels[9].drumParams[36].level;
    check(
        before !== 30 && level === before,
        `with the drum lock on, selecting a User Drum Set keeps the channel's level (${before}, ${level})`
    );
}

// A new binding is heard only after the program change that selects the set, cached or not
{
    const synth = await createWithKit();
    synth.programChange(9, 64);
    // Key 30 plays the sine, bound to key 50 it would play the noise
    synth.systemExclusive(MIDIUtils.gs(0x21, 0x0c, 30, [50]));
    const sampleOf = () =>
        synth
            .getVoices(9, 30, 100)
            .map((v) => v.sample.name)
            .join(",");
    const before = sampleOf();
    synth.programChange(9, 64);
    const after = sampleOf();
    check(
        before === "sine" && after === "noise",
        `a key that was never played keeps its binding until the program change (${before}, then ${after})`
    );
}

// A locked drum kit stays a drum kit when the preset list changes, in the system it was locked in.
// An embedded bank rebuilds the preset list twice and resets the synth to GS in between,
// Where XG bank 127 is not drums
{
    const synth = await createWithKit();
    synth.systemExclusive(XG_ON);
    const channel = synth.midiChannels[0];
    // No XG kit at program 25, so XG picks the GS kit
    channel.controllerChange(MIDIControllers.bankSelect, 127);
    channel.programChange(25);
    const before = channel.preset?.name;
    channel.setSystemParameter("presetLock", true);
    synth.setEmbeddedSoundBank(makeBank(sineSample()).writeSF2(), 1);
    check(
        before === "Kit" &&
            channel.preset?.name === "Kit" &&
            channel.drumChannel &&
            channel.lockedSystem === "xg",
        `a locked drum kit stays after an embedded bank is added (${before}, then ${channel.preset?.name})`
    );
}

// The receive channels: a GS Rx above 0x10 is OFF, layered parts all play, F5 port select works with them,
// And a GS reset restores every part's Rx
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    const gs = (address: number[], value: number) => {
        const body = [...address, value];
        const sum = body.reduce((a, b) => a + b, 0);
        synth.systemExclusive([
            0x41,
            0x10,
            0x42,
            0x12,
            ...body,
            (128 - (sum % 128)) % 128,
            0xf7
        ]);
    };
    // The brightness controller marks which channels received a message
    const marks = () =>
        synth.midiChannels.map(
            (c) => c.midiControllers[MIDIControllers.brightness] >> 7
        );
    const mark = (channel: number, value: number) => {
        synth.controllerChange(channel, MIDIControllers.brightness, value);
    };
    // Part 3 (channel 2) Rx 0x11, part 5 (channel 4) Rx channel 0
    gs([0x40, 0x13, 0x02], 0x11);
    gs([0x40, 0x15, 0x02], 0x00);
    mark(2, 40);
    mark(0, 30);
    const p = marks();
    check(
        synth.midiChannels[2].midiParameters.rxChannel === -1 &&
            p[2] !== 40 &&
            p[0] === 30 &&
            p[4] === 30,
        `GS Rx 0x11 is OFF and a part layered on channel 0 follows it (${p.slice(0, 5).join(", ")})`
    );

    // F5 port select to the second port (live input), with channel 20 layered on channel 16
    synth.processMessage([0xf0, 0xf5, 0x02, 0xf7]);
    synth.midiChannels[20].setMIDIParameter("rxChannel", 16);
    synth.processMessage([0xb0, MIDIControllers.brightness, 50]);
    const f = marks();
    check(
        f[16] === 50 && f[20] === 50 && f[0] === 30,
        `F5 port select reaches the layered parts of its port (${f[0]}, ${f[16]}, ${f[20]})`
    );

    synth.reset("gs");
    check(
        synth.midiChannels.every(
            (c) => c.midiParameters.rxChannel === c.channel
        ),
        "a GS reset restores every receive channel"
    );
    mark(4, 60);
    mark(0, 70);
    const r = marks();
    check(
        r[4] === 60 && r[0] === 70,
        `after the reset each channel receives only its own messages (${r[0]}, ${r[4]})`
    );
}

// The port comes with the message: port 1 is channels 16-31, a port without channels (-1) reaches no part
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    synth.processMessage([0xf0, 0xf5, 0x02, 0xf7]);
    synth.reset("gs");
    synth.processMessage([0xb0, MIDIControllers.brightness, 99], { port: 1 });
    // The live port select replaces the port of the message, -1 included
    synth.processMessage([0xf0, 0xf5, 0x02, 0xf7]);
    synth.processMessage([0xb0, MIDIControllers.brightness, 77], { port: -1 });
    // GS part 1 (channel 0) level 0, sent from a port without channels
    synth.systemExclusive(
        [0x41, 0x10, 0x42, 0x12, 0x40, 0x11, 0x19, 0x00, 0x16, 0xf7],
        {
            port: -1
        }
    );
    const controller = (c: number, cc: MIDIController) =>
        synth.midiChannels[c].midiControllers[cc] >> 7;
    check(
        controller(16, MIDIControllers.brightness) === 77 &&
            controller(0, MIDIControllers.brightness) === 64 &&
            controller(0, MIDIControllers.mainVolume) === 100 &&
            controller(16, MIDIControllers.mainVolume) === 100,
        "a message on port 1 reaches channel 16, a part SysEx from a port without channels reaches no part"
    );
}

// A port that isn't a whole number of -1 or more is invalid input
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    const throws = (run: () => void) => {
        try {
            run();
            return false;
        } catch {
            return true;
        }
    };
    check(
        throws(() => synth.processMessage([0x90, 60, 100], { port: 1.5 })) &&
            throws(() =>
                synth.systemExclusive([0x7e, 0x7f, 0x09, 0x01, 0xf7], {
                    port: -2
                })
            ),
        "a fractional or too low port throws"
    );
}

// A note replayed during a sequencer seek doesn't cut a tail still releasing from before it (mono mode)
{
    const bank = makeBank(sineSample(), {
        [GeneratorTypes.releaseVolEnv]: 1200
    });
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    synth.soundBankManager.addSoundBank(bank, "main");
    await synth.ready;
    const channel = synth.midiChannels[0];
    channel.controllerChange(MIDIControllers.monoModeOn, 1);
    channel.noteOn(40, 100);
    channel.noteOff(40);
    // A seek replays a note on and its note off, then ends
    synth.seeking = true;
    channel.noteOn(41, 100);
    channel.noteOn(40, 100);
    channel.noteOff(40);
    synth.endSeek();
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    for (let q = 0; q < 35; q++) synth.process(left, right);
    check(
        synth.voices.some((v) => v.isActive && v.midiNote === 40),
        "a note replayed during a seek keeps the releasing tail from before it"
    );
}

// Each part listens to its own port, GS Rx is a channel on that port, resets and snapshots keep it.
// A locked Rx channel keeps the port through a reset
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    for (let i = 0; i < 16; i++) synth.createMIDIChannel();
    const ch = synth.midiChannels[20];
    const defaults = ch.rxPort === 1 && synth.midiChannels[3].rxPort === 0;
    ch.rxPort = 0;
    // Part 5 of group B (channel 20), Rx 5, sent on port B
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x15, 0x02, [0x05]), { port: 1 });
    const rx = ch.midiParameters.rxChannel;
    const snapshot = synth.getSnapshot();
    synth.reset();
    const afterReset = ch.rxPort === 1 && ch.midiParameters.rxChannel === 20;
    synth.applySnapshot(snapshot);
    const restored = ch.rxPort === 0 && ch.midiParameters.rxChannel === 5;
    ch.lockMIDIParameter("rxChannel", true);
    synth.reset();
    const locked = ch.rxPort === 0 && ch.midiParameters.rxChannel === 5;
    ch.lockMIDIParameter("rxChannel", false);
    check(
        defaults &&
            rx === 5 &&
            snapshot.midiChannels[20].rxPort === 0 &&
            afterReset &&
            restored &&
            locked,
        `rxPort defaults, GS Rx on the listen port, reset, snapshot and lock (rx ${rx}, ${[afterReset, restored, locked].join(", ")})`
    );
}

// GS Mode Set 01 (double module) is a GS reset, it creates no channels
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    synth.systemExclusive(MIDIUtils.gs(0x00, 0x00, 0x7f, [0x01]));
    check(
        synth.midiChannels.length === 16 &&
            synth.midiParameters.system === "gs",
        `Mode Set 01 is a reset without new channels (${synth.midiChannels.length})`
    );
}

// Part SysEx follows the arrival port like the hardware, per group of 4
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    for (let i = 0; i < 112; i++) synth.createMIDIChannel();
    const vol = (c: number) =>
        synth.midiChannels[c].midiControllers[MIDIControllers.mainVolume] >> 7;
    synth.systemExclusive(MIDIUtils.gs(0x50, 0x11, 0x19, [10]), { port: 1 });
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x12, 0x19, [11]), { port: 2 });
    synth.systemExclusive(MIDIUtils.gs(0x50, 0x13, 0x19, [12]), { port: 2 });
    synth.systemExclusive(MIDIUtils.xg(0x08, 20, 0x0b, [13]), { port: 1 });
    synth.systemExclusive(MIDIUtils.xg(0x08, 21, 0x0b, [14]), { port: -1 });
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x14, 0x19, [15]), { port: -1 });
    synth.systemExclusive(MIDIUtils.xg(0x08, 22, 0x04, [0x23]), { port: 1 });
    check(
        vol(0) === 10 &&
            vol(16) === 100 &&
            vol(32) === 100 &&
            vol(33) === 11 &&
            [2, 18, 34, 50].every((c) => vol(c) === 100) &&
            vol(20) === 13 &&
            vol(36) === 100 &&
            vol(21) === 100 &&
            vol(3) === 100 &&
            synth.midiChannels[22].midiParameters.rxChannel === 35,
        "GS 40/50 per arrival port, 50 from C ignored, XG part numbers and Rx per group, nothing part-addressed from port -1"
    );
    // The second group: 50 swaps E and F, is ignored from G, XG counts from channel 64, Rx 40-7E is ignored,
    // The insertion part counts from the sender's group
    synth.systemExclusive(MIDIUtils.gs(0x50, 0x11, 0x19, [20]), { port: 5 });
    synth.systemExclusive(MIDIUtils.gs(0x50, 0x11, 0x19, [21]), { port: 4 });
    synth.systemExclusive(MIDIUtils.gs(0x50, 0x11, 0x19, [22]), { port: 6 });
    synth.systemExclusive(MIDIUtils.xg(0x08, 0x02, 0x0b, [23]), { port: 5 });
    synth.systemExclusive(MIDIUtils.xg(0x08, 0x40, 0x0b, [24]), { port: 0 });
    synth.systemExclusive(MIDIUtils.xg(0x08, 0x03, 0x04, [0x01]), { port: 4 });
    synth.systemExclusive(MIDIUtils.xg(0x08, 0x03, 0x04, [0x45]), { port: 4 });
    synth.systemExclusive(MIDIUtils.xg(0x03, 0x00, 0x0c, [0x02]), { port: 4 });
    // The blocks are protected on the processor, the snapshot shows both values
    const snap = synth.getSnapshot();
    // An XG reset clears the resolved part, then the state goes back for the checks below
    synth.systemExclusive(MIDIUtils.reset(0, "xg").data);
    const clearedPart = synth.getSnapshot().xgInsertionPartChannels[0] === -1;
    synth.applySnapshot(snap);
    check(
        vol(64) === 20 &&
            vol(80) === 21 &&
            vol(96) === 100 &&
            vol(112) === 100 &&
            vol(66) === 23 &&
            vol(2) === 100 &&
            synth.midiChannels[67].midiParameters.rxChannel === 65 &&
            snap.xgInsertionBlocks[0].partNumber === 2 &&
            snap.xgInsertionPartChannels[0] === 66 &&
            clearedPart,
        `the second group (${[vol(64), vol(80), vol(96), vol(66)].join(", ")}, rx ${synth.midiChannels[67].midiParameters.rxChannel}, insertion ${snap.xgInsertionPartChannels[0]})`
    );
    // GS 50 from C/D: system parameters and mode set are ignored too, from port B and from port -1 they apply (global)
    synth.controllerChange(0, MIDIControllers.mainVolume, 30);
    synth.systemExclusive(MIDIUtils.gs(0x50, 0x00, 0x04, [0]), { port: 2 });
    synth.systemExclusive(MIDIUtils.gs(0x50, 0x00, 0x7f, [0]), { port: 3 });
    const ignored = synth.midiParameters.volume === 1 && vol(0) === 30;
    synth.systemExclusive(MIDIUtils.gs(0x50, 0x00, 0x04, [0]), { port: 1 });
    const fromB = synth.midiParameters.volume === 0;
    synth.systemExclusive(MIDIUtils.gs(0x50, 0x00, 0x04, [64]), { port: -1 });
    check(
        ignored && fromB && synth.midiParameters.volume === 64 / 127,
        "GS 50 from ports C and D is ignored entirely, from port B and from port -1 it applies"
    );
    // Per-channel universal SysEx (octave scale tuning, channel 0 of the port) follows the port
    const octave = [
        0x7e,
        0x7f,
        0x08,
        0x08,
        0x00,
        0x00,
        0x01,
        74,
        ...new Array<number>(11).fill(64),
        0xf7
    ];
    synth.systemExclusive(octave, { port: 1 });
    synth.systemExclusive(
        octave.map((v, i) => (i === 7 ? 84 : v)),
        { port: -1 }
    );
    const tuning = (c: number) =>
        synth.getSnapshot().midiChannels[c].octaveTuning[0];
    check(
        tuning(16) === 10 && tuning(0) === 0 && tuning(32) === 0,
        "octave tuning from port B reaches channel 16, from port -1 nothing"
    );
}

// CHANNEL MSG RX PORT (measured on hardware)
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    for (let i = 0; i < 112; i++) synth.createMIDIChannel();
    const rxPort = (bb: number, vv: number, port: number) =>
        synth.systemExclusive(MIDIUtils.gs(0x00, 0x01, bb, [vv]), { port });
    const a01 = synth.midiChannels[0];
    const b01 = synth.midiChannels[16];
    const bright = (c: number) =>
        synth.midiChannels[c].midiControllers[MIDIControllers.brightness] >> 7;
    rxPort(0x11, 0, 3); // B01 listens to port A, sent on port D
    synth.processMessage([0xb0, MIDIControllers.brightness, 40], { port: 0 });
    synth.processMessage([0xb0, MIDIControllers.brightness, 41], { port: 1 });
    const moved =
        b01.rxPort === 0 &&
        b01.midiParameters.rxChannel === 0 &&
        bright(16) === 40 &&
        bright(0) === 40;
    rxPort(0x11, 0, 5); // The second group's B01 (channel 80) listens to port E, sent on port F
    synth.processMessage([0xb0, MIDIControllers.brightness, 45], { port: 4 });
    const group1 =
        synth.midiChannels[80].rxPort === 4 &&
        synth.midiChannels[80].midiParameters.rxChannel === 64 &&
        bright(80) === 45 &&
        bright(64) === 45 &&
        b01.rxPort === 0;
    rxPort(0x11, 4, 0);
    rxPort(0x11, 0x7f, -1);
    rxPort(0x41, 1, 0); // Above 0x3F: channel 64 exists but isn't a part
    const kept = b01.rxPort === 0 && synth.midiChannels[64].rxPort === 4;
    rxPort(0x01, 1, -1); // From port -1 nothing is part-addressed
    const fromMinusOne = a01.rxPort === 0 && a01.midiParameters.rxChannel === 0;
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x11, 0x02, [3]), { port: 1 }); // B01 Rx 3, addressed from port B
    const rxOnNewPort = b01.midiParameters.rxChannel === 3;
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x11, 0x19, [5]), { port: 0 }); // 40 on port A is still A01
    const addressing =
        a01.midiControllers[MIDIControllers.mainVolume] >> 7 === 5 &&
        b01.midiControllers[MIDIControllers.mainVolume] >> 7 === 100;
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x12, 0x02, [0x10]), { port: 0 }); // A02 Rx OFF
    rxPort(0x02, 1, 0);
    const off =
        synth.midiChannels[1].rxPort === 1 &&
        synth.midiChannels[1].midiParameters.rxChannel === -1;
    b01.lockMIDIParameter("rxChannel", true);
    rxPort(0x11, 2, 0);
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x00, 0x7f, [0x00]));
    const locked =
        b01.rxPort === 0 &&
        b01.midiParameters.rxChannel === 3 &&
        a01.rxPort === 0;
    b01.lockMIDIParameter("rxChannel", false);
    synth.systemExclusive([0x7e, 0x7f, 0x09, 0x01, 0xf7]); // GM System On restores
    const restored =
        b01.rxPort === 1 &&
        b01.midiParameters.rxChannel === 16 &&
        synth.midiChannels[1].rxPort === 0 &&
        a01.rxPort === 0 &&
        a01.midiParameters.rxChannel === 0;
    rxPort(0x11, 0, 0); // GM mode receives GS SysEx too
    check(
        moved &&
            group1 &&
            kept &&
            fromMinusOne &&
            rxOnNewPort &&
            addressing &&
            off &&
            locked &&
            restored &&
            b01.rxPort === 0,
        `RX PORT moves a part of the sender's group, keeps out-of-range values, Rx follows it, addressing doesn't, a lock freezes it, resets restore (${[moved, group1, kept, fromMinusOne, rxOnNewPort, addressing, off, locked, restored].join(", ")})`
    );
}

// F5 port select is live input only: it replaces the live port, direct calls and a file's F5 ignore it, resets keep it
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    const bright = (c: number) =>
        synth.midiChannels[c].midiControllers[MIDIControllers.brightness] >> 7;
    synth.processMessage([0xf0, 0xf5, 0xf7]);
    synth.processMessage([0xf0, 0xf5, 0x81, 0xf7]);
    synth.processMessage([0xf0, 0xf5]);
    const malformed =
        synth.portSelect === -1 && synth.midiChannels.length === 16;
    synth.processMessage([0xf0, 0xf5, 0x00, 0xf7]);
    const first = synth.portSelect === 0 && synth.midiChannels.length === 16;
    synth.processMessage([0xf0, 0xf5, 0x02, 0xf7]);
    synth.processMessage([0xb0, MIDIControllers.brightness, 52], { port: 2 });
    const replaced = bright(16) === 52;
    synth.processMessage([0xb0, MIDIControllers.brightness, 54], { port: -1 });
    synth.controllerChange(0, MIDIControllers.brightness, 60);
    synth.systemExclusive([0xf5, 0x03, 0xf7]); // A direct systemExclusive F5 does nothing
    const beforeReset =
        synth.midiChannels.length === 32 &&
        synth.portSelect === 1 &&
        bright(16) === 54 &&
        bright(0) === 60;
    synth.processMessage([
        0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0x00, 0x41, 0xf7
    ]); // GS reset
    synth.processMessage([0xb0, MIDIControllers.brightness, 53]);
    check(
        malformed &&
            first &&
            replaced &&
            beforeReset &&
            synth.portSelect === 1 &&
            bright(16) === 53 &&
            bright(0) === 64,
        `F5 replaces the live port, survives a reset, malformed F5, a file's F5 and direct calls are ignored (${[malformed, first, replaced, beforeReset].join(", ")}, ${bright(16)}, ${bright(0)})`
    );
}
// Live input on a port above the channel count creates the channels (queued ones when they play),
// A port above 127 is invalid for live input but not for SysEx
{
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled: false,
        eventsEnabled: false
    });
    await synth.ready;
    const bright = (c: number) =>
        synth.midiChannels[c].midiControllers[MIDIControllers.brightness] >> 7;
    synth.processMessage([0xb3, MIDIControllers.brightness, 70], { port: 5 });
    const created = synth.midiChannels.length === 96 && bright(83) === 70;
    // Realtime and system common bytes don't create channels
    synth.processMessage([0xf8], { port: 120 });
    synth.processMessage([0xfe], { port: 120 });
    synth.processMessage([0x40], { port: 120 }); // A stray data byte
    synth.processMessage([0xb2, MIDIControllers.brightness, 71], {
        port: 6,
        time: synth.currentTime + 0.001
    });
    const queued = synth.midiChannels.length === 96;
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    for (let i = 0; i < 2; i++) synth.process(l, r, 0, 128);
    const dequeued = synth.midiChannels.length === 112 && bright(98) === 71;
    let threw = 0;
    try {
        synth.processMessage([0x90, 60, 100], { port: 128 });
    } catch {
        threw++;
    }
    try {
        synth.processMessages([[0x90, 60, 100]], { port: 128 });
    } catch {
        threw++;
    }
    synth.systemExclusive(MIDIUtils.gs(0x40, 0x11, 0x19, [5]), { port: 128 });
    check(
        created &&
            queued &&
            dequeued &&
            threw === 2 &&
            synth.midiChannels.length === 112,
        `live input creates its port's channels, port 128 throws for live input only (${[created, queued, dequeued].join(", ")}, ${threw})`
    );
}

finish("midi_behavior_test");
