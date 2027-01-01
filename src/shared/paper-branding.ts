export const logoSlots = ["left", "right"] as const;
export type LogoSlot = typeof logoSlots[number];
export type ArtworkSlot = LogoSlot | "footer";
export type LogoUrls = Record<LogoSlot, string | null>;
export const artworkSlots = [...logoSlots, "footer"] as const;
export const artworkNames = { left: "Logo 1", right: "Logo 2", footer: "India flag / footer image" };
export const artworkPositions = ["left", "centre", "right", "watermark", "footer"] as const;
export const watermarkLimits = { x: [25, 75], y: [25, 75], size: [15, 45], opacity: [5, 35] } as const;
export const watermarkDefaults = { x: 50, y: 50, size: 35, opacity: 15 };
export type ArtworkSettings = Partial<Record<ArtworkSlot, Partial<typeof watermarkDefaults> & {
  enabled?: boolean;
  position?: typeof artworkPositions[number];
}>>;
export type PaperWatermark = typeof watermarkDefaults & { url: string; slot: ArtworkSlot };

export const yuvaArtwork = {
  left: "/images/yuva-brigade-paper-kannada-mark.png",
  right: "/images/yuva-brigade-paper-wordmark.png",
  footer: "/images/yuva-brigade-paper-footer.png",
};

export const yuvaLetterhead = {
  columns: [48, 32, 20],
  logoWidth: 0.9,
  footerAspect: 455 / 1488,
  /** Gap between the bottom edge of the page and the footer artwork in the PDF, in points. */
  footerInset: 14,
};

/**
 * Space, in points above the bottom margin, that answer lines must leave free so they stop above the footer
 * artwork. The PDF draws the artwork as wide as the content, at its aspect ratio, footerInset above the page edge.
 */
export function footerArtworkReserve(pageWidth: number, margin: number): number {
  const artworkHeight = (pageWidth - margin * 2) * yuvaLetterhead.footerAspect;
  return Math.max(90, Math.ceil(artworkHeight + yuvaLetterhead.footerInset + 8 - margin));
}

export function paperBranding({ logoUrls, footerArtworkUrl, settings }: {
  logoUrls: LogoUrls;
  footerArtworkUrl: string | null;
  settings: { logoLeftPosition: string; logoRightPosition: string; logoScale?: number; letterhead: string; artwork?: ArtworkSettings };
}) {
  const flagUrl = footerArtworkUrl ?? (settings.letterhead === "yuva-brigade" ? yuvaArtwork.footer : undefined);
  const logos: { url: string; position: string }[] = [];
  const watermarks: PaperWatermark[] = [];
  let footerArtwork: string | undefined;
  for (const slot of artworkSlots) {
    const url = slot === "footer" ? flagUrl : logoUrls[slot];
    const config = settings.artwork?.[slot];
    if (!url || config?.enabled === false) continue;
    const position = config?.position ?? (slot === "footer" ? "footer" : slot === "left" ? settings.logoLeftPosition : settings.logoRightPosition);
    if (position === "watermark") watermarks.push({
      url, slot, x: config?.x ?? watermarkDefaults.x, y: config?.y ?? watermarkDefaults.y,
      size: config?.size ?? watermarkDefaults.size, opacity: config?.opacity ?? watermarkDefaults.opacity,
    });
    else if (position === "footer") footerArtwork = url;
    else logos.push({ url, position });
  }
  return {
    logos, watermarks,
    logoScale: settings.logoScale,
    letterhead: settings.letterhead,
    footerArtwork,
  };
}
