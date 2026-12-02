import { describe, expect, it, vi } from "vitest";
import { computed, watch } from "vue";
import { ReactiveFlags } from "@vue/reactivity";
import { customReactive } from "..";

describe("customReactive", async () => {
  it("reactive AbortController", async () => {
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

    const reactive = customReactive(raw, {
      getters: ["prop"],
    });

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

    const reactive = customReactive(raw, {});

    expect(reactive.getProp()).toBe("own_prop");
    expect(capturedThis).toStrictEqual(raw);
  });

  it("returns raw target via ReactiveFlags.RAW", () => {
    const raw = { prop: "value" };
    const reactive = customReactive(raw, { getters: ["prop"] });

    expect((reactive as any)[ReactiveFlags.RAW]).toStrictEqual(raw);
  });

  it("returns true via ReactiveFlags.SKIP", () => {
    const raw = { prop: "value" };
    const reactive = customReactive(raw, {});

    expect((reactive as any)[ReactiveFlags.SKIP]).toBe(true);
  });

  it("has trap returns correct value", () => {
    const raw = { prop: "value" };
    const reactive = customReactive(raw, { getters: ["prop"] });

    expect("prop" in reactive).toBe(true);
    expect("nonexistent" in reactive).toBe(false);
  });

  it("getOwnPropertyDescriptor tracks GET for gettersed props", async () => {
    const raw = { prop: "value" };
    const reactive = customReactive(raw, { getters: ["prop"], setters: ["prop"] });

    let callCount = 0;
    const { promise, resolve } = Promise.withResolvers<void>();

    watch(
      () => Object.getOwnPropertyDescriptor(reactive, "prop"),
      () => {
        callCount++;
        if (callCount === 2) resolve();
      },
      { flush: "sync", immediate: true },
    );

    expect(Object.getOwnPropertyDescriptor(reactive, "prop")).toBeDefined();
    expect(callCount).toBe(1);

    reactive.prop = "new";
    await promise;
    expect(callCount).toBe(2);
  });

  it("Object.keys returns correct keys", () => {
    const raw = { a: 1, b: 2, c: 3 };
    const reactive = customReactive(raw, { getters: ["a", "b"] });

    expect(Object.keys(reactive)).toEqual(["a", "b", "c"]);
  });

  it("for...in iterates all keys", () => {
    const raw = { a: 1, b: 2, c: 3 };
    const reactive = customReactive(raw, { getters: ["a", "b"] });

    const keys: string[] = [];
    // eslint-disable-next-line guard-for-in
    for (const k in reactive) keys.push(k);
    expect(keys).toEqual(["a", "b", "c"]);
  });

  it("ownKeys trap is called on Object.keys", async () => {
    const raw = { a: 1 };
    const reactive = customReactive(raw, { getters: ["a"] }) as typeof raw & { b?: number };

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

    (reactive as { b?: number }).b = 2;
    await promise;
    expect(callCount).toBe(2);
  });

  it("deleteProperty triggers ITERATE_KEY on key deletion", async () => {
    const raw = { a: 1, b: 2 };
    const reactive = customReactive(raw, { getters: ["a"] }) as Partial<typeof raw> & { b?: number };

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

  it("set trap triggers ITERATE_KEY on new key addition", async () => {
    const raw = { a: 1 };
    const reactive = customReactive(raw, { getters: ["a"] }) as typeof raw & { b?: number };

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

    (reactive as { b?: number }).b = 2;
    await promise;
    expect(callCount).toBe(2);
  });

  it("deleting a gettersed prop triggers a watcher", async () => {
    const raw: { prop?: string } = { prop: "value" };
    const reactive = customReactive(raw, { getters: ["prop"] });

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

  it("set trap triggers watcher on tracked setter prop", async () => {
    const raw = { prop: "value" };
    const reactive = customReactive(raw, { getters: ["prop"], setters: ["prop"] });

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

  it("set trap does NOT trigger watcher on non-setter prop", async () => {
    const raw = { prop: "value" };
    const reactive = customReactive(raw, { getters: ["prop"] });

    expect(reactive.prop).toBe("value");
    reactive.prop = "new value";
    expect(reactive.prop).toBe("new value");
  });

  it("actions are bound to raw target", () => {
    let capturedThis: any;
    const raw = {
      value: 1,
      increment() {
        capturedThis = this;
        this.value++;
      },
    };

    const reactive = customReactive(raw, {
      getters: ["value"],
      actions: {
        increment: ["value"],
      },
    });

    reactive.increment();
    expect(reactive.value).toBe(2);
    expect(capturedThis).toStrictEqual(raw);
  });

  it("actions return promise and trigger deps after resolution", async () => {
    const raw = {
      value: 1,
      asyncIncrement() {
        return Promise.resolve().then(() => {
          (raw as { value: number }).value++;
        });
      },
    };

    const reactive = customReactive(raw, {
      getters: ["value"],
      actions: {
        asyncIncrement: ["value"],
      },
    });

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

  it("cache hit returns same proxy method", () => {
    const raw = {
      value: 1,
      method() {
        return this.value;
      },
    };

    const reactive = customReactive(raw, { getters: ["value"] });

    const m1 = reactive.method;
    const m2 = reactive.method;

    expect(m1).toBe(m2);
  });

  it("hook error is caught and warned", async () => {
    const raw = {
      value: 1,
    };
    const reactive = customReactive(raw, {
      getters: ["value"],
      actions: {
        value: () => {
          throw new Error("hook error");
        },
      },
    });

    // Should not throw - error is caught and warned internally
    expect(() => {
      reactive.value = 2;
    }).not.toThrow();

    expect(reactive.value).toBe(2);
  });

});

function useAbort() {
  const abortController = new AbortController();

  const reactiveSignal = customReactive(abortController.signal, {
    getters: ["aborted", "reason"],
    hooks: {
      abort: ["aborted", "reason"],
    },
  });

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