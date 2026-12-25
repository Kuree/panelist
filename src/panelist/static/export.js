import { W, H } from './model.js';
import { pageSVG, vectorSVG, source } from './render.js';
import { outputScale, pageCrops } from './crop.js';

function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name.replace(/[\\/:*?"<>|]/g, '-');
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
async function asData(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) throw Error('Cannot read ' + path);
  const file = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
async function embed(svg) {
  const fonts = await Promise.all(
    ['Comic', 'Bangers', 'Inter']
      .filter((name) => svg.includes('font-family="' + name + ','))
      .map(async (name) => {
        const url = await asData('/static/fonts/' + name.toLowerCase() + '.woff2');
        return `@font-face{font-family:${name};src:url("${url}") format("woff2")}`;
      })
  );
  svg = svg.replace('>', '><style>' + fonts.join('') + '</style>');
  return new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
}
export async function exportPage(page, assets) {
  const crops = pageCrops(page, assets);
  // Process a single layer at a time to bound memory for large source images.
  for (const crop of crops.values()) {
    const { asset, spec, whole } = crop;
    crop.url = whole
      ? await asData(source(asset))
      : await asData('/api/crop/' + asset.id, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(spec),
        });
  }
  const markup = pageSVG(page, assets, 'panel', false, crops).replace(
    '<svg ',
    `<svg width="${W * outputScale}" height="${H * outputScale}" `
  );
  return embed(markup);
}
export async function downloadElement(layer) {
  download(await embed(vectorSVG(layer)), layer.kind + '.svg');
}
async function raster(blob, pdf) {
  const img = new Image(),
    canvas = document.createElement('canvas');
  img.src = URL.createObjectURL(blob);
  try {
    await img.decode();
    canvas.width = W * outputScale;
    canvas.height = H * outputScale;
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((ok, fail) =>
      canvas.toBlob((b) => (b ? ok(b) : fail(Error('Render failed'))), pdf ? 'image/jpeg' : 'image/png', 0.96)
    );
  } finally {
    URL.revokeObjectURL(img.src);
  }
}
// A CBZ is a ZIP of sequentially named images. PNG is already compressed.
const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let n = 0; n < 8; n++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1;
  return i;
});
function zipHeader(length, fields) {
  const bytes = new Uint8Array(length),
    view = new DataView(bytes.buffer);
  for (const [offset, size, value] of fields) view['setUint' + size](offset, value, true);
  return bytes;
}
async function cbz(images) {
  const files = [],
    directory = [];
  let offset = 0,
    dirLength = 0;
  for (const [n, file] of images.entries()) {
    const name = new TextEncoder().encode(String(n + 1).padStart(4, '0') + '.png');
    let crc = 0xffffffff;
    for (const b of new Uint8Array(await file.arrayBuffer())) crc = (crc >>> 8) ^ crcTable[(crc ^ b) & 255];
    const common = [
      [4, 16, 20],
      [12, 16, 33],
      [14, 32, ~crc],
      [18, 32, file.size],
      [22, 32, file.size],
      [26, 16, name.length],
    ];
    files.push(zipHeader(30, [[0, 32, 0x04034b50], ...common]), name, file);
    directory.push(
      zipHeader(46, [
        [0, 32, 0x02014b50],
        [4, 16, 20],
        ...common.map(([p, s, v]) => [p + 2, s, v]),
        [42, 32, offset],
      ]),
      name
    );
    offset += 30 + name.length + file.size;
    dirLength += 46 + name.length;
  }
  if (offset + dirLength >= 2 ** 32 || images.length > 65535) throw Error('Issue too large for ZIP32');
  const end = zipHeader(22, [
    [0, 32, 0x06054b50],
    [8, 16, images.length],
    [10, 16, images.length],
    [12, 32, dirLength],
    [16, 32, offset],
  ]);
  return new Blob([...files, ...directory, end], { type: 'application/vnd.comicbook+zip' });
}
export async function downloadComic(issue, assets, title, format) {
  const output = [];
  const name = title + ' - ' + issue.name;
  const pdf = format === 'pdf' || format === 'pagePdf';
  const number = issue.pages[issue.current].cover
    ? 'Cover'
    : 'Page ' + (issue.current + (issue.pages[0].cover ? 0 : 1));
  const single = name + ' - ' + number;
  for (const [i, page] of issue.pages.entries()) {
    if (!['cbz', 'pdf'].includes(format) && i !== issue.current) continue;
    const blob = await exportPage(page, assets);
    if (format === 'svg') return download(blob, single + '.svg');
    output.push(await raster(blob, pdf));
  }
  if (pdf) {
    const body = new FormData();
    const filename = format === 'pagePdf' ? single : name;
    body.append('title', filename);
    output.forEach((page, i) => body.append('page', page, i + '.jpg'));
    const res = await fetch('/api/pdf', { method: 'POST', body });
    if (!res.ok) throw Error('PDF export failed (' + res.status + ')');
    return download(await res.blob(), filename + '.pdf');
  }
  if (format === 'cbz') download(await cbz(output), name + '.cbz');
  else download(output[0], single + '.png');
}
