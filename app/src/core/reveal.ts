/** How far down to scroll so a field clears the keyboard, given where the field and the part of the screen still in view start
 *  and end. 0 when it already shows. A field taller than that part keeps its top in view. */
export function revealBy(field: { top: number; bottom: number }, view: { top: number; bottom: number }, gap = 12): number {
  return Math.max(0, Math.min(field.bottom + gap - view.bottom, field.top - gap - view.top));
}
