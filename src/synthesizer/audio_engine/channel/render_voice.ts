import { absCentsToHz, cbAttenuationToGain } from "../voice/unit_converter";
import type { Voice } from "../voice/voice";
import type { MIDIChannel } from "./midi_channel";
import { GeneratorTypes } from "../../../soundbank/basic_soundbank/generator_types";
import { MIDIControllers } from "../../../midi/enums";
import {
    MATRIX_CHANNEL_ROW,
    MATRIX_DESTINATION_COUNT
} from "./controller_matrix";
import { MatrixDestinations } from "../../../midi/enums";
import { GS_SENDS_GAIN } from "../synth_constants";

const TWO_PI = Math.PI * 2;

const HALF_PI = Math.PI / 2;

/**
 * The maximum number of voice send buffers per channel.
 * Voices that don't fit are mixed directly in renderVoice() with the shared processor buffer.
 */
const MAX_VOICE_SEND_BUFFERS = 16;

const MIN_PAN = -500;
const MAX_PAN = 500;
const PAN_RESOLUTION = MAX_PAN - MIN_PAN;

// Initialize pan lookup tables
const panTableLeft = new Float32Array(PAN_RESOLUTION + 1);
const panTableRight = new Float32Array(PAN_RESOLUTION + 1);
for (let pan = MIN_PAN; pan <= MAX_PAN; pan++) {
    // Normalize to 0-1
    const realPan = (pan - MIN_PAN) / PAN_RESOLUTION;
    const tableIndex = pan - MIN_PAN;
    panTableLeft[tableIndex] = Math.cos(HALF_PI * realPan);
    panTableRight[tableIndex] = Math.sin(HALF_PI * realPan);
}

// The resonance gain reduction 10^(-q / 400) for every initialFilterQ (0 to 960 cB, always whole)
const resonanceGainTable = new Float32Array(961);
for (let q = 0; q <= 960; q++) resonanceGainTable[q] = Math.pow(10, -q / 400);

/**
 * Computes the LFO value for the given phase.
 * All waveforms are at zero and rising at the default start phase of 0.25.
 * @param phase the LFO phase, from 0 to 1.
 * @param waveform 0 for triangle, 1 for sawtooth, 2 for sine, 3 for square.
 * @returns the LFO value, from -1 to 1.
 */
function getLfoValue(phase: number, waveform: number) {
    if (waveform === 3) {
        // Square, high for the first half of the cycle from the default start
        return phase >= 0.25 && phase < 0.75 ? 1 : -1;
    }
    if (waveform === 2) {
        // Sine
        return Math.sin(TWO_PI * (phase - 0.25));
    }
    if (waveform === 1) {
        // Rising sawtooth
        const p = phase + 0.25;
        return 2 * (p >= 1 ? p - 1 : p) - 1;
    }
    // Triangle
    return 1 - 4 * Math.abs(phase - 0.5);
}

/**
 * Renders a voice into one of the channel's voice send buffers,
 * which are later mixed into the stereo output and the effect sends.
 * @param voice the voice to render
 * @param timeNow current time in seconds
 * @param sampleCount the number of samples to render (the buffers are 0-based, so no offset is needed)
 */
export function renderVoice(
    this: MIDIChannel,
    voice: Voice,
    timeNow: number,
    sampleCount: number
) {
    // Delayed voice start (SFe): nothing runs until the voice starts
    if (timeNow < voice.startTime) return;
    // Check if release
    if (
        !voice.isInRelease && // If not in release, check if the release time is
        timeNow >= voice.releaseStartTime
    ) {
        // Release the voice here
        voice.isInRelease = true;
        voice.volEnv.startRelease(voice);
        voice.modEnv.startRelease(voice);
        voice.modEnv2.startRelease(voice);

        // Looping mode 3
        if (voice.loopingMode === 3) {
            voice.wavetable.isLooping = false;
        }
    }

    // Important sanity check, as we may disable the voice now
    // Testcase: mono mode with chords
    if (!voice.isActive) return;

    const core = this.synthCore;
    const sampleRate = core.sampleRate;
    const modulated = voice.modulatedGenerators;

    // CALCULATION START
    // TUNING
    let targetKey = voice.targetKey;
    // Calculate tuning
    let cents =
        voice.pitchOffset + // Voice pitch offset
        modulated[GeneratorTypes.fineTune] + // Soundfont fine tune
        this.octaveTuning[targetKey] + // MTS octave tuning
        this.pitchOffsetCents[
            Math.min(127, Math.max(0, targetKey + this.pitchOffsetKeyShift))
        ] + // GS pitch offset fine
        this.currentTuning; // Channel tuning
    let semitones = modulated[GeneratorTypes.coarseTune]; // Soundfont coarse tuning

    // MIDI Tuning Standard
    // Use `midiNote` here since it was used for selecting the preset if tuning was active
    const tuning =
        core.tunings[
            // The preset can be gone while voices play (a removed bank),
            // But the patch is always there for us!
            (this.preset?.program ?? this.patch.program) * 128 + voice.midiNote
        ];
    if (tuning !== -1) {
        // Tuning is encoded as float
        // For example: 60.56 means key 60 and 56 cents (or 0.56 semitones)
        // Override key
        targetKey = Math.trunc(tuning);
        // Add microtonal tuning
        semitones += tuning - targetKey;
    }

    // Portamento
    if (voice.portamentoFromKey > -1) {
        // 0 to 1
        const elapsed = Math.min(
            (timeNow - voice.startTime) / voice.portamentoDuration,
            1
        );
        const diff = targetKey - voice.portamentoFromKey;
        // Zero progress means the pitch being in fromKey, full progress means the normal pitch
        semitones -= diff * (1 - elapsed);
    }

    // Calculate tuning by key using soundfont's scale tuning
    cents +=
        (targetKey - voice.rootKey) * modulated[GeneratorTypes.scaleTuning];

    // Low pass excursion with LFO and mod envelope
    let lowpassExcursion = 0;
    let volumeExcursionCentibels = 0;
    let voiceGain = voice.gainModifier;
    // Linear tremolo terms (SFe and the GS matrix), clamped once below
    let tremolo = 0;

    // Gain (SFe), positive is louder
    const gainCb = modulated[GeneratorTypes.gain];
    if (gainCb !== 0) voiceGain *= cbAttenuationToGain(-gainCb);
    // The filter's gain reduction of half the resonance, from initialFilterQ only (0 to 960 cB).
    // FilterQOffset changes the Q but not the level (SFe 4.0, section 7.1.1)
    const qCb = modulated[GeneratorTypes.initialFilterQ];
    if (qCb !== 0) voiceGain *= resonanceGainTable[qCb];

    // Controller matrix (GS / XG)
    const matrix = this.matrix;
    const matrixActive = matrix.active;
    const isXGMatrix = matrix.system === "xg";
    const mOut = matrix.outputs;
    let mRow = MATRIX_CHANNEL_ROW;
    if (matrixActive) {
        if (
            matrix.perNoteRows ||
            (matrix.polyPressureActive &&
                this.polyPressures[voice.midiNote] > 0)
        )
            mRow = voice.midiNote * MATRIX_DESTINATION_COUNT;
        cents += mOut[mRow + MatrixDestinations.pitch];
        lowpassExcursion += mOut[mRow + MatrixDestinations.cutoff];
        const amp = mOut[mRow + MatrixDestinations.amplitude];
        if (amp !== 0) {
            if (isXGMatrix) {
                // XG works in decibels: -100 % is -96 dB, +100 % is +6 dB
                volumeExcursionCentibels -= amp * (amp < 0 ? 960 : 60);
            } else {
                // GS works on the amplitude: -100 % is silence, +100 % twice the level
                voiceGain *= Math.max(0, 1 + amp);
            }
        }
    }

    // Vibrato LFO (GS LFO1, XG LFO (the only one))
    // GS and XG run the oscillator from note on. The patch's delay and fade only hold back its own depths,
    // The controller (matrix) depths play at full strength from the start.
    const matrixVib = matrixActive && matrix.lfo1Active;
    const vibStarted = timeNow >= voice.vibLfoStartTime;
    if (vibStarted || matrixVib) {
        const vibPitchDepth = modulated[GeneratorTypes.vibLfoToPitch];
        const vibVolDepth = modulated[GeneratorTypes.vibLfoToVolume];
        const vibFilterDepth = modulated[GeneratorTypes.vibLfoToFilterFc];
        const vibAmplitudeDepth = modulated[GeneratorTypes.vibLfoToAmplitude];
        if (
            matrixVib ||
            vibPitchDepth !== 0 ||
            vibVolDepth !== 0 ||
            vibFilterDepth !== 0 ||
            vibAmplitudeDepth !== 0
        ) {
            let vibFreqHz = absCentsToHz(modulated[GeneratorTypes.freqVibLFO]);
            if (matrixActive)
                vibFreqHz += mOut[mRow + MatrixDestinations.lfo1Rate];
            // At or below 0 Hz the LFO stands still
            vibFreqHz = Math.max(0, vibFreqHz);
            const waveform = modulated[GeneratorTypes.vibLfoWaveform];
            let vibLfoValue;
            if (vibStarted) {
                vibLfoValue = getLfoValue(voice.vibLfoPhase, waveform);
                if (
                    (voice.vibLfoPhase +=
                        (vibFreqHz * sampleCount) / sampleRate) >= 1
                )
                    voice.vibLfoPhase -= 1;
            } else {
                // Still in the patch's delay: run back from the phase the patch's LFO starts at
                let phase =
                    voice.vibLfoPhase -
                    vibFreqHz * (voice.vibLfoStartTime - timeNow);
                phase -= Math.floor(phase);
                vibLfoValue = getLfoValue(phase, waveform);
            }
            if (matrixVib) {
                cents +=
                    vibLfoValue * mOut[mRow + MatrixDestinations.lfo1Pitch];
                lowpassExcursion +=
                    vibLfoValue * mOut[mRow + MatrixDestinations.lfo1Filter];
                const a = mOut[mRow + MatrixDestinations.lfo1Amplitude];
                // XG: a swing in decibels from the level down (100 % reaches -96 dB), GS: linear
                if (isXGMatrix)
                    volumeExcursionCentibels +=
                        (a * 960 * (1 - vibLfoValue)) / 2;
                else tremolo += vibLfoValue * a;
            }
            if (vibStarted) {
                // Fade in (SFe)
                if (voice.vibLfoFade > 0) {
                    const fade =
                        (timeNow - voice.vibLfoStartTime) / voice.vibLfoFade;
                    if (fade < 1) vibLfoValue *= fade;
                }
                cents += vibLfoValue * vibPitchDepth;
                // Low pass frequency
                lowpassExcursion += vibLfoValue * vibFilterDepth;
                // Vol env volume offset
                // Negate the lfo value because audigy starts with increase rather than decrease
                volumeExcursionCentibels += -vibLfoValue * vibVolDepth;
                // Amplitude depth (SFe)
                tremolo += vibLfoValue * (vibAmplitudeDepth / 1000);
            }
        }
    }

    // Mod LFO (GS LFO2), same as above
    const matrixMod = matrixActive && matrix.lfo2Active;
    const modStarted = timeNow >= voice.modLfoStartTime;
    if (modStarted || matrixMod) {
        const modPitchDepth = modulated[GeneratorTypes.modLfoToPitch];
        const modVolDepth = modulated[GeneratorTypes.modLfoToVolume];
        const modFilterDepth = modulated[GeneratorTypes.modLfoToFilterFc];
        const modAmplitudeDepth = modulated[GeneratorTypes.modLfoToAmplitude];
        // Don't compute mod lfo unless necessary
        if (
            matrixMod ||
            modPitchDepth !== 0 ||
            modFilterDepth !== 0 ||
            modVolDepth !== 0 ||
            modAmplitudeDepth !== 0
        ) {
            let modFreqHz = absCentsToHz(modulated[GeneratorTypes.freqModLFO]);
            if (matrixActive)
                modFreqHz += mOut[mRow + MatrixDestinations.lfo2Rate];
            modFreqHz = Math.max(0, modFreqHz);
            const waveform = modulated[GeneratorTypes.modLfoWaveform];
            let modLfoValue;
            if (modStarted) {
                modLfoValue = getLfoValue(voice.modLfoPhase, waveform);
                if (
                    (voice.modLfoPhase +=
                        (modFreqHz * sampleCount) / sampleRate) >= 1
                )
                    voice.modLfoPhase -= 1;
            } else {
                let phase =
                    voice.modLfoPhase -
                    modFreqHz * (voice.modLfoStartTime - timeNow);
                phase -= Math.floor(phase);
                modLfoValue = getLfoValue(phase, waveform);
            }
            if (matrixMod) {
                cents +=
                    modLfoValue * mOut[mRow + MatrixDestinations.lfo2Pitch];
                lowpassExcursion +=
                    modLfoValue * mOut[mRow + MatrixDestinations.lfo2Filter];
                tremolo +=
                    modLfoValue * mOut[mRow + MatrixDestinations.lfo2Amplitude];
            }
            if (modStarted) {
                // Fade in (SFe)
                if (voice.modLfoFade > 0) {
                    const fade =
                        (timeNow - voice.modLfoStartTime) / voice.modLfoFade;
                    if (fade < 1) modLfoValue *= fade;
                }
                cents += modLfoValue * modPitchDepth;
                // Low pass frequency
                lowpassExcursion += modLfoValue * modFilterDepth;
                // Vol env volume offset
                // Negate the lfo value because audigy starts with increase rather than decrease
                volumeExcursionCentibels += -modLfoValue * modVolDepth;
                // Amplitude depth (SFe)
                tremolo += modLfoValue * (modAmplitudeDepth / 1000);
            }
        }
    }

    // One clamp for all linear amplitude modulation
    if (tremolo !== 0) voiceGain *= Math.max(0, Math.min(2, 1 + tremolo));

    const { systemParameters } = core;

    // Channel vibrato (custom vibrato)
    // TODO: Replace this with proper GS vibrato someday
    if (
        systemParameters.customVibrato &&
        this._midiControllers[MIDIControllers.modulationWheel] === 0 &&
        this.customVibrato.depth > 0
    ) {
        // Inlined LFO from 4.2.0
        const vibStart = voice.startTime + this.customVibrato.delay;
        if (timeNow >= vibStart) {
            const elapsed = timeNow - vibStart;

            // 2pif t gives a full sine cycle at the specified frequency
            cents +=
                Math.sin(TWO_PI * this.customVibrato.rate * elapsed) *
                this.customVibrato.depth;
        }
    }

    // Mod env
    const modEnvPitchDepth = modulated[GeneratorTypes.modEnvToPitch];
    const modEnvFilterDepth = modulated[GeneratorTypes.modEnvToFilterFc];
    // Don't compute mod env unless necessary
    if (modEnvFilterDepth !== 0 || modEnvPitchDepth !== 0) {
        const modEnv = voice.modEnv.process(voice, timeNow);
        // Apply values
        lowpassExcursion += modEnv * modEnvFilterDepth;
        cents += modEnv * modEnvPitchDepth;
    }

    // Second mod env (SFe)
    const modEnv2PitchDepth = modulated[GeneratorTypes.modEnv2ToPitch];
    const modEnv2FilterDepth = modulated[GeneratorTypes.modEnv2ToFilterFc];
    if (modEnv2FilterDepth !== 0 || modEnv2PitchDepth !== 0) {
        const modEnv2 = voice.modEnv2.process(voice, timeNow);
        lowpassExcursion += modEnv2 * modEnv2FilterDepth;
        cents += modEnv2 * modEnv2PitchDepth;
    }

    // Finally, calculate the playback rate
    const centsTotal = cents + semitones * 100;
    const centsRounded = centsTotal | 0;
    // Round for testing if equal,
    // But let's allow sub-microtonal tunings, because why not? :-)
    if (centsRounded !== voice.tuningCents) {
        voice.tuningCents = centsRounded;
        voice.tuningRatio = Math.pow(2, centsTotal / 1200);
    }

    // Gain target
    const gainTarget =
        cbAttenuationToGain(modulated[GeneratorTypes.initialAttenuation]) *
        cbAttenuationToGain(volumeExcursionCentibels);

    // Looping mode 2: start on release. process only volEnv
    if (voice.loopingMode === 2 && !voice.isInRelease) {
        voice.isActive = voice.volEnv.process(sampleCount, gainTarget);
        return;
    }

    // SYNTHESIS
    const buffer = core.voiceBuffer;
    // Wave table oscillator
    voice.isActive = voice.wavetable.process(
        sampleCount,
        voice.tuningRatio,
        buffer
    );

    // Vol env (output gain calculation)
    // Get the previous value
    let gain = voice.volEnv.outputGain;
    // Compute the new value
    const envActive = voice.volEnv.process(sampleCount, gainTarget);
    if (voice.volEnv.startsAtPeak) {
        // No delay and no attack: start the first block at the peak instead of ramping up from silence
        gain = voice.volEnv.outputGain;
        voice.volEnv.startsAtPeak = false;
    }

    // Note, we do not use &&= as it short-circuits!
    // And we don't do = either as wavetable might've marked it as inactive (end of sample)
    // eslint-disable-next-line unicorn/logical-assignment-operators -- Kept explicit on purpose, see above
    voice.isActive = voice.isActive && envActive;

    // Pan
    let pan: number;
    if (voice.overridePan) {
        pan = voice.overridePan;
    } else {
        // Smooth out pan to prevent clicking
        voice.currentPan +=
            (modulated[GeneratorTypes.pan] - voice.currentPan) *
            core.panSmoothingFactor;
        pan = voice.currentPan;
    }

    const outputGain = this.currentGain * voiceGain;
    const panIndex =
        (Math.min(Math.max(-500, pan + this.currentPan), 500) + 500) | 0;

    /**
     * Do not send to effects if:
     * - Either effects are disabled
     * - Or insertion is active on this channel (Insertion takes over the voice data)
     * - Or the channel is assigned to an XG insertion effect.
     * XG ignores per-drum sends when insertion is enabled, and only the post-insertion (global) audio is sent (so whole drum audio, even if send is 0 for a specific drum)
     */
    // Send levels, relative to the voice's output gain (0-1)
    let reverbLevel = 0;
    let chorusLevel = 0;
    let variationLevel = 0;
    if (
        systemParameters.effectsEnabled &&
        !(this._midiParameters.efxAssign && core.gsInsertionActive) &&
        !this.xgInsertionAssigned
    ) {
        const reverbSend =
            modulated[GeneratorTypes.reverbEffectsSend] * voice.reverbGain;
        const chorusSend =
            modulated[GeneratorTypes.chorusEffectsSend] * voice.chorusGain;
        if (reverbSend > 0)
            reverbLevel = systemParameters.reverbGain * (reverbSend / 1000);
        if (chorusSend > 0)
            chorusLevel = systemParameters.chorusGain * (chorusSend / 1000);

        // XG variation send is system-only, in insertion mode the send does nothing.
        const isXG = core.midiParameters.system === "xg";
        if (!isXG || !core.xgVariationBlock.insertionMode) {
            const variationSend =
                modulated[GeneratorTypes.variationEffectsSend] *
                voice.variationGain;
            if (variationSend > 0) {
                variationLevel =
                    (variationSend / 1000) *
                    (isXG
                        ? systemParameters.xgVariationGain
                        : systemParameters.gsDelayGain);
                // The GS delay runs from its first use until a reset.
                // A zone can send without CC 94 (variationEffectsSend), so the voice turns it on
                if (!isXG) core.gsDelayActive = true;
            }
        }
    }

    /*
     * Voices sharing the pan and the send levels are summed into one mono buffer,
     * which is mixed into the channel output
     * and the effect sends once per block.
     * This way, each voice only performs a single mixing loop, which is faster.
     * Then output gain is applied together with the volume envelope.
     */

    // Find a free voice send buffer
    let voiceSendBuffer: VoiceSendBuffer | undefined = undefined;
    const sendBuffers = this.voiceSendBuffers;
    const count = this.voiceSendBufferCount;
    for (let i = 0; i < count; i++) {
        const sendBuffer = sendBuffers[i];
        if (
            sendBuffer.panIndex === panIndex &&
            sendBuffer.reverb === reverbLevel &&
            sendBuffer.chorus === chorusLevel &&
            sendBuffer.variation === variationLevel
        ) {
            // Found a match
            voiceSendBuffer = sendBuffer;
            break;
        }
    }
    if (!voiceSendBuffer) {
        if (count < sendBuffers.length) {
            // Use the free one
            voiceSendBuffer = sendBuffers[count];
            this.voiceSendBufferCount++;
        } else if (count < MAX_VOICE_SEND_BUFFERS) {
            // Create a new one
            voiceSendBuffer = new VoiceSendBuffer(this.synthCore.maxBufferSize);
            sendBuffers.push(voiceSendBuffer);
            this.voiceSendBufferCount++;
        } else {
            // Nothing found, use synth's temporary buffer
            voiceSendBuffer = this.synthCore.sharedVoiceSendBuffer;
        }
        voiceSendBuffer.panIndex = panIndex;
        voiceSendBuffer.reverb = reverbLevel;
        voiceSendBuffer.chorus = chorusLevel;
        voiceSendBuffer.variation = variationLevel;
    }

    const out = voiceSendBuffer.buffer;
    gain *= outputGain;
    // Calculate increase
    const gainInc = (voice.volEnv.outputGain * outputGain - gain) / sampleCount;

    // Voice filter and gain (inlined for performance, confirmed with Node.js)
    {
        const f = voice.filter;
        const initialFc = modulated[GeneratorTypes.initialFilterFc];

        if (f.initialized) {
            /* Note:
             * We only smooth out the initialFc part,
             * the modulation envelope and LFO excursions are not smoothed.
             */
            const step = f.smoothingStep;
            // Only the audible part of a change takes time. The rest of the sum is kept,
            // Since an envelope or an LFO can bring it back into range
            const low = 1500 - lowpassExcursion;
            const high =
                Math.min(13_500, modulated[GeneratorTypes.maxFilterFc]) -
                lowpassExcursion;
            const from = Math.max(low, Math.min(high, f.currentInitialFc));
            const to = Math.max(low, Math.min(high, initialFc));
            f.currentInitialFc =
                Math.abs(to - from) <= step
                    ? initialFc
                    : from + (to > from ? step : -step);
        } else {
            // Filter initialization, set the current fc to target
            f.initialized = true;
            f.currentInitialFc = initialFc;
        }

        // The final cutoff for this calculation
        let targetCutoff = f.currentInitialFc + lowpassExcursion;
        // Cutoff ceiling (SFe), 13500 means no ceiling
        const maxCutoff = modulated[GeneratorTypes.maxFilterFc];
        if (maxCutoff < 13_500 && targetCutoff > maxCutoff)
            targetCutoff = maxCutoff;
        // SF2 resonance plus the SFe offset, both already clamped to their own ranges
        const modulatedResonance =
            modulated[GeneratorTypes.initialFilterQ] +
            modulated[GeneratorTypes.filterQOffset];
        // SFe filter type, 0 is the SF2 lowpass
        const filterType = modulated[GeneratorTypes.filterType];
        /* Note:
         * the check for initialFC is because of the filter optimization
         * (if cents are the maximum then the filter is open)
         * filter cannot use this optimization if it's dynamic (see #53), and
         * the filter can only be dynamic if the initial filter is not open
         */
        // Only the lowpass is neutral when open, the other types must always run
        if (
            filterType === 0 &&
            f.currentInitialFc > 13_499 &&
            targetCutoff > 13_499 &&
            modulatedResonance === 0
        ) {
            // We allow above 13500 at this point in time
            // Filter is open, apply gain
            for (let i = 0; i < sampleCount; i++) {
                out[i] += buffer[i] * gain;
                gain += gainInc;
            }
            // Continue from the last sample, so the filter doesn't click when an LFO or an envelope closes it at once.
            // A difference between the two last samples would grow into a thump at a low cutoff, so both are the same
            if (sampleCount > 0)
                f.x1 = f.x2 = f.y1 = f.y2 = buffer[sampleCount - 1];
        } else {
            // Check if the frequency has changed. if so, calculate new coefficients
            if (
                Math.abs(f.lastTargetCutoff - targetCutoff) > 1 ||
                f.resonanceCb !== modulatedResonance ||
                f.type !== filterType
            ) {
                f.lastTargetCutoff = targetCutoff;
                f.resonanceCb = modulatedResonance;
                f.type = filterType;
                f.calculateCoefficients(targetCutoff);
            }

            /*
             * A cutoff that jumps in extreme ways can thump or get far too loud here.
             * We keep the last samples and not the states of a state variable filter,
             * because those burst when the resonance drops.
             */
            // Filter the input
            // Initial filtering code was ported from meltysynth created by sinshu.
            const { a0, a1, a2, a3, a4 } = f;
            let { x1, x2, y1, y2 } = f;
            /*
             * Two samples per iteration, the second one directly from y1:
             * f0 = p0 - a3 * y1, where p0 = a0 * in0 + a1 * x1 + a2 * x2 - a4 * y2
             * f1 = q1 - a3 * f0 - a4 * y1 = q1 - a3 * p0 + (a3 * a3 - a4) * y1
             */
            const b3 = a3 * a3 - a4;
            let i = 0;
            for (; i + 1 < sampleCount; i += 2) {
                const in0 = buffer[i];
                const in1 = buffer[i + 1];
                const p0 = a0 * in0 + a1 * x1 + a2 * x2 - a4 * y2;
                const q1 = a0 * in1 + a1 * in0 + a2 * x1;
                const f0 = p0 - a3 * y1;
                const f1 = q1 - a3 * p0 + b3 * y1;
                x2 = in0;
                x1 = in1;
                y2 = f0;
                y1 = f1;

                // Apply filter and THEN gain
                // Per SF2 spec apply order, also see
                // https://github.com/FluidSynth/fluidsynth/issues/1427
                out[i] += f0 * gain;
                gain += gainInc;
                out[i + 1] += f1 * gain;
                gain += gainInc;
            }
            // Odd sample count, process the last sample
            if (i < sampleCount) {
                const input = buffer[i];
                const filtered =
                    a0 * input + a1 * x1 + a2 * x2 - a4 * y2 - a3 * y1;
                x2 = x1;
                x1 = input;
                y2 = y1;
                y1 = filtered;
                out[i] += filtered * gain;
            }
            // The filter starts over before it reaches NaN, which would stay in the effects and break everything after it.
            // The limit is for the level after the gain, as loud samples and a high resonance can be far above 1 before it
            if (!(Math.abs(y1) * Math.max(gain, 1e-9) < 1000))
                x1 = x2 = y1 = y2 = 0;
            f.x1 = x1;
            f.x2 = x2;
            f.y1 = y1;
            f.y2 = y2;
        }
    }

    // No buffer available.
    if (voiceSendBuffer === core.sharedVoiceSendBuffer)
        mixVoiceSendBuffer(this, voiceSendBuffer, sampleCount);
}

/**
 * A mono sum of the voices of a channel that share the pan and the effect send levels.
 * This allows to group voices and have them mixed only once, where the group is then mixed with sends, which is faster.
 * @internal
 */
export class VoiceSendBuffer {
    /**
     * The summed voice audio, with the output gain applied.
     */
    public readonly buffer: Float64Array;
    /**
     * The pan table index.
     */
    public panIndex = 0;
    /**
     * The reverb send level. (0-1)
     */
    public reverb = 0;
    /**
     * The chorus send level. (0-1)
     */
    public chorus = 0;
    /**
     * The GS delay or XG variation send level. (0-1)
     */
    public variation = 0;

    public constructor(bufferSize: number) {
        this.buffer = new Float64Array(bufferSize);
    }
}

/**
 * Mixes a voice send buffer into the channel output and the effect sends, then clears it.
 * @param channel The channel that owns the buffer.
 * @param buffer The voice send buffer to mix.
 * @param sampleCount The number of samples to mix.
 */
export function mixVoiceSendBuffer(
    channel: MIDIChannel,
    buffer: VoiceSendBuffer,
    sampleCount: number
) {
    const core = channel.synthCore;
    const input = buffer.buffer;
    const panLeft = panTableLeft[buffer.panIndex];
    const panRight = panTableRight[buffer.panIndex];
    const { outputLeft, outputRight } = channel;
    for (let i = 0; i < sampleCount; i++) {
        const s = input[i];
        outputLeft[i] += panLeft * s;
        outputRight[i] += panRight * s;
    }

    const { reverb, chorus, variation } = buffer;
    if (core.midiParameters.system === "xg") {
        // XG effects have stereo inputs
        if (reverb > 0)
            sendToStereo(
                input,
                core.xgReverbSendL,
                core.xgReverbSendR,
                reverb * panLeft,
                reverb * panRight,
                sampleCount
            );
        if (chorus > 0)
            sendToStereo(
                input,
                core.xgChorusSendL,
                core.xgChorusSendR,
                chorus * panLeft,
                chorus * panRight,
                sampleCount
            );
        if (variation > 0)
            sendToStereo(
                input,
                core.xgVariationSendL,
                core.xgVariationSendR,
                variation * panLeft,
                variation * panRight,
                sampleCount
            );
    } else {
        // GS effects are mono
        if (reverb > 0)
            sendToMono(
                input,
                core.gsReverbSend,
                reverb * GS_SENDS_GAIN,
                sampleCount
            );
        if (chorus > 0)
            sendToMono(
                input,
                core.gsChorusSend,
                chorus * GS_SENDS_GAIN,
                sampleCount
            );
        if (variation > 0)
            sendToMono(
                input,
                core.gsDelaySend,
                variation * GS_SENDS_GAIN,
                sampleCount
            );
    }
    input.fill(0, 0, sampleCount);
}

/**
 * Adds the voice audio to a mono effect send.
 * @param input The voice audio.
 * @param output The send to add to.
 * @param gain The send gain.
 * @param sampleCount The number of samples.
 */
function sendToMono(
    input: Float64Array,
    output: Float64Array,
    gain: number,
    sampleCount: number
) {
    for (let i = 0; i < sampleCount; i++) {
        output[i] += gain * input[i];
    }
}

/**
 * Adds the voice audio to a stereo effect send.
 * @param input The voice audio.
 * @param outputLeft The left send to add to.
 * @param outputRight The right send to add to.
 * @param gainLeft The left send gain.
 * @param gainRight The right send gain.
 * @param sampleCount The number of samples.
 */
function sendToStereo(
    input: Float64Array,
    outputLeft: Float64Array,
    outputRight: Float64Array,
    gainLeft: number,
    gainRight: number,
    sampleCount: number
) {
    for (let i = 0; i < sampleCount; i++) {
        const s = input[i];
        outputLeft[i] += s * gainLeft;
        outputRight[i] += s * gainRight;
    }
}
