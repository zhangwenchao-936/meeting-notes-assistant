// Rasterize the four rounded bars from web/style.css into Windows BGRA icon frames.
import fs from 'node:fs';

const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const green = [8, 102, 87], white = [234, 255, 245];
const heights = [10, 19, 15, 10];

function rounded(x, y, cx, cy, width, height, radius) {
  const dx = Math.max(Math.abs(x - cx) - width / 2 + radius, 0);
  const dy = Math.max(Math.abs(y - cy) - height / 2 + radius, 0);
  return dx * dx + dy * dy <= radius * radius;
}

function frame(size) {
  const maskStride = Math.ceil(size / 32) * 4;
  const pixels = size * size * 4;
  const data = Buffer.alloc(40 + pixels + maskStride * size);
  data.writeUInt32LE(40, 0);
  data.writeInt32LE(size, 4);
  data.writeInt32LE(size * 2, 8);
  data.writeUInt16LE(1, 12);
  data.writeUInt16LE(32, 14);
  data.writeUInt32LE(pixels, 20);
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      let covered = 0, ink = 0;
      for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
        const x = (col + (i + 0.5) / 4) * 31 / size;
        const y = (row + (j + 0.5) / 4) * 31 / size;
        if (!rounded(x, y, 15.5, 15.5, 31, 31, 8)) continue;
        covered++;
        if (heights.some((h, n) => rounded(x, y, 8 + 5 * n, 15.5, 3, h, 1.5))) ink++;
      }
      const bottom = size - row - 1, pos = 40 + (bottom * size + col) * 4;
      if (covered) {
        for (let c = 0; c < 3; c++) data[pos + 2 - c] = Math.round(green[c] + (white[c] - green[c]) * ink / covered);
        data[pos + 3] = Math.round(255 * covered / 16);
      } else {
        data[40 + pixels + bottom * maskStride + (col >> 3)] |= 128 >> (col % 8);
      }
    }
  }
  return data;
}

const table = Buffer.alloc(6 + 16 * sizes.length);
table.writeUInt16LE(1, 2);
table.writeUInt16LE(sizes.length, 4);
const frames = sizes.map(frame);
let offset = table.length;
sizes.forEach((size, i) => {
  const entry = 6 + 16 * i;
  table[entry] = table[entry + 1] = size % 256;
  table.writeUInt16LE(1, entry + 4);
  table.writeUInt16LE(32, entry + 6);
  table.writeUInt32LE(frames[i].length, entry + 8);
  table.writeUInt32LE(offset, entry + 12);
  offset += frames[i].length;
});
fs.writeFileSync(new URL('../desktop/meeting.ico', import.meta.url), Buffer.concat([table, ...frames]));
