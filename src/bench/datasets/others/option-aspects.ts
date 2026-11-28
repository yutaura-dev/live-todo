import type { TaskMaterial } from "../../../llm/shared/materials.js";
import type { Aspect } from "../../../llm/shared/vocabulary.js";
import type { BenchCase } from "../../dataset.js";

export type Input = { readonly task: TaskMaterial; readonly question: string; readonly options: ReadonlyArray<{ readonly label: string; readonly then: string }>; readonly aspects: ReadonlyArray<Aspect> };

export const optionAspectsCases: ReadonlyArray<BenchCase<Input>> = [];
