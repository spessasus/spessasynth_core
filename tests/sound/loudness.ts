const ROWS_PER_SECOND = 4;
// The frequencies between the 9 bands, in Hz
const EDGES = [0, 100, 200, 400, 800, 1600, 3200, 6400, 12_800, 22_050];
const BANDS = EDGES.length - 1;
// Everything quieter counts as silence, in decibels
const SILENCE = -60;
// The difference that still counts as the same sound, in decibels
const TOLERANCE = 0.5;
const MAX_DESCRIBED_PARTS = 5;

/**
 * The loudness over time in decibels, one row for each quarter of a second.
 * A row has the 9 bands of the left channel, then the 9 bands of the right one.
 */
export type Loudness = number[][];

/**
 * A place where the loudness is not the expected one.
 */
export interface LoudnessChange {
    seconds: number;
    channel: "left" | "right";
    /**
     * The band that changed most, such as "800 to 1600 Hz".
     */
    band: string;
    /**
     * How much it changed in decibels, above 0 is louder.
     */
    difference: number;
}

/**
 * Lets everything below a frequency through.
 */
class LowPassFilter {
    private readonly gain: number;
    private state = 0;

    public constructor(frequency: number, sampleRate: number) {
        const k = Math.tan((Math.PI * frequency) / sampleRate);
        this.gain = k / (1 + k);
    }

    public process(sample: number) {
        const change = (sample - this.state) * this.gain;
        const low = this.state + change;
        this.state = low + change;
        return low;
    }
}

function measureBand(
    samples: Float32Array,
    sampleRate: number,
    from: number,
    to: number
) {
    // Two filters in a row for each edge, so loud bass doesn't reach the highest bands
    const from1 = new LowPassFilter(from, sampleRate);
    const from2 = new LowPassFilter(from, sampleRate);
    const to1 = new LowPassFilter(to, sampleRate);
    const to2 = new LowPassFilter(to, sampleRate);

    const levels = new Array<number>();
    const rowLength = sampleRate / ROWS_PER_SECOND;
    for (let start = 0; start < samples.length; start += rowLength) {
        const row = samples.subarray(start, start + rowLength);
        let sum = 0;
        for (const sample of row) {
            let value = sample - from1.process(sample);
            value -= from2.process(value);
            value = to2.process(to1.process(value));
            sum += value * value;
        }
        levels.push(Math.max(SILENCE, 10 * Math.log10(sum / row.length)));
    }
    return levels;
}

/**
 * Measures how loud every band is over time.
 * @param audio The left and the right channel.
 * @param sampleRate The sample rate of the audio.
 */
export function measureLoudness(
    audio: Float32Array[],
    sampleRate: number
): Loudness {
    const bands = audio.flatMap((channel) => {
        // A tone at -400 dB, because the filters get about 20 times slower in complete silence,
        // Where their values become too small for the processor
        const samples = channel.map((sample, i) => sample + (i % 3) * 1e-20);
        return EDGES.slice(1).map((to, i) =>
            measureBand(samples, sampleRate, EDGES[i], to)
        );
    });
    return bands[0].map((_, row) => bands.map((levels) => levels[row]));
}

/**
 * Writes the loudness as text, one line for each row. A dash is silence.
 * @param loudness The loudness to write.
 */
export function writeLoudness(loudness: Loudness) {
    const lines = loudness.map((row) =>
        row
            .map((level) => (level <= SILENCE ? "-" : level.toFixed(1)))
            .map((level) => level.padStart(6))
            .join("")
    );
    return `${lines.join("\n")}\n`;
}

/**
 * Reads the text of {@link writeLoudness}.
 * @param text The text to read.
 */
export function readLoudness(text: string): Loudness {
    const lines = text.trimEnd().split("\n");
    return lines.map((line) =>
        line
            .trim()
            .split(/\s+/)
            .map((level) => (level === "-" ? SILENCE : Number(level)))
    );
}

/**
 * Compares two songs. Where one of them has already ended, it counts as silent.
 * @param actual The loudness to check.
 * @param expected The loudness it should have.
 * @returns One change for each row over the tolerance.
 */
export function compareLoudness(actual: Loudness, expected: Loudness) {
    const silence = new Array<number>(BANDS * 2).fill(SILENCE);
    const changes = new Array<LoudnessChange>();
    const rows = Math.max(actual.length, expected.length);
    for (let row = 0; row < rows; row++) {
        const actualRow = actual[row] ?? silence;
        const expectedRow = expected[row] ?? silence;
        let change: LoudnessChange | undefined;
        let mostEnergy = 0;
        for (const [i, level] of actualRow.entries()) {
            const difference = level - expectedRow[i];
            // NaN is never within the tolerance
            if (Math.abs(difference) <= TOLERANCE) continue;
            // We compare the energy here and not the decibels,
            // Because a band that is nearly silent can change by many decibels and nobody hears it
            const energy = Math.abs(
                10 ** (level / 10) - 10 ** (expectedRow[i] / 10)
            );
            if (change && !(energy > mostEnergy)) continue;
            mostEnergy = energy;
            const band = i % BANDS;
            change = {
                seconds: row / ROWS_PER_SECOND,
                channel: i < BANDS ? "left" : "right",
                band: `${EDGES[band]} to ${EDGES[band + 1]} Hz`,
                difference
            };
        }
        if (change) changes.push(change);
    }
    return changes;
}

/**
 * A text event of a song, which says what plays from there on.
 */
export interface Cue {
    seconds: number;
    text: string;
}

/**
 * Describes where a song changed, with one line for each part that starts with a text event.
 * @param name The name of the song.
 * @param changes The changes in the order of the song.
 * @param cues The text events in the order of the song.
 */
export function describeChanges(
    name: string,
    changes: LoudnessChange[],
    cues: Cue[]
) {
    const parts = new Map<Cue | undefined, LoudnessChange[]>();
    let cue: Cue | undefined;
    let nextCue = 0;
    for (const change of changes) {
        const rowEnd = change.seconds + 1 / ROWS_PER_SECOND;
        while (cues[nextCue]?.seconds < rowEnd) cue = cues[nextCue++];
        const part = parts.get(cue);
        if (part) part.push(change);
        else parts.set(cue, [change]);
    }

    const lines = new Array<string>();
    for (const [cue, part] of parts) {
        if (lines.length === MAX_DESCRIBED_PARTS) {
            lines.push(`${name}, ${parts.size - lines.length} more parts`);
            break;
        }
        const { seconds } = part[0];
        part.sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference));
        const [{ channel, band, difference }] = part;
        const place = cue ? `${name}, "${cue.text}"` : name;
        const level = Math.abs(difference).toFixed(1);
        const direction = difference > 0 ? "louder" : "quieter";
        lines.push(
            `${place}, from ${seconds} s, ${channel}, ${band}: up to ${level} dB ${direction}`
        );
    }
    return lines;
}
