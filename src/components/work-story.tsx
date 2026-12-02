"use client";
import { useEffect, useRef, useState } from "react";
import { Check, FileText, ShieldCheck } from "lucide-react";
import styles from "@/app/landing.module.css";
const steps = [
  {
    title: "The brief is yours.",
    copy: "Tell Alex what you need in everyday language. Add the context that makes the task yours.",
    label: "Your brief",
    text: "Prepare a friendly follow-up for a customer who asked about our services.",
    status: "Task outlined",
  },
  {
    title: "The groundwork is shared.",
    copy: "Your AI team works with the instructions and connected tools available to it. Keep the task and its progress in view.",
    label: "Alex’s next step",
    text: "Prepare a reply using the business details and customer context you provided.",
    status: "Draft prepared",
  },
  {
    title: "The decision stays with you.",
    copy: "When an action needs permission, review the details before it continues. See the result and follow the activity in your workspace.",
    label: "Ready for review",
    text: "Review the recipient and message before approving an action that needs your permission.",
    status: "Awaiting your approval",
  },
];
export function WorkStory() {
  const [active, setActive] = useState(0);
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          if (entry.isIntersecting)
            setActive(Number((entry.target as HTMLElement).dataset.step));
      },
      { rootMargin: "-25% 0px -30% 0px", threshold: 0.15 },
    );
    root.current
      ?.querySelectorAll("[data-step]")
      .forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);
  return (
    <section id="a-working-day" className={styles.workStory} ref={root}>
      <div className={styles.storySticky}>
        <p className={styles.boardLabel}>A working day, with AUVANTRA</p>
        <h2>
          From on your mind
          <br />
          to ready for review.
        </h2>
        <div className={styles.liveDemo}>
          <header>
            <span className={styles.demoMark}>A</span>
            <strong>Customer follow-up</strong>
            <span>Example</span>
          </header>
          <div className={styles.demoProgress} aria-label="Explore the example">
            {steps.map((step, i) => (
              <button
                key={step.title}
                onClick={() => setActive(i)}
                aria-pressed={active === i}
              >
                {["Brief", "Prepare", "Review"][i]}
              </button>
            ))}
          </div>
          <div className={styles.demoContent} key={active}>
            <span className={styles.demoIcon}>
              {active === 2 ? (
                <ShieldCheck size={26} />
              ) : active === 1 ? (
                <FileText size={26} />
              ) : (
                <Check size={26} />
              )}
            </span>
            <p>{steps[active].label}</p>
            <h3>{steps[active].text}</h3>
            <span className={styles.demoStatus}>{steps[active].status}</span>
          </div>
          <footer>
            This is an interactive example, not live account activity.
          </footer>
        </div>
      </div>
      <div className={styles.storySteps}>
        {steps.map((step, i) => (
          <article data-step={i} key={step.title}>
            <span className={styles.stepNumber}>{i + 1}</span>
            <h3>{step.title}</h3>
            <p>{step.copy}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
