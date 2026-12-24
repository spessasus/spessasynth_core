// Torture test for custom curve evaluation.
// The same modulators are rendered with SF2 linear curves and with custom curves of the same shape,
// So the output must match. tests/needs_files/synth/curve_speed.ts measures the cost of the custom path
import { renderCurve } from "./curve_render";
import { check, finish } from "../../utils/check";

const { left: sf2 } = await renderCurve("sf2");
const { left: custom } = await renderCurve("custom");
const { left: wiggly } = await renderCurve("wiggly");
check(
    custom.every((v, i) => v === sf2[i]),
    "custom identity curve renders the same as the SF2 linear curve"
);
check(
    wiggly.every((v) => Number.isFinite(v)),
    "many-point curve renders finite samples"
);

finish("curve_torture_test");
