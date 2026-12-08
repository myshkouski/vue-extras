import { trigger, TriggerOpTypes } from "@vue/reactivity";
import { warn } from "vue";
import { isArray, isFunction } from "@vue/shared";
import type { CustomReactiveDependencies, CustomReactiveEffectOrProp, PropType } from "../types";

function triggerSet(target: object, prop: string | symbol): void {
  trigger(target, TriggerOpTypes.SET, prop);
}

export function triggerDependencies<T extends object>(
  target: T,
  dependencies: CustomReactiveDependencies<PropType<T>>,
): void {
  const deps: CustomReactiveEffectOrProp<PropType<T>>[] = isArray(dependencies)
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
