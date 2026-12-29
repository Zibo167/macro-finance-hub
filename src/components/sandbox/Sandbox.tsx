"use client";

import { useEffect, useState } from "react";
import { Globe2, Landmark, ListChecks } from "lucide-react";
import { parseSandboxQuery } from "@/lib/search/links";
import type { ScenarioId } from "@/lib/quant/scenarios";
import { PolicyLab } from "./PolicyLab";
import { ParityLab } from "./ParityLab";
import { MundellFlemingLab } from "./MundellFlemingLab";
import { ScenarioQuiz } from "./ScenarioQuiz";

const tabMeta = [
  { label: "货币银行学", icon: Landmark },
  { label: "国际金融学", icon: Globe2 },
  { label: "宏观情景测验", icon: ListChecks },
] as const;

export function Sandbox() {
  const [active, setActive] = useState(0);
  // Initialize charts only in visible panels and keep experiments and submissions across tabs.
  const [visited, setVisited] = useState([0]);
  const [requestedScenario, setRequestedScenario] = useState<{ id: ScenarioId; version: number } | null>(null);

  function select(index: number) {
    setActive(index);
    setVisited(previous => previous.includes(index) ? previous : [...previous, index]);
  }

  useEffect(() => {
    function syncFromSearch(search: string) {
      const route = parseSandboxQuery(search);
      if (!route) return;
      if (route.tab === "quiz") {
        setActive(2);
        setVisited(previous => previous.includes(2) ? previous : [...previous, 2]);
        setRequestedScenario(prev => ({ id: route.scenario, version: (prev?.version ?? 0) + 1 }));
      } else {
        setActive(0);
        setVisited(previous => previous.includes(0) ? previous : [...previous, 0]);
      }
    }
    syncFromSearch(window.location.search);
    const onPop = () => syncFromSearch(window.location.search);
    const onNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ search?: string }>).detail;
      syncFromSearch(detail?.search ?? window.location.search);
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("macro:navigate", onNavigate);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("macro:navigate", onNavigate);
    };
  }, []);

  const panels = [
    <PolicyLab key="policy" />,
    <div key="international"><ParityLab /><MundellFlemingLab /></div>,
    <ScenarioQuiz key="quiz" requestedScenario={requestedScenario} />,
  ];

  return (
    <>
      <header className="lab-header">
        <div>
          <p className="eyebrow">Macro Lab</p>
          <h1 className="editorial">实战操演</h1>
        </div>
        <div className="lab-tabs" role="tablist" aria-label="实战操演模块">
          {tabMeta.map(({ label, icon: Icon }, index) => (
            <button type="button" role="tab" id={`lab-tab-${index}`} aria-controls={`lab-${index}`}
              aria-selected={active === index} tabIndex={active === index ? 0 : -1}
              key={label} onClick={() => select(index)}
              onKeyDown={event => {
                const next = {
                  ArrowRight: (index + 1) % tabMeta.length, ArrowLeft: (index + tabMeta.length - 1) % tabMeta.length,
                  Home: 0, End: tabMeta.length - 1,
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
      {tabMeta.map(({ label }, index) => (
        <div key={label} id={`lab-${index}`} role="tabpanel" aria-labelledby={`lab-tab-${index}`}
          hidden={active !== index}>
          {visited.includes(index) && panels[index]}
        </div>
      ))}
    </>
  );
}
