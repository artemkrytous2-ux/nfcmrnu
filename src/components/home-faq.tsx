"use client";

import { useId, useState } from "react";

export type HomeFaqItem = {
  question: string;
  answer: string;
};

export function HomeFaq({ items }: { items: readonly HomeFaqItem[] }) {
  const baseId = useId();
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  return (
    <div className="home-faq">
      {items.map((item, index) => {
        const open = openIndex === index;
        const panelId = `${baseId}-panel-${index}`;
        const buttonId = `${baseId}-button-${index}`;
        return (
          <div key={item.question} className="home-faq-item">
            <h3 className="home-faq-heading">
              <button
                id={buttonId}
                type="button"
                className="home-faq-trigger"
                aria-expanded={open}
                aria-controls={panelId}
                onClick={() => setOpenIndex(open ? null : index)}
              >
                <span className="home-faq-question">{item.question}</span>
                <span className={`home-faq-icon${open ? " is-open" : ""}`} aria-hidden="true">
                  <span className="home-faq-icon-bar home-faq-icon-bar-h" />
                  <span className="home-faq-icon-bar home-faq-icon-bar-v" />
                </span>
              </button>
            </h3>
            <div
              id={panelId}
              role="region"
              aria-labelledby={buttonId}
              className="home-faq-panel"
              data-open={open ? "true" : "false"}
              aria-hidden={!open}
            >
              <div className="home-faq-panel-inner">
                <p className="home-faq-answer">{item.answer}</p>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
