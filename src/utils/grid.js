// Classroom of the Elite (COTE) Tactical Grid Engine
// Generates a GPS-locked 6x6 coordinate grid (A1..F6) over the arena,
// supports Designated Area spots, grid cell lookup, and GeoJSON rendering.

import { offsetLatLng } from './geo.js';

const COL_LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

export function buildTacticalGrid(center, arenaRadiusM = 220, gridSize = 6) {
  const halfSpan = arenaRadiusM * 1.05;
  const cellSpan = (halfSpan * 2) / gridSize;
  const cells = [];

  for (let r = 0; r < gridSize; r++) {
    for (let c = 0; c < gridSize; c++) {
      const id = `${COL_LABELS[c]}${r + 1}`;
      const minX = -halfSpan + c * cellSpan;
      const maxX = minX + cellSpan;
      // Row 1 at North (+Y), Row 6 at South (-Y)
      const maxY = halfSpan - r * cellSpan;
      const minY = maxY - cellSpan;

      const nw = offsetLatLng(center, minX, maxY);
      const ne = offsetLatLng(center, maxX, maxY);
      const se = offsetLatLng(center, maxX, minY);
      const sw = offsetLatLng(center, minX, minY);
      const cellCenter = offsetLatLng(center, (minX + maxX) / 2, (minY + maxY) / 2);

      cells.push({
        id,
        row: r,
        col: c,
        minX,
        maxX,
        minY,
        maxY,
        center: cellCenter,
        polygon: [
          [nw[1], nw[0]],
          [ne[1], ne[0]],
          [se[1], se[0]],
          [sw[1], sw[0]],
          [nw[1], nw[0]]
        ]
      });
    }
  }

  return {
    center,
    arenaRadiusM,
    gridSize,
    halfSpan,
    cellSpan,
    cells
  };
}

export function getGridCellForPos(pos, grid) {
  if (!pos || !grid?.cells?.length) return null;
  const cosLat = Math.max(0.05, Math.cos((grid.center[0] * Math.PI) / 180));
  const dyM = (pos[0] - grid.center[0]) * 111111;
  const dxM = (pos[1] - grid.center[1]) * 111111 * cosLat;

  const col = Math.floor((dxM + grid.halfSpan) / grid.cellSpan);
  const row = Math.floor((grid.halfSpan - dyM) / grid.cellSpan);
  if (col < 0 || col >= grid.gridSize || row < 0 || row >= grid.gridSize) {
    return null;
  }
  return grid.cells[row * grid.gridSize + col] || null;
}

export function pickDesignatedGridCell(grid, phase = 0) {
  if (!grid?.cells?.length) return null;
  // Pick inner tactical cells (avoid outer corners) deterministically by phase
  const inner = grid.cells.filter((c) => c.row >= 1 && c.row <= grid.gridSize - 2 && c.col >= 1 && c.col <= grid.gridSize - 2);
  const pool = inner.length ? inner : grid.cells;
  const idx = (phase * 5 + 3) % pool.length;
  return pool[idx];
}

export function gridToGeoJSON(grid, { activeCellId = null, designatedCellId = null, decoyCellIds = [] } = {}) {
  if (!grid?.cells?.length) {
    return {
      lines: { type: 'FeatureCollection', features: [] },
      cells: { type: 'FeatureCollection', features: [] }
    };
  }

  const decoySet = new Set(decoyCellIds);
  const lineFeatures = [];
  const cellFeatures = [];

  for (let i = 0; i <= grid.gridSize; i++) {
    const x = -grid.halfSpan + i * grid.cellSpan;
    const yTop = offsetLatLng(grid.center, x, grid.halfSpan);
    const yBot = offsetLatLng(grid.center, x, -grid.halfSpan);
    lineFeatures.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[yTop[1], yTop[0]], [yBot[1], yBot[0]]] }
    });

    const y = grid.halfSpan - i * grid.cellSpan;
    const xLeft = offsetLatLng(grid.center, -grid.halfSpan, y);
    const xRight = offsetLatLng(grid.center, grid.halfSpan, y);
    lineFeatures.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: [[xLeft[1], xLeft[0]], [xRight[1], xRight[0]]] }
    });
  }

  for (const c of grid.cells) {
    let kind = 'normal';
    if (c.id === designatedCellId) kind = 'designated';
    else if (decoySet.has(c.id)) kind = 'decoy';
    else if (c.id === activeCellId) kind = 'active';

    cellFeatures.push({
      type: 'Feature',
      properties: { id: c.id, kind },
      geometry: { type: 'Polygon', coordinates: [c.polygon] }
    });
  }

  return {
    lines: { type: 'FeatureCollection', features: lineFeatures },
    cells: { type: 'FeatureCollection', features: cellFeatures }
  };
}
