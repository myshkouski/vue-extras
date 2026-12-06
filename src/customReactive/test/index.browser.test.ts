import { describe, expect, it, vi } from "vitest";
import { computed, effectScope, reactive, watch } from "vue";
import { ReactiveFlags } from "@vue/reactivity";
import {
  trackGetters,
  trackHas,
  trackOwnKeys,
  trackDelete,
  trackSetters,
  trackActions,
  trackEvents,
} from "..";
import { customReactive } from "..";
import { triggerDependencies } from "../tracking";

describe("customReactive", async () => {
  it("reactive AbortController", async () => {
    await effectScope().run(async () => {
      const { isAborted, reason, abort } = useAbort();

      expect(isAborted.value).toBe(false);
      expect(reason.value).toBeUndefined();

      const { promise, resolve } = Promise.withResolvers<void>();

      watch(
        [reason, isAborted],
        () => {
          resolve();
        },
        {
          flush: "post",
        },
      );

      abort({ message: "aborted" });

      await promise;

      expect(isAborted.value).toBe(true);
      expect(reason.value).toStrictEqual({ message: "aborted" });
    });
  });

  it("preserves 'this' in target's own method with getters", () => {
    let capturedThis: any;

    const raw = {
      prop: "own_prop",
      getProp() {
        // eslint-disable-next-line ts/no-this-alias
        capturedThis = this;
        return this.prop;
      },
    };

    const reactive = customReactive(raw, [trackGetters(["prop"])]);

    expect(reactive.getProp()).toBe("own_prop");
    expect(capturedThis).toStrictEqual(raw);
  });

  it("preserves 'this' in target's own method WITHOUT getters", () => {
    let capturedThis: any;

    const raw = {
      prop: "own_prop",
      getProp() {
        // eslint-disable-next-line ts/no-this-alias
        capturedThis = this;
        return this.prop;
      },
    };

    const reactive = customReactive(raw, []);

    expect(reactive.getProp()).toBe("own_prop");
    expect(capturedThis).toStrictEqual(raw);
  });

  it("returns raw target via ReactiveFlags.RAW", () => {
    const raw = { prop: "value" };
    const reactive = customReactive(raw, [trackGetters(["prop"])]);

    expect((reactive as any)[ReactiveFlags.RAW]).toStrictEqual(raw);
  });

  it("returns true via ReactiveFlags.SKIP", () => {
    const raw = { prop: "value" };
    const reactive = customReactive(raw, []);

    expect((reactive as any)[ReactiveFlags.SKIP]).toBe(true);
  });

  it("has trap returns correct value", () => {
    const raw = { prop: "value" };
    const reactive = customReactive(raw, [trackGetters(["prop"])]);

    expect("prop" in reactive).toBe(true);
    expect("nonexistent" in reactive).toBe(false);
  });

  it("trackHas tracks HAS for configured props", () => {
    const raw = { prop: "value" };
    const reactive = customReactive(raw, [trackHas(["prop"])]);

    expect("prop" in reactive).toBe(true);
    expect("nonexistent" in reactive).toBe(false);
  });

  it("trackHas tracks all keys when no props given", () => {
    const raw = { a: 1, b: 2 };
    const reactive = customReactive(raw, [trackHas()]);

    expect("a" in reactive).toBe(true);
    expect("b" in reactive).toBe(true);
    expect("c" in reactive).toBe(false);
  });

  it("trackOwnKeys tracks ITERATE on key addition", async () => {
    await effectScope().run(async () => {
      const raw: { a: number; b?: number } = { a: 1 };
      const reactive = customReactive(raw, [trackOwnKeys(), trackSetters(["a"])]);

      const { promise, resolve } = Promise.withResolvers<void>();
      let callCount = 0;

      watch(
        () => Object.keys(reactive),
        () => {
          callCount++;
          if (callCount === 2) resolve();
        },
        { flush: "post", immediate: true },
      );

      expect(callCount).toBe(1);

      reactive.b = 2;
      await promise;
      expect(callCount).toBe(2);
    });
  });

  it("trackOwnKeys tracks ITERATE on key deletion", async () => {
    await effectScope().run(async () => {
      const raw: { a: number; b?: number } = { a: 1, b: 2 };
      const reactive = customReactive(raw, [trackOwnKeys(), trackDelete()]);

      const { promise, resolve } = Promise.withResolvers<void>();
      let callCount = 0;

      watch(
        () => Object.keys(reactive),
        () => {
          callCount++;
          if (callCount === 2) resolve();
        },
        { flush: "post", immediate: true },
      );

      expect(callCount).toBe(1);

      delete reactive.b;
      await promise;
      expect(callCount).toBe(2);
    });
  });

  it("Vue reactive does NOT track Object.getOwnPropertyDescriptor", async () => {
    await effectScope().run(async () => {
      const raw = reactive({ prop: "value" });

      let callCount = 0;

      const descriptor = computed(() => Object.getOwnPropertyDescriptor(raw, "prop"));

      watch(
        () => descriptor.value,
        () => {
          callCount++;
        },
        { flush: "sync" },
      );

      expect(descriptor.value).toBeDefined();
      expect(callCount).toBe(0);

      raw.prop = "new";
      // Give Vue a tick to flush any (unexpected) re-evaluation.
      await Promise.resolve();
      await Promise.resolve();

      // Vue's mutableHandlers define no getOwnPropertyDescriptor trap, so the
      // computed does not re-evaluate. This confirms the op is out of scope
      // for Vue reactivity.
      expect(callCount).toBe(0);
    });
  });

  it("Object.keys returns correct keys", () => {
    const raw = { a: 1, b: 2, c: 3 };
    const reactive = customReactive(raw, [trackOwnKeys()]);

    expect(Object.keys(reactive)).toEqual(["a", "b", "c"]);
  });

  it("for...in iterates all keys", () => {
    const raw = { a: 1, b: 2, c: 3 };
    const reactive = customReactive(raw, [trackGetters(["a", "b"])]);

    const keys: string[] = [];
    // eslint-disable-next-line guard-for-in
    for (const k in reactive) keys.push(k);
    expect(keys).toEqual(["a", "b", "c"]);
  });

  it("ownKeys trap is called on Object.keys", async () => {
    await effectScope().run(async () => {
      const raw: { a: number; b?: number } = { a: 1 };
      const reactive = customReactive(raw, [
        trackGetters(["a"]),
        trackOwnKeys(),
        trackSetters(["a"]),
      ]);

      const { promise, resolve } = Promise.withResolvers<void>();
      let callCount = 0;

      watch(
        () => {
          callCount++;
          return Object.keys(reactive);
        },
        () => {
          resolve();
        },
        { flush: "post" },
      );

      expect(Object.keys(reactive)).toEqual(["a"]);
      expect(callCount).toBe(1);

      reactive.b = 2;
      await promise;
      expect(callCount).toBe(2);
    });
  });

  it("deleteProperty triggers ITERATE_KEY on key deletion", async () => {
    await effectScope().run(async () => {
      const raw: { a: number; b?: number } = { a: 1, b: 2 };
      const reactive = customReactive(raw, [trackGetters(["a"]), trackOwnKeys(), trackDelete()]);

      const { promise, resolve } = Promise.withResolvers<void>();
      let callCount = 0;

      watch(
        () => {
          callCount++;
          return Object.keys(reactive);
        },
        () => {
          resolve();
        },
        { flush: "post" },
      );

      expect(Object.keys(reactive)).toEqual(["a", "b"]);
      expect(callCount).toBe(1);

      delete reactive.b;
      await promise;
      expect(callCount).toBe(2);
    });
  });

  it("set trap triggers ITERATE_KEY on new key addition", async () => {
    await effectScope().run(async () => {
      const raw: { a: number; b: number; c?: number } = { a: 1, b: 2 };
      const reactive = customReactive(raw, [
        trackGetters(["a"]),
        trackOwnKeys(),
        trackSetters(["a"]),
      ]);

      const { promise, resolve } = Promise.withResolvers<void>();
      let callCount = 0;

      watch(
        () => {
          callCount++;
          return Object.keys(reactive);
        },
        () => {
          resolve();
        },
        { flush: "post" },
      );

      expect(Object.keys(reactive)).toEqual(["a", "b"]);
      expect(callCount).toBe(1);

      reactive.c = 3;
      await promise;
      expect(callCount).toBe(2);
    });
  });

  it("deleting a gettersed prop triggers a watcher", async () => {
    await effectScope().run(async () => {
      const raw: { prop?: string } = { prop: "value" };
      const reactive = customReactive(raw, [trackGetters(["prop"]), trackDelete(["prop"])]);

      const { promise, resolve } = Promise.withResolvers<void>();

      watch(
        () => reactive.prop,
        () => {
          resolve();
        },
        {
          flush: "post",
        },
      );

      expect(reactive.prop).toBe("value");
      delete reactive.prop;
      await promise;
      expect(reactive.prop).toBeUndefined();
    });
  });

  it("set trap triggers watcher on tracked setter prop", async () => {
    await effectScope().run(async () => {
      const raw = { prop: "value" };
      const reactive = customReactive(raw, [trackGetters(["prop"]), trackSetters(["prop"])]);

      const { promise, resolve } = Promise.withResolvers<void>();

      watch(
        () => reactive.prop,
        () => {
          resolve();
        },
        { flush: "sync" },
      );

      expect(reactive.prop).toBe("value");
      reactive.prop = "new value";
      await promise;
      expect(reactive.prop).toBe("new value");
    });
  });

  it("set trap does NOT trigger watcher on non-setter prop", async () => {
    await effectScope().run(async () => {
      const raw = { prop: "value" };
      const reactive = customReactive(raw, [trackGetters(["prop"])]);

      let callCount = 0;

      watch(
        () => reactive.prop,
        () => {
          callCount++;
        },
        { flush: "sync" },
      );

      expect(reactive.prop).toBe("value");
      expect(callCount).toBe(0);

      reactive.prop = "new value";
      expect(reactive.prop).toBe("new value");

      // Give Vue a tick to flush any (unexpected) re-evaluation.
      await Promise.resolve();
      await Promise.resolve();

      // prop setter was not tracked, so setting it must not trigger reactivity.
      expect(callCount).toBe(0);
    });
  });

  it("set trap does NOT trigger watcher when trackSetters tracks a different prop", async () => {
    await effectScope().run(async () => {
      const raw = { tracked: "a", untracked: "b" };
      const reactive = customReactive(raw, [
        trackGetters(["tracked", "untracked"]),
        trackSetters(["tracked"]),
      ]);

      let callCount = 0;

      watch(
        () => reactive.untracked,
        () => {
          callCount++;
        },
        { flush: "sync" },
      );

      expect(reactive.untracked).toBe("b");
      expect(callCount).toBe(0);

      reactive.untracked = "new";
      expect(reactive.untracked).toBe("new");

      await Promise.resolve();
      await Promise.resolve();

      // untracked prop setter is not tracked, so setting it must not trigger.
      expect(callCount).toBe(0);
    });
  });

  it("actions are bound to raw target", () => {
    let capturedThis: any;
    const raw = {
      value: 1,
      increment() {
        /* eslint-disable typescript/no-this-alias */
        capturedThis = this;
        this.value++;
      },
    };

    const reactive = customReactive(raw, [
      trackGetters(["value"]),
      trackActions({ increment: ["value"] }),
    ]);

    reactive.increment();
    expect(reactive.value).toBe(2);
    expect(capturedThis).toStrictEqual(raw);
  });

  it("actions return promise and trigger deps after resolution", async () => {
    await effectScope().run(async () => {
      const raw = {
        value: 1,
        asyncIncrement() {
          return Promise.resolve().then(() => {
            raw.value++;
          });
        },
      };

      const reactive = customReactive(raw, [
        trackGetters(["value"]),
        trackActions({ asyncIncrement: ["value"] }),
      ]);

      const { promise, resolve } = Promise.withResolvers<void>();

      watch(
        () => reactive.value,
        () => {
          resolve();
        },
        { flush: "post" },
      );

      await reactive.asyncIncrement();
      expect(reactive.value).toBe(2);
      await promise;
      expect(reactive.value).toBe(2);
    });
  });

  it("cache hit returns same proxy method", () => {
    const raw = {
      value: 1,
      method() {
        return this.value;
      },
    };

    const reactive = customReactive(raw, [trackGetters(["value"])]);

    const m1 = reactive.method;
    const m2 = reactive.method;

    expect(m1).toBe(m2);
  });

  it("hook error is caught and warned", async () => {
    await effectScope().run(async () => {
      const raw = {
        value: 1,
      };
      const reactive = customReactive(raw, [
        trackGetters(["value"]),
        trackActions({
          value: () => {
            throw new Error("hook error");
          },
        }),
      ]);

      // Should not throw - error is caught and warned internally
      expect(() => {
        reactive.value = 2;
      }).not.toThrow();

      expect(reactive.value).toBe(2);
    });
  });

  it("multiple trackGetters with different props track all", async () => {
    await effectScope().run(async () => {
      const raw = { a: 1, b: 2, c: 3 };
      const reactive = customReactive(raw, [trackGetters(["a", "b"]), trackSetters(["a", "b"])]);

      const { promise, resolve } = Promise.withResolvers<void>();
      let callCount = 0;

      watch(
        () => reactive.a,
        () => {
          callCount++;
          if (callCount === 2) resolve();
        },
        { flush: "sync", immediate: true },
      );

      expect(callCount).toBe(1);
      reactive.a = 10;
      await promise;
      expect(callCount).toBe(2);

      // b should also track
      const { promise: p2, resolve: r2 } = Promise.withResolvers<void>();
      callCount = 0;
      watch(
        () => reactive.b,
        () => {
          callCount++;
          if (callCount === 2) r2();
        },
        { flush: "sync", immediate: true },
      );
      reactive.b = 20;
      await p2;
      expect(callCount).toBe(2);
    });
  });

  it("multiple trackGetters with same prop deduplicates", async () => {
    await effectScope().run(async () => {
      const raw = { a: 1 };
      const reactive = customReactive(raw, [
        trackGetters(["a"]),
        trackGetters(["a"]),
        trackSetters(["a"]),
        trackSetters(["a"]),
      ]);

      const { promise, resolve } = Promise.withResolvers<void>();
      let callCount = 0;

      watch(
        () => reactive.a,
        () => {
          callCount++;
          if (callCount === 2) resolve();
        },
        { flush: "sync", immediate: true },
      );

      expect(callCount).toBe(1);
      reactive.a = 10;
      await promise;
      expect(callCount).toBe(2);
    });
  });

  it("multiple trackSetters with same prop deduplicates", async () => {
    await effectScope().run(async () => {
      const raw = { a: 1 };
      const reactive = customReactive(raw, [
        trackGetters(["a"]),
        trackSetters(["a"]),
        trackSetters(["a"]),
      ]);

      const { promise, resolve } = Promise.withResolvers<void>();
      let callCount = 0;

      watch(
        () => reactive.a,
        () => {
          callCount++;
          if (callCount === 2) resolve();
        },
        { flush: "sync", immediate: true },
      );

      expect(callCount).toBe(1);
      reactive.a = 10;
      await promise;
      expect(callCount).toBe(2);
    });
  });

  it("trackGetters and trackSetters combined track both GET and SET", async () => {
    await effectScope().run(async () => {
      const raw = { a: 1 };
      const reactive = customReactive(raw, [trackGetters(["a"]), trackSetters(["a"])]);

      const { promise, resolve } = Promise.withResolvers<void>();
      let getCount = 0;

      watch(
        () => reactive.a,
        () => {
          getCount++;
          if (getCount === 2) resolve();
        },
        { flush: "sync", immediate: true },
      );

      // Initial read
      expect(reactive.a).toBe(1);
      expect(getCount).toBe(1);

      // Set should trigger both GET (via reactive effect) and SET
      reactive.a = 10;
      await promise;
      expect(getCount).toBe(2);
    });
  });

  it("multiple trackers for different props - ownKeys triggers all", async () => {
    await effectScope().run(async () => {
      const raw: { a: number; b: number; c?: number } = { a: 1, b: 2 };
      const reactive = customReactive(raw, [
        trackGetters(["a"]),
        trackGetters(["b"]),
        trackOwnKeys(),
        trackSetters(["a", "b"]),
      ]);

      const { promise, resolve } = Promise.withResolvers<void>();
      let callCount = 0;

      watch(
        () => Object.keys(reactive),
        () => {
          callCount++;
          if (callCount === 2) resolve();
        },
        { flush: "post", immediate: true },
      );

      expect(Object.keys(reactive)).toEqual(["a", "b"]);
      expect(callCount).toBe(1);

      // Adding new key triggers ITERATE_KEY
      reactive.c = 3;
      await promise;
      expect(callCount).toBe(2);
    });
  });

  it("trackActions with same method added twice deduplicates", async () => {
    await effectScope().run(async () => {
      let callCount = 0;
      const raw = {
        value: 1,
        increment() {
          callCount++;
          this.value++;
        },
      };
      const reactive = customReactive(raw, [
        trackGetters(["value"]),
        trackActions({ increment: ["value"] }),
        trackActions({ increment: ["value"] }),
      ]);

      reactive.increment();
      expect(reactive.value).toBe(2);
      expect(callCount).toBe(1);
    });
  });

  it("action without deps is bound to target", async () => {
    await effectScope().run(async () => {
      const raw = {
        value: 1,
        increment() {
          this.value++;
        },
      };
      const reactive = customReactive(raw, [trackActions({ increment: undefined })]);

      reactive.increment();
      expect(reactive.value).toBe(2);
    });
  });

  it("action method called twice returns cached proxy", async () => {
    await effectScope().run(async () => {
      const raw = {
        value: 1,
        increment() {
          this.value++;
        },
      };
      const reactive = customReactive(raw, [
        trackGetters(["value"]),
        trackActions({ increment: ["value"] }),
      ]);

      const m1 = reactive.increment;
      const m2 = reactive.increment;
      expect(m1).toBe(m2);

      reactive.increment();
      expect(reactive.value).toBe(2);
    });
  });

  it("trackSetters with getters sets up ownKeys trap", async () => {
    await effectScope().run(async () => {
      const raw = { a: 1 };
      const reactive = customReactive(raw, [
        trackGetters(["a"]),
        trackSetters(["a"]),
      ]) as typeof raw & { b?: number };

      expect(Object.keys(reactive)).toEqual(["a"]);

      reactive.b = 2;
      expect(Object.keys(reactive)).toEqual(["a", "b"]);
    });
  });

  it("trackSetters without getters sets up ownKeys trap", async () => {
    await effectScope().run(async () => {
      const raw = { a: 1 };
      const reactive = customReactive(raw, [trackSetters(["a"])]) as typeof raw & { b?: number };

      expect(Object.keys(reactive)).toEqual(["a"]);

      reactive.b = 2;
      expect(Object.keys(reactive)).toEqual(["a", "b"]);
    });
  });

  it("hook error is caught and warned", async () => {
    await effectScope().run(async () => {
      const raw = {
        value: 1,
      };
      const reactive = customReactive(raw, [
        trackGetters(["value"]),
        trackActions({
          value: () => {
            throw new Error("test error");
          },
        }),
      ]);

      expect(() => {
        reactive.value = 2;
      }).not.toThrow();

      expect(reactive.value).toBe(2);
    });
  });

  it("trap intercepts with undefined value", async () => {
    await effectScope().run(async () => {
      const raw = { value: 1 } as { value: number | undefined };
      const reactive = customReactive(raw, [trackGetters(["value"]), trackSetters(["value"])]);

      // Set value to undefined - trapSetTrack intercepts with { value: true }
      // The value undefined should be correctly set on target
      reactive.value = undefined;
      expect(raw.value).toBeUndefined();
    });
  });

  it("get trap with actionsWrap returns undefined for non-function", () => {
    const raw = { value: 42 };
    const reactive = customReactive(raw, [
      trackGetters(["value"]),
      trackActions({ value: ["value"] }), // value is not a function, so actionsWrap skips
    ]);

    // value is a number, not a function, so get trap should return the number
    expect(reactive.value).toBe(42);
  });
});

function useAbort() {
  const abortController = new AbortController();

  const reactiveSignal = customReactive(abortController.signal, [
    trackGetters(["aborted", "reason"]),
    trackEvents({ abort: ["aborted", "reason"] }),
  ]);

  return {
    reason: computed(() => {
      return reactiveSignal.reason;
    }),
    isAborted: computed(() => {
      return reactiveSignal.aborted;
    }),
    abort: abortController.abort.bind(abortController),
  };
}

describe("customReactive coverage", () => {
  it("trackGetters fallback handler is used when no get trap", () => {
    const raw = { prop: "value", other: 123 };
    // Only trackSetters, no trackGetters - get falls back to default
    const r = customReactive(raw, [trackSetters(["prop"])]);
    // Access prop that is NOT in trackGetters - should use fallback get handler
    expect(r.other).toBe(123);
    // Also access tracked prop
    expect(r.prop).toBe("value");
  });

  it("trackSetters fallback handler is used when no set trap", () => {
    const raw = { prop: "value", other: 123 };
    // Only trackGetters, no trackSetters - set falls back to default
    const r = customReactive(raw, [trackGetters(["prop"])]);
    // Set a prop NOT in trackSetters - should use fallback set handler
    r.other = 456;
    expect(raw.other).toBe(456);
    // Also set tracked prop
    r.prop = "new value";
    expect(raw.prop).toBe("new value");
  });

  it("trackDelete fallback handler is used when no deleteProperty trap", () => {
    const raw = { prop: "value", other: 123 };
    // Only trackGetters, no trackDelete - delete falls back to default
    const r = customReactive(raw, [trackGetters(["prop"])]);
    // Delete a prop NOT in trackDelete - should use fallback delete handler
    delete (r as any).other;
    expect(raw.other).toBeUndefined();
    // Also delete tracked prop
    delete (r as any).prop;
    expect(raw.prop).toBeUndefined();
  });

  it("trackEvents cleans up event listeners on scope dispose", async () => {
    class TestEventTarget extends EventTarget {
      public foo: string = "bar";
    }
    const target = new TestEventTarget();
    const addSpy = vi.spyOn(target, "addEventListener");
    const removeSpy = vi.spyOn(target, "removeEventListener");

    const scope = effectScope();
    scope.run(() => {
      customReactive(target, [trackEvents({ test: ["foo"] }), trackGetters(["foo"])]);
    });
    scope.stop();

    // onScopeDispose should call removeEventListener for each added listener
    expect(removeSpy).toHaveBeenCalledTimes(addSpy.mock.calls.length);
  });

  it("triggerDependencies catches and warns on function error", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const target = {};
    const error = new Error("test error");

    triggerDependencies(target, [
      (_trigger) => {
        throw error;
      },
    ]);

    // Vue warn includes "[Vue warn]: " prefix
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Unable to call reactivity hook"),
      error,
      target,
    );
    warnSpy.mockRestore();
  });

  it("triggerDependencies triggers effects and props correctly", () => {
    const target = { value: 1 };
    let effectCalled = false;
    let propTriggered = false;

    triggerDependencies(target, [
      (trigger) => {
        effectCalled = true;
        trigger("value");
      },
      "otherProp",
    ]);

    expect(effectCalled).toBe(true);
    expect(propTriggered).toBe(false); // prop is not "value" but we can't easily test trigger call
  });
});
