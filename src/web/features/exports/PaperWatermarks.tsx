import { useRef, type PointerEvent } from "react";
import { artworkNames, watermarkLimits, type ArtworkSlot, type PaperWatermark } from "../../../shared/paper-branding";

type MoveWatermark = (slot: ArtworkSlot, x: number, y: number) => void;

export function PaperWatermarks({ marks, onMove, print = false }: { marks?: PaperWatermark[]; onMove?: MoveWatermark; print?: boolean }): JSX.Element | null {
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<{ slot: ArtworkSlot; id: number; x: number; y: number; left: number; top: number } | null>(null);
  if (!marks?.length) return null;
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    const active = drag.current;
    const box = layer.current?.getBoundingClientRect();
    if (!active || active.id !== e.pointerId || !box?.width || !box.height) return;
    const clamp = (n: number, limits: readonly [number, number]) => Math.max(limits[0], Math.min(limits[1], Math.round(n)));
    onMove?.(active.slot, clamp(active.left + 100 * (e.clientX - active.x) / box.width, watermarkLimits.x),
      clamp(active.top + 100 * (e.clientY - active.y) / box.height, watermarkLimits.y));
  };
  return (
    <div ref={layer} className={`paper-watermarks${print ? " print-page-watermarks" : ""}`}>
      {marks.map((mark) => {
        const style = { left: `${mark.x}%`, top: `${mark.y}%`, width: `${mark.size}%` };
        const image = <img src={mark.url} alt="" draggable={false} style={{ opacity: mark.opacity / 100 }} />;
        return onMove ? (
          <button key={mark.slot} type="button" className="paper-watermark watermark-drag" style={style}
            aria-label={`Move ${artworkNames[mark.slot]} watermark`}
            onPointerDown={(e) => {
              if (!e.isPrimary || e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { slot: mark.slot, id: e.pointerId, x: e.clientX, y: e.clientY, left: mark.x, top: mark.y };
            }}
            onPointerMove={move} onLostPointerCapture={() => { drag.current = null; }}
            onKeyDown={(e) => {
              const x = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
              const y = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
              if (!x && !y) return;
              e.preventDefault();
              if (mark.x + x >= watermarkLimits.x[0] && mark.x + x <= watermarkLimits.x[1] &&
                  mark.y + y >= watermarkLimits.y[0] && mark.y + y <= watermarkLimits.y[1]) onMove(mark.slot, mark.x + x, mark.y + y);
            }}>{image}</button>
        ) : <div key={mark.slot} className="paper-watermark" style={style}>{image}</div>;
      })}
    </div>
  );
}
