import { describe, expect, it } from "vitest";

import { deriveToolAnnotations } from "../src/annotations.js";

describe("deriveToolAnnotations", () => {
  it.each([
    [
      "get",
      { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    ],
    [
      "head",
      { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    ],
    [
      "post",
      { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    ],
    [
      "put",
      { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    ],
    [
      "patch",
      { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    ],
    [
      "delete",
      { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    ],
  ] as const)("derives annotations for %s operations", (method, expected) => {
    expect(deriveToolAnnotations(method)).toEqual(expected);
  });
});
