import type { FactMaterial, TaskMaterial } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

export type Input = { readonly task: TaskMaterial; readonly facts: ReadonlyArray<FactMaterial>; readonly today: string };

export const priorityLevelCases: ReadonlyArray<BenchCase<Input>> = [];
