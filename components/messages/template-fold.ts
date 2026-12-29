// A layout estimate for marketing templates only. Pending images still use the media layout.
export function marketingLineLimit(category: string, imageUrl?: string | null) {
  if (category.toUpperCase() !== 'MARKETING') return null;
  return imageUrl === undefined ? 4 : 3;
}

// Measure the entire un-clipped text block so the browser accounts for soft wraps,
// explicit blank lines, emoji and font metrics, including after resizing.
export function foldMetrics(height: number, lineHeight: number, limit: number) {
  const lines = height > 0 && lineHeight > 0 ? Math.round(height / lineHeight) : 0;
  return { lines, folded: lines > limit };
}
