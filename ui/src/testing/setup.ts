import { act, cleanup } from '@testing-library/react';
import { toast } from 'sonner';

// Copied in part from openldr_ce apps/studio/src/setupTests.ts (CE commit f324cc1b): Radix uses
// pointer capture and scrollIntoView, and jsdom has neither, nor a PointerEvent constructor.
if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
if (!Element.prototype.setPointerCapture) Element.prototype.setPointerCapture = () => {};
if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (typeof globalThis.PointerEvent === 'undefined') {
  class PointerEventPolyfill extends MouseEvent {
    public pointerId: number;
    public pointerType: string;
    public isPrimary: boolean;
    constructor(type: string, params: PointerEventInit = {}) {
      super(type, params);
      this.pointerId = params.pointerId ?? 0;
      this.pointerType = params.pointerType ?? 'mouse';
      this.isPrimary = params.isPrimary ?? true;
    }
  }
  // @ts-expect-error test-only polyfill; jsdom has no PointerEvent
  globalThis.PointerEvent = PointerEventPolyfill;
}

// Radix gives focus back a tick after a menu or a sheet goes. Let that tick pass before the next
// test starts, so it never moves focus inside the next test.
afterEach(async () => {
  cleanup();
  // A toast outlives its panel when it goes by itself, so one test's toast never shows in the next.
  toast.dismiss();
  await act(() => new Promise((r) => setTimeout(r, 0)));
});
