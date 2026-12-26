"use client";

import { useId, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";

export type HomeExampleImage = {
  src: string;
  alt: string;
  width: number;
  height: number;
};

export type HomeExampleTab = {
  key: string;
  label: string;
  text: string;
  /** Single screenshot (legacy). Prefer `images` for galleries. */
  image?: HomeExampleImage;
  images?: readonly HomeExampleImage[];
  href?: string;
  cta?: string;
  external?: boolean;
};

function tabImages(tab: HomeExampleTab): readonly HomeExampleImage[] {
  if (tab.images && tab.images.length > 0) return tab.images;
  if (tab.image) return [tab.image];
  return [];
}

export function HomeExamples({ tabs }: { tabs: readonly HomeExampleTab[] }) {
  const baseId = useId();
  const [open, setOpen] = useState(false);
  const [activeKey, setActiveKey] = useState(tabs[0]?.key ?? "");
  const [shotIndex, setShotIndex] = useState(0);
  const active = tabs.find((tab) => tab.key === activeKey) ?? tabs[0];
  const panelId = `${baseId}-panel`;
  const triggerId = `${baseId}-trigger`;
  const shots = active ? tabImages(active) : [];
  const safeIndex = shots.length === 0 ? 0 : Math.min(shotIndex, shots.length - 1);
  const currentShot = shots[safeIndex] ?? null;

  if (!active) return null;

  function selectTab(key: string) {
    setActiveKey(key);
    setShotIndex(0);
  }

  return (
    <div className="home-examples">
      <h2 className="home-examples-heading">
        <button
          id={triggerId}
          type="button"
          className="home-examples-trigger"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="home-h2">Пример</span>
          <span className={`home-examples-chevron${open ? " is-open" : ""}`} aria-hidden="true">
            <ChevronDown className="size-5" strokeWidth={1.75} />
          </span>
        </button>
      </h2>

      <div
        id={panelId}
        role="region"
        aria-labelledby={triggerId}
        className="home-examples-panel"
        data-open={open ? "true" : "false"}
        aria-hidden={!open}
      >
        <div className="home-examples-panel-inner">
          <div className="home-examples-body">
            <div className="home-examples-tabs" role="tablist" aria-label="Примеры">
              {tabs.map((tab) => {
                const selected = tab.key === active.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    id={`${baseId}-tab-${tab.key}`}
                    aria-selected={selected}
                    aria-controls={`${baseId}-tabpanel`}
                    tabIndex={selected ? 0 : -1}
                    className={`home-examples-tab${selected ? " is-active" : ""}`}
                    onClick={() => selectTab(tab.key)}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div
              role="tabpanel"
              id={`${baseId}-tabpanel`}
              aria-labelledby={`${baseId}-tab-${active.key}`}
              className="home-examples-content"
            >
              <p className="home-body">{active.text}</p>

              {currentShot ? (
                <div className="home-examples-media">
                  <Image
                    key={currentShot.src}
                    src={currentShot.src}
                    alt={currentShot.alt}
                    width={currentShot.width}
                    height={currentShot.height}
                    className="home-example-shot"
                    sizes="(max-width: 639px) 100vw, min(28rem, 100vw)"
                  />

                  {shots.length > 1 ? (
                    <div className="home-examples-shots">
                      <button
                        type="button"
                        className="home-examples-shot-nav"
                        aria-label="Предыдущий скриншот"
                        disabled={safeIndex === 0}
                        onClick={() => setShotIndex((i) => Math.max(0, i - 1))}
                      >
                        <ChevronLeft className="size-4" strokeWidth={2} aria-hidden="true" />
                      </button>
                      <div className="home-examples-shot-dots" role="tablist" aria-label="Скриншоты">
                        {shots.map((shot, index) => (
                          <button
                            key={shot.src}
                            type="button"
                            role="tab"
                            aria-selected={index === safeIndex}
                            aria-label={`Скриншот ${index + 1}`}
                            className={`home-examples-shot-dot${index === safeIndex ? " is-active" : ""}`}
                            onClick={() => setShotIndex(index)}
                          />
                        ))}
                      </div>
                      <button
                        type="button"
                        className="home-examples-shot-nav"
                        aria-label="Следующий скриншот"
                        disabled={safeIndex >= shots.length - 1}
                        onClick={() => setShotIndex((i) => Math.min(shots.length - 1, i + 1))}
                      >
                        <ChevronRight className="size-4" strokeWidth={2} aria-hidden="true" />
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {active.href && active.cta ? (
                active.external ? (
                  <a
                    href={active.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="home-btn home-btn-ghost home-examples-cta"
                  >
                    {active.cta}
                  </a>
                ) : (
                  <Link href={active.href} className="home-btn home-btn-ghost home-examples-cta">
                    {active.cta}
                  </Link>
                )
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
