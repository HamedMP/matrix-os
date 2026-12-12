export interface GraphLabelPoint {
  title: string;
  x: number;
  y: number;
  radius: number;
  priority: number;
}

interface LabelBox { left: number; right: number; top: number; bottom: number }
const ROW_HEIGHT = 16;

/** Use adjacent screen rows to keep label collision checks local, even on large vault graphs. */
export function placeGraphLabels(points: GraphLabelPoint[], width: number, height: number, measure: (text: string) => number) {
  const rows: LabelBox[][] = Array.from({ length: Math.ceil(height / ROW_HEIGHT) }, () => []);
  const placed: Array<{ title: string; x: number; y: number }> = [];
  for (const point of points.sort((a, b) => b.priority - a.priority)) {
    const halfWidth = measure(point.title) / 2 + 3;
    if (point.x < 0 || point.x > width || point.y < 0 || point.y > height || halfWidth * 2 > width) continue;
    const x = Math.min(width - halfWidth, Math.max(halfWidth, point.x));
    const left = x - halfWidth;
    const right = x + halfWidth;
    for (const y of [point.y + point.radius + 13, point.y - point.radius - 6]) {
      const box = { left, right, top: y - 12, bottom: y + 4 };
      if (box.top < 0 || box.bottom >= height) continue;
      const first = Math.floor(box.top / ROW_HEIGHT);
      const last = Math.floor(box.bottom / ROW_HEIGHT);
      const covered = rows.slice(first, last + 1);
      const overlaps = covered.some((row) => row.some((other) =>
        box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom));
      if (overlaps) continue;
      for (const row of covered) row.push(box);
      placed.push({ title: point.title, x, y });
      break;
    }
  }
  return placed;
}
