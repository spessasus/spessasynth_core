import {
    BasicInstrument,
    type BasicInstrumentZone,
    BasicPreset,
    BasicSample,
    BasicSoundBank,
    type GeneratorType,
    GeneratorTypes,
    type MIDIController,
    SampleTypes,
    SpessaSynthProcessor
} from "../../src";

export const SAMPLE_RATE = 44_100;
export const QUANTUM = 128;

/**
 * A looped sine at 440 Hz, root key 69.
 */
export function sineSample() {
    const length = SAMPLE_RATE;
    const data = new Float32Array(length);
    // 440 Hz fits 440 whole cycles into one second, so the loop is seamless
    for (let i = 0; i < length; i++)
        data[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE);
    const s = new BasicSample(
        "sine",
        SAMPLE_RATE,
        69,
        0,
        SampleTypes.monoSample,
        0,
        length
    );
    s.setAudioData(data, SAMPLE_RATE);
    return s;
}

/**
 * Looped white noise, root key 60.
 */
export function noiseSample() {
    const length = SAMPLE_RATE;
    const data = new Float32Array(length);
    // Fixed seed so every run is the same
    let seed = 12_345;
    for (let i = 0; i < length; i++) {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        data[i] = (seed / 2_147_483_648) * 2 - 1;
    }
    const s = new BasicSample(
        "noise",
        SAMPLE_RATE,
        60,
        0,
        SampleTypes.monoSample,
        0,
        length
    );
    s.setAudioData(data, SAMPLE_RATE);
    return s;
}

/**
 * Builds a bank with one preset (0:0) holding one instrument zone with the given sample.
 * The zone loops and has a fast release unless the generators say otherwise.
 */
export function makeBank(
    sample: BasicSample,
    generators: Partial<Record<GeneratorType, number>> = {},
    configure?: (zone: BasicInstrumentZone, bank: BasicSoundBank) => void
) {
    const bank = new BasicSoundBank();
    bank.addSamples([sample]);
    const inst = new BasicInstrument();
    inst.name = "test";
    const zone = inst.createZone(sample);
    zone.setGenerator(GeneratorTypes.sampleModes, 1);
    zone.setGenerator(GeneratorTypes.releaseVolEnv, -7200);
    for (const [type, value] of Object.entries(generators))
        zone.setGenerator(Number(type) as GeneratorType, value);
    configure?.(zone, bank);
    bank.addInstruments([inst]);
    const preset = new BasicPreset(bank);
    preset.name = "test";
    preset.createZone(inst);
    bank.addPresets([preset]);
    bank.flush();
    return bank;
}

/**
 * Makes a synthesizer that plays the bank, or one without any presets.
 */
export function synthWith(bank?: BasicSoundBank, effectsEnabled = false) {
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        effectsEnabled,
        eventsEnabled: false
    });
    if (bank) synth.soundBankManager.addSoundBank(bank, "main");
    return synth;
}

/**
 * The value of a controller of a channel, 0 to 127.
 */
export const controllerValue = (
    synth: SpessaSynthProcessor,
    channel: number,
    controller: MIDIController
) => synth.midiChannels[channel].midiControllers[controller] >> 7;

/**
 * The voices that play a key.
 */
export const voicesOf = (synth: SpessaSynthProcessor, key: number) =>
    synth.voices.filter((v) => v.isActive && v.midiNote === key);

export interface RenderEvent {
    time: number;
    run: (synth: SpessaSynthProcessor) => void;
}

/**
 * Renders the bank on channel 0, applying the events at their times (rounded to the quantum).
 * @returns both channels and how many voices still play at the end.
 */
export async function render(
    bank: BasicSoundBank,
    events: RenderEvent[],
    seconds: number,
    effectsEnabled = false
) {
    const synth = synthWith(bank, effectsEnabled);
    await synth.ready;
    const count = Math.ceil(seconds * SAMPLE_RATE);
    const left = new Float32Array(count);
    const right = new Float32Array(count);
    const done = new Set<RenderEvent>();
    let voicesAtEnd = 0;
    for (let i = 0; i < count; i += QUANTUM) {
        for (const e of events) {
            if (done.has(e) || e.time * SAMPLE_RATE > i) continue;
            done.add(e);
            e.run(synth);
        }
        synth.process(left, right, i, Math.min(QUANTUM, count - i));
        voicesAtEnd = synth.voiceCount;
    }
    return { left, right, voicesAtEnd };
}

/**
 * Renders like {@link render} and returns only the left channel.
 */
export async function renderLeft(
    bank: BasicSoundBank,
    events: RenderEvent[],
    seconds: number,
    effectsEnabled = false
) {
    const { left } = await render(bank, events, seconds, effectsEnabled);
    return left;
}

/**
 * Note on at the time, and note off after the length (if given).
 */
export function note(
    time: number,
    length?: number,
    key = 69,
    velocity = 127
): RenderEvent[] {
    const events: RenderEvent[] = [
        { time, run: (s) => s.noteOn(0, key, velocity) }
    ];
    if (length !== undefined)
        events.push({ time: time + length, run: (s) => s.noteOff(0, key) });
    return events;
}
