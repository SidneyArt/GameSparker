import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';

export type WheelDirection = -1 | 1;
type WheelPicker = (direction: WheelDirection) => void;
const pickers = new WeakMap<HTMLButtonElement, { popup: RefObject<HTMLElement | null>; pick: WheelPicker }>();

export function useWheelSelect(trigger: RefObject<HTMLButtonElement | null>, popup: RefObject<HTMLElement | null>, pick?: WheelPicker) {
  useLayoutEffect(() => {
    const button = trigger.current;
    if (!button || !pick) return;
    pickers.set(button, { popup, pick });
    return () => { pickers.delete(button); };
  }, [trigger, popup, pick]);
}

export function stepOption<T>(options: readonly T[], value: T, direction: WheelDirection): T | undefined {
  const index = options.indexOf(value);
  return options[index < 0 ? (direction > 0 ? 0 : options.length - 1) : index + direction];
}

export function installWheelControls() {
  const supportsOpen = CSS.supports('selector(select:open)');
  let lastTarget: Element | undefined;
  let lastTime = 0, distance = 0;
  let appliedOption: HTMLOptionElement | undefined;

  function reset() {
    lastTarget = undefined;
    distance = 0;
    appliedOption = undefined;
  }

  function notifyChange(control: HTMLSelectElement | HTMLInputElement) {
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function cycleNative(select: HTMLSelectElement, direction: WheelDirection) {
    if (select.hasAttribute('data-wheel-reverse')) direction = direction > 0 ? -1 : 1;
    const selected = select.selectedOptions[0];
    // Some view and material presets return to a disabled prompt after being applied.
    const index = selected?.disabled && appliedOption?.closest('select') === select ? appliedOption.index : select.selectedIndex;
    const start = index < 0 ? (direction > 0 ? 0 : select.length - 1) : index + direction;
    for (let i = start; i >= 0 && i < select.length; i += direction) {
      const option = select.options[i];
      if (option.matches(':disabled, [hidden], optgroup[hidden] *')) continue;
      select.selectedIndex = i;
      appliedOption = option;
      notifyChange(select);
      break;
    }
  }

  function wheel(event: WheelEvent) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
      !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const target = event.target instanceof Element ? event.target : null;
    const numberField = target?.closest('[data-wheel-number]');
    const control = numberField ?? target?.closest('select, button, input[type="number"]');
    if (!control) return;
    const input = control instanceof HTMLInputElement ? control : numberField?.querySelector<HTMLInputElement>('input[type="number"]');
    if ((input ?? control).matches(':disabled')) return;
    const native = control instanceof HTMLSelectElement ? control : undefined;
    const custom = control instanceof HTMLButtonElement ? pickers.get(control) : undefined;
    if (input) {
      if (input.readOnly || input.step === 'any') return;
    } else if (native) {
      if (native.multiple || native.size > 1 || (supportsOpen ? native.matches(':open') : native === document.activeElement)) return;
    } else if (!custom || custom.popup.current?.matches(':popover-open')) return;

    event.preventDefault();
    event.stopPropagation();
    if (control !== lastTarget) reset();
    if (event.timeStamp - lastTime > 200 || Math.sign(distance) !== Math.sign(event.deltaY)) distance = 0;
    lastTarget = control;
    lastTime = event.timeStamp;
    distance += event.deltaY;
    // Accumulate small touchpad deltas. A line/page scroll or a wheel notch advances one step.
    if (event.deltaMode === 0 && Math.abs(distance) < 24) return;
    const direction = distance > 0 ? 1 : -1;
    distance = 0;
    if (input) {
      const previous = input.value;
      if (direction > 0) input.stepDown();
      else input.stepUp();
      if (input.value !== previous) notifyChange(input);
    } else if (native) cycleNative(native, direction);
    else custom?.pick(direction);
  }

  function leave(event: PointerEvent) {
    if (event.target instanceof Node && lastTarget?.contains(event.target) &&
      (!(event.relatedTarget instanceof Node) || !lastTarget.contains(event.relatedTarget))) reset();
  }

  document.addEventListener('wheel', wheel, { capture: true, passive: false });
  document.addEventListener('pointerout', leave);
  document.addEventListener('pointerdown', reset, true);
  return () => {
    document.removeEventListener('wheel', wheel, true);
    document.removeEventListener('pointerout', leave);
    document.removeEventListener('pointerdown', reset, true);
  };
}
