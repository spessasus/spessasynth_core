import {
    BasicPreset,
    BasicSoundBank,
    SoundBankLoader,
    SpessaLog,
    SpessaSynthProcessor
} from "../../src";
import { check, finish } from "../utils/check";

const warnings = new Array<string>();
const originalWarn = SpessaLog.logFunctions.warn;
SpessaLog.logFunctions.warn = (...message: unknown[]) => {
    warnings.push(message.map(String).join(" "));
};

const rate = 44_100;
const proc = new SpessaSynthProcessor(rate);
check(
    warnings.every((w) => !w.includes("No preset found")),
    "no missing preset warnings before a bank is added"
);
check(
    proc.midiChannels.every((c) => c.preset === undefined),
    "channels start without a preset"
);

const bank = SoundBankLoader.fromArrayBuffer(
    BasicSoundBank.getSampleSoundBankFile()
);
proc.soundBankManager.addSoundBank(bank, "main");
check(
    proc.midiChannels[0].preset?.name === "Saw Wave",
    "adding a bank gives the channels their presets"
);

const left = new Float32Array(128);
const right = new Float32Array(128);
const render = () => {
    for (let i = 0; i < 10; i++) proc.process(left, right, 0, 128);
};

// Play a note and set a controller, the refresh must keep both
proc.controllerChange(0, 7, 50);
proc.noteOn(0, 60, 100);
render();
const voicesBefore = proc.midiChannels[0].voiceCount;
check(voicesBefore > 0, "the note plays");

// Add a preset at program 5 to the bank that is already added
const inst = bank.instruments[0];
const added = new BasicPreset(bank);
added.name = "Added Saw";
added.program = 5;
added.createZone(inst);
bank.addPresets([added]);
bank.flush();
check(
    proc.soundBankManager.presetList.every((p) => p.program !== 5),
    "the new preset is not selectable before the refresh"
);

// Replace the program 0 preset with a new object
const oldPreset = bank.presets.find((p) => p.program === 0)!;
bank.deletePreset(oldPreset);
const replaced = new BasicPreset(bank);
replaced.name = "Replaced Saw";
replaced.createZone(inst);
bank.addPresets([replaced]);
bank.flush();

let presetListEvents = 0;
let programEvents = 0;
proc.onEventCall = (e) => {
    if (e.type === "presetListChange") presetListEvents++;
    else if (e.type === "programChange") programEvents++;
};
proc.refreshPresets();

check(
    proc.soundBankManager.presetList.some((p) => p.program === 5),
    "the new preset is selectable after the refresh"
);
check(presetListEvents === 1, "the preset list event is sent");
check(programEvents === 0, "no program change events are sent");
check(
    proc.midiChannels[0].preset?.name === "Replaced Saw",
    "the channel points at the replacing preset"
);
check(
    proc.midiChannels[0].voiceCount === voicesBefore,
    "the playing voices keep going"
);
check(
    proc.midiChannels[0].midiControllers[7] >> 7 === 50,
    "controllers are not reset"
);
render();
check(proc.midiChannels[0].voiceCount > 0, "rendering continues");

proc.programChange(1, 5);
check(
    proc.midiChannels[1].preset?.name === "Added Saw",
    "a program change selects the new preset"
);

// A locked preset stays locked but moves to the new object of its patch
proc.midiChannels[2].setSystemParameter("presetLock", true);
const lockedName = proc.midiChannels[2].preset?.name;
const again = new BasicPreset(bank);
again.name = "Third Saw";
again.createZone(inst);
bank.deletePreset(replaced);
bank.addPresets([again]);
bank.flush();
proc.refreshPresets();
check(
    lockedName === "Replaced Saw" &&
        proc.midiChannels[2].preset?.name === "Third Saw" &&
        proc.midiChannels[2].systemParameters.presetLock,
    "a locked channel resolves its own patch again"
);

// A bank change that resets the synth tells the host every channel's preset, the locked one included
const programEventChannels = new Set<number>();
proc.onEventCall = (e) => {
    if (e.type === "programChange") programEventChannels.add(e.data.channel);
};
proc.soundBankManager.addSoundBank(
    SoundBankLoader.fromArrayBuffer(BasicSoundBank.getSampleSoundBankFile()),
    "main"
);
check(
    programEventChannels.has(2) &&
        programEventChannels.size === proc.midiChannels.length &&
        proc.midiChannels[2].systemParameters.presetLock,
    "a locked channel sends a program change event after a bank change with reset"
);

check(
    warnings.every((w) => !w.includes("No preset found")),
    "no missing preset warnings at all"
);
SpessaLog.logFunctions.warn = originalWarn;

finish("refresh_presets_test");
