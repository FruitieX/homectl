import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  UPDATE_IDLE_MS,
  changedConfigSections,
  isNewerBuild,
  mayReloadForUpdate,
} from './liveUpdates.ts';

test('the first full state only records config revisions', () => {
  assert.deepEqual(changedConfigSections(null, { dashboard: 1 }), []);
});

test('changed and new config sections are reported', () => {
  assert.deepEqual(
    changedConfigSections(
      { dashboard: 1, widget_settings: 4, groups: 2 },
      { dashboard: 2, widget_settings: 4, groups: 2, floorplans: 1 },
    ),
    ['dashboard', 'floorplans'],
  );
  assert.deepEqual(changedConfigSections({ dashboard: 1 }, undefined), []);
});

test('a different published build id is an update', () => {
  assert.equal(isNewerBuild('abc', { buildId: 'def' }), true);
  assert.equal(isNewerBuild('abc', { buildId: 'abc' }), false);
  assert.equal(isNewerBuild('abc', { buildId: '' }), false);
  assert.equal(isNewerBuild('abc', null), false);
  assert.equal(isNewerBuild('abc', '<!doctype html>'), false);
  assert.equal(isNewerBuild('', { buildId: 'def' }), false);
});

test('an update reloads only an idle page without drafts or DOM fullscreen', () => {
  const idle = {
    hasDraft: false,
    dialogOpen: false,
    domFullscreen: false,
    idleMs: UPDATE_IDLE_MS,
  };
  assert.equal(mayReloadForUpdate(idle), true);
  assert.equal(mayReloadForUpdate({ ...idle, hasDraft: true }), false);
  assert.equal(mayReloadForUpdate({ ...idle, dialogOpen: true }), false);
  assert.equal(mayReloadForUpdate({ ...idle, domFullscreen: true }), false);
  assert.equal(mayReloadForUpdate({ ...idle, idleMs: 5_000 }), false);
});
