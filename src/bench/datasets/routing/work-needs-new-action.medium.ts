import type { FactContent, Work } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

export const workNeedsNewActionMediumCases: ReadonlyArray<BenchCase<{ readonly work: Work; readonly fact: FactContent }>> = [];
