"use client";

import { forwardRef } from "react";
import { reviewFlyerPlatformLabel, type ReviewPlatform } from "@/lib/marketing-qr";

/**
 * Immutable template: `public/brand/review-flyer-reference.png` (724×1024).
 * Rendered @2× for crisp PNG/PDF. Only overlays: live QR + platform caption.
 */
const REF_W = 724;
const REF_H = 1024;
const S = 2;

export const REVIEW_FLYER_WIDTH = REF_W * S;
export const REVIEW_FLYER_HEIGHT = REF_H * S;

const FONT = 'var(--font-manrope), Manrope, ui-sans-serif, sans-serif';
const INK = "#141414";

/**
 * Rounded QR frame measured on the reference PNG (pixel edges):
 * left 197, right 525, top 418, bottom 740 → 328×322, center (361, 579).
 */
const FRAME = {
  left: 197,
  right: 525,
  top: 418,
  bottom: 740,
} as const;

const FRAME_CX = (FRAME.left + FRAME.right) / 2;
const FRAME_CY = (FRAME.top + FRAME.bottom) / 2;
const FRAME_SIDE = Math.min(FRAME.right - FRAME.left, FRAME.bottom - FRAME.top);

/** Even inset from the measured frame — square QR, scannable size. */
const QR_PAD_REF = 41;
const QR_SIZE_REF = FRAME_SIDE - QR_PAD_REF * 2;
const QR_LEFT_REF = FRAME_CX - QR_SIZE_REF / 2;
const QR_TOP_REF = FRAME_CY - QR_SIZE_REF / 2;

/** White wipe covers the drawn placeholder + «QR-код», stays inside the frame stroke. */
const WIPE_INSET_REF = 22;
const WIPE = {
  left: (FRAME.left + WIPE_INSET_REF) * S,
  top: (FRAME.top + WIPE_INSET_REF) * S,
  width: (FRAME.right - FRAME.left - WIPE_INSET_REF * 2) * S,
  height: (FRAME.bottom - FRAME.top - WIPE_INSET_REF * 2) * S,
};

const QR_SIZE = QR_SIZE_REF * S;
const QR_LEFT = QR_LEFT_REF * S;
const QR_TOP = QR_TOP_REF * S;

/** Platform caption under the original sage pill (ref y ≈ 968). */
const PLATFORM_TOP = 964 * S;
/** ~18% larger than previous 26px — still fits above the canvas edge. */
const PLATFORM_FONT_SIZE = 31;

export type ReviewFlyerCanvasProps = {
  platform: ReviewPlatform;
  qrDataUrl: string;
};

export const ReviewFlyerCanvas = forwardRef<HTMLDivElement, ReviewFlyerCanvasProps>(
  function ReviewFlyerCanvas({ platform, qrDataUrl }, ref) {
    const platformLabel = reviewFlyerPlatformLabel(platform);

    return (
      <div
        ref={ref}
        style={{
          position: "relative",
          width: REVIEW_FLYER_WIDTH,
          height: REVIEW_FLYER_HEIGHT,
          boxSizing: "border-box",
          overflow: "hidden",
          background: "#FFFFFF",
          fontFamily: FONT,
        }}
      >
        {/* Unmodified original artwork */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/brand/review-flyer-reference.png"
          alt=""
          width={REVIEW_FLYER_WIDTH}
          height={REVIEW_FLYER_HEIGHT}
          draggable={false}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "fill",
            display: "block",
            pointerEvents: "none",
            userSelect: "none",
          }}
        />

        {/* Cover only the placeholder QR artwork inside the measured frame */}
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            left: WIPE.left,
            top: WIPE.top,
            width: WIPE.width,
            height: WIPE.height,
            background: "#FFFFFF",
            boxSizing: "border-box",
          }}
        />

        {/* Live QR — dead-center of the measured frame, even padding, square */}
        <div
          style={{
            position: "absolute",
            left: QR_LEFT,
            top: QR_TOP,
            width: QR_SIZE,
            height: QR_SIZE,
            boxSizing: "border-box",
          }}
        >
          {qrDataUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={qrDataUrl}
              alt="QR-код отзыва"
              width={QR_SIZE}
              height={QR_SIZE}
              style={{
                width: QR_SIZE,
                height: QR_SIZE,
                display: "block",
                objectFit: "contain",
              }}
            />
          ) : null}
        </div>

        {/* Only extra element: platform name under the original pill */}
        <p
          style={{
            position: "absolute",
            left: 24 * S,
            right: 24 * S,
            top: PLATFORM_TOP,
            margin: 0,
            textAlign: "center",
            fontFamily: FONT,
            fontSize: PLATFORM_FONT_SIZE,
            lineHeight: 1.2,
            fontWeight: 600,
            letterSpacing: "-0.01em",
            color: INK,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {platformLabel}
        </p>
      </div>
    );
  },
);
