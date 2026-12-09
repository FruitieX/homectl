import { useCallback, useEffect, useRef, useState } from 'react';
import { getColorSync, getPaletteSync } from 'colorthief';
import Color, { type ColorInstance } from 'color';
import { Clipboard, Dices } from 'lucide-react';
import type { Device } from '@/bindings/Device';
import { usePastedImage } from '@/hooks/pastedImage';
import { useLiveDeviceControls } from '@/hooks/useLiveDeviceControls';
import { getPower } from '@/lib/colors';
import { lightColorTargets } from '@/lib/lightColor';
import { ColorSlider } from '@/ui/ColorSlider';
import { Button } from '@/ui/primitives/button';

async function clipboardImage(): Promise<HTMLImageElement | undefined> {
  const items = await navigator.clipboard.read().catch((error) => {
    console.error(error);
  });
  if (!items) return;
  for (const item of items) {
    for (const type of item.types) {
      if (!type.startsWith('image/')) continue;
      const blob = await item.getType(type);
      return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = reject;
        image.src = window.URL.createObjectURL(blob);
      });
    }
  }
}

/**
 * Colors taken from a pasted image: one swatch colors every light, "Spread"
 * gives each light its own color from the palette.
 */
export function ImagePalette({
  devices,
  connected,
}: {
  devices: Device[];
  connected: boolean;
}) {
  const setState = useLiveDeviceControls();
  const { chromatic } = lightColorTargets(devices);
  const [image, setImage] = usePastedImage();
  const container = useRef<HTMLDivElement | null>(null);
  const [palette, setPalette] = useState<string[]>([]);
  const [saturation, setSaturation] = useState(0.5);
  const [brightness, setBrightness] = useState(1);

  useEffect(() => {
    if (!image) return;
    image.style.objectFit = 'contain';
    image.style.width = '100%';
    image.style.height = '100%';
    container.current?.replaceChildren(image);
    setPalette(
      [getColorSync(image), ...(getPaletteSync(image) ?? [])]
        .filter((color) => color !== null)
        .map((color) => Color(color.array(), 'rgb').value(100).hex()),
    );
  }, [image]);

  const colors: ColorInstance[] = palette.map((hex) => {
    const hsv = Color(hex).hsv();
    const adjusted =
      saturation > 0.5
        ? hsv.saturate(saturation * 2 - 1)
        : hsv.desaturate(1 - saturation * 2);
    return Color({ h: adjusted.hue(), s: adjusted.saturationv(), v: 100 });
  });
  const send = useCallback(
    (device: Device, color: ColorInstance) =>
      setState(device, getPower(device.data), brightness, {
        h: Math.round(color.hue()),
        s: color.saturationv() / 100,
      }),
    [brightness, setState],
  );

  if (chromatic.length === 0) return null;
  const preview = colors[0] ?? Color('#888888');
  return (
    <fieldset disabled={!connected} className="min-w-0 space-y-3">
      <div
        ref={container}
        className={image ? 'h-32 w-full' : 'hidden'}
        aria-hidden="true"
      />
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
            const pasted = await clipboardImage();
            if (pasted) setImage(pasted);
          }}
        >
          <Clipboard className="size-4" />
          Paste image
        </Button>
        {chromatic.length > 1 && (
          <Button
            variant="outline"
            size="sm"
            disabled={!colors.length}
            onClick={() =>
              chromatic.forEach(
                (device, index) =>
                  void send(device, colors[index % colors.length]),
              )
            }
          >
            <Dices className="size-4" />
            Spread across lights
          </Button>
        )}
      </div>
      {colors.length > 0 && (
        <>
          <div className="flex flex-wrap gap-2">
            {colors.map((color, index) => (
              <button
                key={index}
                type="button"
                aria-label={`Image color ${index + 1}`}
                className="size-10 shrink-0 rounded-full border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring"
                style={{ background: color.hex() }}
                onClick={() =>
                  chromatic.forEach((device) => void send(device, color))
                }
              />
            ))}
          </div>
          <div className="flex gap-2 text-xs [&>div]:min-w-0 [&>div]:flex-1">
            <ColorSlider
              label="Saturation"
              channel="saturation"
              color={preview}
              onChange={(event) =>
                setSaturation(Number(event.currentTarget.value) / 100)
              }
              min={0}
              max={100}
              value={saturation * 100}
            />
            <ColorSlider
              label="Brightness"
              channel="brightness"
              color={preview}
              onChange={(event) =>
                setBrightness(Number(event.currentTarget.value) / 100)
              }
              min={0}
              max={100}
              value={brightness * 100}
            />
          </div>
        </>
      )}
    </fieldset>
  );
}
