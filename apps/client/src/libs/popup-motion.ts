/**
 * How a floating popup arrives and leaves: the same short fade and zoom the shadcn Dialog and
 * Popover use. Needs a Base UI popup, which sets data-open and data-closed.
 */
export const popupMotion = 'origin-(--transform-origin) duration-100 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95'
