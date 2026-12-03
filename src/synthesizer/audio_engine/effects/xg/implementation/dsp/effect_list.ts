import type { XGEffectConstructor } from "./xg_effect";
import { XGNoEffect } from "./effects/no_effect";
import { XGThru } from "./effects/thru";
import { XGTwoBandEQ } from "./effects/two_band_eq";
import { XGThreeBandEQ } from "./effects/three_band_eq";
import { XGCrossDelay, XGDelayLCR, XGDelayLR, XGEcho } from "./effects/delays";
import { XGAmpSimulator, XGDistortion, XGOverdrive } from "./effects/drives";
import { XGPhaser1, XGPhaser2 } from "./effects/phasers";
import { XGAutoWah } from "./effects/auto_wah";
import {
    XGCeleste1,
    XGCeleste2,
    XGCeleste3,
    XGCeleste4,
    XGChorus1,
    XGChorus2,
    XGChorus3,
    XGChorus4,
    XGFBChorus,
    XGFlanger1,
    XGFlanger2,
    XGFlanger3,
    XGGMChorus1,
    XGGMChorus2,
    XGGMChorus3,
    XGGMChorus4,
    XGGMFlanger
} from "./effects/choruses";
import { XGSymphonic } from "./effects/symphonic";
import { XGRotarySpeaker } from "./effects/rotary_speaker";
import { XGAutoPan, XGTremolo } from "./effects/tremolo";
import {
    XGBasement,
    XGCanyon,
    XGGMPlate,
    XGHall1,
    XGHall2,
    XGHallL,
    XGHallM,
    XGPlate,
    XGRoom1,
    XGRoom2,
    XGRoom3,
    XGRoomL,
    XGRoomM,
    XGRoomS,
    XGStage1,
    XGStage2,
    XGTunnel,
    XGWhiteRoom
} from "./effects/reverbs";
import {
    XGEarlyReflection1,
    XGEarlyReflection2,
    XGGateReverb,
    XGKaraoke1,
    XGKaraoke2,
    XGKaraoke3,
    XGReverseGate
} from "./effects/early_reflections";

/**
 * The early reflection and karaoke types of the variation and insertion blocks (the S-YXG50 has the early
 * reflections only in the variation block, the MU2000 in both).
 */
const REFLECTIONS: [number, XGEffectConstructor][] = [
    [0x09_00, XGEarlyReflection1],
    [0x09_01, XGEarlyReflection2],
    [0x0a_00, XGGateReverb],
    [0x0b_00, XGReverseGate],
    [0x14_00, XGKaraoke1],
    [0x14_01, XGKaraoke2],
    [0x14_02, XGKaraoke3]
];

/**
 * The reverb types, in every block (the MU2000's variation and insertion blocks accept all of them, the S-YXG50's
 * only HALL 1 to PLATE).
 */
const REVERBS: [number, XGEffectConstructor][] = [
    [0x01_00, XGHall1],
    [0x01_01, XGHall2],
    [0x01_06, XGHallM],
    [0x01_07, XGHallL],
    [0x02_00, XGRoom1],
    [0x02_01, XGRoom2],
    [0x02_02, XGRoom3],
    [0x02_05, XGRoomS],
    [0x02_06, XGRoomM],
    [0x02_07, XGRoomL],
    [0x03_00, XGStage1],
    [0x03_01, XGStage2],
    [0x04_00, XGPlate],
    [0x04_07, XGGMPlate],
    [0x10_00, XGWhiteRoom],
    [0x11_00, XGTunnel],
    [0x12_00, XGCanyon],
    [0x13_00, XGBasement]
];

/**
 * The delay, modulation, drive, EQ and filter types of the variation and insertion blocks.
 */
const EFFECTS: [number, XGEffectConstructor][] = [
    [0x05_00, XGDelayLCR],
    [0x06_00, XGDelayLR],
    [0x07_00, XGEcho],
    [0x08_00, XGCrossDelay],
    [0x41_00, XGChorus1],
    [0x41_01, XGChorus2],
    [0x41_02, XGChorus3],
    [0x41_08, XGChorus4],
    [0x42_00, XGCeleste1],
    [0x42_01, XGCeleste2],
    [0x42_02, XGCeleste3],
    [0x42_08, XGCeleste4],
    [0x43_00, XGFlanger1],
    [0x43_01, XGFlanger2],
    [0x43_08, XGFlanger3],
    [0x44_00, XGSymphonic],
    [0x45_00, XGRotarySpeaker],
    [0x46_00, XGTremolo],
    [0x47_00, XGAutoPan],
    [0x48_00, XGPhaser1],
    [0x48_08, XGPhaser2],
    [0x49_00, XGDistortion],
    [0x4a_00, XGOverdrive],
    [0x4b_00, XGAmpSimulator],
    [0x4c_00, XGThreeBandEQ],
    [0x4d_00, XGTwoBandEQ],
    [0x4e_00, XGAutoWah]
];

/**
 * Every XG type of each block: the reverb and chorus blocks, the variation block (both connections) and the
 * insertion blocks. The insertion blocks map `00 00` to THRU, the others to NO EFFECT.
 * @internal
 */
export const XG_EFFECT_TYPES: Record<
    "reverb" | "chorus" | "variation" | "insertion",
    Map<number, XGEffectConstructor>
> = {
    reverb: new Map<number, XGEffectConstructor>([
        [0x00_00, XGNoEffect],
        ...REVERBS
    ]),
    chorus: new Map<number, XGEffectConstructor>([
        [0x00_00, XGNoEffect],
        [0x41_00, XGChorus1],
        [0x41_01, XGChorus2],
        [0x41_02, XGChorus3],
        [0x41_03, XGGMChorus1],
        [0x41_04, XGGMChorus2],
        [0x41_05, XGGMChorus3],
        [0x41_06, XGGMChorus4],
        [0x41_07, XGFBChorus],
        [0x41_08, XGChorus4],
        [0x42_00, XGCeleste1],
        [0x42_01, XGCeleste2],
        [0x42_02, XGCeleste3],
        [0x42_08, XGCeleste4],
        [0x43_00, XGFlanger1],
        [0x43_01, XGFlanger2],
        [0x43_07, XGGMFlanger],
        [0x43_08, XGFlanger3]
    ]),
    variation: new Map<number, XGEffectConstructor>([
        [0x00_00, XGNoEffect],
        ...REVERBS,
        ...REFLECTIONS,
        [0x40_00, XGThru],
        ...EFFECTS
    ]),
    insertion: new Map<number, XGEffectConstructor>([
        [0x00_00, XGThru],
        ...REVERBS,
        ...REFLECTIONS,
        ...EFFECTS
    ])
};
