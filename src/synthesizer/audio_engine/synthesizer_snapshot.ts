import type { ChannelSnapshot } from "./channel/channel_snapshot";
import type { SpessaSynthProcessor } from "../processor";
import type { GlobalMIDIParameter } from "./parameters/midi";
import type { GlobalSystemParameter } from "./parameters/system";

import * as DrumParameterUtils from "../../midi/drum_parameter_utils";
import type { UserDrumSetParameter } from "../../midi/types";
import type {
    GSChorusParameter,
    GSDelayParameter,
    GSEqualizerParameter,
    GSInsertionBlockSnapshot,
    GSReverbParameter
} from "./effects/gs/types";
import type { XGSystemEffectBlockSnapshot } from "./effects/xg/interface/xg_system_effect_block";
import type { XGChorusBlockSnapshot } from "./effects/xg/interface/xg_chorus_block";
import type { XGVariationBlockSnapshot } from "./effects/xg/interface/xg_variation_block";
import type { XGInsertionBlockSnapshot } from "./effects/xg/interface/xg_insertion_block";

/**
 * This interface is a snapshot of a {@link SpessaSynthProcessor},
 * capturing its current state, which can be saved and restored.
 *
 * This can be useful for creating a different processor
 * (for example, for rendering to an audio file)
 * and copying the current processor's state.
 *
 * @group Synthesizer.Snapshots
 */
export interface SynthesizerSnapshot {
    /**
     * The snapshots of all MIDI channels of the synth.
     */
    midiChannels: ChannelSnapshot[];

    /**
     * All Global MIDI Parameters of the synthesizer.
     */
    midiParameters: GlobalMIDIParameter;
    /**
     * Locks of all Global MIDI Parameters of the synthesizer.
     */
    lockedMIDIParameters: Record<keyof GlobalMIDIParameter, boolean>;
    /**
     * All Global System Parameters of the synthesizer.
     */
    systemParameters: GlobalSystemParameter;

    /**
     * A snapshot of the reverb processor.
     */
    gsReverbProcessor: GSReverbParameter;
    /**
     * A snapshot of the chorus processor.
     */
    gsChorusProcessor: GSChorusParameter;
    /**
     * A snapshot of the delay processor.
     */
    gsDelayProcessor: GSDelayParameter;
    /**
     * A snapshot of the equalizer processor.
     */
    gsEqualizerProcessor: GSEqualizerParameter;
    /**
     * A snapshot of the GS insertion block.
     */
    gsInsertionBlock: GSInsertionBlockSnapshot;

    /**
     * A snapshot of the XG reverb block.
     */
    xgReverbBlock: XGSystemEffectBlockSnapshot;
    /**
     * A snapshot of the XG chorus block.
     */
    xgChorusBlock: XGChorusBlockSnapshot;
    /**
     * A snapshot of the XG variation block.
     */
    xgVariationBlock: XGVariationBlockSnapshot;
    /**
     * Snapshots of the XG insertion blocks.
     */
    xgInsertionBlocks: XGInsertionBlockSnapshot[];
    /**
     * The channel each XG insertion block's part number reaches, -1 for none.
     * XG part numbers count from the group of 4 ports the message came from,
     * so a part number of 2 sent on port E reaches channel 66.
     */
    xgInsertionPartChannels: number[];
    /**
     * The channel the XG variation block's part number reaches (in insertion mode), -1 for none.
     */
    xgVariationPartChannel: number;

    /**
     * A snapshot of the User Drum Set parameters.
     */
    userDrumSets: UserDrumSetParameter[][];
}

export function applySnapshot(
    this: SpessaSynthProcessor,
    snapshot: SynthesizerSnapshot
) {
    // Add channels if more needed
    while (this.midiChannels.length < snapshot.midiChannels.length)
        this.createMIDIChannel();

    // Restore MIDI parameters, the channels select their presets with the system
    type MIDIParameterPair<K extends keyof GlobalMIDIParameter> = [
        K,
        GlobalMIDIParameter[K]
    ];

    // Unlock them first
    for (const parameter of Object.keys(
        snapshot.lockedMIDIParameters
    ) as (keyof GlobalMIDIParameter)[]) {
        this.lockMIDIParameter(parameter, false);
    }

    // Then set
    for (const [parameter, value] of Object.entries(
        snapshot.midiParameters
    ) as MIDIParameterPair<keyof GlobalMIDIParameter>[]) {
        this.setMIDIParameter(parameter, value);
    }

    // Then re-lock!
    for (const [parameter, isLocked] of Object.entries(
        snapshot.lockedMIDIParameters
    ) as [keyof GlobalMIDIParameter, boolean][]) {
        this.lockMIDIParameter(parameter, isLocked);
    }

    // Restore channels
    for (let i = 0; i < snapshot.midiChannels.length; i++)
        this.midiChannels[i].applySnapshot(snapshot.midiChannels[i]);
    // Activate the restored receive channel routing
    this.receiversDirty = true;

    // Restore effect processors
    this.gsReverbProcessor.applySnapshot(snapshot.gsReverbProcessor);
    this.gsChorusProcessor.applySnapshot(snapshot.gsChorusProcessor);
    this.gsDelayProcessor.applySnapshot(snapshot.gsDelayProcessor);
    // Snapshots from versions without the equalizer keep the current one
    // Safety check
    if (snapshot.gsEqualizerProcessor)
        this.gsEqualizerProcessor.applySnapshot(snapshot.gsEqualizerProcessor);
    this.gsInsertionBlock.applySnapshot(snapshot.gsInsertionBlock);

    // Restore XG effects
    this.xgReverbBlock.applySnapshot(snapshot.xgReverbBlock);
    this.xgChorusBlock.applySnapshot(snapshot.xgChorusBlock);
    this.xgVariationBlock.applySnapshot(snapshot.xgVariationBlock);
    this.xgVariationPartChannel = snapshot.xgVariationPartChannel;
    for (let i = 0; i < this.xgInsertionBlocks.length; i++) {
        const insertion = this.xgInsertionBlocks[i];
        // The synth may have more insertion blocks than the snapshot (custom blocks)
        if (i < snapshot.xgInsertionBlocks.length) {
            insertion.applySnapshot(snapshot.xgInsertionBlocks[i]);
            this.xgInsertionPartChannels[i] =
                snapshot.xgInsertionPartChannels[i];
        } else {
            insertion.reset();
            this.xgInsertionPartChannels[i] = -1;
        }
    }

    // Restore user drum sets
    for (let drumSet = 0; drumSet < snapshot.userDrumSets.length; drumSet++) {
        const userDrumSet = snapshot.userDrumSets[drumSet];
        const set = this.soundBankManager.userDrumSets[drumSet];
        for (let midiNote = 0; midiNote < userDrumSet.length; midiNote++) {
            DrumParameterUtils.copyIntoUser(
                userDrumSet[midiNote],
                set.keyParams[midiNote]
            );
        }
        // The snapshot doesn't keep what was committed, so the restored set plays right away
        set.commit();
        this.purgeCachedPatch(set);
    }

    // Restore system parameters last
    type SystemParameterPair<K extends keyof GlobalSystemParameter> = [
        K,
        GlobalSystemParameter[K]
    ];
    for (const [parameter, value] of Object.entries(
        snapshot.systemParameters
    ) as SystemParameterPair<keyof GlobalSystemParameter>[]) {
        this.setSystemParameter(parameter, value);
    }

    // Then update active effects
    this.updateActiveGSEffects();
}

export function getSynthesizerSnapshot(
    this: SpessaSynthProcessor
): SynthesizerSnapshot {
    return {
        midiParameters: { ...this.midiParameters },
        lockedMIDIParameters: { ...this.lockedMIDIParameters },
        systemParameters: { ...this.systemParameters },
        midiChannels: this.midiChannels.map((c) => c.getSnapshot()),
        gsReverbProcessor: this.gsReverbProcessor.getSnapshot(),
        gsChorusProcessor: this.gsChorusProcessor.getSnapshot(),
        gsDelayProcessor: this.gsDelayProcessor.getSnapshot(),
        gsEqualizerProcessor: this.gsEqualizerProcessor.getSnapshot(),
        gsInsertionBlock: this.gsInsertionBlock.getSnapshot(),
        xgReverbBlock: this.xgReverbBlock.getSnapshot(),
        xgChorusBlock: this.xgChorusBlock.getSnapshot(),
        xgVariationBlock: this.xgVariationBlock.getSnapshot(),
        xgInsertionBlocks: this.xgInsertionBlocks.map((i) => i.getSnapshot()),
        xgInsertionPartChannels: [...this.xgInsertionPartChannels],
        xgVariationPartChannel: this.xgVariationPartChannel,
        userDrumSets: this.soundBankManager.userDrumSets.map((d) =>
            d.getSnapshot()
        )
    };
}
