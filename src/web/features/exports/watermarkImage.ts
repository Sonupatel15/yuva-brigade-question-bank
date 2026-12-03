import type { PaperWatermark } from "../../../shared/paper-branding";

export async function watermarkImage(mark: PaperWatermark) {
  const response = await fetch(mark.url, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`Could not load a watermark image (HTTP ${response.status}).`);
  const image = await createImageBitmap(await response.blob());
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 768;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not prepare the watermark image.");
    const scale = canvas.width / Math.max(image.width, image.height);
    const width = image.width * scale, height = image.height * scale;
    ctx.globalAlpha = mark.opacity / 100;
    ctx.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    return canvas.toDataURL("image/png");
  } finally {
    image.close();
  }
}
