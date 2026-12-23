import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        include: ["tests/{midi,soundbank,synth,utils,sound}/**/*_test.ts"],
        // These only print something or want a file path so far
        exclude: [
            "tests/midi/midi_creation_test.ts",
            "tests/midi/midi_editor/midi_editor_nrpn_test.ts",
            "tests/midi/midi_editor/run_midi_editor_test.ts",
            "tests/midi/seconds_ticks_conversion_test.ts",
            "tests/synth/decoded_budget_test.ts",
            "tests/synth/drum_init_test.ts"
        ],
        // Rendering is heavy, this keeps a laptop usable
        maxWorkers: process.env.CI ? undefined : 3,
        silent: "passed-only",
        testTimeout: 60_000
    }
});
