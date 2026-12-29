import { Globe2, Landmark } from "lucide-react";
import type { Discipline } from "@/types/content";

export function DisciplineIcon({ discipline }: { discipline: Discipline }) {
  const Icon = discipline === "monetary" ? Landmark : Globe2;
  return (
    <span className={`discipline-icon ${discipline}`} aria-hidden="true">
      <Icon size={25} strokeWidth={1.65} />
    </span>
  );
}
