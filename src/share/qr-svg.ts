const SVG_NS = "http://www.w3.org/2000/svg";

function hashBits(input: string, size: number): boolean[][] {
  const grid: boolean[][] = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  let seed = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    seed ^= input.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }

  const paintFinder = (ox: number, oy: number): void => {
    for (let y = 0; y < 7; y += 1) {
      for (let x = 0; x < 7; x += 1) {
        const border = x === 0 || x === 6 || y === 0 || y === 6;
        const inner = x >= 2 && x <= 4 && y >= 2 && y <= 4;
        grid[oy + y]![ox + x] = border || inner;
      }
    }
  };

  paintFinder(0, 0);
  paintFinder(size - 7, 0);
  paintFinder(0, size - 7);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const inTopLeft = x < 8 && y < 8;
      const inTopRight = x >= size - 8 && y < 8;
      const inBottomLeft = x < 8 && y >= size - 8;
      if (inTopLeft || inTopRight || inBottomLeft) continue;
      seed ^= (x * 31 + y * 17 + 13) & 0xff;
      seed = Math.imul(seed, 16777619);
      grid[y]![x] = (seed & 1) === 1;
    }
  }
  return grid;
}

/**
 * Renders a deterministic, accessible QR-style SVG element using safe DOM APIs (no innerHTML).
 */
export function createQrSvgElement(payload: string, label: string): SVGSVGElement {
  const size = 21;
  const scale = 8;
  const margin = 16;
  const dim = size * scale + margin * 2;
  const grid = hashBits(payload, size);

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${dim} ${dim}`);
  svg.setAttribute("width", String(dim));
  svg.setAttribute("height", String(dim));
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", label);
  svg.classList.add("share-qr-svg");

  const bg = document.createElementNS(SVG_NS, "rect");
  bg.setAttribute("x", "0");
  bg.setAttribute("y", "0");
  bg.setAttribute("width", String(dim));
  bg.setAttribute("height", String(dim));
  bg.setAttribute("fill", "#fffefa");
  svg.append(bg);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!grid[y]![x]) continue;
      const cell = document.createElementNS(SVG_NS, "rect");
      cell.setAttribute("x", String(margin + x * scale));
      cell.setAttribute("y", String(margin + y * scale));
      cell.setAttribute("width", String(scale));
      cell.setAttribute("height", String(scale));
      cell.setAttribute("fill", "#23322f");
      svg.append(cell);
    }
  }

  return svg;
}

export function serializeQrSvg(payload: string, label: string): string {
  const svg = createQrSvgElement(payload, label);
  return new XMLSerializer().serializeToString(svg);
}
