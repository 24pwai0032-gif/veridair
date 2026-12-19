"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { cx, Skeleton } from "@/components/ui/primitives";
import { q, type Advice } from "@/lib/queries";
import { isRtl, LANGUAGES, type Language } from "@/lib/reports";

type Persona = NonNullable<Advice["persona"]>;
type Words = { title: string; who: string; source: string; people: Record<Persona, string> };

// Ours, like the translated advice, so both carry the same note.
const WORDS: Record<Language, Words & { note: string }> = {
  en: {
    title: "What to do",
    who: "For",
    source: "Source",
    note: "",
    people: {
      general: "Everyone",
      sensitive_group: "Children, older people, heart or lung disease",
      outdoor_worker: "Outdoor workers",
      school: "Schools",
    },
  },
  ur: {
    title: "کیا کریں",
    who: "کس کے لیے",
    source: "ماخذ",
    note: "یہ غیر سرکاری ترجمہ ہے۔",
    people: {
      general: "سب لوگ",
      sensitive_group: "بچے، بزرگ، دل یا پھیپھڑوں کے مریض",
      outdoor_worker: "باہر کام کرنے والے",
      school: "سکول",
    },
  },
  ar: {
    title: "ماذا تفعل",
    who: "لمن",
    source: "المصدر",
    note: "هذه ترجمة غير رسمية.",
    people: {
      general: "الجميع",
      sensitive_group: "الأطفال وكبار السن ومرضى القلب أو الرئة",
      outdoor_worker: "العاملون في الخارج",
      school: "المدارس",
    },
  },
  es: {
    title: "Qué hacer",
    who: "Para",
    source: "Fuente",
    note: "Esta es una traducción no oficial.",
    people: {
      general: "Todos",
      sensitive_group: "Niños, mayores, personas con enfermedades cardíacas o pulmonares",
      outdoor_worker: "Quienes trabajan al aire libre",
      school: "Escuelas",
    },
  },
};

/** Official advice for the worst site's category, word for word or translated. */
export function AdvicePanel({
  category,
  pollutant,
}: {
  category: string;
  pollutant: Advice["pollutant"];
}) {
  const [language, setLanguage] = useState<Language>("en");
  const [persona, setPersona] = useState<Persona>("general");
  const advice = useQuery(q.advice({ category, pollutant, persona, language }));
  const words = WORDS[language];
  if (advice.error) return null; // no official advice covers this pollutant
  return (
    <section
      aria-labelledby="advice"
      className="bg-surface grid grid-cols-[minmax(0,1fr)] gap-4 rounded-md border p-4 md:p-5"
      lang={language}
      dir={isRtl(language) ? "rtl" : "ltr"}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="advice" className="text-lg font-semibold">
          {words.title}
        </h2>
        <div
          role="group"
          aria-label="Language"
          lang="en"
          className="bg-surface-2 inline-flex rounded-sm p-0.5"
        >
          {Object.entries(LANGUAGES).map(([code, name]) => (
            <button
              key={code}
              type="button"
              lang={code}
              aria-pressed={code === language}
              onClick={() => setLanguage(code as Language)}
              className={cx(
                "h-8 rounded-[5px] px-2.5 text-xs transition-colors duration-150",
                code === language ? "bg-surface text-text shadow-sm" : "text-muted hover:text-text",
              )}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">{words.who}</span>
        <select
          value={persona}
          onChange={(event) => setPersona(event.target.value as Persona)}
          className="bg-surface h-9 max-w-full min-w-0 rounded-sm border px-2.5 text-sm"
        >
          {Object.entries(words.people).map(([key, name]) => (
            <option key={key} value={key}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {advice.data ? (
        <>
          <ul
            className={cx(
              "grid max-w-[65ch] gap-2 text-base",
              isRtl(language) && "leading-loose",
              advice.isPlaceholderData && "opacity-60",
            )}
          >
            {advice.data.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="text-muted text-xs">
            {words.source}:{" "}
            {advice.data.sources.map((s, i) => (
              <span key={s.url}>
                {i > 0 && ", "}
                <a
                  href={s.url}
                  lang="en"
                  dir="ltr"
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-2"
                >
                  {s.title}
                </a>
              </span>
            ))}
            . {advice.data.unofficial_translation && words.note}
          </p>
        </>
      ) : (
        <Skeleton className="h-20" />
      )}
    </section>
  );
}
