// Assertion tests for the preset a channel keeps: in a snapshot, in a file exported from a snapshot
// (BasicMIDI.applySnapshot) and after SpessaSynthProcessor.refreshPresets.
// Usage: npx tsx tests/synth/channel_preset_test.ts
import {
    BasicInstrument,
    BasicMIDI,
    BasicPreset,
    BasicSoundBank,
    EmptySample,
    MIDIBuilder,
    type MIDIController,
    MIDIControllers,
    MIDIUtils,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer
} from "../../src";

SpessaLog.setLogLevel(false, false, false);

let failed = 0;
function check(name: string, condition: boolean, detail = "") {
    if (condition) {
        console.info(`ok   ${name}`);
    } else {
        failed++;
        console.error(`FAIL ${name} ${detail}`);
    }
}

// A bank with presets given as bank MSB, bank LSB, program and GM/GS drum flag. They are named after these
type Patch = [number, number, number, boolean];
function makeBank(patches: Patch[]) {
    const bank = new BasicSoundBank();
    const sample = new EmptySample();
    bank.addSamples([sample]);
    const inst = new BasicInstrument();
    inst.name = "inst";
    inst.createZone(sample);
    bank.addInstruments([inst]);
    for (const [bankMSB, bankLSB, program, isGMGSDrum] of patches) {
        const preset = new BasicPreset(bank);
        preset.name = `${bankMSB}:${bankLSB}:${program}${isGMGSDrum ? " drums" : ""}`;
        preset.bankMSB = bankMSB;
        preset.bankLSB = bankLSB;
        preset.program = program;
        preset.isGMGSDrum = isGMGSDrum;
        preset.createZone(inst);
        bank.addPresets([preset]);
    }
    bank.flush();
    return bank;
}

const MELODIC: Patch[] = [
    [0, 0, 0, false],
    [0, 0, 1, false],
    [0, 0, 5, false],
    [8, 0, 5, false],
    [0, 0, 16, false],
    [0, 1, 16, false]
];
const GS_KITS: Patch[] = [
    [0, 0, 0, true],
    [0, 0, 16, true]
];
const XG_KITS: Patch[] = [
    [127, 0, 0, false],
    [127, 0, 16, false],
    [120, 0, 0, false],
    [120, 0, 16, false]
];
const gsBank = makeBank([...MELODIC, ...GS_KITS]);
const xgBank = makeBank([...MELODIC, ...XG_KITS]);

function newSynth(bank: BasicSoundBank) {
    const synth = new SpessaSynthProcessor(44_100, { effectsEnabled: false });
    synth.soundBankManager.addSoundBank(bank, "main");
    return synth;
}

const presetOf = (synth: SpessaSynthProcessor, channel: number) =>
    synth.midiChannels[channel].preset?.name ?? "none";

/**
 * Plays a file up to a tick.
 */
function playTo(
    midi: BasicMIDI,
    ticks: number,
    bank: BasicSoundBank,
    synth = newSynth(bank)
) {
    const seq = new SpessaSynthSequencer(synth);
    seq.loadNewSongList([midi]);
    seq.play();
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    const seconds = midi.midiTicksToSeconds(ticks);
    for (let i = 0; i < Math.ceil((seconds * 44_100) / 128); i++) {
        seq.processTick();
        synth.process(left, right, 0, 128);
    }
    return { synth, seq };
}

/**
 * A file with a reset (or none) and what the function adds, on track 1.
 */
function makeFile(
    system: "gs" | "gm" | "gm2" | "xg" | undefined,
    add: (midi: MIDIBuilder) => void
) {
    const midi = new MIDIBuilder({ name: "preset test", format: 1 });
    midi.addTrack("A");
    if (system) midi.tracks[0].pushEvents(MIDIUtils.reset(0, system));
    add(midi);
    midi.flush();
    return BasicMIDI.fromArrayBuffer(midi.writeMIDI());
}

/**
 * Takes a snapshot of the synth and checks what channel 0 plays with it: in the exported file at a tick, and on a
 * second synthesizer.
 */
function checkSnapshot(
    name: string,
    synth: SpessaSynthProcessor,
    file: () => BasicMIDI,
    wanted: string,
    ticks: number
) {
    check(
        `${name}: the channel plays ${wanted}`,
        presetOf(synth, 0) === wanted,
        presetOf(synth, 0)
    );
    const exported = file();
    exported.applySnapshot(synth.getSnapshot());
    const played = presetOf(playTo(exported, ticks, gsBank).synth, 0);
    check(`${name}: the exported file plays it`, played === wanted, played);
    const other = newSynth(gsBank);
    other.applySnapshot(synth.getSnapshot());
    check(
        `${name}: a synth with the snapshot plays it`,
        presetOf(other, 0) === wanted,
        presetOf(other, 0)
    );
    return other;
}

const toneMapFile = () =>
    makeFile("gs", (midi) => {
        midi.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x41, 0x01, [1]));
        midi.programChange(10, 1, 0, 16);
        midi.noteOn(20, 1, 0, 60, 100);
        midi.noteOff(1900, 1, 0, 60);
    });

// 1. A locked preset keeps the TONE MAP-0 NUMBER it was selected with over a seek (which resets the channels)
{
    const { synth, seq } = playTo(toneMapFile(), 100, gsBank);
    synth.midiChannels[0].setSystemParameter("presetLock", true);
    checkSnapshot("tone map lock", synth, toneMapFile, "0:1:16", 100);
    seq.currentTime = 0.5;
    checkSnapshot("tone map lock and seek", synth, toneMapFile, "0:1:16", 100);
    // The map of the old song doesn't come back when the preset is unlocked and the next song plays
    synth.midiChannels[0].setSystemParameter("presetLock", false);
    const next = makeFile("gs", (midi) => {
        midi.programChange(10, 1, 0, 16);
        midi.noteOn(20, 1, 0, 60, 100);
        midi.noteOff(1900, 1, 0, 60);
    });
    synth.reset();
    playTo(next, 100, gsBank, synth);
    check(
        "tone map lock: the next song has no map after the unlock",
        presetOf(synth, 0) === "0:0:16",
        presetOf(synth, 0)
    );
}

// 2. A CC 32 lock that comes after the preset lock changes nothing on the locked preset
{
    const { synth } = playTo(toneMapFile(), 100, gsBank);
    synth.midiChannels[0].setSystemParameter("presetLock", true);
    synth.midiChannels[0].lockController(MIDIControllers.bankSelectLSB, true);
    checkSnapshot(
        "tone map lock with CC 32 locked",
        synth,
        toneMapFile,
        "0:1:16",
        100
    );
}

// 3. A bank select that waits for its program change isn't part of the preset the channel plays
{
    const file = () =>
        makeFile("gs", (midi) => {
            midi.programChange(10, 1, 0, 5);
            midi.noteOn(20, 1, 0, 60, 100);
            midi.controllerChange(100, 1, 0, MIDIControllers.bankSelect, 8);
            midi.noteOff(1900, 1, 0, 60);
        });
    const { synth } = playTo(file(), 200, gsBank);
    synth.midiChannels[0].setSystemParameter("presetLock", true);
    checkSnapshot("waiting bank select, locked", synth, file, "0:0:5", 200);
    // Not locked, the bank select still waits in the snapshot
    const open = playTo(file(), 200, gsBank).synth;
    const other = newSynth(gsBank);
    other.applySnapshot(open.getSnapshot());
    check(
        "waiting bank select: a synth with the snapshot plays 0:0:5",
        presetOf(other, 0) === "0:0:5",
        presetOf(other, 0)
    );
    other.programChange(0, 5);
    check(
        "waiting bank select: the next program change of that synth takes it",
        presetOf(other, 0) === "8:0:5",
        presetOf(other, 0)
    );
    open.refreshPresets();
    check(
        "waiting bank select: a preset refresh keeps 0:0:5",
        presetOf(open, 0) === "0:0:5",
        presetOf(open, 0)
    );
}

// 4. A kit locked in XG or GM2 is a drum kit in any exported file, also with a bank that has no XG kits.
// The system decides if a bank MSB selects drums, and the file can have another one than the synth had
for (const locked of ["xg", "gm2"] as const)
    for (const target of ["gs", "gm", undefined, "xg", "gm2"] as const)
        for (const mapLock of [false, true])
            for (const bank of [gsBank, xgBank]) {
                const synth = newSynth(xgBank);
                synth.systemExclusive([...MIDIUtils.reset(0, locked).data]);
                synth.programChange(9, 16);
                synth.midiChannels[9].setSystemParameter("presetLock", true);
                if (mapLock)
                    synth.midiChannels[9].lockMIDIParameter("drumMap", true);
                const midi = makeFile(target, (m) => {
                    m.programChange(10, 1, 9, 0);
                    m.noteOn(20, 1, 9, 38, 100);
                    m.noteOff(1900, 1, 9, 38);
                });
                midi.applySnapshot(synth.getSnapshot());
                const part = playTo(midi, 100, bank).synth.midiChannels[9];
                check(
                    `${locked} kit 16 in a ${target ?? "no reset"} song${mapLock ? ", drum map locked" : ""}, ` +
                        `bank with ${bank === gsBank ? "GS" : "XG"} kits: plays kit 16`,
                    part.drumChannel &&
                        part.preset?.isDrum === true &&
                        part.preset.program === 16,
                    `${part.preset?.name} drums ${part.drumChannel}`
                );
            }

// 5. XG channel 10 on the SFX bank (126) falls back to a kit when the sound bank has none there.
// A refresh finds the same preset
{
    const synth = newSynth(xgBank);
    synth.systemExclusive([...MIDIUtils.reset(0, "xg").data]);
    synth.controllerChange(9, MIDIControllers.bankSelect, 126);
    synth.programChange(9, 1);
    const before = presetOf(synth, 9);
    synth.refreshPresets();
    check(
        "a preset refresh keeps the kit of XG channel 10",
        synth.midiChannels[9].preset?.isDrum === true &&
            presetOf(synth, 9) === before,
        `${before} became ${presetOf(synth, 9)}`
    );
}

// 6. A locked bank select stays over a reset and a GS part mode, which select a bank of their own.
// The exported file plays the same preset, with and without a program change of the song
{
    const bank = makeBank([
        ...MELODIC,
        ...GS_KITS,
        ...XG_KITS,
        [8, 0, 0, false],
        [0, 3, 0, false],
        [0, 3, 5, false],
        [126, 0, 0, false]
    ]);
    const locked = (
        part: number,
        cc: MIDIController,
        value: number,
        system: "gs" | "xg" | "gm" = "gs"
    ) => {
        const synth = newSynth(bank);
        synth.systemExclusive([...MIDIUtils.reset(0, system).data]);
        synth.controllerChange(part, cc, value);
        synth.midiChannels[part].lockController(cc, true);
        return synth;
    };
    const MSB = MIDIControllers.bankSelect;
    const LSB = MIDIControllers.bankSelectLSB;
    for (const [system, part, cc, value, program, wanted] of [
        ["gs", 0, MSB, 8, 5, "8:0:5"],
        ["gs", 0, LSB, 3, 5, "0:3:5"],
        ["gs", 0, MSB, 8, undefined, "8:0:0"],
        ["gs", 0, LSB, 3, undefined, "0:3:0"],
        ["xg", 0, MSB, 8, 5, "8:0:5"],
        ["xg", 0, MSB, 127, undefined, "127:0:0"],
        // Channel 10 of XG takes only drum banks
        ["xg", 9, MSB, 126, undefined, "126:0:0"],
        ["xg", 9, MSB, 8, undefined, "127:0:0"],
        // GM ignores the bank selects of the song only
        ["gm", 0, MSB, 8, 5, "8:0:5"],
        ["gm", 0, LSB, 3, undefined, "0:3:0"]
    ] as const) {
        const file = () =>
            makeFile(system, (midi) => {
                midi.controllerChange(5, 1, part, cc, 0);
                if (program !== undefined)
                    midi.programChange(10, 1, part, program);
                midi.noteOn(20, 1, part, 60, 100);
                midi.noteOff(1900, 1, part, 60);
            });
        const name = `CC ${cc} locked to ${value} on ${system} channel ${part}, program ${program ?? "of the reset"}`;
        // The lock comes from a GS song. An XG channel takes the bank only in XG
        const synth = locked(part, cc, value, part === 9 ? "xg" : "gs");
        const snapshot = synth.getSnapshot();
        playTo(file(), 100, bank, synth);
        check(
            `${name}: the synth plays ${wanted}`,
            presetOf(synth, part) === wanted,
            presetOf(synth, part)
        );
        const exported = file();
        exported.applySnapshot(snapshot);
        const played = presetOf(playTo(exported, 100, bank).synth, part);
        check(`${name}: the exported file too`, played === wanted, played);
    }
    // A part mode message selects a kit or program 0 with a bank of its own, before the first note and later
    for (const [system, cc, value, wanted] of [
        ["gs", LSB, 3, "0:3:0"],
        ["gs", MSB, 8, "8:0:0"],
        ["xg", LSB, 3, "0:3:0"],
        ["xg", MSB, 8, "8:0:0"]
    ] as const)
        for (const ticks of [10, 480]) {
            const file = () =>
                makeFile(system, (midi) => {
                    midi.programChange(5, 1, 0, 0);
                    for (const mode of [1, 0])
                        midi.systemExclusive(
                            ticks,
                            1,
                            system === "gs"
                                ? MIDIUtils.gs(0x40, 0x11, 0x15, [mode])
                                : MIDIUtils.xg(0x08, 0x00, 0x07, [mode])
                        );
                    midi.noteOn(20, 1, 0, 60, 100);
                    midi.noteOff(400, 1, 0, 60);
                    midi.noteOn(960, 1, 0, 60, 100);
                    midi.noteOff(1900, 1, 0, 60);
                });
            const synth = locked(0, cc, value);
            const exported = file();
            exported.applySnapshot(synth.getSnapshot());
            playTo(file(), 1000, bank, synth);
            const played = presetOf(playTo(exported, 1000, bank).synth, 0);
            check(
                `CC ${cc} locked to ${value} stays over an ${system} part mode at ${ticks}`,
                presetOf(synth, 0) === wanted && played === wanted,
                `${presetOf(synth, 0)}, exported ${played}`
            );
        }
    const synth = locked(0, LSB, 3);
    for (const value of [1, 0])
        synth.systemExclusive(MIDIUtils.gs(0x40, 0x11, 0x15, [value]));
    synth.programChange(0, 5);
    check(
        "CC 32 locked to 3 stays over a GS part mode",
        presetOf(synth, 0) === "0:3:5",
        presetOf(synth, 0)
    );
}

// 7. A locked bank select in songs that select banks and programs in other ways.
// The synthesizer and its exported file play the same preset at each tick
{
    const bank = makeBank([
        ...MELODIC,
        ...GS_KITS,
        ...XG_KITS,
        [8, 0, 0, false],
        [8, 1, 0, false],
        [8, 1, 5, false],
        [8, 3, 0, false],
        [8, 3, 5, false],
        [0, 1, 0, false],
        [0, 3, 0, false],
        [0, 3, 5, false]
    ]);
    const MSB = MIDIControllers.bankSelect;
    const LSB = MIDIControllers.bankSelectLSB;
    // A MULTI PART dump of part 1 up to the part mode: bank 0:0, program 5, channel 1
    const dump = (mode: number) => {
        const data = [0, 8, 8, 0, 0, 2, 0, 0, 5, 0, 1, 1, mode];
        const checksum = (128 - (data.reduce((a, b) => a + b) % 128)) % 128;
        return [0x43, 0x00, 0x4c, ...data, checksum, 0xf7];
    };
    const drumPartMode = MIDIUtils.xg(0x08, 0x00, 0x07, [1]);
    const cases: [
        string,
        "gs" | "xg",
        MIDIController,
        number,
        (midi: MIDIBuilder) => void,
        [number, string][]
    ][] = [
        ...[0, 1].map((mode): (typeof cases)[number] => [
            `a part dump with part mode ${mode}`,
            "xg",
            MSB,
            8,
            (midi) => midi.systemExclusive(5, 1, dump(mode)),
            [[100, "8:0:5"]]
        ]),
        [
            "a part dump after the first note",
            "xg",
            MSB,
            8,
            (midi) => midi.systemExclusive(480, 1, dump(1)),
            [
                [100, "8:0:0"],
                [1000, "8:0:5"]
            ]
        ],
        [
            "a part mode that the song has already",
            "xg",
            MSB,
            8,
            (midi) => {
                midi.systemExclusive(5, 1, drumPartMode);
                midi.programChange(10, 1, 0, 5);
                midi.systemExclusive(480, 1, drumPartMode);
            },
            [
                [100, "8:0:5"],
                [1000, "8:0:0"]
            ]
        ],
        [
            "a waiting bank MSB",
            "gs",
            LSB,
            3,
            (midi) => {
                midi.controllerChange(5, 1, 0, MSB, 8);
                midi.programChange(480, 1, 0, 5);
            },
            [
                [100, "0:3:0"],
                [1000, "8:3:5"]
            ]
        ],
        [
            "a waiting tone map",
            "gs",
            MSB,
            8,
            (midi) => {
                midi.systemExclusive(5, 1, MIDIUtils.gs(0x40, 0x41, 1, [1]));
                midi.programChange(480, 1, 0, 5);
            },
            [
                [100, "8:0:0"],
                [1000, "8:1:5"]
            ]
        ]
    ];
    for (const [name, system, cc, value, add, wanted] of cases) {
        const file = () =>
            makeFile(system, (midi) => {
                add(midi);
                midi.noteOn(20, 1, 0, 60, 100);
                midi.noteOff(400, 1, 0, 60);
                midi.noteOn(960, 1, 0, 60, 100);
                midi.noteOff(1900, 1, 0, 60);
            });
        const locked = () => {
            const synth = newSynth(bank);
            synth.controllerChange(0, cc, value);
            synth.midiChannels[0].lockController(cc, true);
            return synth;
        };
        const exported = file();
        exported.applySnapshot(locked().getSnapshot());
        for (const [ticks, preset] of wanted) {
            const live = presetOf(
                playTo(file(), ticks, bank, locked()).synth,
                0
            );
            const played = presetOf(playTo(exported, ticks, bank).synth, 0);
            check(
                `CC ${cc} locked to ${value}, ${name}: plays ${preset} at ${ticks}`,
                live === preset && played === preset,
                `${live}, exported ${played}`
            );
        }
    }
}

// 8. A lock on a bank select that never came keeps the bank the channel has, a reset or a part mode selected it
for (const [name, system, part, partMode] of [
    ["GM2 channel 10", "gm2", 9, undefined],
    ["XG channel 10", "xg", 9, undefined],
    ["an XG drum part", "xg", 3, MIDIUtils.xg(0x08, 0x03, 0x07, [1])]
] as const) {
    const file = () =>
        makeFile(system, (midi) => {
            if (partMode) midi.systemExclusive(5, 1, partMode);
            midi.programChange(10, 1, part, 16);
            midi.noteOn(20, 1, part, 38, 100);
            midi.noteOff(1900, 1, part, 38);
        });
    const { synth } = playTo(file(), 100, xgBank);
    const before = presetOf(synth, part);
    synth.midiChannels[part].lockController(MIDIControllers.bankSelect, true);
    const exported = file();
    exported.applySnapshot(synth.getSnapshot());
    playTo(file(), 100, xgBank, synth);
    const played = playTo(exported, 100, xgBank).synth;
    check(
        `CC 0 locked on ${name}: plays its kit after a restart`,
        synth.midiChannels[part].drumChannel &&
            presetOf(synth, part) === before &&
            presetOf(played, part) === before,
        `${before} became ${presetOf(synth, part)}, exported ${presetOf(played, part)}`
    );
}

// 9. An XG kit that is locked in XG keeps its own bank in an XG song
{
    const bank = makeBank([...MELODIC, ...XG_KITS, [127, 1, 16, false]]);
    for (const [bankMSB, bankLSB] of [
        [127, 1],
        [120, 0],
        [127, 0]
    ]) {
        const synth = newSynth(bank);
        synth.systemExclusive([...MIDIUtils.reset(0, "xg").data]);
        synth.controllerChange(9, MIDIControllers.bankSelect, bankMSB);
        synth.controllerChange(9, MIDIControllers.bankSelectLSB, bankLSB);
        synth.programChange(9, 16);
        synth.midiChannels[9].setSystemParameter("presetLock", true);
        const midi = makeFile("xg", (m) => {
            m.programChange(10, 1, 9, 0);
            m.noteOn(20, 1, 9, 38, 100);
            m.noteOff(1900, 1, 9, 38);
        });
        midi.applySnapshot(synth.getSnapshot());
        const played = presetOf(playTo(midi, 100, bank).synth, 9);
        const wanted = `${bankMSB}:${bankLSB}:16`;
        check(
            `XG kit ${wanted} locked: the exported XG song plays it`,
            presetOf(synth, 9) === wanted && played === wanted,
            `${presetOf(synth, 9)}, exported ${played}`
        );
    }
}

// 10. A kit that is locked in XG or GM2 gets the drum bank of the file's system. The XG specification has 127 for
// Drums, the GM2 one 78H (120), so another player may not find the kit on the other bank
for (const [from, to, wanted] of [
    ["gm2", "xg", 127],
    ["xg", "gm2", 120],
    ["gm2", "gm2", 120],
    ["xg", "xg", 127]
] as const)
    for (const channel of [3, 9]) {
        const synth = newSynth(xgBank);
        synth.systemExclusive([...MIDIUtils.reset(0, from).data]);
        synth.controllerChange(
            channel,
            MIDIControllers.bankSelect,
            from === "xg" ? 127 : 120
        );
        synth.programChange(channel, 16);
        synth.midiChannels[channel].setSystemParameter("presetLock", true);
        const midi = makeFile(to, (m) => {
            m.noteOn(20, 1, channel, 38, 100);
            m.noteOff(1900, 1, channel, 38);
        });
        midi.applySnapshot(synth.getSnapshot());
        const played = playTo(midi, 100, xgBank).synth;
        check(
            `kit 16 of channel ${channel} locked in ${from}: a ${to} song selects it on bank ${wanted}`,
            presetOf(played, channel) === `${wanted}:0:16`,
            presetOf(played, channel)
        );
    }

if (failed > 0) {
    console.error(`${failed} check(s) failed`);
    process.exit(1);
}
console.info("All checks passed");
