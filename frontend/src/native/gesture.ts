/**
 * Mobile Gesture Engineering (from Shawarma-Native-Kit/skills/mobile-gesture-engineering)
 * Pure axis locking, rubber-band resistance past threshold, and velocity-aware commit.
 */

export function lockAxis(dx: number, dy: number): "pending" | "reply" | "native" {
  if (Math.hypot(dx, dy) < 9) return "pending";
  return dx > 1.4 * Math.abs(dy) ? "reply" : "native";
}

export function rubberOffset(dx: number, threshold = 64): number {
  if (dx <= 0) return 0;
  return dx <= threshold
    ? dx
    : threshold + 20 * (1 - Math.exp(-(dx - threshold) / 50));
}

export function shouldCommitSwipe(
  dx: number,
  velocityPxMs: number,
  cancelled = false,
  threshold = 60,
): boolean {
  return (
    !cancelled &&
    velocityPxMs > -0.35 &&
    (dx >= threshold || (dx >= 28 && velocityPxMs > 0.65))
  );
}
