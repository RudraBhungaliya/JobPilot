"use client";

export interface CheckpointQuestion {
  selector: string;
  label: string;
  type: string;
  required: boolean;
  options?: string[];
  hint?: string;
  /** For an approval: everything that will be sent. */
  review?: Array<{ label: string; value: string }>;
}

/** Steps that the candidate completes elsewhere, so there is nothing to type. */
const NOTHING_TO_TYPE = new Set(["sign_in", "captcha", "security_challenge", "human_test", "verification", "retry", "approval", "outcome"]);

export function needsAnswer(question: CheckpointQuestion): boolean {
  return question.required && !NOTHING_TO_TYPE.has(question.type) && question.type !== "file";
}

const INPUT = "w-full rounded-xl border border-[#D2D2D7] bg-white px-3.5 py-2.5 text-sm text-[#1D1D1F] outline-none focus:border-[#0071E3] focus:ring-2 focus:ring-[#0071E3]/20";

export function CheckpointQuestionField({ question, value, onChange }: { question: CheckpointQuestion; value: string; onChange: (value: string) => void }) {
  const id = `question-${question.selector.replace(/\W+/g, "-")}`;
  const hintId = `${id}-hint`;
  const chosen = value ? value.split("; ") : [];

  if (NOTHING_TO_TYPE.has(question.type) || question.type === "file") {
    return (
      <div>
        <p className="text-sm font-medium text-[#1D1D1F]">{question.label}</p>
        {question.hint && <p className="mt-1 text-xs leading-relaxed text-[#6E6E73]">{question.hint}</p>}
        {question.type === "file" && (
          <p className="mt-1 text-xs leading-relaxed text-[#6E6E73]">Add your resume in JobPilot, or attach this file yourself in the employer&apos;s page.</p>
        )}
      </div>
    );
  }

  const shared = { id, required: question.required, "aria-describedby": question.hint ? hintId : undefined, className: INPUT };
  const options = question.type === "boolean" ? ["Yes", "No"] : question.options;
  let control;
  if (question.type === "multiselect" && options?.length) {
    control = (
      <div role="group" aria-labelledby={`${id}-label`} className="max-h-56 space-y-1.5 overflow-y-auto rounded-xl border border-[#D2D2D7] bg-white p-3">
        {options.map((option) => (
          <label key={option} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={chosen.includes(option)}
              onChange={(event) => onChange((event.target.checked ? [...chosen, option] : chosen.filter((item) => item !== option)).join("; "))}
            />
            {option}
          </label>
        ))}
      </div>
    );
  } else if (options?.length) {
    control = (
      <select {...shared} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Select an answer</option>
        {options.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    );
  } else if (question.type === "textarea") {
    control = <textarea {...shared} rows={4} value={value} onChange={(event) => onChange(event.target.value)} />;
  } else {
    const isCode = question.type === "2fa" || question.type === "email_verification";
    const type = ["date", "month", "number", "url", "email", "tel"].includes(question.type) ? question.type : "text";
    control = <input {...shared} type={type} autoComplete={isCode ? "one-time-code" : undefined} value={value} onChange={(event) => onChange(event.target.value)} />;
  }

  return (
    <div>
      <label id={`${id}-label`} htmlFor={id} className="mb-1.5 block text-sm font-medium text-[#1D1D1F]">
        {question.label}{!question.required && <span className="font-normal text-[#6E6E73]"> (optional)</span>}
      </label>
      {control}
      {question.hint && <p id={hintId} className="mt-1 text-xs leading-relaxed text-[#6E6E73]">{question.hint}</p>}
    </div>
  );
}
