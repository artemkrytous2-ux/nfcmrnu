"use client";

import Image from "next/image";
import { useState } from "react";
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
  const failed = Boolean(src) && failedSrc === src;
  const showImage = Boolean(src) && !failed;
  const optimize = showImage && canOptimizeRemote(src);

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
            onError={() => setFailedSrc(src)}
          />
        ) : (
          // data:/blob:/external URLs and failed-optimizer fallbacks stay as plain img.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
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
