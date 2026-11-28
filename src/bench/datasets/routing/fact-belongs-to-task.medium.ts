import type { FactMaterial, TaskMaterial } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

export const factBelongsToTaskMediumCases: ReadonlyArray<BenchCase<{ readonly fact: FactMaterial; readonly task: TaskMaterial }>> = [];
