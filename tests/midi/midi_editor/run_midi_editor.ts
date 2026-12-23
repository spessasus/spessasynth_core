import { expect, test } from "vitest";
import { type ModifyMIDIOptions, SpessaLog } from "../../../src";
import type { MIDITestMaker } from "../../sound/midi_test_maker";
import { eventsAsText } from "./events_as_text";

/**
 * Makes a test that edits a song and compares its events with the stored ones, before and after the edit.
 * They are stored in `__snapshots__`, and `npx vitest run <test file> -u` stores the new ones.
 * @param midi The song. The test gets its name.
 * @param opts The change at the start of the song.
 * @param showModifyLogs If the messages of the editor are logged.
 */
export function runMIDIEditorTest(
    midi: MIDITestMaker,
    opts: ModifyMIDIOptions,
    showModifyLogs = false
) {
    test(midi.getName()!, () => {
        expect(eventsAsText(midi)).toMatchSnapshot("before");
        if (showModifyLogs) SpessaLog.setLogLevel(true, true, true);
        midi.modify([{ ticks: 0, change: opts }]);
        expect(eventsAsText(midi)).toMatchSnapshot("after");
    });
}
