"use client";

import {WrittenDraft} from "@/lib/review-tools";
import { Languages, PenLine } from "lucide-react";
import type { PaperTranslation, PaperWriting } from "@/lib/bank";

/* ------------------------------------------------------------------ *
 * 主观题（写作 / 翻译）：只提供题目，不判分、不给范文
 * ------------------------------------------------------------------ */

function Head({
  part,
  title,
  minutes,
  icon,
}: {
  part: string;
  title: string;
  minutes?: number;
  icon: React.ReactNode;
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <span className="inline-flex items-center text-muted" aria-hidden="true">
        {icon}
      </span>
      <h2 className="text-lg font-bold text-foreground">
        <span className="mr-1.5 text-xs font-semibold text-primary-strong">{part}</span>
        {title}
      </h2>
      <span className="text-xs text-muted">
        {minutes ? `${minutes} 分钟 · ` : ""}主观题
      </span>
    </div>
  );
}

export function WritingCard({ data }: { data: PaperWriting }) {
  return (
    <section
      id="part-writing"
      className="scroll-mt-24 rounded-3xl border border-border bg-white p-5 shadow-sm dark:bg-[#211c14] sm:p-6"
    >
      <Head part="Part I" title="写作" minutes={data.minutes ?? 30} icon={<PenLine className="h-5 w-5" />} />
      <p className="paper-prompt text-[15px] leading-8 text-foreground" lang="en">{data.directions}</p>
      {data.sentence ? (
        <p className="written-source mt-4 text-sm leading-7 text-foreground">
          作文须以这句话开头 <b className="font-semibold" lang="en">“{data.sentence}”</b>
        </p>
      ) : null}
      <p className="mt-4 text-xs leading-6 text-muted">
        写作不自动判分。交卷后可查看原卷解析。
      </p>
      <WrittenDraft part="writing"/>
    </section>
  );
}

export function TranslationCard({ data }: { data: PaperTranslation }) {
  return (
    <section
      id="part-translation"
      className="scroll-mt-24 rounded-3xl border border-border bg-white p-5 shadow-sm dark:bg-[#211c14] sm:p-6"
    >
      <Head
        part="Part IV"
        title="翻译"
        minutes={data.minutes ?? 30}
        icon={<Languages className="h-5 w-5" />}
      />
      <p className="mb-3 text-sm leading-7 text-foreground">
        将下面这段中文译成英文，填写在下方。
      </p>
      <div className="written-source text-[15px] leading-8 text-foreground">
        {data.text}
      </div>
      <p className="mt-4 text-xs leading-6 text-muted">
        翻译不自动判分。交卷后可查看原卷解析。
      </p>
      <WrittenDraft part="translation"/>
    </section>
  );
}
