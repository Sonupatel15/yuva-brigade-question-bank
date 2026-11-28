import { qrSvgPath } from "../lib/qr";

export function QrCode({ text, size = 180, label }: { text: string; size?: number; label: string }): JSX.Element {
  const { path, size: n } = qrSvgPath(text);
  return (
    <svg width={size} height={size} viewBox={`0 0 ${n} ${n}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
