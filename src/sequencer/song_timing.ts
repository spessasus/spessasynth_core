import type { BasicMIDI } from "../midi/basic_midi";
import { MIDIMessageTypes } from "../midi/enums";
import { readBigEndian } from "../utils/byte_functions/big_endian";
import { SpessaLog } from "../utils/loggin";

/**
 * The event times and stop indexes of the loaded song.
 * Playback and seeks decide which events play by index and only compare the clock with these times,
 * so a sum of float times never decides where the song ends or loops.
 * @internal
 */
export class SongTiming {
    /**
     * The time of every timeline event in seconds. Only the song's own entries are valid,
     * the buffer only grows, so loading another song doesn't allocate it again.
     */
    public times = new Float64Array(0);
    /**
     * The first index after the last voice event. Without a loop, playback stops there.
     */
    public endIndex = 0;
    /**
     * The first index at or after the loop start.
     */
    public loopStartIndex = 0;
    /**
     * The loop start in seconds.
     */
    public loopStartTime = 0;
    /**
     * The first index playback leaves out at an active loop end.
     * A loop end before the last voice event is exclusive (its tick repeats the loop start),
     * a loop that ends at the song end plays its whole last tick.
     */
    public loopStopIndex = 0;
    /**
     * The first index at or after the loop end. A seek with an active loop never goes past it.
     */
    public loopSeekIndex = 0;
    /**
     * The loop end in seconds.
     */
    public loopEndTime = 0;

    private midi?: BasicMIDI;
    private timelineVersion = -1;
    private loopStart = -1;
    private loopEnd = -1;

    /**
     * Computes the times for a newly loaded or edited song.
     * Each gap between events uses the tempo set by the event before it.
     * @param midi The song.
     */
    public load(midi: BasicMIDI) {
        this.midi = midi;
        this.timelineVersion = midi.timelineVersion;
        const { timeline, tracks, timeDivision } = midi;
        if (this.times.length < timeline.length)
            this.times = new Float64Array(
                Math.max(timeline.length, this.times.length * 2)
            );
        const defaultTick = 60 / (120 * timeDivision);
        let oneTickToSeconds = defaultTick;
        let time = 0;
        let lastTicks = 0;
        for (let i = 0; i < timeline.length; i++) {
            const { tr, ev } = timeline[i];
            const event = tracks[tr].events[ev];
            time += oneTickToSeconds * (event.ticks - lastTicks);
            lastTicks = event.ticks;
            this.times[i] = time;
            if (event.statusByte !== MIDIMessageTypes.setTempo) continue;
            const tempoBPM = 60_000_000 / readBigEndian(event.data, 3);
            oneTickToSeconds = 60 / (tempoBPM * timeDivision);
            if (oneTickToSeconds !== 0) continue;
            oneTickToSeconds = defaultTick;
            SpessaLog.info("invalid tempo! falling back to 120 BPM");
        }
        this.endIndex = this.firstIndexAfterTick(midi.lastVoiceEventTick);
        this.loopStart = -1;
        this.loopEnd = -1;
        this.update();
    }

    /**
     * Recomputes what changed since the last call: everything after an edit of the song (a new timeline),
     * the loop indexes after a change of the loop points (the loop is public).
     */
    public update() {
        const midi = this.midi;
        if (!midi) return;
        if (midi.timelineVersion !== this.timelineVersion) {
            this.load(midi);
            return;
        }
        const { start, end } = midi.loop;
        if (start === this.loopStart && end === this.loopEnd) return;
        this.loopStart = start;
        this.loopEnd = end;
        this.loopStartIndex = this.firstIndexAtTick(start);
        this.loopStartTime = midi.midiTicksToSeconds(start);
        this.loopSeekIndex = this.firstIndexAtTick(end);
        this.loopStopIndex =
            end < midi.lastVoiceEventTick
                ? this.loopSeekIndex
                : this.firstIndexAfterTick(end);
        this.loopEndTime = midi.midiTicksToSeconds(end);
    }

    /**
     * @param ticks The MIDI ticks.
     * @returns The first timeline index with an event at or after the ticks.
     */
    public firstIndexAtTick(ticks: number) {
        return this.search((i) => this.ticksAt(i) >= ticks);
    }

    /**
     * @param time The time in seconds.
     * @returns The first timeline index with an event at or after the time.
     */
    public firstIndexAtTime(time: number) {
        return this.search((i) => this.times[i] >= time);
    }

    private firstIndexAfterTick(ticks: number) {
        return this.search((i) => this.ticksAt(i) > ticks);
    }

    private ticksAt(index: number) {
        const { tr, ev } = this.midi!.timeline[index];
        return this.midi!.tracks[tr].events[ev].ticks;
    }

    /**
     * Binary search over the timeline, which is sorted by ticks.
     * @param isAfter True for the indexes at or after the one searched for.
     * @returns The first index for which isAfter is true, or the timeline length.
     */
    private search(isAfter: (index: number) => boolean) {
        let low = 0;
        let high = this.midi?.timeline.length ?? 0;
        while (low < high) {
            const mid = (low + high) >>> 1;
            if (isAfter(mid)) high = mid;
            else low = mid + 1;
        }
        return low;
    }
}
