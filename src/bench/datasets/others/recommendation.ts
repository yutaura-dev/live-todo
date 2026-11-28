import type { TaskMaterial } from "../../../llm/shared/materials.js";
import type { Aspect } from "../../../llm/shared/vocabulary.js";
import type { BenchCase } from "../../dataset.js";

export type Input = { readonly task: TaskMaterial; readonly question: string; readonly options: ReadonlyArray<{ readonly label: string; readonly then: string; readonly gains: ReadonlyArray<Aspect>; readonly costs: ReadonlyArray<Aspect> }> };

export const recommendationCases: ReadonlyArray<BenchCase<Input>> = [];
