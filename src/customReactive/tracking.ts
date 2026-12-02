import { track, trigger, TrackOpTypes, TriggerOpTypes } from "@vue/reactivity";
import { warn } from "vue";
import { isArray, isFunction } from "@vue/shared";
import type { CustomReactiveDependencies, CustomReactiveEffectOrProp } from "./types";

export function trackProp<T extends object>(
  target: T,
  prop: string | symbol,
  trackedSet: Set<string | symbol>,
  op: TrackOpTypes,
): boolean {
  if (trackedSet.has(prop)) {
    track(target, op, prop);
    return true;
  }
  return false;
}

export function triggerSet(target: object, prop: string | symbol): void {
  trigger(target, TriggerOpTypes.SET, prop);
}

export function triggerDependencies<T extends object>(
  target: T,
  dependencies: CustomReactiveDependencies<string | symbol>,
): void {
  const deps: CustomReactiveEffectOrProp<string | symbol>[] = isArray(dependencies)
    ? dependencies
    : [dependencies];

  const trigger = triggerSet.bind(void 0, target);

  for (const effectOrProp of deps) {
    if (isFunction(effectOrProp)) {
      try {
        effectOrProp(trigger);
      } catch (e) {
        warn("Unable to call reactivity hook", e, target);
      }
    } else {
      trigger(effectOrProp);
    }
  }
}
