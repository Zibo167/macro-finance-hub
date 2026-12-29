"use client";

import { useState } from "react";
import { Globe2, Landmark, ListChecks } from "lucide-react";
import { PolicyLab } from "./PolicyLab";
import { ParityLab } from "./ParityLab";
import { MundellFlemingLab } from "./MundellFlemingLab";
import { ScenarioQuiz } from "./ScenarioQuiz";

const tabs = [
  { label: "货币银行学", icon: Landmark, panel: <PolicyLab /> },
  { label: "国际金融学", icon: Globe2, panel: <><ParityLab /><MundellFlemingLab /></> },
  { label: "宏观情景测验", icon: ListChecks, panel: <ScenarioQuiz /> },
];

export function Sandbox() {
  const [active, setActive] = useState(0);
  // Initialize charts only in visible panels and keep experiments and submissions across tabs.
  const [visited, setVisited] = useState([0]);
  function select(index: number) {
    setActive(index);
    setVisited(previous => previous.includes(index) ? previous : [...previous, index]);
  }
  return (
    <>
      <header className="lab-header">
        <div>
          <p className="eyebrow">Macro Lab</p>
          <h1 className="editorial">实战操演</h1>
        </div>
        <div className="lab-tabs" role="tablist" aria-label="实战操演模块">
          {tabs.map(({ label, icon: Icon }, index) => (
            <button type="button" role="tab" id={`lab-tab-${index}`} aria-controls={`lab-${index}`}
              aria-selected={active === index} tabIndex={active === index ? 0 : -1}
              key={label} onClick={() => select(index)}
              onKeyDown={event => {
                const next = {
                  ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
                  Home: 0, End: tabs.length - 1,
                }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                select(next);
                document.getElementById(`lab-tab-${next}`)?.focus();
              }}>
              <Icon size={17} strokeWidth={1.65} />{label}
            </button>
          ))}
        </div>
      </header>
      {tabs.map(({ label, panel }, index) => (
        <div key={label} id={`lab-${index}`} role="tabpanel" aria-labelledby={`lab-tab-${index}`}
          hidden={active !== index}>
          {visited.includes(index) && panel}
        </div>
      ))}
    </>
  );
}
