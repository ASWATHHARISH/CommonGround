import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
const css = readFileSync("src/styles.css", "utf8");
const tokens = Object.fromEntries(
  Array.from(css.matchAll(/--([a-z]+):\s*#([a-f0-9]{6})/gi)).map(
    ([, name, value]) => [name, value],
  ),
);
function brightness(hex: string) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const n = parseInt(hex.slice(i * 2, i * 2 + 2), 16) / 255;
    return (
      sum + weight * (n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4)
    );
  }, 0);
}
function contrast(a: string, b: string) {
  const first = brightness(tokens[a]),
    second = brightness(tokens[b]);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}
it("keeps small text at AA contrast on Botanical surfaces", () => {
  for (const bg of ["canvas", "paper"])
    for (const fg of ["green", "ink", "quiet", "red", "amber"])
      expect(contrast(fg, bg), fg + " on " + bg).toBeGreaterThanOrEqual(4.5);
  for (const fg of ["quiet", "ink"])
    expect(contrast(fg, "pale")).toBeGreaterThanOrEqual(4.5);
  expect(contrast("quiet", "line")).toBeGreaterThanOrEqual(4.5);
  expect(contrast("green", "pale")).toBeGreaterThanOrEqual(3);
  // Small text in the evidence action switches to ink on a pale hover surface.
  expect(css).toMatch(
    /\.evidence:enabled:hover \.jump[^{}]*\{\s*color:\s*var\(--ink\)/,
  );
  expect(contrast("ink", "pale")).toBeGreaterThanOrEqual(4.5);
});
