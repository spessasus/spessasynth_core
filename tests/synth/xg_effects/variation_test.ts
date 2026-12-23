import { finish } from "../../utils/check";
import { checkTypes, VARIATION, VARIATION_INSERTION } from "./effect_runs";

checkTypes(VARIATION);
checkTypes(VARIATION_INSERTION);

finish("xg_effects/variation_test");
