import { useEffect, useRef, useState } from "react";
import { Check, FileText } from "lucide-react";
import { answerMessage, nextOpen, type Question } from "../lib/questions.js";

const mono: React.CSSProperties = { fontSize: 10, fontFamily: "var(--vz-font-mono)", letterSpacing: "0.08em", color: "var(--vz-muted-2)" };
const tint = (percent: number) => `color-mix(in srgb, var(--vz-sodium) ${percent}%, transparent)`;

/** Takes the place of the message box while the agent waits for an answer.
 *  Several questions are gone through one tab at a time and sent together. */
export function QuestionPicker({ questions, onAnswer, skipText = "skip" }: {
  questions: Question[];
  onAnswer: (message: string) => void;
  skipText?: string;
}) {
  const [at, setAt] = useState(0);
  const [answers, setAnswers] = useState<Array<string | undefined>>(() => questions.map(() => undefined));
  const [focused, setFocused] = useState(0);
  const [typed, setTyped] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const { question, options, multiSelect } = questions[at];
  const several = questions.length > 1;

  // So the arrows, digits and Enter work right away, on each question.
  useEffect(() => { box.current?.focus({ preventScroll: true }); }, [at]);

  function show(index: number, given = answers) {
    const { options: next, multiSelect: many } = questions[index];
    const before = given[index];
    const chosen = before === undefined ? [] : many ? next.filter((o) => before.split(", ").includes(o)) : next.filter((o) => o === before);
    setAt(index);
    setPicked(many ? chosen : []);
    setFocused(Math.max(0, chosen.length ? next.indexOf(chosen[0]) : 0));
    setTyped(before !== undefined && before !== skipText && chosen.length === 0 ? before : "");
  }

  function answer(text: string) {
    const given = answers.map((a, i) => (i === at ? text : a));
    const next = nextOpen(given, at);
    if (next === null) return onAnswer(answerMessage(questions, given as string[]));
    setAnswers(given);
    show(next, given);
  }

  const toggle = (option: string) => setPicked((now) => (now.includes(option) ? now.filter((o) => o !== option) : [...now, option]));
  const choose = (option: string) => (multiSelect ? toggle(option) : answer(option));

  /** What Enter or the button sends when it is not a single click. */
  const composed = multiSelect ? [...options.filter((o) => picked.includes(o)), typed.trim()].filter(Boolean).join(", ") : typed.trim();

  function onKeyDown(e: React.KeyboardEvent) {
    const inText = e.target instanceof HTMLInputElement;
    // Enter and Space on a button are its own click.
    const onButton = e.target instanceof HTMLButtonElement;
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowUp") setFocused((f) => Math.max(0, f - 1));
    else if (e.key === "ArrowDown") setFocused((f) => Math.min(options.length - 1, f + 1));
    else if (several && !inText && e.key === "ArrowLeft") show(Math.max(0, at - 1));
    else if (several && !inText && e.key === "ArrowRight") show(Math.min(questions.length - 1, at + 1));
    else if (e.key === "Escape") answer(skipText);
    else if (e.key === "Enter" && !onButton) {
      if (composed) answer(composed);
      else if (!inText && options[focused]) choose(options[focused]);
    } else if (e.key === " " && multiSelect && !inText && !onButton && options[focused]) toggle(options[focused]);
    else if (!inText && !e.metaKey && !e.ctrlKey && !e.altKey && options[Number(e.key) - 1]) choose(options[Number(e.key) - 1]);
    else return;
    e.preventDefault();
  }

  return (
    <div ref={box} className="px-4 pb-4 pt-2 focus:outline-none" onKeyDown={onKeyDown} tabIndex={-1}>
      <div className="max-w-3xl mx-auto">
        <div
          className="rounded-xl overflow-hidden"
          style={{ background: "var(--vz-card)", border: "1px solid var(--vz-border)", boxShadow: "var(--vz-shadow-md)" }}
        >
          {several && (
            <div role="tablist" aria-label="Questions" className="flex overflow-x-auto px-2" style={{ borderBottom: "1px solid var(--vz-border)", scrollbarWidth: "none" }}>
              {questions.map((q, i) => (
                <button
                  key={i}
                  type="button"
                  role="tab"
                  aria-selected={i === at}
                  onClick={() => show(i)}
                  className="flex items-center gap-1.5 px-3 py-2 shrink-0 cursor-pointer whitespace-nowrap"
                  style={{
                    fontSize: 12.5,
                    color: i === at ? "var(--vz-ink)" : "var(--vz-muted)",
                    fontWeight: i === at ? 600 : 400,
                    borderBottom: `2px solid ${i === at ? "var(--vz-sodium)" : "transparent"}`,
                  }}
                >
                  {answers[i] !== undefined && <Check className="w-3 h-3" style={{ color: "var(--vz-sodium)" }} aria-label="Answered" />}
                  {q.header}
                </button>
              ))}
            </div>
          )}
          <div className="flex items-center justify-between gap-3 px-4 py-2.5" style={{ borderBottom: "1px solid var(--vz-border)" }}>
            <p className="text-sm font-medium" style={{ color: "var(--vz-ink)" }}>{question}</p>
            <button
              type="button"
              onClick={() => answer(skipText)}
              className="px-2 py-0.5 rounded cursor-pointer shrink-0 uppercase"
              style={{ ...mono, border: "1px solid var(--vz-border)" }}
            >
              Skip
            </button>
          </div>
          <div className="py-1">
            {options.map((label, idx) => {
              const on = focused === idx;
              const ticked = picked.includes(label) || (!multiSelect && answers[at] === label);
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={multiSelect ? ticked : undefined}
                  onClick={() => choose(label)}
                  onMouseEnter={() => setFocused(idx)}
                  className="w-full flex items-center gap-3 px-4 py-2 text-left transition-colors cursor-pointer"
                  style={{
                    fontSize: 14,
                    background: on ? tint(10) : "transparent",
                    color: on || ticked ? "var(--vz-sodium)" : "var(--vz-ink-2)",
                    fontWeight: on || ticked ? 500 : 400,
                  }}
                >
                  <span
                    className="w-5 h-5 rounded flex items-center justify-center shrink-0"
                    style={{
                      ...mono, letterSpacing: 0, fontWeight: 600,
                      background: on || ticked ? tint(18) : "var(--vz-mute)",
                      color: on || ticked ? "var(--vz-sodium)" : "var(--vz-muted-2)",
                    }}
                  >
                    {ticked ? <Check className="w-3 h-3" /> : idx + 1}
                  </span>
                  <span>{label}</span>
                  {on && !composed && <span className="ml-auto uppercase" style={mono}>{multiSelect ? "Space" : "Enter"}</span>}
                </button>
              );
            })}
            <div className="flex items-center gap-3 px-4 py-2" style={{ borderTop: "1px solid var(--vz-border)" }}>
              <span className="w-5 h-5 rounded flex items-center justify-center shrink-0" style={{ background: "var(--vz-mute)", color: "var(--vz-muted-2)" }}>
                <FileText className="w-2.5 h-2.5" />
              </span>
              <input
                type="text"
                placeholder="Something else..."
                aria-label="Your own answer"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                className="vz-question-input flex-1 min-w-0 text-sm bg-transparent border-none focus:outline-none"
                style={{ color: "var(--vz-ink-2)" }}
              />
              {composed && (
                <button
                  type="button"
                  onClick={() => answer(composed)}
                  className="px-3 py-1 rounded font-medium cursor-pointer shrink-0"
                  style={{ fontSize: 12.5, background: "var(--vz-sodium)", color: "#fff" }}
                >
                  {nextOpen(answers.map((a, i) => (i === at ? composed : a)), at) === null ? "Send" : "Next"}
                </button>
              )}
            </div>
          </div>
        </div>
        <p className="text-center mt-1.5" style={{ ...mono, letterSpacing: "0.06em" }}>
          {multiSelect ? "Pick one or more" : "Click to select"}{several ? " · ← → to switch question" : ""} · Esc to skip
        </p>
      </div>
    </div>
  );
}
