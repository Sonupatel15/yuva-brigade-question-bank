import { describe, expect, it } from "vitest";
import { resourceActions } from "./staffAccess";

describe("staff resource actions", () => {
  it("preserves legacy paper and session actions only for authorized staff", () => {
    expect(resourceActions({}, "papers", true)).toEqual({ canEdit: true, canDelete: true, canGrade: false });
    expect(resourceActions({}, "rooms", true)).toEqual({ canEdit: true, canDelete: true, canGrade: true });
    expect(resourceActions({}, "rooms", false)).toEqual({ canEdit: false, canDelete: false, canGrade: false });
  });

  it("does not override explicit permissions or treat a partial response as legacy", () => {
    expect(resourceActions({ canEdit: false, canGrade: true, canShare: false }, "rooms", true))
      .toEqual({ canEdit: false, canDelete: false, canGrade: true });
    expect(resourceActions({ canEdit: true }, "rooms", true))
      .toEqual({ canEdit: true, canDelete: false, canGrade: false });
  });
});
