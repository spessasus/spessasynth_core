// Assertion tests for the hold time of the modulation envelopes together with the key scaling.
import { expect, test } from "vitest";
import {
    GeneratorLimits,
    type GeneratorType,
    GeneratorTypes
} from "../../../src";
import { GENERATORS_AMOUNT } from "../../../src/soundbank/basic_soundbank/generator_types";
import {
    MOD_ENV_2_GENERATORS,
    ModulationEnvelope
} from "../../../src/synthesizer/audio_engine/voice/modulation_envelope";

// The level of the envelope at a time, for key 0. It drops to 0 right after the hold
function levelAt(
    seconds: number,
    generators: Partial<Record<GeneratorType, number>>
) {
    const modulatedGenerators = new Int16Array(GENERATORS_AMOUNT);
    for (const [type, { def }] of Object.entries(GeneratorLimits))
        modulatedGenerators[Number(type)] = def;
    const changed = {
        [GeneratorTypes.sustainModEnv2]: 1000,
        [GeneratorTypes.decayModEnv2]: -12_000,
        ...generators
    };
    for (const [type, value] of Object.entries(changed))
        modulatedGenerators[Number(type)] = value;
    const voice = { modulatedGenerators, targetKey: 0, startTime: 0 } as never;
    const envelope = new ModulationEnvelope(MOD_ENV_2_GENERATORS);
    envelope.init(voice);
    return envelope.process(voice, seconds);
}

test("-32768 is no hold, whatever the key", () => {
    const level = levelAt(0.5, {
        [GeneratorTypes.holdModEnv2]: -32_768,
        [GeneratorTypes.keyNumToModEnv2Hold]: 600
    });
    expect(level).toBeLessThan(0.01);
});

// -12000 + 300 * 60 = 6000 timecents, which is 32 s
test("-20000 counts as -12000 before the key is added", () => {
    const level = levelAt(1, {
        [GeneratorTypes.holdModEnv2]: -20_000,
        [GeneratorTypes.keyNumToModEnv2Hold]: 300
    });
    expect(level).toBeGreaterThan(0.99);
});
