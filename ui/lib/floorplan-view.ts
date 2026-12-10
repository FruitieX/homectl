/** How the floorplan is placed on screen: `screen = scene * scale + (x, y)`. */
export interface FloorplanView {
  x: number;
  y: number;
  scale: number;
}

export interface FloorplanRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FloorplanViewport {
  width: number;
  height: number;
}

/** Screen space kept free around followed markers, for the marker and its label. */
export const FOLLOW_MARGIN = 56;

/** The rectangle around a set of scene points, or null when there are none. */
export function boundsOfPoints(
  points: readonly { x: number; y: number }[],
): FloorplanRect | null {
  if (points.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const point of points) {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function margins(viewport: FloorplanViewport) {
  return {
    x: Math.min(FOLLOW_MARGIN, viewport.width / 4),
    y: Math.min(FOLLOW_MARGIN, viewport.height / 4),
  };
}

/** The largest scale at which `focus` fits inside the viewport's margins. */
function fitScale(viewport: FloorplanViewport, focus: FloorplanRect) {
  const margin = margins(viewport);
  return Math.min(
    focus.width > 0 ? (viewport.width - 2 * margin.x) / focus.width : Infinity,
    focus.height > 0
      ? (viewport.height - 2 * margin.y) / focus.height
      : Infinity,
  );
}

/** Zoom out about the viewport's center, only as far as `focus` needs to fit. */
function zoomOutToFit(
  view: FloorplanView,
  viewport: FloorplanViewport,
  focus: FloorplanRect,
): FloorplanView {
  const scale = Math.min(view.scale, fitScale(viewport, focus));
  if (scale === view.scale) return view;
  const ratio = scale / view.scale;
  return {
    scale,
    x: viewport.width / 2 - (viewport.width / 2 - view.x) * ratio,
    y: viewport.height / 2 - (viewport.height / 2 - view.y) * ratio,
  };
}

function centerAxis(
  size: number,
  scale: number,
  contentStart: number,
  contentSize: number,
  focusCenter: number,
) {
  // Content that fits is shown whole and centered.
  if (contentSize * scale <= size)
    return (size - contentSize * scale) / 2 - contentStart * scale;
  // Otherwise center the focus, without scrolling past the content's edge.
  const offset = size / 2 - focusCenter * scale;
  const min = size - (contentStart + contentSize) * scale;
  const max = 0 - contentStart * scale;
  return Math.min(max, Math.max(min, offset));
}

/**
 * Frame what was just opened: keep the zoom (zooming out only when `focus`
 * does not fit), center `focus`, and never leave an empty band next to
 * content that is cut off on the other side.
 */
export function focusView(
  view: FloorplanView,
  viewport: FloorplanViewport,
  content: FloorplanRect,
  focus: FloorplanRect,
): FloorplanView {
  const scale = Math.min(view.scale, fitScale(viewport, focus));
  return {
    scale,
    x: centerAxis(
      viewport.width,
      scale,
      content.x,
      content.width,
      focus.x + focus.width / 2,
    ),
    y: centerAxis(
      viewport.height,
      scale,
      content.y,
      content.height,
      focus.y + focus.height / 2,
    ),
  };
}

function keepAxis(
  offset: number,
  size: number,
  margin: number,
  scale: number,
  focusStart: number,
  focusSize: number,
) {
  const start = focusStart * scale + offset;
  const end = start + focusSize * scale;
  // A focus too large for the free area is centered in it.
  if (end - start > size - 2 * margin)
    return offset + size / 2 - (start + end) / 2;
  if (start < margin) return offset + margin - start;
  if (end > size - margin) return offset + size - margin - end;
  return offset;
}

/**
 * Move the map only as far as needed to keep `focus` visible. The zoom is
 * kept unless `zoomOut` allows zooming out to fit a focus that grew.
 */
export function keepInView(
  view: FloorplanView,
  viewport: FloorplanViewport,
  focus: FloorplanRect,
  zoomOut = false,
): FloorplanView {
  const base = zoomOut ? zoomOutToFit(view, viewport, focus) : view;
  const margin = margins(viewport);
  return {
    scale: base.scale,
    x: keepAxis(
      base.x,
      viewport.width,
      margin.x,
      base.scale,
      focus.x,
      focus.width,
    ),
    y: keepAxis(
      base.y,
      viewport.height,
      margin.y,
      base.scale,
      focus.y,
      focus.height,
    ),
  };
}
