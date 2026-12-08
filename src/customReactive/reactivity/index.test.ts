import { describe, expect, it, vi } from "vitest";
import { triggerDependencies } from ".";

describe("triggerDependencies", () => {
  it("catches and warns on function error", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => { });
    const target = {};
    const error = new Error("test error");

    triggerDependencies(target, [
      () => {
        throw error;
      },
    ]);

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Unable to call reactivity hook"),
      error,
      target,
    );
    warnSpy.mockRestore();
  });

  it("triggers effects and props correctly", () => {
    const target = { value: 1 };
    const effectFn = vi.fn((trigger) => {
      trigger("value");
    });

    triggerDependencies(target, [effectFn, "value"]);

    expect(effectFn).toHaveBeenCalledTimes(1);
  });
})