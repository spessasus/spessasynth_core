import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        include: [
            "tests/{midi,sequencer,soundbank,synth,tracker,utils,sound}/**/*_test.ts"
        ],
        setupFiles: ["tests/utils/matchers.ts"],
        // Rendering is heavy, this keeps a laptop usable
        maxWorkers: process.env.CI ? undefined : 3,
        silent: "passed-only",
        // A test that checks nothing fails
        expect: { requireAssertions: true },
        // Without a limit, a failed comparison of two sound banks prints for minutes
        diff: { truncateThreshold: 1000 },
        testTimeout: 60_000
    }
});
