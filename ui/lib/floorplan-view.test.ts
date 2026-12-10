import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FOLLOW_MARGIN,
  boundsOfPoints,
  focusView,
  keepInView,
} from './floorplan-view.ts';

const content = { x: 0, y: 0, width: 400, height: 1000 };
const point = (x: number, y: number) => ({ x, y, width: 0, height: 0 });

test('bounds of points', () => {
  assert.equal(boundsOfPoints([]), null);
  assert.deepEqual(
    boundsOfPoints([
      { x: 10, y: 50 },
      { x: 30, y: 20 },
    ]),
    { x: 10, y: 20, width: 20, height: 30 },
  );
});

test('opening a light keeps the zoom and centers it', () => {
  // The floor was fitted to a 500x1000 area; a panel now leaves 500x400.
  const view = focusView(
    { x: 50, y: 0, scale: 1 },
    { width: 500, height: 400 },
    content,
    point(200, 600),
  );
  assert.equal(view.scale, 1);
  // The floor is narrower than the viewport, so it stays centered sideways.
  assert.equal(view.x, 50);
  // The light sits in the middle of the visible height.
  assert.equal(600 * view.scale + view.y, 200);
});

test('centering stops at the edge of the floor', () => {
  const viewport = { width: 500, height: 400 };
  const top = focusView(
    { x: 0, y: 0, scale: 1 },
    viewport,
    content,
    point(200, 50),
  );
  assert.equal(top.y, 0);
  const bottom = focusView(
    { x: 0, y: 0, scale: 1 },
    viewport,
    content,
    point(200, 980),
  );
  assert.equal(1000 * bottom.scale + bottom.y, 400);
});

test('opening zooms out only when the focus does not fit', () => {
  const viewport = { width: 500, height: 400 };
  const room = { x: 100, y: 100, width: 200, height: 576 };
  const view = focusView({ x: 0, y: 0, scale: 1 }, viewport, content, room);
  assert.equal(view.scale, (400 - 2 * FOLLOW_MARGIN) / 576);
  const small = { x: 100, y: 100, width: 200, height: 100 };
  assert.equal(
    focusView({ x: 0, y: 0, scale: 1 }, viewport, content, small).scale,
    1,
  );
  // It never zooms in.
  assert.equal(
    focusView({ x: 0, y: 0, scale: 0.2 }, viewport, content, small).scale,
    0.2,
  );
});

test('a visible selection does not move the map', () => {
  const view = { x: -120, y: -300, scale: 2 };
  const viewport = { width: 500, height: 400 };
  assert.deepEqual(keepInView(view, viewport, point(200, 250)), view);
});

test('a hidden light is brought just inside the margin', () => {
  const viewport = { width: 500, height: 400 };
  const below = keepInView({ x: 0, y: 0, scale: 1 }, viewport, point(200, 700));
  assert.deepEqual(below, { x: 0, y: 400 - FOLLOW_MARGIN - 700, scale: 1 });
  const left = keepInView(
    { x: -300, y: 0, scale: 1 },
    viewport,
    point(200, 200),
  );
  assert.equal(200 + left.x, FOLLOW_MARGIN);
});

test('resizing never changes the zoom', () => {
  const viewport = { width: 500, height: 300 };
  const tall = { x: 100, y: 100, width: 100, height: 800 };
  const view = keepInView({ x: 0, y: 0, scale: 1 }, viewport, tall);
  assert.equal(view.scale, 1);
  // Too tall to fit: its middle is shown.
  assert.equal(500 * view.scale + view.y, 150);
});

test('a selection that grew zooms out to fit', () => {
  const viewport = { width: 500, height: 400 };
  const grown = { x: 50, y: 100, width: 300, height: 800 };
  const view = keepInView({ x: 0, y: 0, scale: 1 }, viewport, grown, true);
  assert.equal(view.scale, (400 - 2 * FOLLOW_MARGIN) / 800);
  const top = grown.y * view.scale + view.y;
  const bottom = (grown.y + grown.height) * view.scale + view.y;
  assert.ok(top >= FOLLOW_MARGIN - 1e-9);
  assert.ok(bottom <= 400 - FOLLOW_MARGIN + 1e-9);
});
