"use client";

import Image from "next/image";
import { useState } from "react";
import { toMenuPhotoBrowserUrl } from "@/lib/photos";
import { isSupabasePublicStorageUrl } from "@/lib/supabase-url";

export function DishPhoto({
  src,
  alt,
  className = "",
  priority = false,
  sizes = "50vw",
}: {
  src: string;
  alt: string;
  className?: string;
  /** LCP / above-the-fold image: eager + high fetch priority. */
  priority?: boolean;
  /** Used with Next.js image optimization for remote Storage URLs. */
  sizes?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [browserSrc, setBrowserSrc] = useState<string | null>(null);
  const activeSrc = browserSrc || src;
  const failed = Boolean(src) && failedSrc === src;
  const showImage = Boolean(activeSrc) && !failed;
  const optimize = showImage && !browserSrc && canOptimizeRemote(src);

  return (
    <div className={`menu-photo relative overflow-hidden ${className}`}>
      {/* Stable size box + soft placeholder until the first paint / on error. */}
      <div className="menu-photo-fallback absolute inset-0" aria-hidden="true" />
      {showImage ? (
        optimize ? (
          <Image
            src={src}
            alt={alt}
            fill
            sizes={sizes}
            priority={priority}
            decoding="async"
            className="object-cover"
            onError={() => {
              const proxy = toMenuPhotoBrowserUrl(src);
              if (proxy && proxy !== src) {
                setBrowserSrc(proxy);
                return;
              }
              setFailedSrc(src);
            }}
          />
        ) : (
          // data:/blob:/proxy fallbacks stay as plain img (same-origin /sb when possible).
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={activeSrc}
            alt={alt}
            className="absolute inset-0 h-full w-full object-cover"
            loading={priority ? "eager" : "lazy"}
            decoding="async"
            fetchPriority={priority ? "high" : "auto"}
            onError={() => setFailedSrc(src)}
          />
        )
      ) : null}
    </div>
  );
}

function canOptimizeRemote(src: string) {
  return isSupabasePublicStorageUrl(src);
}
