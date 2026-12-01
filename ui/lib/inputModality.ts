/**
 * Mark the root element with the kind of pointer used last
 * (`data-input="touch"` or `"mouse"`), so hover styles stay off on touch
 * screens even when the browser reports that it can hover. Remembered per
 * browser, so a wall display starts in touch mode after a reload.
 */
const STORAGE_KEY = 'homectl-input';

type InputKind = 'touch' | 'mouse';

function store(kind: InputKind) {
  try {
    localStorage.setItem(STORAGE_KEY, kind);
  } catch {
    // Storage unavailable: the mode still applies until the next reload.
  }
}

function remembered(): InputKind | null {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === 'touch' || value === 'mouse' ? value : null;
  } catch {
    return null;
  }
}

export function trackInputModality(
  root: HTMLElement = document.documentElement,
) {
  const set = (kind: InputKind) => {
    if (root.dataset.input === kind) return;
    root.dataset.input = kind;
    store(kind);
  };
  const initial = remembered();
  if (initial) root.dataset.input = initial;

  const onPointer = (event: PointerEvent) => {
    if (event.pointerType === 'mouse') {
      // Browsers can send mouse moves without the mouse moving (after layout
      // changes); only real movement or a click switches back to mouse.
      if (
        event.type === 'pointerdown' ||
        event.movementX !== 0 ||
        event.movementY !== 0
      )
        set('mouse');
    } else {
      set('touch');
    }
  };
  window.addEventListener('pointerdown', onPointer, {
    capture: true,
    passive: true,
  });
  window.addEventListener('pointermove', onPointer, {
    capture: true,
    passive: true,
  });
}
