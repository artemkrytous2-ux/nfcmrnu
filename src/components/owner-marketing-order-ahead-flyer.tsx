"use client";

import { forwardRef, type CSSProperties } from "react";

export const ORDER_AHEAD_FLYER_WIDTH = 1080;
export const ORDER_AHEAD_FLYER_HEIGHT = 1920;

/** Warm milk-cream poster palette — print-oriented, not UI chrome. */
const BG = "#F6F1E9";
const INK = "#141414";
const MUTED = "#4A433C";
const SAND = "#C9B49A";
const SAND_WASH = "rgba(201, 180, 154, 0.22)";
const HAIRLINE = "rgba(20, 20, 20, 0.16)";

/** Project Manrope (layout `--font-manrope`) — proportional poster face, no mono/system stacks. */
const FONT = 'var(--font-manrope), Manrope, ui-sans-serif, sans-serif';

const BENEFITS = [
  { key: "early", label: "Заказывайте заранее", icon: "clock" },
  { key: "queue", label: "Без очередей", icon: "queue" },
  { key: "wait", label: "Без ожидания приготовления", icon: "cloche" },
  { key: "pickup", label: "Пришли и забрали", icon: "bag" },
] as const;

type BenefitIcon = (typeof BENEFITS)[number]["icon"];

export type OrderAheadFlyerCanvasProps = {
  appTitle: string;
  appIconSrc: string;
  qrDataUrl: string;
  /** Free-form offer text. Empty string hides the discount badge. */
  discountLabel: string;
};

export const OrderAheadFlyerCanvas = forwardRef<HTMLDivElement, OrderAheadFlyerCanvasProps>(
  function OrderAheadFlyerCanvas({ appTitle, appIconSrc, qrDataUrl, discountLabel }, ref) {
    const title = appTitle.trim() || "Приложение";
    const titleSize = title.length > 32 ? 44 : title.length > 20 ? 52 : 60;
    const offerLen = discountLabel.length;
    const offerSize = offerLen > 70 ? 30 : offerLen > 42 ? 34 : 40;

    return (
      <div
        ref={ref}
        style={{
          position: "relative",
          width: ORDER_AHEAD_FLYER_WIDTH,
          height: ORDER_AHEAD_FLYER_HEIGHT,
          boxSizing: "border-box",
          overflow: "hidden",
          background: BG,
          color: INK,
          fontFamily: FONT,
        }}
      >
        {/* Soft organic washes — barely-there sand forms in corners */}
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            top: -280,
            left: -320,
            width: 780,
            height: 720,
            borderRadius: "58% 42% 55% 45%",
            background: SAND_WASH,
            transform: "rotate(-12deg)",
            pointerEvents: "none",
          }}
        />
        <div
          aria-hidden="true"
          style={{
            position: "absolute",
            right: -300,
            bottom: -340,
            width: 820,
            height: 760,
            borderRadius: "46% 54% 48% 52%",
            background: SAND_WASH,
            transform: "rotate(18deg)",
            pointerEvents: "none",
          }}
        />

        <div
          style={{
            position: "relative",
            zIndex: 1,
            height: "100%",
            boxSizing: "border-box",
            display: "flex",
            flexDirection: "column",
            padding: "88px 64px 72px",
          }}
        >
          {/* 1. App mark + venue / app name */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 32,
              minHeight: 136,
              flexShrink: 0,
            }}
          >
            <div
              style={{
                width: 136,
                height: 136,
                borderRadius: 34,
                border: `2.5px solid ${SAND}`,
                boxSizing: "border-box",
                overflow: "hidden",
                background: BG,
                flexShrink: 0,
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={appIconSrc}
                alt=""
                {...(appIconSrc.startsWith("http") || appIconSrc.startsWith("//")
                  ? { crossOrigin: "anonymous" as const }
                  : {})}
                width={136}
                height={136}
                style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
              />
            </div>
            <div
              aria-hidden="true"
              style={{
                width: 2,
                height: 96,
                background: HAIRLINE,
                flexShrink: 0,
              }}
            />
            <p
              style={{
                margin: 0,
                minWidth: 0,
                fontFamily: FONT,
                fontSize: titleSize,
                lineHeight: 1.18,
                fontWeight: 650,
                letterSpacing: "-0.018em",
                color: INK,
                wordBreak: "break-word",
              }}
            >
              {title}
            </p>
          </div>

          {/* 2. Hero headline — dominant poster element */}
          <div
            style={{
              marginTop: 64,
              display: "flex",
              justifyContent: "center",
              alignItems: "flex-start",
              gap: 10,
              flexShrink: 0,
            }}
          >
            <h1
              style={{
                margin: 0,
                textAlign: "center",
                fontFamily: FONT,
                fontSize: 108,
                lineHeight: 1.04,
                fontWeight: 700,
                letterSpacing: "-0.028em",
                color: INK,
                maxWidth: 920,
              }}
            >
              Заказывайте
              <br />
              заранее!
            </h1>
            <Sparkles />
          </div>

          {/* 3. Elegant discount capsule — free-form offer text */}
          {discountLabel ? (
            <div
              style={{
                marginTop: 36,
                display: "flex",
                justifyContent: "center",
                flexShrink: 0,
                width: "100%",
              }}
            >
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 22,
                  maxWidth: "100%",
                  justifyContent: "center",
                  padding: "22px 40px",
                  borderRadius: 999,
                  border: `2px solid ${SAND}`,
                  boxSizing: "border-box",
                }}
              >
                <span style={{ flexShrink: 0, display: "grid", placeItems: "center" }}>
                  <PercentTagIcon />
                </span>
                <div
                  style={{ width: 2, alignSelf: "stretch", minHeight: 42, background: HAIRLINE, flexShrink: 0 }}
                  aria-hidden="true"
                />
                <p
                  style={{
                    margin: 0,
                    minWidth: 0,
                    maxWidth: 760,
                    fontFamily: FONT,
                    fontSize: offerSize,
                    lineHeight: 1.25,
                    fontWeight: 650,
                    letterSpacing: "-0.014em",
                    color: INK,
                    textAlign: "left",
                    overflowWrap: "anywhere",
                    wordBreak: "break-word",
                  }}
                >
                  {discountLabel}
                </p>
              </div>
            </div>
          ) : (
            <div style={{ marginTop: 28, height: 28 }} aria-hidden="true" />
          )}

          {/* 4–5. Large QR + caption */}
          <div
            style={{
              marginTop: 36,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              flex: "1 1 auto",
              justifyContent: "center",
              minHeight: 0,
            }}
          >
            <div
              style={{
                position: "relative",
                width: 460,
                height: 460,
                boxSizing: "border-box",
                padding: 30,
              }}
            >
              <CornerFrame />
              <div
                style={{
                  width: "100%",
                  height: "100%",
                  display: "grid",
                  placeItems: "center",
                  boxSizing: "border-box",
                }}
              >
                {qrDataUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={qrDataUrl}
                    alt="QR-код меню"
                    width={380}
                    height={380}
                    style={{ width: 380, height: 380, display: "block" }}
                  />
                ) : (
                  <span
                    style={{
                      color: MUTED,
                      fontSize: 36,
                      fontFamily: FONT,
                    }}
                  >
                    QR
                  </span>
                )}
              </div>
            </div>
            <p
              style={{
                margin: "24px 0 0",
                fontFamily: FONT,
                fontSize: 40,
                lineHeight: 1.25,
                fontWeight: 600,
                letterSpacing: "-0.012em",
                color: INK,
              }}
            >
              Скачайте приложение
            </p>
          </div>

          {/* 6. Benefits — stacked horizontal rows, shared icon/text columns */}
          <div
            style={{
              marginTop: 44,
              flexShrink: 0,
              display: "flex",
              justifyContent: "center",
            }}
          >
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 38,
                width: "100%",
                maxWidth: 900,
              }}
            >
              {BENEFITS.map((item) => (
                <div
                  key={item.key}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 32,
                    minHeight: 88,
                  }}
                >
                  <div
                    style={{
                      width: 88,
                      height: 88,
                      flexShrink: 0,
                      display: "grid",
                      placeItems: "center",
                    }}
                  >
                    <BenefitIcon kind={item.icon} />
                  </div>
                  <p
                    style={{
                      margin: 0,
                      minWidth: 0,
                      fontFamily: FONT,
                      fontSize: 46,
                      lineHeight: 1.22,
                      fontWeight: 600,
                      letterSpacing: "-0.016em",
                      color: INK,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {item.label}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  },
);

function Sparkles() {
  return (
    <svg
      width="44"
      height="78"
      viewBox="0 0 44 78"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0, marginTop: 18 }}
    >
      <path d="M10 14 L24 4" stroke={SAND} strokeWidth="3" strokeLinecap="round" />
      <path d="M14 34 L34 18" stroke={SAND} strokeWidth="3" strokeLinecap="round" />
      <path d="M12 56 L30 44" stroke={SAND} strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

function CornerFrame() {
  const arm = 64;
  const thick = 3.5;
  const color = INK;
  const common: CSSProperties = {
    position: "absolute",
    width: arm,
    height: arm,
    boxSizing: "border-box",
    pointerEvents: "none",
  };
  return (
    <>
      <span
        style={{
          ...common,
          top: 0,
          left: 0,
          borderTop: `${thick}px solid ${color}`,
          borderLeft: `${thick}px solid ${color}`,
        }}
      />
      <span
        style={{
          ...common,
          top: 0,
          right: 0,
          borderTop: `${thick}px solid ${color}`,
          borderRight: `${thick}px solid ${color}`,
        }}
      />
      <span
        style={{
          ...common,
          bottom: 0,
          left: 0,
          borderBottom: `${thick}px solid ${color}`,
          borderLeft: `${thick}px solid ${color}`,
        }}
      />
      <span
        style={{
          ...common,
          bottom: 0,
          right: 0,
          borderBottom: `${thick}px solid ${color}`,
          borderRight: `${thick}px solid ${color}`,
        }}
      />
    </>
  );
}

function PercentTagIcon() {
  return (
    <svg width="44" height="44" viewBox="0 0 44 44" fill="none" aria-hidden="true">
      <path
        d="M12 22 L22 8 H32 C34.2 8 36 9.8 36 12 V32 C36 34.2 34.2 36 32 36 H22 L12 22 Z"
        stroke={SAND}
        strokeWidth="2.4"
        fill="none"
      />
      <circle cx="27" cy="16" r="2.4" fill={SAND} />
      <circle cx="27" cy="28" r="2.4" fill={SAND} />
      <path d="M23.5 30 L30.5 14" stroke={SAND} strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

function BenefitIcon({ kind }: { kind: BenefitIcon }) {
  const stroke = SAND;
  const sw = 3.4;
  const props = {
    width: 88,
    height: 88,
    viewBox: "0 0 64 64",
    fill: "none" as const,
    "aria-hidden": true as const,
  };
  if (kind === "clock") {
    return (
      <svg {...props}>
        <circle cx="32" cy="32" r="20" stroke={stroke} strokeWidth={sw} />
        <path
          d="M32 18 V34 L43 40"
          stroke={stroke}
          strokeWidth={sw}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (kind === "queue") {
    return (
      <svg {...props}>
        <circle cx="23" cy="19" r="7.5" stroke={stroke} strokeWidth={sw} />
        <path
          d="M10 50 C10 38 16 33 23 33 C30 33 36 38 36 50"
          stroke={stroke}
          strokeWidth={sw}
          strokeLinecap="round"
        />
        <circle cx="44" cy="19" r="7.5" stroke={stroke} strokeWidth={sw} />
        <path
          d="M35 50 C35 40 39 34 44 34 C50 34 55 40 55 50"
          stroke={stroke}
          strokeWidth={sw}
          strokeLinecap="round"
        />
        <path d="M12 12 L52 52" stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === "cloche") {
    return (
      <svg {...props}>
        <path d="M10 44 H54" stroke={stroke} strokeWidth={sw} strokeLinecap="round" />
        <path
          d="M13 44 C13 28 21 19 32 19 C43 19 51 28 51 44"
          stroke={stroke}
          strokeWidth={sw}
        />
        <circle cx="32" cy="16" r="3.2" fill={stroke} />
        <path d="M25 13 C23 8 20 6 18 4" stroke={stroke} strokeWidth="2.8" strokeLinecap="round" />
        <path d="M32 11 C32 6 30 4 28 2" stroke={stroke} strokeWidth="2.8" strokeLinecap="round" />
        <path d="M39 13 C41 8 44 6 46 4" stroke={stroke} strokeWidth="2.8" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg {...props}>
      <path
        d="M18 22 H46 L50 54 H14 L18 22 Z"
        stroke={stroke}
        strokeWidth={sw}
        strokeLinejoin="round"
      />
      <path
        d="M25 22 C25 15 28 12 32 12 C36 12 39 15 39 22"
        stroke={stroke}
        strokeWidth={sw}
      />
      <path
        d="M24 38 L30 44 L42 30"
        stroke={stroke}
        strokeWidth={sw}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Placeholder shown in the owner offer field (exact copy). */
export const ORDER_AHEAD_OFFER_PLACEHOLDER =
  "Покажи на кассе и получи скидку 20% на первый заказ";

/** Soft cap so the poster layout stays readable; wording is otherwise free. */
export const ORDER_AHEAD_OFFER_MAX_LENGTH = 120;

/** Formats owner offer text for the badge. Empty / whitespace → hide badge. */
export function formatOrderAheadDiscountLabel(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, ORDER_AHEAD_OFFER_MAX_LENGTH);
}

/** Free-form offer input; empty allowed. Soft length cap only. */
export function normalizeOrderAheadDiscountInput(raw: string): string {
  return raw.slice(0, ORDER_AHEAD_OFFER_MAX_LENGTH);
}
