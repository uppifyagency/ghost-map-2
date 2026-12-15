// Refraction for the glass. A displacement field bends what is behind the rim of a rounded rectangle toward
// its middle, the way a thick convex edge does, and leaves the middle alone so the glass stays calm and
// readable there. One SVG filter per glass surface, sized to it, used through backdrop-filter (Chromium only).
import { useLayoutEffect, useRef, useState } from 'preact/hooks';

export type Shape = { readonly width: number; readonly height: number; readonly radius: number };

/**
 * `rim`: width of the bent band at the edge. `reach`: how far (px) the outermost pixel looks inward. `frost`: the
 * blur of the middle, the same as `--glass-blur` in panel.css, which the glass uses when the lens is off.
 * `rimBlur`: the light blur of the bent band, so the rim reads as glass and not as a sharp copy.
 */
export const LENS = { rim: 18, reach: 22, frost: 12, rimBlur: 1.2 } as const;

/** Distance in from the nearest edge and the outward normal there, for a point inside a rounded rectangle. */
export function edgeAt(s: Shape, x: number, y: number): { readonly d: number; readonly nx: number; readonly ny: number } {
  const r = Math.max(0, Math.min(s.radius, s.width / 2, s.height / 2));
  const px = x - s.width / 2;
  const py = y - s.height / 2;
  const sx = px < 0 ? -1 : 1;
  const sy = py < 0 ? -1 : 1;
  const qx = Math.abs(px) - (s.width / 2 - r);
  const qy = Math.abs(py) - (s.height / 2 - r);
  if (qx > 0 && qy > 0) {
    const l = Math.hypot(qx, qy);
    return { d: r - l, nx: (sx * qx) / l, ny: (sy * qy) / l };
  }
  const dx = s.width / 2 - Math.abs(px);
  const dy = s.height / 2 - Math.abs(py);
  return dx < dy ? { d: dx, nx: sx, ny: 0 } : { d: dy, nx: 0, ny: sy };
}

/**
 * RGBA pixels for feDisplacementMap with scale `2 * reach`: R and G carry the offset (128 is none), B is how much
 * of the bent image shows (0 in the middle, 255 at the edge), A is opaque. The bend follows a circular bevel:
 * flat where the rim starts, steepest at the edge.
 */
export function lensField(s: Shape, rim: number = LENS.rim, reach: number = LENS.reach): Uint8ClampedArray<ArrayBuffer> {
  const w = Math.max(1, Math.round(s.width));
  const h = Math.max(1, Math.round(s.height));
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const e = edgeAt(s, x + 0.5, y + 0.5);
      const t = Math.min(1, Math.max(0, 1 - e.d / rim));
      const bend = reach * (1 - Math.sqrt(1 - t * t));
      const k = (y * w + x) * 4;
      out[k] = Math.round(255 * (0.5 - (e.nx * bend) / (2 * reach)));
      out[k + 1] = Math.round(255 * (0.5 - (e.ny * bend) / (2 * reach)));
      out[k + 2] = Math.round(255 * t * t * (3 - 2 * t));
      out[k + 3] = 255;
    }
  }
  return out;
}

function fieldUrl(s: Shape): string | null {
  const w = Math.max(1, Math.round(s.width));
  const h = Math.max(1, Math.round(s.height));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx === null) return null;
  ctx.putImageData(new ImageData(lensField(s), w, h), 0, 0);
  return canvas.toDataURL();
}

type Built = { readonly shape: Shape; readonly url: string };

/** How long a size must hold before the field is rebuilt, so a resize animation does not rebuild it every frame. */
const SETTLE_MS = 140;

/**
 * The lens of one glass surface. `ref` goes on the glass element, `style` sets `--lens` for panel.css, and
 * `defs` renders the filter. The middle of the backdrop gets the regular blur, the rim a light one plus the bend.
 */
export function useLens<T extends HTMLElement>(id: string, enabled: boolean) {
  const ref = useRef<T>(null);
  const [built, setBuilt] = useState<Built | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!enabled || el === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = '';
    const build = (): void => {
      const r = el.getBoundingClientRect();
      const shape = { width: r.width, height: r.height, radius: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0 };
      const key = `${Math.round(shape.width)}x${Math.round(shape.height)}r${Math.round(shape.radius)}`;
      if (key === last || shape.width < 2 || shape.height < 2) return;
      last = key;
      const url = fieldUrl(shape);
      if (url !== null) setBuilt({ shape, url });
    };
    build();
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(build, SETTLE_MS);
    });
    ro.observe(el);
    return () => {
      clearTimeout(timer);
      ro.disconnect();
    };
  }, [enabled]);
  if (!enabled || built === null) return { ref, style: undefined, defs: null };
  const w = Math.round(built.shape.width);
  const h = Math.round(built.shape.height);
  return {
    ref,
    style: { '--lens': `url(#${id})` },
    defs: (
      <svg class="defs" width="0" height="0" aria-hidden="true" focusable="false">
        <filter id={id} x="0" y="0" width={w} height={h} filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
          <feImage href={built.url} x="0" y="0" width={w} height={h} preserveAspectRatio="none" result="field" />
          <feColorMatrix in="field" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 1 0 0" result="rim" />
          <feGaussianBlur in="SourceGraphic" stdDeviation={LENS.frost} result="frost" />
          <feDisplacementMap in="SourceGraphic" in2="field" scale={2 * LENS.reach} xChannelSelector="R" yChannelSelector="G" result="bent" />
          <feGaussianBlur in="bent" stdDeviation={LENS.rimBlur} result="bentSoft" />
          <feComposite in="bentSoft" in2="rim" operator="in" result="edge" />
          <feComposite in="frost" in2="rim" operator="out" result="middle" />
          <feComposite in="edge" in2="middle" operator="arithmetic" k1="0" k2="1" k3="1" k4="0" />
        </filter>
      </svg>
    ),
  };
}
