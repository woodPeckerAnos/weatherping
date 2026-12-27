/**
 * The glyph kit authors fixed keyframe durations, while the orb expresses its
 * motion budget through `--wp-speed` (calm 1.85, hover 0.85). Scale each
 * `animation` shorthand's duration, never its delay, so both icon styles share
 * one calm/hover/pause behaviour without editing the designer's source files.
 * @param {string} svg - glyph SVG source.
 * @returns {string} the same SVG with every keyframe duration scaled.
 */
export function scaleMotion(svg) {
  return svg.replace(/\banimation:\s*([\w-]+)\s+(\d*\.?\d+s)\b/g, 'animation: $1 calc($2 * var(--wp-speed, 1))');
}
