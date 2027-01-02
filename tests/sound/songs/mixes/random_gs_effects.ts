import { MIDIControllers } from "../../../../src";
import { splitmix32 } from "../../../../src/utils/other";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Random GS Effects");

const random = splitmix32(4501);
const pick = (count: number) => Math.floor(random() * count);

const EFX_TYPES = [
    0x01_00, 0x01_01, 0x01_02, 0x01_03, 0x01_10, 0x01_11, 0x01_20, 0x01_21,
    0x01_22, 0x01_23, 0x01_24, 0x01_25, 0x01_26, 0x01_30, 0x01_31, 0x01_40,
    0x01_41, 0x01_42, 0x01_43, 0x01_44, 0x01_50, 0x01_51, 0x01_52, 0x01_53,
    0x01_54, 0x01_55, 0x01_56, 0x01_57, 0x01_60, 0x01_61, 0x01_70, 0x01_71,
    0x01_72, 0x01_73, 0x02_00, 0x02_01, 0x02_02, 0x02_03, 0x02_04, 0x02_05,
    0x02_06, 0x02_07, 0x02_08, 0x02_09, 0x02_0a, 0x02_0b, 0x03_00, 0x04_00,
    0x04_01, 0x04_02, 0x04_03, 0x04_04, 0x04_05, 0x04_06, 0x05_00, 0x11_00,
    0x11_01, 0x11_02, 0x11_03, 0x11_04, 0x11_05, 0x11_06, 0x11_07, 0x11_08
];

test.init(0, 0, 27).switchChannel(1).init(0, 0, 16, { mainVolume: 80 });

// Another mix of types and sends every second, only part 1 goes through the EFX
for (let second = 0; second < 30; second++) {
    const type = EFX_TYPES[pick(EFX_TYPES.length)];
    const reverb = pick(9);
    const chorus = pick(8);
    const delay = pick(10);
    test.text(
        `EFX ${type.toString(16).padStart(4, "0")}, reverb ${reverb}, chorus ${chorus}, delay ${delay}`
    );
    test.gs(0x40, 0x01, 0x30, [reverb])
        .gs(0x40, 0x01, 0x38, [chorus])
        .gs(0x40, 0x01, 0x50, [delay]);

    test.switchChannel(0);
    const efx = test.efx(type >> 8, type & 0x7f);
    for (const send of [0x17, 0x18, 0x19]) efx.setParam(send, pick(128));

    test.switchChannel(1)
        .cc(MIDIControllers.reverbDepth, pick(128))
        .cc(MIDIControllers.chorusDepth, pick(128))
        .cc(MIDIControllers.variationDepth, pick(128));

    const key = 48 + pick(12);
    test.noteOn(key + 24, 90)
        .switchChannel(0)
        .chord(key);
    test.switchChannel(1).noteOff(key + 24);
}

export const song = test.make();
