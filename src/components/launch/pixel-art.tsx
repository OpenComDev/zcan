"use client";

import { useEffect, useRef } from "react";
import { toRgba } from "@/lib/launch/art";
import { SIZE, type Art } from "@/lib/launch/format";

/** Draws inscription artwork at its real 32×32 size, scaled up with hard edges. */
export function PixelArt({ art, label, className = "" }: { art: Art; label: string; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    ref.current?.getContext("2d")?.putImageData(new ImageData(toRgba(art), SIZE, SIZE), 0, 0);
  }, [art]);
  return <canvas ref={ref} width={SIZE} height={SIZE} role="img" aria-label={label} className={`aspect-square [image-rendering:pixelated] ${className}`} />;
}
