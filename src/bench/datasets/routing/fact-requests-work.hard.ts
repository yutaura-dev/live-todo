import type { FactContent } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

export const factRequestsWorkHardCases: ReadonlyArray<BenchCase<{ readonly fact: FactContent }>> = [];
