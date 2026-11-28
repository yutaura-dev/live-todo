import type { FactMaterial, TaskMaterial } from "../../../llm/shared/materials.js";
import type { BenchCase } from "../../dataset.js";

export type Input = { readonly task: TaskMaterial; readonly detached: FactMaterial };

export const detachNeedsReplanCases: ReadonlyArray<BenchCase<Input>> = [];
