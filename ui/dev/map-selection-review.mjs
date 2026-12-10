/**
 * Map selection and light control review.
 *
 * Tap opens one light, hold adds a light or a room to a selection, taps then
 * add or remove lights, and one panel with one color control drives whatever
 * is selected. Holding a light never opens the radial quick controls.
 *
 * Runs against the marked isolated fixture on port 3021, e.g.
 *
 *   CDP_PORT=9337 node ui/dev/cdp-probe.mjs \
 *     --url http://127.0.0.1:3021/map --width 430 --height 932 \
 *     --driver-file ui/dev/map-selection-review.mjs
 */
import { writeFile } from 'node:fs/promises';

export default async function (cdp, { width, url }) {
  const base = 'http://127.0.0.1:3021';
  if (
    !url.startsWith(base + '/') ||
    (await fetch(base + '/api/v1/config/floorplans')).headers.get(
      'x-homectl-fixture',
    ) !== 'true'
  )
    throw Error('Isolated fixture required');
  const id = 'map_selection_' + Date.now();
  const name = 'Selection ' + id;
  const checks = [];
  const evaluate = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails)
      throw Error(
        r.exceptionDetails.exception?.description ?? r.exceptionDetails.text,
      );
    return r.result.value;
  };
  const pause = (ms) => new Promise((r) => setTimeout(r, ms ?? 180));
  const until = async (expression, message) => {
    for (let i = 0; i < 60; i++) {
      if (await evaluate(`Boolean(${expression})`)) {
        checks.push(message);
        return;
      }
      await pause();
    }
    console.error(
      'Review failure',
      message,
      await evaluate(
        `({title:document.querySelector('[aria-label="Floorplan inspector"] h2')?.textContent,text:document.body.innerText.slice(0,1200)})`,
      ),
    );
    throw Error(message);
  };
  const never = async (expression, message) => {
    await pause(500);
    if (await evaluate(`Boolean(${expression})`)) throw Error(message);
    checks.push(message);
  };
  const request = async (path, value, method = 'POST') => {
    const r = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    });
    if (!r.ok) throw Error(await r.text());
    return r.json();
  };
  const touch = width < 768;
  const pointer = async (type, p, modifiers = 0, mouse = false) =>
    touch && !mouse
      ? cdp.send('Input.dispatchTouchEvent', {
          type: { down: 'touchStart', move: 'touchMove', up: 'touchEnd' }[type],
          touchPoints: type === 'up' ? [] : [{ ...p, id: 1 }],
        })
      : cdp.send('Input.dispatchMouseEvent', {
          type: {
            down: 'mousePressed',
            move: 'mouseMoved',
            up: 'mouseReleased',
          }[type],
          ...p,
          modifiers,
          button: 'left',
          buttons: type === 'up' ? 0 : 1,
          clickCount: 1,
        });
  const center = (expr) =>
    evaluate(
      `(()=>{const e=${expr};if(!e)throw Error('Missing target: '+${JSON.stringify(expr)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height};})()`,
    );
  const click = async (expr) => {
    const p = await center(expr);
    await pointer('down', p, 0, true);
    await pointer('up', p, 0, true);
    await pause();
  };
  const shot = async (suffix) => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(
      `/tmp/map-selection-${width}-${suffix}.png`,
      Buffer.from(r.data, 'base64'),
    );
  };
  const grid = {
    width: 20,
    height: 12,
    tileSize: 32,
    deviceScale: 1,
    labelMode: 'all',
    tiles: Array.from({ length: 12 }, (_, y) =>
      Array.from({ length: 20 }, (_, x) =>
        x === 0 || y === 0 || x === 19 || y === 11 ? 'wall' : 'floor',
      ),
    ),
    devices: [
      ['zigbee2mqtt/living_room_lamp', 3, 2],
      ['zigbee2mqtt/living_room_floor_lamp', 6, 4],
      ['zigbee2mqtt/living_room_motion', 4, 5],
      ['esphome/kitchen_counter', 13, 2],
      ['esphome/kitchen_pendant', 16, 4],
    ].map(([deviceKey, x, y]) => ({ deviceKey, deviceName: deviceKey, x, y })),
    // Rows 8 to 10 stay outside every room: plain floor.
    groups: {
      living_room: [1, 2, 3, 4, 5, 6].flatMap((y) =>
        [1, 2, 3, 4, 5, 6, 7, 8].map((x) => ({ x, y })),
      ),
      kitchen: [1, 2, 3, 4, 5, 6].flatMap((y) =>
        [11, 12, 13, 14, 15, 16, 17, 18].map((x) => ({ x, y })),
      ),
    },
  };
  await request(
    `/api/v1/config/floorplans/${id}/editor`,
    {
      id,
      name,
      grid_data: JSON.stringify(grid),
      image: { kind: 'none' },
      create_only: true,
    },
    'PUT',
  );
  const commands = async () =>
    (
      await (await fetch(base + '/api/__fixture/live-controls')).json()
    ).commands.map((command) => command.DeviceCommand ?? command);
  await request('/api/__fixture/live-controls', { clear: true });

  const button = (text) =>
    `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)})`;
  const inspector = `document.querySelector('[aria-label="Floorplan inspector"]')`;
  const title = `(${inspector}?.querySelector('h2')?.textContent??'')`;
  const swatch = (label) =>
    `${inspector}.querySelector('button[aria-label=${JSON.stringify(label)}]')`;
  const pill = `[...document.querySelectorAll('[role="status"]')].find(e=>/selected|Tap lights/.test(e.textContent))`;
  const radial = `document.querySelector('[aria-label$="quick controls"]')`;

  try {
    await cdp.send('Page.navigate', { url: base + '/map' });
    await cdp.send('Page.bringToFront');
    await until(`!!${button(name)}`, 'Floorplan tab available');
    await click(button(name));
    await until(`!!document.querySelector('canvas')`, 'Map renders');

    // Where the map is, and the part of the screen it has.
    const view = async () => {
      await pause(350);
      return evaluate(
        `(()=>{const c=document.querySelector('canvas').parentElement,r=c.getBoundingClientRect(),v=c.floorplanView;return{x:v.x,y:v.y,scale:v.scale,left:r.left,top:r.top,width:r.width,height:r.height};})()`,
      );
    };
    // Scene -> screen location of a grid cell.
    const point = async (x, y) => {
      const v = await view();
      return {
        x: v.left + v.x + (x * 32 + 16) * v.scale,
        y: v.top + v.y + (y * 32 + 16) * v.scale,
      };
    };
    const near = (a, b, tolerance = 1.5) => Math.abs(a - b) <= tolerance;
    const check = (ok, message, detail) => {
      if (!ok) throw Error(message + ': ' + JSON.stringify(detail));
      checks.push(message);
    };
    const visible = async (x, y) => {
      const [v, p] = [await view(), await point(x, y)];
      return (
        p.x >= v.left + 20 &&
        p.x <= v.left + v.width - 20 &&
        p.y >= v.top + 20 &&
        p.y <= v.top + v.height - 20
      );
    };
    const reset = `document.querySelector('button[aria-label="Show whole floor"]')`;
    // Keeping the zoom can leave a wide floor partly outside the map.
    const reveal = async (x, y) => {
      if (!(await visible(x, y))) await click(reset);
    };
    const tap = async (x, y, modifiers = 0) => {
      await reveal(x, y);
      const p = await point(x, y);
      await pointer('down', p, modifiers);
      await pointer('up', p, modifiers);
      await pause();
    };
    const hold = async (x, y) => {
      await reveal(x, y);
      const p = await point(x, y);
      await pointer('down', p);
      await pause(650);
      await pointer('up', p);
      await pause();
    };

    // 1. A tap opens one light with the everyday controls on top.
    const whole = await view();
    await tap(3, 2);
    await until(`${title}==='Living room lamp'`, 'Tap opens the light');
    const opened = await view();
    check(
      opened.width < whole.width || opened.height < whole.height,
      'The controls take room from the map',
      { whole, opened },
    );
    check(
      near(opened.scale, whole.scale, 1e-6) && (await visible(3, 2)),
      'Opening controls keeps the zoom and the light in view',
      { whole, opened },
    );
    await until(
      `!!${swatch('Warm white')}&&!!${swatch('Orange')}&&!!${swatch('Any color')}`,
      'Panel offers whites, colors and any color',
    );
    await never(
      `${inspector}.querySelector('[role="tablist"]')`,
      'Panel has no color tabs',
    );
    await never(
      `${inspector}.querySelector('details')?.open`,
      'Less used controls start folded under More',
    );
    await until(
      `(()=>{const i=${inspector}.getBoundingClientRect(),p=${inspector}.querySelector('button[aria-label="Turn off"],button[aria-label="Turn on"]').getBoundingClientRect(),s=${swatch('Warm white')}.getBoundingClientRect();return p.top>=i.top&&p.bottom<=i.bottom&&s.top<i.bottom;})()`,
      'Power and the first swatches show without scrolling',
    );
    await shot('single');

    // 2. Tapping another light replaces; plain floor closes.
    await tap(13, 2);
    await until(
      `${title}==='Kitchen counter'`,
      'Tapping another light replaces',
    );
    await tap(9, 9);
    await until(`!${inspector}`, 'Tapping plain floor closes the panel');
    const closed = await view();
    check(
      near(closed.scale, whole.scale, 1e-6) &&
        near(closed.x, whole.x) &&
        near(closed.y, whole.y),
      'Closing returns an untouched map to the whole floor',
      { whole, closed },
    );
    await never(reset, 'A map that shows the whole floor offers no reset');

    // 3. Holding a light adds it and never opens the radial controls.
    await tap(3, 2);
    await until(`${title}==='Living room lamp'`, 'Light reopens');
    await hold(6, 4);
    await until(`${title}==='Living room'`, 'Hold adds the second light');
    await never(radial, 'Hold opens no radial quick controls');
    await until(
      `!!${pill}&&${pill}.textContent.includes('2 selected')`,
      'Map shows the selection and how to change it',
    );
    await tap(13, 2);
    await until(`${title}==='3 lights'`, 'Tap adds while selecting');
    await tap(13, 2);
    await until(`${title}==='Living room'`, 'Tap again removes');
    await tap(4, 5);
    await never(
      `${title}!=='Living room'`,
      'A sensor tap leaves the selection alone',
    );

    // 4. One swatch colors every selected light. The lamp that is off takes
    // the color without turning on, because another selected light shows it.
    await request('/api/__fixture/live-controls', { clear: true });
    await click(swatch('Orange'));
    await until(
      `${swatch('Orange')}.getAttribute('aria-pressed')==='true'`,
      'Picked swatch is marked',
    );
    let sent = await commands();
    const orange = sent.filter(
      (c) => c.color && Math.round(c.color.h) === 28 && c.color.s === 1,
    );
    if (
      !['living_room_lamp', 'living_room_floor_lamp'].every((key) =>
        orange.some((c) => c.device_key === 'zigbee2mqtt/' + key),
      )
    )
      throw Error('Swatch did not reach both lights: ' + JSON.stringify(sent));
    checks.push('One swatch colors every selected light');
    await shot('selection');

    // 5. A room tap while selecting changes nothing; a hold adds the room.
    await tap(17, 6);
    await never(
      `${title}!=='Living room'`,
      'A stray room tap leaves the selection alone',
    );
    await hold(17, 6);
    await until(`${title}==='4 lights'`, 'Holding a room adds its lights');

    // 6. Any color: one wheel, dragged live.
    if (
      await evaluate(
        `${swatch('Any color')}.getAttribute('aria-expanded')`,
      ).then((value) => value !== 'true')
    )
      await click(swatch('Any color'));
    const wheel = `${inspector}.querySelector('[data-color-wheel]')`;
    await until(`!!${wheel}`, 'Any color shows the wheel');
    await request('/api/__fixture/live-controls', { clear: true });
    const w = await center(wheel);
    // Three o'clock at 80 % radius: hue 90, saturation 0.8.
    const from = { x: w.x + w.w * 0.1, y: w.y };
    const to = { x: w.x + w.w * 0.4, y: w.y };
    await pointer('down', from, 0, true);
    await pointer('move', to, 0, true);
    await pause(200);
    await pointer('up', to, 0, true);
    await pause(400);
    sent = await commands();
    const last = sent.filter((c) => c.color).at(-1);
    if (
      !last ||
      Math.abs(last.color.h - 90) > 3 ||
      Math.abs(last.color.s - 0.8) > 0.05
    )
      throw Error('Wheel drag sent ' + JSON.stringify(last));
    if (new Set(sent.map((c) => c.device_key)).size !== 4)
      throw Error('Wheel did not reach all four lights');
    checks.push('Wheel drag colors the whole selection');
    await shot('wheel');

    // 7. More holds the rest.
    await click(`${inspector}.querySelector('details > summary')`);
    await until(
      `[...${inspector}.querySelectorAll('details h3')].some(h=>h.textContent==='Scenes')`,
      'Scenes sit under More',
    );
    await shot('more');

    // 8. Done ends the selection.
    await click(button('Done'));
    await until(`!${pill}&&!${inspector}`, 'Done clears the selection');

    // A color picked for a light that is off turns it on: it is meant to be
    // seen. A white goes out as a temperature where the light has one.
    await tap(6, 4);
    await until(`${title}==='Floor lamp'`, 'The light that is off opens');
    await request('/api/__fixture/live-controls', { clear: true });
    await request('/api/__fixture/live-controls', {});
    const off = (await commands()).length;
    await click(swatch('Warm white'));
    await pause(300);
    const woke = (await commands()).slice(off).at(-1);
    if (!woke || woke.power !== true || woke.color?.ct !== 2700)
      throw Error('Warm white on an off light sent ' + JSON.stringify(woke));
    checks.push('Picking a color wakes a light that is off');

    // 9. A room tap opens the whole room, scenes included.
    await tap(17, 6);
    await until(`${title}==='Kitchen'`, 'Tapping a room opens it');
    await until(
      `!!${swatch('Warm white')}&&[...${inspector}.querySelectorAll('h3')].some(h=>h.textContent==='Scenes')`,
      'Room panel shares the color control and keeps scenes visible',
    );
    await shot('room');

    // 10. Ctrl-click adds on a computer.
    if (!touch) {
      await tap(3, 2);
      await until(`${title}==='Living room lamp'`, 'Light opens from room');
      await tap(13, 2, 2);
      await until(`${title}==='2 lights'`, 'Ctrl-click adds a light');
      await click(button('Done'));
    }
    // 11. A map the user zoomed keeps that zoom: opening centers the light,
    // resizing and closing leave the zoom alone, and one button resets it.
    if (await evaluate(`!!${inspector}`))
      await click(
        `${inspector}.querySelector('[aria-label="Close controls"]')`,
      );
    await until(`!${inspector}`, 'Controls closed before zooming');
    const fitted = await view();
    const middle = {
      x: fitted.left + fitted.width / 2,
      y: fitted.top + fitted.height / 2,
    };
    for (let i = 0; i < 8; i++)
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        ...middle,
        deltaX: 0,
        deltaY: -100,
      });
    const zoomed = await view();
    check(zoomed.scale > fitted.scale * 2.3, 'Wheel zooms the map', zoomed);
    await until(`!!${reset}`, 'A cut off floor offers to show the whole floor');
    await tap(6, 4);
    await until(`${title}==='Floor lamp'`, 'Light opens on the zoomed map');
    const focused = await view();
    const lamp = await point(6, 4);
    check(
      near(focused.scale, zoomed.scale, 1e-6) &&
        near(lamp.x, focused.left + focused.width / 2) &&
        near(lamp.y, focused.top + focused.height / 2),
      'Opening on a zoomed map keeps the zoom and centers the light',
      { focused, lamp },
    );
    await shot('zoomed');
    const handle = `${inspector}.querySelector('[role="separator"]')`;
    if (await evaluate(`!!${handle}&&${handle}.offsetParent!==null`)) {
      const grip = await center(handle);
      await pointer('down', grip, 0, true);
      await pointer('move', { x: grip.x, y: grip.y - 140 }, 0, true);
      await pointer('up', { x: grip.x, y: grip.y - 140 }, 0, true);
      const resized = await view();
      check(
        resized.height < focused.height - 100 &&
          near(resized.scale, zoomed.scale, 1e-6) &&
          (await visible(6, 4)),
        'Resizing the controls keeps the zoom and the light in view',
        { focused, resized },
      );
      await shot('resized');
    }
    await click(`${inspector}.querySelector('[aria-label="Close controls"]')`);
    await until(`!${inspector}`, 'Controls close on the zoomed map');
    check(
      near((await view()).scale, zoomed.scale, 1e-6),
      'Closing keeps the zoom the user chose',
      await view(),
    );
    await click(reset);
    await pause(400);
    const restored = await view();
    check(
      near(restored.scale, fitted.scale, 1e-6) &&
        near(restored.x, fitted.x) &&
        near(restored.y, fitted.y),
      'Show whole floor resets the map',
      { fitted, restored },
    );
    await never(reset, 'The reset goes away once the whole floor shows');
    return { checks, passed: true, width };
  } finally {
    await fetch(`${base}/api/v1/config/floorplans/${id}`, { method: 'DELETE' });
  }
}
