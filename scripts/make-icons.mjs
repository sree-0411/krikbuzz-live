// Draws the app icons (a yellow cricket ball on navy) as PNG files, with no image library.
// Run once with `node scripts/make-icons.mjs`; the PNGs it writes are committed in public/icons/.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";

const NAVY = [13, 21, 39];
const YELLOW = [255, 196, 0];
const SEAM = [255, 255, 255];

// CRC32, needed by every PNG chunk
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

// The colour of one point of the picture; coordinates run from -1 to 1 across the icon.
// `ballSize` is the ball's radius: smaller for "maskable" icons, which phones crop to a circle.
function colourAt(x, y, ballSize) {
  const r = Math.hypot(x, y) / ballSize;
  if (r > 1) return NAVY;
  // a cricket ball's seam: two close parallel lines across the middle, gently curved
  const u = x / ballSize;
  const v = y / ballSize;
  const bend = 0.18 * (1 - v * v); // the seam bows slightly, as on a ball seen at an angle
  if (Math.abs(Math.abs(u - bend) - 0.09) < 0.032) return SEAM;
  return YELLOW;
}

function png(size, ballSize) {
  const SAMPLES = 4; // 4x4 samples per pixel smooth the edges
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 3); // first byte: filter type 0
    for (let px = 0; px < size; px++) {
      const sum = [0, 0, 0];
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const x = ((px + (sx + 0.5) / SAMPLES) / size) * 2 - 1;
          const y = ((py + (sy + 0.5) / SAMPLES) / size) * 2 - 1;
          const c = colourAt(x, y, ballSize);
          for (let i = 0; i < 3; i++) sum[i] += c[i];
        }
      }
      for (let i = 0; i < 3; i++) row[1 + px * 3 + i] = Math.round(sum[i] / (SAMPLES * SAMPLES));
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

mkdirSync("public/icons", { recursive: true });
writeFileSync("public/icons/icon-192.png", png(192, 0.72));
writeFileSync("public/icons/icon-512.png", png(512, 0.72));
writeFileSync("public/icons/icon-maskable-512.png", png(512, 0.56));
writeFileSync("public/icons/apple-touch-icon.png", png(180, 0.66));
console.log("Wrote the icons in public/icons/");
