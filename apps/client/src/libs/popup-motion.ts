/** Keyframe motion used by tooltips, context menus and schedule controls. */
export const popupMotion = 'origin-(--transform-origin) duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95'

/** Base UI transition styles shared by modal and anchored overlays. */
export const overlayMotion = "transition-[opacity,scale] duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] data-ending-style:duration-120 data-ending-style:ease-[ease-in] data-starting-style:opacity-0 data-ending-style:opacity-0 data-starting-style:scale-95 data-ending-style:scale-95 motion-reduce:transition-none"
export const anchoredOverlayMotion = `origin-(--transform-origin) ${overlayMotion}`
export const scrimMotion = "transition-opacity duration-180 ease-[cubic-bezier(0.16,1,0.3,1)] data-ending-style:duration-120 data-ending-style:ease-[ease-in] data-starting-style:opacity-0 data-ending-style:opacity-0 motion-reduce:transition-none"
