// Renders icons/apple-touch-icon.png (180x180, opaque RGB) from icons/companion-icon.svg.
//
// Dependency-free and byte-deterministic: the same SVG always produces the same PNG on any
// machine and Node version (stored deflate blocks, own CRC-32/Adler-32, fixed supersampling).
// Only the SVG subset the launcher icon uses is supported (rect, path with M/m/L/l/H/h/V/v/Z,
// circle with fill/stroke). Anything else fails loudly, so a redesigned SVG cannot leave a
// stale PNG behind: `npm run build:offline` re-renders it and `npm run check:offline`
// re-renders and byte-compares.
//
// The rounded corner (rx) of the background rect is intentionally ignored: iOS applies its
// own mask, and an apple-touch-icon must be fully opaque.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(scriptPath), '..');
export const TOUCH_ICON_SOURCE = 'icons/companion-icon.svg';
export const TOUCH_ICON_OUTPUT = 'icons/apple-touch-icon.png';
const SIZE = 180;
const SUPERSAMPLE = 8;

function parseColor(value, where) {
  const match = /^#([0-9a-f]{6})$/i.exec(value || '');
  if (!match) throw new Error(`touch icon: unsupported color "${value}" in ${where}`);
  const n = Number.parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function attributes(tag) {
  const result = {};
  for (const match of tag.matchAll(/([a-zA-Z:-]+)="([^"]*)"/g)) result[match[1]] = match[2];
  return result;
}

function parsePath(d) {
  const tokens = d.match(/[MmLlHhVvZz]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) || [];
  if (tokens.join('').replace(/[\s,]/g, '').length !== d.replace(/[\s,]/g, '').length) {
    throw new Error(`touch icon: unsupported path data "${d}"`);
  }
  const polygons = [];
  let current = null;
  let x = 0;
  let y = 0;
  let command = '';
  let i = 0;
  const num = () => {
    const value = Number(tokens[i++]);
    if (!Number.isFinite(value)) throw new Error(`touch icon: bad number in path "${d}"`);
    return value;
  };
  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i])) command = tokens[i++];
    switch (command) {
      case 'M': case 'm': {
        const nx = num(); const ny = num();
        x = command === 'm' ? x + nx : nx; y = command === 'm' ? y + ny : ny;
        current = [[x, y]];
        polygons.push(current);
        command = command === 'm' ? 'l' : 'L';
        break;
      }
      case 'L': case 'l': {
        const nx = num(); const ny = num();
        x = command === 'l' ? x + nx : nx; y = command === 'l' ? y + ny : ny;
        current.push([x, y]);
        break;
      }
      case 'H': case 'h': { const nx = num(); x = command === 'h' ? x + nx : nx; current.push([x, y]); break; }
      case 'V': case 'v': { const ny = num(); y = command === 'v' ? y + ny : ny; current.push([x, y]); break; }
      case 'Z': case 'z': {
        if (current?.length) [x, y] = current[0];
        command = '';
        break;
      }
      default:
        throw new Error(`touch icon: unsupported path command "${command || tokens[i]}"`);
    }
  }
  return polygons;
}

function insidePolygons(px, py, polygons) {
  // Non-zero winding rule (SVG default fill-rule).
  let winding = 0;
  for (const points of polygons) {
    for (let k = 0, j = points.length - 1; k < points.length; j = k++) {
      const [x1, y1] = points[j];
      const [x2, y2] = points[k];
      if (y1 <= py) {
        if (y2 > py && (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) > 0) winding += 1;
      } else if (y2 <= py && (x2 - x1) * (py - y1) - (px - x1) * (y2 - y1) < 0) {
        winding -= 1;
      }
    }
  }
  return winding !== 0;
}

export function parseIconSvg(svg) {
  const root = /<svg\b[^>]*>/.exec(svg);
  if (!root) throw new Error('touch icon: no <svg> element');
  const viewBox = (attributes(root[0]).viewBox || '').trim().split(/[\s,]+/).map(Number);
  if (viewBox.length !== 4 || viewBox[0] !== 0 || viewBox[1] !== 0 || viewBox[2] !== viewBox[3]) {
    throw new Error('touch icon: viewBox must be a square starting at 0 0');
  }
  const body = svg.slice(root.index + root[0].length, svg.lastIndexOf('</svg>'));
  const withoutTitle = body.replace(/<title\b[^>]*>[^<]*<\/title>/g, '');
  const shapes = [];
  for (const match of withoutTitle.matchAll(/<([a-zA-Z]+)\b[^>]*\/>|<[^>]*>/g)) {
    const tag = match[0];
    const name = match[1];
    if (!name) throw new Error(`touch icon: unsupported markup "${tag}"`);
    const a = attributes(tag);
    for (const key of Object.keys(a)) {
      if (!['x', 'y', 'width', 'height', 'rx', 'fill', 'd', 'cx', 'cy', 'r', 'stroke', 'stroke-width'].includes(key)) {
        throw new Error(`touch icon: unsupported attribute "${key}" on <${name}>`);
      }
    }
    if (name === 'rect') {
      if (Number(a.x || 0) !== 0 || Number(a.y || 0) !== 0 || Number(a.width) !== viewBox[2] || Number(a.height) !== viewBox[3]) {
        throw new Error('touch icon: only a full-size background rect is supported');
      }
      shapes.push({ type: 'background', fill: parseColor(a.fill, '<rect>') });
    } else if (name === 'path') {
      if (a.stroke) throw new Error('touch icon: stroked paths are not supported');
      shapes.push({ type: 'polygons', polygons: parsePath(a.d || ''), fill: parseColor(a.fill, '<path>') });
    } else if (name === 'circle') {
      shapes.push({
        type: 'circle', cx: Number(a.cx), cy: Number(a.cy), r: Number(a.r),
        fill: a.fill ? parseColor(a.fill, '<circle>') : null,
        stroke: a.stroke ? parseColor(a.stroke, '<circle>') : null,
        strokeWidth: Number(a['stroke-width'] || 1)
      });
    } else {
      throw new Error(`touch icon: unsupported element <${name}>`);
    }
  }
  const remainder = withoutTitle.replace(/<[^>]*>/g, '').trim();
  if (remainder) throw new Error('touch icon: unexpected text content in SVG');
  if (shapes[0]?.type !== 'background') throw new Error('touch icon: first shape must be the opaque background rect');
  return { size: viewBox[2], shapes };
}

function sampleColor(shapes, x, y) {
  let color = shapes[0].fill;
  for (const shape of shapes) {
    if (shape.type === 'background') color = shape.fill;
    else if (shape.type === 'polygons') {
      if (insidePolygons(x, y, shape.polygons)) color = shape.fill;
    } else {
      const distance = Math.hypot(x - shape.cx, y - shape.cy);
      if (shape.fill && distance <= shape.r) color = shape.fill;
      if (shape.stroke && Math.abs(distance - shape.r) <= shape.strokeWidth / 2) color = shape.stroke;
    }
  }
  return color;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes) {
  let a = 1;
  let b = 0;
  for (const byte of bytes) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  return ((b << 16) | a) >>> 0;
}

function storedZlib(raw) {
  const parts = [Buffer.from([0x78, 0x01])];
  for (let offset = 0; offset < raw.length || offset === 0; offset += 65535) {
    const block = raw.subarray(offset, Math.min(raw.length, offset + 65535));
    const final = offset + 65535 >= raw.length ? 1 : 0;
    const header = Buffer.alloc(5);
    header[0] = final;
    header.writeUInt16LE(block.length, 1);
    header.writeUInt16LE(block.length ^ 0xffff, 3);
    parts.push(header, block);
    if (final) break;
  }
  const trailer = Buffer.alloc(4);
  trailer.writeUInt32BE(adler32(raw));
  parts.push(trailer);
  return Buffer.concat(parts);
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

export function renderTouchIconPng(svg, size = SIZE) {
  const { size: viewSize, shapes } = parseIconSvg(svg);
  const scale = viewSize / size;
  const rowBytes = size * 3 + 1;
  const raw = Buffer.alloc(rowBytes * size);
  const samples = SUPERSAMPLE * SUPERSAMPLE;
  for (let py = 0; py < size; py += 1) {
    raw[py * rowBytes] = 0;
    for (let px = 0; px < size; px += 1) {
      let r = 0; let g = 0; let b = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const x = (px + (sx + 0.5) / SUPERSAMPLE) * scale;
          const y = (py + (sy + 0.5) / SUPERSAMPLE) * scale;
          const [cr, cg, cb] = sampleColor(shapes, x, y);
          r += cr; g += cg; b += cb;
        }
      }
      const offset = py * rowBytes + 1 + px * 3;
      raw[offset] = Math.round(r / samples);
      raw[offset + 1] = Math.round(g / samples);
      raw[offset + 2] = Math.round(b / samples);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', storedZlib(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

export async function renderTouchIconFromRepo(root = repoRoot) {
  return renderTouchIconPng(await readFile(resolve(root, TOUCH_ICON_SOURCE), 'utf8'));
}

export async function writeTouchIcon(root = repoRoot) {
  const png = await renderTouchIconFromRepo(root);
  await writeFile(resolve(root, TOUCH_ICON_OUTPUT), png);
  return png;
}

export async function touchIconIsCurrent(root = repoRoot) {
  const [expected, actual] = await Promise.all([renderTouchIconFromRepo(root), readFile(resolve(root, TOUCH_ICON_OUTPUT))]);
  return expected.equals(actual);
}

if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  const check = process.argv.includes('--check');
  (check ? touchIconIsCurrent() : writeTouchIcon().then(() => true)).then(ok => {
    if (!ok) {
      console.error(`${TOUCH_ICON_OUTPUT} is stale: run npm run build:offline`);
      process.exitCode = 1;
    } else {
      console.log(check ? 'touch_icon_check=pass' : `touch_icon_build=pass ${TOUCH_ICON_OUTPUT}`);
    }
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
