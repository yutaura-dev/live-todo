import type { TaskMaterial, Work } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

export const workOutlivesTaskHardCases: ReadonlyArray<BenchCase<{ readonly work: Work; readonly task: TaskMaterial }>> = [];
