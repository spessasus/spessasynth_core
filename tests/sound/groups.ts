import { MIDIUtils } from "../../src";
import type { RenderSettings } from "./render_song";

/**
 * The messages that turn each effect off by setting its level to 0.
 * The default is no insertion effect, so there is nothing to turn off.
 */
export const EFFECTS_OFF = {
    gsReverb: [MIDIUtils.gs(0x40, 0x01, 0x33, [0])],
    gsChorus: [MIDIUtils.gs(0x40, 0x01, 0x3a, [0])],
    gsDelay: [MIDIUtils.gs(0x40, 0x01, 0x58, [0])],
    gsInsertion: [],
    xgReverb: [MIDIUtils.xg(0x02, 0x01, 0x0c, [0])],
    xgChorus: [MIDIUtils.xg(0x02, 0x01, 0x2c, [0])],
    xgVariation: [MIDIUtils.xg(0x02, 0x01, 0x56, [0])],
    xgInsertion: []
};

export type SoundEffect = keyof typeof EFFECTS_OFF;

const ALL_EFFECTS = Object.keys(EFFECTS_OFF) as SoundEffect[];

/**
 * The folders of songs, each with the effects that its songs play with.
 * A change of an effect then shows only in the groups that are about it.
 */
export const SOUND_GROUPS = {
    controllers: [],
    tuning: [],
    notes: [],
    parts: [],
    bank: [],
    gs_efx: ["gsInsertion"],
    gs_reverb: ["gsReverb"],
    gs_chorus: ["gsChorus"],
    gs_delay: ["gsDelay"],
    xg_effects: ["xgReverb", "xgChorus", "xgVariation", "xgInsertion"],
    mixes: ALL_EFFECTS
} satisfies Record<string, SoundEffect[]>;

export type SoundGroup = keyof typeof SOUND_GROUPS;

/**
 * Gets the settings for playing with some effects only.
 * @param effects The effects that stay on.
 */
export function getRenderSettings(effects: SoundEffect[]): RenderSettings {
    const off = ALL_EFFECTS.filter((effect) => !effects.includes(effect));
    return {
        messages: off.flatMap((effect) => EFFECTS_OFF[effect]),
        // The song can't turn a locked effect on again
        locks: off.map((effect) => `${effect}Lock` as const)
    };
}
