/**
 * The blocks an XG type can run in: the reverb and chorus blocks (system connection only), the variation block
 * (system or insertion connection) and the insertion blocks. The MU2000 runs some types a little differently per
 * block, so every type knows its block.
 * @internal
 */
export const XGBlocks = {
    reverb: 0,
    chorus: 1,
    variation: 2,
    insertion: 3
} as const;

/**
 * The block an XG type runs in (`XGBlocks`).
 * @internal
 */
export type XGBlock = (typeof XGBlocks)[keyof typeof XGBlocks];

/**
 * The law of a type's Dry/Wet parameter (10) in the insertion connection: none (the effect alone, the types without
 * Dry/Wet), the balance law or the equal power law (`levels.ts`). The system connection is all wet.
 * @internal
 */
export const XGMixLaws = {
    none: 0,
    balance: 1,
    equalPower: 2
} as const;

/**
 * The Dry/Wet law of an XG type (`XGMixLaws`).
 * @internal
 */
export type XGMixLaw = (typeof XGMixLaws)[keyof typeof XGMixLaws];

/**
 * How a dimension of a shaped room (WHITE ROOM, TUNNEL, CANYON, BASEMENT) decays against the room's reverb time:
 * evenly, longer or shorter (`roomReverbTime`).
 * @internal
 */
export const XGRoomDecays = {
    even: 0,
    longer: 1,
    shorter: 2
} as const;

/**
 * The decay of a shaped room's dimension (`XGRoomDecays`).
 * @internal
 */
export type XGRoomDecay = (typeof XGRoomDecays)[keyof typeof XGRoomDecays];
