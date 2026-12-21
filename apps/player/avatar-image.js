/**
 * Convert a member-provided image into the same small square asset used in
 * player lists, match cards and live screens. Canvas strips source metadata
 * (including EXIF GPS) and caps storage/network cost.
 */
export async function normalizeAvatar(file) {
  if (!(file instanceof File) || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Velg et JPG-, PNG- eller WebP-bilde.");
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error("Bildet er for stort. Maksimum er 8 MB.");
  }
  let image;
  let objectUrl;
  try {
    if (typeof createImageBitmap === "function") {
      image = await createImageBitmap(file, { imageOrientation: "from-image" });
    } else {
      objectUrl = URL.createObjectURL(file);
      image = new Image();
      image.src = objectUrl;
      await image.decode();
    }
    const width = image.width || image.naturalWidth;
    const height = image.height || image.naturalHeight;
    if (!width || !height || width > 12000 || height > 12000) {
      throw new Error("Ugyldig bildestørrelse.");
    }
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 512;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Nettleseren støtter ikke bildebehandling.");
    // A centered square crop avoids distorted faces and inconsistent thumbnails.
    const side = Math.min(width, height);
    ctx.drawImage(image, (width - side) / 2, (height - side) / 2, side, side, 0, 0, 512, 512);
    let output = canvas.toDataURL("image/webp", 0.84);
    if (!output.startsWith("data:image/webp;base64,")) {
      output = canvas.toDataURL("image/jpeg", 0.84);
    }
    if (output.length > 450000) throw new Error("Det ferdige bildet er for stort. Prøv et annet bilde.");
    return output;
  } finally {
    if (typeof image?.close === "function") image.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}
