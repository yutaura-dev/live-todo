import type { TaskMaterial, Work } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

export const workOutlivesTaskMediumCases: ReadonlyArray<BenchCase<{ readonly work: Work; readonly task: TaskMaterial }>> = [];
