/*
Simulador Agroflorestal Regenera (SAR)
Copyright (C) 2026  Lucas Marques and Regenera Mata Atlântica

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

You should have received a copy of the GNU General Public License
along with this program. If not, see <https://www.gnu.org/licenses>.
*/

import { Button, Tooltip } from "@mantine/core";
import { IconFileTypePdf } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import area from "@turf/area";
import { polygon } from "@turf/helpers";
import { Polygon, Position } from "geojson";
import { useState } from "react";
import { Cropping, CroppingPatternReadData, getCroppingPattern } from "../../apis/agroforestry";
import { getPlantTraitValueList } from "../../apis/catalog";
import { showError, showSuccess } from "../common/notifications";
import { useProject } from "../../hooks/useProject";
import {
  getBBox,
  latLngCentroid,
  latLngToMeters,
  metersToLatLng,
  positionToLatLng,
  DEG2RAD,
} from "../../utils/agroforestry";
import { computeCroppingLayers } from "./CroppingLayers";
import regeneraLogo from "/logo-lg-2.png";
import { unaccent } from "../../utils/common";
import { ContentNode, TDocumentDefinitions } from "pdfmake/build/pdfmake";
import { formatLengthM, RenderedRow, renderRows, spacingArrowEdges } from "./PatternPreviewPanel";
import { LatLng } from "leaflet";
import proj4 from "proj4";

/** Width, in pixels, of the satellite picture of the field layout. */
const CROP_IMAGE_WIDTH_PX = 1600;

/** Empty space left around the field in the satellite picture. */
const CROP_IMAGE_MARGIN = 1.15;

// ---------------------------------------------------------------------------
// UTM (SIRGAS 2000)
// ---------------------------------------------------------------------------

export interface UtmCoordinates {
  easting: number;
  northing: number;
  zone: number;
  epsg: number;
}

/** SIRGAS 2000 UTM zones (EPSG 31978-31985) cover the Brazilian territory. */
const SIRGAS2000_UTM_MIN_ZONE = 10;
const SIRGAS2000_UTM_MAX_ZONE = 25;
/** EPSG code of a SIRGAS 2000 UTM zone equals this base plus the zone number. */
const SIRGAS2000_UTM_EPSG_BASE = 31960;

function sirgas2000UtmProjection(zone: number): string {
  return `+proj=utm +zone=${zone} +south +ellps=GRS80 +units=m +no_defs`;
}

/**
 * Converts a WGS84 coordinate into the SIRGAS 2000 UTM zone that contains it.
 * The zone is derived from the longitude and clamped to the zones that exist
 * for the SIRGAS 2000 datum (10S to 25S). An explicit `zone` may be given so
 * that every vertex of an area is projected into the very same zone.
 */
export function latLngToUtm(lat: number, lng: number, zone?: number): UtmCoordinates {
  const utmZone = Math.min(
    Math.max(
      zone ?? Math.floor((lng + 180) / 6) + 1,
      SIRGAS2000_UTM_MIN_ZONE
    ),
    SIRGAS2000_UTM_MAX_ZONE
  );

  const [easting, northing] = proj4(
    "EPSG:4326",
    sirgas2000UtmProjection(utmZone),
    [lng, lat]
  );

  return {
    easting,
    northing,
    zone: utmZone,
    epsg: SIRGAS2000_UTM_EPSG_BASE + utmZone,
  };
}

// ---------------------------------------------------------------------------
// Web Mercator / static map imagery
// ---------------------------------------------------------------------------

/**
 * A viewport of the Web Mercator projection: where a picture is centred, at
 * which zoom its tiles were fetched and how its pixels relate to the mercator
 * units of the tile grid.
 */
export interface MapViewport {
  center: { lat: number; lng: number };
  /** Zoom of the tiles the picture was built from. */
  zoom: number;
  widthPx: number;
  heightPx: number;
  /** Picture pixels per mercator unit — the picture is a crop of the tile grid. */
  scale: number;
}

/** Ground resolution of the Web Mercator projection at zoom 0, in metres/pixel. */
const MERCATOR_RESOLUTION_M = 156543.03392;

/** Mercator units covered by one MapTiler tile — its image is twice that wide. */
const MAP_TILE_UNITS = 256;

/** Deepest zoom the MapTiler satellite tiles are served at. */
const MAP_TILE_MAX_ZOOM = 22;

/** Attribution printed under the field layout when the style metadata is unavailable. */
const MAP_DEFAULT_ATTRIBUTION = "© MapTiler © OpenStreetMap contributors";

export function mercatorX(lng: number, zoom: number): number {
  return (lng + 180) / 360 * 256 * Math.pow(2, zoom);
}

export function mercatorY(lat: number, zoom: number): number {
  const phi = lat * DEG2RAD;

  return (1 - Math.log(Math.tan(phi) + 1 / Math.cos(phi)) / Math.PI) / 2 * 256 * Math.pow(2, zoom);
}

/**
 * Projects a coordinate into the pixel grid of a Web Mercator image centred
 * on `viewport.center` — the very same projection used by the MapTiler
 * imagery, so vector overlays land exactly on the satellite picture.
 */
export function latLngToMercatorPixel(lat: number, lng: number, viewport: MapViewport): Position {
  const centerX = mercatorX(viewport.center.lng, viewport.zoom);
  const centerY = mercatorY(viewport.center.lat, viewport.zoom);

  return [
    viewport.widthPx / 2 + (mercatorX(lng, viewport.zoom) - centerX) * viewport.scale,
    viewport.heightPx / 2 + (mercatorY(lat, viewport.zoom) - centerY) * viewport.scale,
  ];
}

/** Ground resolution (metres per mercator unit) at a given latitude and zoom. */
export function metersPerPixel(lat: number, zoom: number): number {
  return MERCATOR_RESOLUTION_M * Math.cos(lat * DEG2RAD) / Math.pow(2, zoom);
}

/** Ground resolution of a picture, in metres per pixel. */
export function viewportMetersPerPixel(viewport: MapViewport): number {
  return metersPerPixel(viewport.center.lat, viewport.zoom) / viewport.scale;
}

export interface MapPictureParams {
  /** Centre of the picture. */
  center: { lat: number; lng: number };
  /** Ground coverage of the picture, in metres. */
  widthM: number;
  heightM: number;
  /** Width of the picture, in pixels — its height follows the coverage's aspect. */
  widthPx: number;
  /** MapTiler style id — `hybrid` is satellite imagery with labels. */
  style?: string;
}

export interface MapPicture {
  /** The satellite picture as a JPEG data URL — null when the imagery is unavailable. */
  dataUrl: string | null;
  /** The viewport the picture was built for, used to draw the overlay over it. */
  viewport: MapViewport;
}

/**
 * Builds the viewport of a satellite picture of an area: the zoom of the
 * tiles to fetch, the size of the picture and how its pixels map onto the
 * mercator grid.
 */
export function mapPictureViewport(params: MapPictureParams): MapViewport {
  // The tiles have to be at least as detailed as the picture — their image is
  // twice as wide as the mercator unit it covers.
  const resolution = params.widthM / params.widthPx;
  const zoom = Math.min(Math.max(
    Math.ceil(Math.log2(
      MERCATOR_RESOLUTION_M * Math.cos(params.center.lat * DEG2RAD) / (2 * resolution)
    )),
    1
  ), MAP_TILE_MAX_ZOOM);

  const unitsPerMetre = 1 / metersPerPixel(params.center.lat, zoom);
  const widthUnits = params.widthM * unitsPerMetre;
  const heightUnits = params.heightM * unitsPerMetre;

  let widthPx = params.widthPx;
  let heightPx = Math.round(widthPx * heightUnits / widthUnits);

  // A very elongated area would give a picture too tall to be handled.
  const maxHeightPx = 2000;
  if (heightPx > maxHeightPx) {
    heightPx = maxHeightPx;
    widthPx = Math.round(heightPx * widthUnits / heightUnits);
  }

  return {
    center: params.center,
    zoom,
    widthPx,
    heightPx,
    scale: widthPx / widthUnits,
  };
}

export interface MapStyleInfo {
  attribution: string;
  maxzoom: number;
}

function maptilerApiKey(): string | undefined {
  return import.meta.env.VITE_MAPTILER_API_KEY;
}

/**
 * Fetches the satellite picture of an area from the MapTiler raster tiles and
 * stitches them into a single image. The picture is `null` whenever the
 * imagery is unavailable (offline, missing key, CORS) — the caller must be
 * able to draw the vector overlay without it.
 */
export async function fetchMapPicture(params: MapPictureParams): Promise<MapPicture> {
  const viewport = mapPictureViewport(params);

  return {
    dataUrl: await stitchMapTiles(viewport, params.style ?? "hybrid"),
    viewport,
  };
}

/**
 * Downloads the tiles covering a picture and draws them on a canvas, at the
 * very position they have in the mercator grid.
 */
async function stitchMapTiles(viewport: MapViewport, style: string): Promise<string | null> {
  const apiKey = maptilerApiKey();
  if (!apiKey) return null;

  const originX = mercatorX(viewport.center.lng, viewport.zoom) - viewport.widthPx / viewport.scale / 2;
  const originY = mercatorY(viewport.center.lat, viewport.zoom) - viewport.heightPx / viewport.scale / 2;

  const firstTileX = Math.floor(originX / MAP_TILE_UNITS);
  const lastTileX = Math.floor((originX + viewport.widthPx / viewport.scale) / MAP_TILE_UNITS);
  const firstTileY = Math.floor(originY / MAP_TILE_UNITS);
  const lastTileY = Math.floor((originY + viewport.heightPx / viewport.scale) / MAP_TILE_UNITS);

  const requests: Promise<{ tileX: number; tileY: number; bitmap: ImageBitmap } | null>[] = [];

  for (let tileY = firstTileY; tileY <= lastTileY; tileY++) {
    for (let tileX = firstTileX; tileX <= lastTileX; tileX++) {
      requests.push(
        fetchMapTile(tileX, tileY, viewport.zoom, style)
          .then(bitmap => bitmap ? { tileX, tileY, bitmap } : null)
      );
    }
  }

  const tiles = await Promise.all(requests);

  // A missing tile would leave a hole in the picture — the field layout is drawn
  // without imagery instead.
  if (tiles.some(tile => !tile)) return null;

  const canvas = document.createElement("canvas");
  canvas.width = viewport.widthPx;
  canvas.height = viewport.heightPx;

  const context = canvas.getContext("2d");
  if (!context) return null;

  for (const tile of tiles) {
    if (!tile) continue;

    context.drawImage(
      tile.bitmap,
      (tile.tileX * MAP_TILE_UNITS - originX) * viewport.scale,
      (tile.tileY * MAP_TILE_UNITS - originY) * viewport.scale,
      MAP_TILE_UNITS * viewport.scale,
      MAP_TILE_UNITS * viewport.scale
    );
  }

  try {
    return canvas.toDataURL("image/jpeg", 0.85);
  } catch {
    return null;
  }
}

/** Downloads a single raster tile of a MapTiler style. */
async function fetchMapTile(
  tileX: number,
  tileY: number,
  zoom: number,
  style: string,
): Promise<ImageBitmap | null> {
  const apiKey = maptilerApiKey();
  if (!apiKey) return null;

  const url = `https://api.maptiler.com/maps/${style}/${zoom}/${tileX}/${tileY}.png?key=${apiKey}`;

  try {
    const response = await fetch(url);
    if (!response.ok) return null;

    return await createImageBitmap(await response.blob());
  } catch {
    return null;
  }
}

/**
 * Fetches the metadata of a MapTiler style — the imagery attribution printed
 * under the field layout and the deepest zoom its tiles are served at.
 */
export async function fetchMapStyleInfo(style: string = "hybrid"): Promise<MapStyleInfo | null> {
  const apiKey = maptilerApiKey();
  if (!apiKey) return null;

  try {
    const styleResponse = await fetch(
      `https://api.maptiler.com/maps/${style}/style.json?key=${apiKey}`
    );
    if (!styleResponse.ok) return null;

    const styleJson = await styleResponse.json();
    const sources = (styleJson.sources ?? {}) as Record<string, { type?: string; url?: string }>;
    const rasterSource = Object.values(sources).find(source => source.type === "raster");

    // The attribution and the deepest zoom live in the tile metadata of the
    // raster source, not in the style itself.
    if (!rasterSource?.url) {
      return { attribution: MAP_DEFAULT_ATTRIBUTION, maxzoom: MAP_TILE_MAX_ZOOM };
    }

    const tileJsonResponse = await fetch(rasterSource.url);
    if (!tileJsonResponse.ok) {
      return { attribution: MAP_DEFAULT_ATTRIBUTION, maxzoom: MAP_TILE_MAX_ZOOM };
    }

    const tileJson = await tileJsonResponse.json();

    return {
      attribution: stripHtmlTags(tileJson.attribution ?? MAP_DEFAULT_ATTRIBUTION),
      maxzoom: tileJson.maxzoom ?? MAP_TILE_MAX_ZOOM,
    };
  } catch {
    return null;
  }
}

/** Turns the HTML attribution of the tile metadata into plain text. */
function stripHtmlTags(text: string): string {
  return text
    .replace(/<[^>]*>/g, "")
    .replace(/&copy;/g, "©")
    .replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------
// SVG drawings
// ---------------------------------------------------------------------------

const SVG_FONT_FAMILY = "Helvetica, Arial, sans-serif";

/** Mantine palette equivalents of the CSS variables used by the Leaflet preview. */
const SVG_TEXT_COLOR = "#343a40";
const SVG_TEXT_REP_COLOR = "#868e96";
const SVG_SPACING_COLOR = "#495057";

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function svgText(
  text: string,
  x: number,
  y: number,
  options: { size?: number; color?: string; anchor?: string; weight?: string } = {},
): string {
  const size = options.size ?? 12;
  const color = options.color ?? SVG_TEXT_COLOR;
  const anchor = options.anchor ?? "middle";
  const weight = options.weight ?? "normal";

  return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="${SVG_FONT_FAMILY}" `
    + `font-size="${size}" fill="${color}" text-anchor="${anchor}" font-weight="${weight}">`
    + `${escapeXml(text)}</text>`;
}

export interface FieldLayoutLegendItem {
  label: string;
  color: string;
}

export interface FieldLayoutRow {
  coords: [LatLng, LatLng];
  color: string;
}

export interface FieldLayoutCrop {
  coords: LatLng;
  color: string;
  name: string;
}

export interface FieldLayoutSvgParams {
  /** Field outline as a GeoJSON ring ([lng, lat] pairs). */
  polygon: Position[];
  rows: FieldLayoutRow[];
  crops: FieldLayoutCrop[];
  legend: FieldLayoutLegendItem[];
  viewport: MapViewport;
  /** Satellite picture of the area, as a data URL. */
  background?: string | null;
}

/**
 * Draws the spatial layout of the SAF (item 3.2.2 of ANEXO II): the field
 * outline, the planting rows, the crop markers, a legend, a north arrow and a
 * scale bar — all projected with Web Mercator so the drawing matches the
 * satellite picture it is laid over.
 */
export function buildFieldLayoutSvg(params: FieldLayoutSvgParams): string {
  const { polygon, rows, crops, legend, viewport, background } = params;
  const width = viewport.widthPx;
  const height = viewport.heightPx;

  const toPixel = (lat: number, lng: number) => latLngToMercatorPixel(lat, lng, viewport);

  const polygonPoints = polygon
    .map(([lng, lat]) => {
      const [x, y] = toPixel(lat, lng);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const rowPaths = rows.map(row => {
    const [x1, y1] = toPixel(row.coords[0].lat, row.coords[0].lng);
    const [x2, y2] = toPixel(row.coords[1].lat, row.coords[1].lng);

    return `<polyline points="${x1.toFixed(1)},${y1.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}" `
      + `fill="none" stroke="${row.color}" stroke-width="2"/>`;
  });

  const cropMarkers = crops.map(crop => {
    const [x, y] = toPixel(crop.coords.lat, crop.coords.lng);

    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="8" fill="${crop.color}" `
      + `stroke="#ffffff" stroke-width="1.5"/>`;
  });

  const legendMarkup = buildLegend(legend, width - 40, FIELD_LAYOUT_LEGEND);
  const northArrow = buildNorthArrow(width);
  const scaleBar = buildScaleBar(viewport, height, legendMarkup.height);

  const backgroundImage = background ?
    `<image x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="none" `
      + `xlink:href="${background}"/>` :
    "";

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" `
    + `width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + backgroundImage
    + `<polygon points="${polygonPoints}" fill="#ffffff" fill-opacity="0.18" `
    + `stroke="#ffffff" stroke-width="4" stroke-linejoin="round"/>`
    + `<polygon points="${polygonPoints}" fill="none" stroke="#1a1a1a" stroke-width="1.5" stroke-linejoin="round"/>`
    + rowPaths.join("")
    + cropMarkers.join("")
    + northArrow
    + scaleBar
    + `<g transform="translate(20, ${(height - legendMarkup.height - 16).toFixed(1)})">`
    + legendMarkup.markup
    + `</g>`
    + `</svg>`;
}

interface LegendMarkup {
  markup: string;
  height: number;
}

interface LegendOptions {
  /** Font size of the entries, in pixels. */
  fontSize: number;
  /** Height of a line of entries, in pixels. */
  lineHeight: number;
  /** Radius of the colour dot, in pixels. */
  dotRadius: number;
  /** Fill of the strip behind the entries. */
  fill: string;
  /** Opacity of the strip behind the entries. */
  fillOpacity: number;
  /** Colour of the strip's border. */
  stroke: string;
  /** Padding inside the strip, in pixels. */
  padding: number;
}

/** Legend of the field layout — a translucent strip laid over the satellite picture. */
const FIELD_LAYOUT_LEGEND: LegendOptions = {
  fontSize: 20,
  lineHeight: 22,
  dotRadius: 8,
  fill: "#ffffff",
  fillOpacity: 0.85,
  stroke: "#1a1a1a",
  padding: 16,
};

/** Legend of the cropping pattern — an opaque strip below the drawing. */
const PATTERN_LEGEND: LegendOptions = {
  fontSize: 13,
  lineHeight: 20,
  dotRadius: 6,
  fill: "#ffffff",
  fillOpacity: 1,
  stroke: "#ced4da",
  padding: 12,
};

/**
 * Builds the legend of a drawing: a coloured dot and the name of every
 * species, laid out in as many lines as the width allows.
 */
function buildLegend(legend: FieldLayoutLegendItem[], width: number, options: LegendOptions): LegendMarkup {
  const { fontSize, lineHeight, dotRadius, padding } = options;

  const entries = legend.map(item => ({
    label: item.label,
    color: item.color,
    width: dotRadius * 2 + 8 + item.label.length * (fontSize * 0.55) + 26,
  }));

  const maxWidth = width - padding * 2;

  const lines: typeof entries[] = [];
  let currentLine: typeof entries = [];
  let currentWidth = 0;
  for (const entry of entries) {
    if (currentLine.length > 0 && currentWidth + entry.width > maxWidth) {
      lines.push(currentLine);
      currentLine = [];
      currentWidth = 0;
    }
    currentLine.push(entry);
    currentWidth += entry.width;
  }
  if (currentLine.length > 0) lines.push(currentLine);

  const height = lines.length * lineHeight + padding * 2;

  let markup = `<rect x="0" y="0" width="${width.toFixed(1)}" height="${height.toFixed(1)}" `
    + `fill="${options.fill}" fill-opacity="${options.fillOpacity}" `
    + `stroke="${options.stroke}" stroke-width="1"/>`;

  lines.forEach((line, lineIndex) => {
    let x = padding;
    const y = padding + lineIndex * lineHeight + lineHeight / 2;

    for (const entry of line) {
      markup += `<circle cx="${(x + dotRadius).toFixed(1)}" cy="${y.toFixed(1)}" r="${dotRadius}" `
        + `fill="${entry.color}" stroke="#1a1a1a" stroke-width="1"/>`;
      markup += svgText(entry.label, x + dotRadius * 2 + 8, y + 5, { size: fontSize, anchor: "start" });
      x += entry.width;
    }
  });

  return { markup, height };
}

function buildNorthArrow(width: number): string {
  const x = width - 46;
  const y = 52;

  return `<g>`
    + `<polygon points="${x},${y - 26} ${x + 9},${y + 3} ${x - 9},${y + 3}" `
    + `fill="#ffffff" fill-opacity="0.85" stroke="#1a1a1a" stroke-width="1.5" stroke-linejoin="round"/>`
    + svgText("N", x, y + 22, { size: 17, weight: "bold" })
    + `</g>`;
}

function buildScaleBar(viewport: MapViewport, height: number, legendHeight: number): string {
  const resolution = viewportMetersPerPixel(viewport);
  const niceLengths = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];

  let lengthM = niceLengths[0];
  for (const candidate of niceLengths) {
    if (candidate / resolution <= 170) lengthM = candidate;
  }

  const barPx = lengthM / resolution;
  const x = 30;
  const y = height - legendHeight - 46;

  return `<g>`
    + `<rect x="${x - 10}" y="${y - 24}" width="${(barPx + 20).toFixed(1)}" height="40" `
    + `fill="#ffffff" fill-opacity="0.8" stroke="none"/>`
    + `<rect x="${x}" y="${y}" width="${barPx.toFixed(1)}" height="7" fill="#1a1a1a"/>`
    + `<rect x="${x}" y="${y}" width="${(barPx / 2).toFixed(1)}" height="7" fill="#ffffff"/>`
    + `<rect x="${(x + barPx / 2).toFixed(1)}" y="${y}" width="${(barPx / 2).toFixed(1)}" height="7" fill="#1a1a1a"/>`
    + `<rect x="${x}" y="${y}" width="${barPx.toFixed(1)}" height="7" fill="none" stroke="#1a1a1a" stroke-width="1"/>`
    + svgText(`${lengthM} m`, x + barPx / 2, y - 6, { size: 13 })
    + `</g>`;
}

/**
 * Pixels per metre used by the pattern drawing. Matches the scale assumed by
 * the preview panel layout constants (see `ROW_LABEL_GAP_PX/30`).
 */
const PATTERN_PX_PER_M = 30;

const PATTERN_MARGIN_PX = 12;
const PATTERN_BACKGROUND_COLOR = "#fafafa";

const CROP_RADIUS_PX = 10;
const ROW_LABEL_GAP_PX = 50;
const ROW_OFFSET_LABEL_GAP_PX = 20;
const SPACING_LABEL_GAP_PX = 20;


/**
 * Draws the cropping pattern: the planting rows, the
 * crops of each row and every spacing label — the very same geometry the
 * interactive `PatternPreviewPanel` shows.
 */
export function buildPatternPreviewSvg(pattern: CroppingPatternReadData): string {
  const { rows, totalXM, totalYM } = renderRows(pattern);

  const pixelsToMeters = (pixels: number) => pixels / PATTERN_PX_PER_M;
  const toSvg = (xM: number, yM: number): Position => [
    PATTERN_MARGIN_PX + xM * PATTERN_PX_PER_M,
    PATTERN_MARGIN_PX + yM * PATTERN_PX_PER_M,
  ];

  const width = totalXM * PATTERN_PX_PER_M + PATTERN_MARGIN_PX * 2;
  const drawingHeight = totalYM * PATTERN_PX_PER_M + PATTERN_MARGIN_PX * 2;

  // The legend tells which colour stands for which species.
  const legendMarkup = buildLegend(patternSpeciesLegend(rows), width, PATTERN_LEGEND);
  const height = drawingHeight + legendMarkup.height;

  let markup = `<rect x="0" y="0" width="${width.toFixed(1)}" height="${drawingHeight.toFixed(1)}" `
    + `fill="${PATTERN_BACKGROUND_COLOR}"/>`;

  for (const row of rows) {
    const labelColor = row.isRep ? SVG_TEXT_REP_COLOR : SVG_TEXT_COLOR;
    const rowDash = row.isRep ? ` stroke-dasharray="4 3"` : "";

    // The row itself
    const [rowX, rowStartY] = toSvg(row.rowXM, row.rowStartYM);
    const [, rowEndY] = toSvg(row.rowXM, row.rowEndYM);
    markup += `<line x1="${rowX.toFixed(1)}" y1="${rowStartY.toFixed(1)}" x2="${rowX.toFixed(1)}" `
      + `y2="${rowEndY.toFixed(1)}" stroke="#ced4da" stroke-width="1"${rowDash}/>`;

    // Row label
    const [labelX, labelY] = toSvg(row.rowXM, row.rowStartYM - pixelsToMeters(ROW_LABEL_GAP_PX));
    markup += svgText(
      `Linha ${pattern.rows[row.rowIndex].position}`,
      labelX,
      labelY + 12,
      { size: 13, color: labelColor, weight: "bold" }
    );

    // Row start offset
    if (row.rowStartOffsetM > 0) {
      const [, arrowEndYM] = spacingArrowEdges(
        {
          spacingStartM: row.rowStartYM,
          spacingEndM: row.rowStartYM + row.rowStartOffsetM,
          minPaddingM: pixelsToMeters(CROP_RADIUS_PX),
          pixelsToMeters
        },
      );
      const [offsetX, offsetStartY] = toSvg(row.rowXM, row.rowStartYM);
      const [, offsetEndY] = toSvg(row.rowXM, arrowEndYM);
      markup += `<line x1="${offsetX.toFixed(1)}" y1="${offsetStartY.toFixed(1)}" x2="${offsetX.toFixed(1)}" `
        + `y2="${offsetEndY.toFixed(1)}" stroke="${SVG_SPACING_COLOR}" stroke-width="1"${rowDash}/>`;
      markup += `<polygon points="${offsetX.toFixed(1)},${offsetEndY.toFixed(1)} `
        + `${(offsetX - 3).toFixed(1)},${(offsetEndY - 5).toFixed(1)} `
        + `${(offsetX + 3).toFixed(1)},${(offsetEndY - 5).toFixed(1)}" fill="${SVG_SPACING_COLOR}"/>`;

      const [offsetLabelX, offsetLabelY] = toSvg(
        row.rowXM - pixelsToMeters(ROW_OFFSET_LABEL_GAP_PX),
        row.rowStartYM + row.rowStartOffsetM / 2
      );
      markup += svgText(formatLengthM(row.rowStartOffsetM), offsetLabelX + 12, offsetLabelY + 4, {
        size: 10, color: SVG_SPACING_COLOR, anchor: "end",
      });
    }

    // Crops and their spacings
    for (let i = 0; i < row.crops.length; i++) {
      const crop = row.crops[i];
      const cropDash = crop.isRep ? ` stroke-dasharray="4 3"` : "";

      const [cropX, cropY] = toSvg(crop.cropXM, crop.cropYM);
      markup += `<circle cx="${cropX.toFixed(1)}" cy="${cropY.toFixed(1)}" r="${CROP_RADIUS_PX}" `
        + `fill="${crop.crop.plant.colorHex}" stroke="${SVG_TEXT_COLOR}" stroke-width="0.9"${cropDash}/>`;

      const [arrowStartYM, arrowEndYM] = spacingArrowEdges({
        spacingStartM: crop.spacingStartYM,
        spacingEndM: crop.spacingEndYM,
        pixelsToMeters
      });

      if (i < row.crops.length-1) {
        const [, spacingStartY] = toSvg(crop.spacingXM, arrowStartYM);
        const [, spacingEndY] = toSvg(crop.spacingXM, arrowEndYM);
        markup += `<line x1="${cropX.toFixed(1)}" y1="${spacingStartY.toFixed(1)}" x2="${cropX.toFixed(1)}" `
          + `y2="${spacingEndY.toFixed(1)}" stroke="${SVG_SPACING_COLOR}" stroke-width="1"${cropDash}/>`;
        markup += `<polygon points="${cropX.toFixed(1)},${spacingStartY.toFixed(1)} `
          + `${(cropX - 3).toFixed(1)},${(spacingStartY + 5).toFixed(1)} `
          + `${(cropX + 3).toFixed(1)},${(spacingStartY + 5).toFixed(1)}" fill="${SVG_SPACING_COLOR}"/>`;
        markup += `<polygon points="${cropX.toFixed(1)},${spacingEndY.toFixed(1)} `
          + `${(cropX - 3).toFixed(1)},${(spacingEndY - 5).toFixed(1)} `
          + `${(cropX + 3).toFixed(1)},${(spacingEndY - 5).toFixed(1)}" fill="${SVG_SPACING_COLOR}"/>`;
  
        if (!crop.isRep) {
          const [spacingLabelX, spacingLabelY] = toSvg(
            crop.spacingXM - pixelsToMeters(SPACING_LABEL_GAP_PX),
            (crop.spacingStartYM + crop.spacingEndYM) / 2
          );
          markup += svgText(crop.spacingLabel, spacingLabelX + 12, spacingLabelY + 4, {
            size: 10, color: SVG_SPACING_COLOR, anchor: "end",
          });
        }
      }
    }
  }

  // Row-to-row spacings (drawn between adjacent rows)
  for (const row of rows.slice(0, -1)) {
    const [arrowStartXM, arrowEndXM] = spacingArrowEdges({
      spacingStartM: row.spacingStartXM,
      spacingEndM: row.spacingEndXM,
      pixelsToMeters
    });
    const [spacingStartX, spacingY] = toSvg(arrowStartXM, row.spacingYM);
    const [spacingEndX] = toSvg(arrowEndXM, row.spacingYM);

    markup += `<line x1="${spacingStartX.toFixed(1)}" y1="${spacingY.toFixed(1)}" x2="${spacingEndX.toFixed(1)}" `
      + `y2="${spacingY.toFixed(1)}" stroke="${SVG_SPACING_COLOR}" stroke-width="1"/>`;
    markup += `<polygon points="${spacingStartX.toFixed(1)},${spacingY.toFixed(1)} `
      + `${(spacingStartX + 5).toFixed(1)},${(spacingY - 3).toFixed(1)} `
      + `${(spacingStartX + 5).toFixed(1)},${(spacingY + 3).toFixed(1)}" fill="${SVG_SPACING_COLOR}"/>`;
    markup += `<polygon points="${spacingEndX.toFixed(1)},${spacingY.toFixed(1)} `
      + `${(spacingEndX - 5).toFixed(1)},${(spacingY - 3).toFixed(1)} `
      + `${(spacingEndX - 5).toFixed(1)},${(spacingY + 3).toFixed(1)}" fill="${SVG_SPACING_COLOR}"/>`;

    const [labelX, labelY] = toSvg(
      (row.spacingStartXM + row.spacingEndXM) / 2,
      row.spacingYM - pixelsToMeters(SPACING_LABEL_GAP_PX)
    );
    markup += svgText(row.spacingLabel, labelX, labelY + 10, { size: 10, color: SVG_SPACING_COLOR });
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(1)}" height="${height.toFixed(1)}" `
    + `viewBox="0 0 ${width.toFixed(1)} ${height.toFixed(1)}">${markup}`
    + `<g transform="translate(0, ${drawingHeight.toFixed(1)})">${legendMarkup.markup}</g>`
    + `</svg>`;
}

/**
 * The species of a cropping pattern, in the order they appear — one legend
 * entry each.
 */
function patternSpeciesLegend(rows: RenderedRow[]): FieldLayoutLegendItem[] {
  const legend: FieldLayoutLegendItem[] = [];
  const seen = new Set<string>();

  for (const row of rows) {
    for (const crop of row.crops) {
      const name = crop.crop.plant.acceptedTaxonName;
      if (seen.has(name)) continue;

      seen.add(name);
      legend.push({ label: name, color: crop.crop.plant.colorHex });
    }
  }

  return legend;
}

// ---------------------------------------------------------------------------
// SAF report (PDF)
// ---------------------------------------------------------------------------

export interface FieldReportSpecies {
  taxonName: string;
  popularName: string;
  lifeCycle: string;
  nativity: string;
  densityPerHa: number;
}

export interface FieldReportInput {
  farmName: string;
  fieldName: string;
  municipality: string;
  state: string;
  areaHa: number;
  areaM2: number;
  pattern: CroppingPatternReadData;
  cropping: Cropping;
  /** Field outline as a GeoJSON ring ([lng, lat] pairs). */
  vertices: Position[];
  species: FieldReportSpecies[];
  totalIndividuals: number;
  totalDensityPerHa: number;
  /** Vector overlay of the field layout (item 3.2.2). */
  fieldLayoutSvg: string;
  /** Drawing of the cropping pattern (item 3.2.4). */
  patternSvg: string;
  attribution: string;
  generatedAt: Date;
  logoUrl: string;
}

/** Width, in points, of the drawings embedded in the report. */
const REPORT_DRAWING_WIDTH_PT = 500;

/** Space available for a drawing, in points (A4 minus the page margins). */
const REPORT_DRAWING_MAX_HEIGHT_PT = 700;

/**
 * Sizes a drawing to fit the page, keeping its aspect ratio — a long
 * cropping pattern would otherwise overflow the page.
 */
function fitDrawing(svg: string): { width: number; height: number } {
  const ratio = svgRatio(svg);
  const width = Math.min(REPORT_DRAWING_WIDTH_PT, REPORT_DRAWING_MAX_HEIGHT_PT / ratio);

  return { width, height: width * ratio };
}

function formatDateTimeBR(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");

  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} `
    + `às ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDecimal(value: number, decimals: number): string {
  return value.toLocaleString("pt-BR", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/** Formats a number in the pt-BR convention, dropping trailing zeros. */
function formatNumber(value: number, decimals = 2): string {
  return value.toLocaleString("pt-BR", { maximumFractionDigits: decimals });
}

/**
 * GeoJSON rings repeat the first vertex at the end — the report lists each
 * corner of the area only once.
 */
function uniqueVertices(vertices: Position[]): Position[] {
  if (vertices.length < 2)
    return vertices;

  const [first] = vertices;
  const last = vertices[vertices.length - 1];

  return first[0] === last[0] && first[1] === last[1]
    ? vertices.slice(0, -1)
    : vertices;
}

function reportStyles(): Record<string, Record<string, any>> {
  return {
    title: { fontSize: 15, bold: true, alignment: "center" },
    subtitle: { fontSize: 9, alignment: "center", color: "#495057" },
    section: { fontSize: 12, bold: true, margin: [0, 14, 0, 6] },
    caption: { fontSize: 8, italics: true, color: "#495057", margin: [0, 0, 0, 6] },
    body: { fontSize: 9, alignment: "justify", lineHeight: 1.2 },
    label: { fontSize: 9, bold: true },
    value: { fontSize: 9 },
    tableHeader: { fontSize: 8, bold: true },
    tableCell: { fontSize: 8 },
    footnote: { fontSize: 7, italics: true, color: "#495057", margin: [0, 4, 0, 0] },
    attribution: { fontSize: 7, color: "#495057", margin: [0, 2, 0, 0] },
  };
}

function buildIdentificationTable(input: FieldReportInput): ContentNode {
  const rows: [string, string][] = [
    ["Propriedade", input.farmName],
    ["Área de cultivo (SAF)", input.fieldName],
    ["Município / UF", `${input.municipality} / ${input.state}`],
    ["Tamanho da área", `${formatDecimal(input.areaM2, 2)} m² (${formatDecimal(input.areaHa, 2)} ha)`],
    ["Padrão de cultivo", input.pattern.name],
    ["Data de emissão", formatDateTimeBR(input.generatedAt)],
  ];

  return {
    table: {
      widths: ["30%", "70%"],
      body: rows.map(([label, value]) => [
        { text: label, style: "label" },
        { text: value, style: "value" },
      ]),
    },
  };
}

function buildVerticesTable(input: FieldReportInput): ContentNode {
  const vertices = uniqueVertices(input.vertices);
  const center = vertices.reduce(
    (acc, [lng, lat]) => ({ lat: acc.lat + lat / vertices.length, lng: acc.lng + lng / vertices.length }),
    { lat: 0, lng: 0 }
  );
  const zone = latLngToUtm(center.lat, center.lng).zone;

  const body: ContentNode[][] = [[
    { text: "Vértice", style: "tableHeader" },
    { text: "Latitude (WGS84)", style: "tableHeader" },
    { text: "Longitude (WGS84)", style: "tableHeader" },
    { text: "E (m)", style: "tableHeader" },
    { text: "N (m)", style: "tableHeader" },
  ]];

  vertices.forEach(([lng, lat], index) => {
    const utm = latLngToUtm(lat, lng, zone);

    body.push([
      { text: `${index + 1}`, style: "tableCell" },
      { text: formatDecimal(lat, 6), style: "tableCell" },
      { text: formatDecimal(lng, 6), style: "tableCell" },
      { text: formatNumber(utm.easting), style: "tableCell" },
      { text: formatNumber(utm.northing), style: "tableCell" },
    ]);
  });

  return {
    table: {
      headerRows: 1,
      widths: ["10%", "22%", "22%", "23%", "23%"],
      body,
    },
  };
}

function buildSpeciesTable(input: FieldReportInput): ContentNode {
  const body: ContentNode[][] = [[
    { text: "Espécie (nome científico)", style: "tableHeader" },
    { text: "Nome popular", style: "tableHeader" },
    { text: "Ciclo de vida", style: "tableHeader" },
    { text: "Nativa (Na), Exótica (Ex)", style: "tableHeader" },
    { text: "Densidade (ind/ha)", style: "tableHeader" },
  ]];

  for (const species of input.species) {
    body.push([
      { text: species.taxonName, style: "tableCell" },
      { text: species.popularName, style: "tableCell" },
      { text: species.lifeCycle, style: "tableCell" },
      { text: species.nativity, style: "tableCell" },
      { text: formatNumber(species.densityPerHa), style: "tableCell" },
    ]);
  }

  return {
    table: {
      headerRows: 1,
      widths: ["30%", "20%", "20%", "16%", "14%"],
      body,
    },
  };
}

function buildMethodologyText(input: FieldReportInput): string {
  const { pattern, cropping } = input;

  const cropSpacings = new Map<string, number>();
  for (const row of pattern.rows) {
    for (const crop of row.crops) {
      if (!cropSpacings.has(crop.plant.acceptedTaxonName))
        cropSpacings.set(crop.plant.acceptedTaxonName, crop.distanceToNextCropM);
    }
  }

  return `O SAF ${input.fieldName} será implantado na área de ${formatDecimal(input.areaM2, 2)} m², `
    + `na propriedade ${input.farmName}, segundo o padrão de cultivo "${pattern.name}", composto por `
    + `${pattern.rows.length} ${pattern.rows.length === 1 ? "linha de plantio distinta" : "linhas de plantio distintas"}, `
    + `conforme esquematizado abaixo. `
    + `As linhas serão traçadas a ${formatNumber(cropping.rowsAngleDeg)}° em relação ao Norte, se estendendo por toda a área, `
    + `conforme representado no field layout anteriormente.`;
}

/**
 * Builds the PDF document of the SAF report — items 3.2.1 to 3.2.4 of
 * ANEXO II (Resolução INEA nº 322/2025). The document is entirely generated
 * in the browser and handed to the user as a download.
 */
export function buildFieldReportDoc(input: FieldReportInput): TDocumentDefinitions {
  const vertices = uniqueVertices(input.vertices);
  const center = vertices.reduce(
    (acc, [lng, lat]) => ({ lat: acc.lat + lat / vertices.length, lng: acc.lng + lng / vertices.length }),
    { lat: 0, lng: 0 }
  );
  const zone = latLngToUtm(center.lat, center.lng);

  const layout = fitDrawing(input.fieldLayoutSvg);
  const pattern = fitDrawing(input.patternSvg);

  const content: ContentNode[] = [
    { text: "RELATÓRIO DE PROJETO DE SISTEMA AGROFLORESTAL (SAF)", style: "title" },
    // { text: "Resolução INEA nº 322/2025 — ANEXO II, item 3.2", style: "subtitle" },
    { text: "", margin: [0, 8, 0, 0] },
    buildIdentificationTable(input),

    {
      unbreakable: true,
      stack: [
        { text: "Localização da área do projeto de SAF", style: "section" },
        {
          text: `Coordenadas dos vértices da área do projeto, expressas no sistema UTM — `
            + `Datum Sirgas 2000 (EPSG:${zone.epsg}, zona ${zone.zone} S).`,
          style: "caption",
        },
      ],
    },
    buildVerticesTable(input),
    {
      text: `Área total do projeto: ${formatDecimal(input.areaM2, 2)} m² `
        + `(${formatDecimal(input.areaHa, 2)} ha).`,
      style: "caption",
      margin: [0, 4, 0, 0],
    },

    {
      unbreakable: true,
      stack: [
        { text: "Croqui do sistema agroflorestal", style: "section" },
        {
          text: "Desenho esquemático da área de cultivo, com as linhas de plantio, a distribuição "
            + "das espécies e a imagem de satélite da propriedade.",
          style: "caption",
        },
      ],
    },
    {
      svg: input.fieldLayoutSvg,
      width: layout.width,
      height: layout.height,
      margin: [0, 0, 0, 0],
    },
    { text: input.attribution, style: "attribution" },

    {
      unbreakable: true,
      stack: [
        { text: "Detalhamento das espécies", style: "section" },
        {
          text: "Espécies a serem cultivadas e/ou manejadas na área do projeto.",
          style: "caption",
        },
      ],
    },
    buildSpeciesTable(input),
    {
      text: `Total: ${input.totalIndividuals} indivíduos; `
        + `densidade total: ${formatNumber(input.totalDensityPerHa)} ind/ha.`,
      style: "caption",
      margin: [0, 4, 0, 0],
    },
    {
      text: "A classificação nativa/exótica foi obtida a partir das ocorrências naturais registradas "
        + "no catálogo SAR.",
      style: "footnote",
    },

    {
      unbreakable: true,
      stack: [
        { text: "Descrição da metodologia de implantação", style: "section" },
      ],
    },
    { text: buildMethodologyText(input), style: "body", margin: [0, 0, 0, 8] },
    { svg: input.patternSvg, width: pattern.width, height: pattern.height },
    {
      text: `Padrão de cultivo ${input.pattern.name} — arranjo das espécies e espaçamentos.`,
      style: "caption",
      margin: [0, 4, 0, 0],
    },
  ];

  return {
    pageSize: "A4",
    pageMargins: [40, 40, 40, 60],
    defaultStyle: { fontSize: 9 },
    styles: reportStyles(),
    content,
    // The footer of pdfmake spans the whole page width, ignoring the page
    // margins — the stack insets itself to keep the logo, the brand and the
    // page number inside the margins. The brand sits in the middle column,
    // which is exactly as wide as the two side columns, so it ends up
    // centred on the page.
    footer: (currentPage: number, pageCount: number) => ({
      margin: [40, 0, 40, 0],
      stack: [{
        columns: [
          {
            width: 120,
            margin: [0, 0, 0, 20],
            stack: input.logoUrl ? [{ image: input.logoUrl, width: 40 }] : [],
          },
          {
            // No width: the column takes the space left by the side ones.
            margin: [0, 6, 0, 0],
            text: [
              { text: "Regenera Mata Atlântica\n", bold: true, fontSize: 8 },
              { text: "Simulador Agroflorestal Regenera (SAR)\n", fontSize: 7 },
              { text: `Gerado em ${formatDateTimeBR(input.generatedAt)} (America/Sao_Paulo)\n`, fontSize: 7 },
              { text: "Fonte: https://safregenera.com.br", fontSize: 7 },
            ],
            alignment: "center",
          },
          {
            width: 120,
            margin: [0, 20, 0, 0],
            text: `Página ${currentPage} de ${pageCount}`,
            fontSize: 7,
            alignment: "right",
          },
        ],
        columnGap: 0,
      }],
    }),
  };
}

/** Height/width ratio of an SVG string, used to size the drawing in the PDF. */
function svgRatio(svg: string): number {
  const width = Number(svg.match(/width="([\d.]+)"/)?.[1] ?? 1);
  const height = Number(svg.match(/height="([\d.]+)"/)?.[1] ?? 1);

  return height / width;
}

/**
 * Generates the report and hands it to the browser as a download. Nothing is
 * sent to the server — the PDF is built in the browser from the data the app
 * already has.
 */
export async function downloadFieldReport(input: FieldReportInput, fileName: string): Promise<void> {
  // The browser build of pdfmake ships no font files: the Roboto TTFs live in
  // `vfs_fonts`, which has to be handed over explicitly.
  const [{ default: pdfMake }, { default: vfs }] = await Promise.all([
    import("pdfmake/build/pdfmake"),
    import("pdfmake/build/vfs_fonts"),
  ]);

  pdfMake.createPdf(buildFieldReportDoc(input), null, undefined, vfs).download(fileName);
}

/** File name of the generated report, e.g. `relatorio-saf-sitio-p boa-vista-20251210-1432.pdf`. */
export function fieldReportFileName(fieldName: string, date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const slug = unaccent(fieldName)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`
    + `-${pad(date.getHours())}${pad(date.getMinutes())}`;

  return `relatorio-saf-${slug || "area-de-cultivo"}-${stamp}.pdf`;
}

interface FieldReportProps {
  /** The field being reported on — carries the computed cropping summary. */
  field: {
    name?: string;
    polygon: Polygon;
    cropping?: Cropping | null;
  };
  /** Set when the field has unsaved changes — the report must match the saved record. */
  hasUnsavedChanges: boolean;
  disabled?: boolean;
}

/**
 * "Gerar relatório (PDF)" action of the field menu. The report is built
 * entirely in the browser — nothing is sent to the server — and downloaded
 * straight to the user's device.
 */
export default function FieldReport({ field, hasUnsavedChanges }: FieldReportProps) {
  const project = useProject();
  const queryClient = useQueryClient();
  const [isGenerating, setIsGenerating] = useState(false);

  const cropping = field.cropping;
  const patternId = cropping?.patternId;

  const patternQuery = useQuery({
    queryKey: ['croppingPattern', patternId?.toString() ?? '0'],
    queryFn: getCroppingPattern,
    enabled: !!patternId,
  });

  const species = Object.values(cropping?.summary?.crops ?? {});

  const handleGenerate = async () => {
    if (!cropping || !patternQuery.data || !cropping.summary)
      return showError("Não há dados de cultivo suficientes para gerar o relatório.", "Erro");

    setIsGenerating(true);

    try {
      const vertices = field.polygon.coordinates[0] as Position[];
      const fieldCoords = positionToLatLng(vertices);

      const layers = computeCroppingLayers(
        fieldCoords,
        patternQuery.data.rows,
        cropping.rowsAngleDeg,
        cropping.rowsOffsetM,
        cropping.cropsOffsetM,
      );

      const cropArea = buildCropArea(vertices);
      const [picture, styleInfo] = await Promise.all([
        fetchMapPicture({
          center: cropArea.center,
          widthM: cropArea.widthM,
          heightM: cropArea.heightM,
          widthPx: CROP_IMAGE_WIDTH_PX,
        }),
        fetchMapStyleInfo(),
      ]);

      const legend: FieldLayoutLegendItem[] = species.map(crop => ({
        label: crop.plant.acceptedTaxonName,
        color: crop.plant.colorHex,
      }));

      const fieldLayoutSvg = buildFieldLayoutSvg({
        polygon: vertices,
        rows: layers.rows.map(row => ({ coords: row.coords, color: row.color })),
        crops: layers.crops.map(crop => ({
          coords: crop.coords,
          color: crop.color,
          name: crop.name,
        })),
        legend,
        viewport: picture.viewport,
        background: picture.dataUrl,
      });

      const areaM2 = area(polygon(field.polygon.coordinates));

      // The life cycle of each species comes from the catalog — fetched only
      // now, so the report button does not cost any request until it is used.
      const lifeCycles = await Promise.all(species.map(crop =>
        queryClient.fetchQuery({
          queryKey: ['plantTraitValueList', crop.plant.id.toString(), 'trait_slugs=life_cycle', 'status=accepted'],
          queryFn: getPlantTraitValueList,
        })
      ));

      const reportSpecies: FieldReportSpecies[] = species.map((crop, index) => {
        const fitness = project?.plantsFitnessMap[crop.plant.acceptedTaxonName];
        const lifeCycle = lifeCycles[index]?.find(
          traitValue => traitValue.traitSlug === 'life_cycle'
        );

        return {
          taxonName: crop.plant.acceptedTaxonName,
          popularName: crop.plant.mainPopularName,
          lifeCycle: traitValueToText(lifeCycle?.value) ?? "Não informado",
          nativity: fitness?.isNative ? "Na" : fitness?.isInvasive ? "Ex (invasora)" : "Ex",
          densityPerHa: crop.metrics.densityPerHa,
        };
      });

      const logoUrl = await fetchAssetDataUrl(regeneraLogo);
      const generatedAt = new Date();

      await downloadFieldReport({
        farmName: project?.farm.name ?? "",
        fieldName: field.name ?? "",
        municipality: project?.farm.municipality?.name ?? "",
        state: project?.farm.state?.name ?? "",
        areaHa: areaM2 / 10000,
        areaM2,
        pattern: patternQuery.data,
        cropping,
        vertices,
        species: reportSpecies,
        totalIndividuals: cropping.summary.individualsCount,
        totalDensityPerHa: cropping.summary.densityPerHa,
        fieldLayoutSvg,
        patternSvg: buildPatternPreviewSvg(patternQuery.data),
        attribution: styleInfo?.attribution ?? "© MapTiler",
        generatedAt,
        logoUrl,
      }, fieldReportFileName(field.name ?? "area-de-cultivo", generatedAt));

      showSuccess("Relatório gerado com sucesso.");
    } catch (error) {
      showError(
        error instanceof Error ? error.message : "Não foi possível gerar o relatório.",
        "Erro"
      );
    } finally {
      setIsGenerating(false);
    }
  };

  const button = (
    <Button
      variant="light"
      fullWidth
      mt={10}
      leftSection={<IconFileTypePdf size={18} />}
      loading={isGenerating}
      disabled={hasUnsavedChanges}
      onClick={handleGenerate}
    >
      Gerar relatório (PDF)
    </Button>
  );

  return hasUnsavedChanges ?
    <Tooltip label="Salve as alterações do SAF antes de gerar o relatório.">
      {button}
    </Tooltip> :
    button;
}

/**
 * Ground area covered by the satellite picture of the field layout: the field
 * bounding box, plus a margin of empty space around it.
 */
function buildCropArea(vertices: Position[]): {
  center: { lat: number; lng: number };
  widthM: number;
  heightM: number;
} {
  const fieldCoords = positionToLatLng(vertices);
  const centroid = latLngCentroid(fieldCoords);
  const bbox = getBBox(fieldCoords.map(coords => latLngToMeters(coords, centroid)));

  const center = metersToLatLng(
    [(bbox.minX + bbox.maxX) / 2, (bbox.minY + bbox.maxY) / 2],
    centroid
  );

  return {
    center: { lat: center.lat, lng: center.lng },
    widthM: (bbox.maxX - bbox.minX) * CROP_IMAGE_MARGIN,
    heightM: (bbox.maxY - bbox.minY) * CROP_IMAGE_MARGIN,
  };
}

/** Plain text of a trait value, whatever its type. */
function traitValueToText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.join(", ");

  return null;
}

/**
 * Loads a bundled image asset as a data URL — pdfmake needs the bytes
 * embedded in the document, not a link to the app's assets.
 */
async function fetchAssetDataUrl(url: string): Promise<string> {
  try {
    const response = await fetch(url);
    const blob = await response.blob();

    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    return "";
  }
}
