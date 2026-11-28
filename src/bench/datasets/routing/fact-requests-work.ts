import type { FactContent } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

export const factRequestsWorkCases: ReadonlyArray<BenchCase<{ readonly fact: FactContent }>> = [];
