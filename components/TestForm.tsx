"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import type { CSSProperties, FormEvent, RefObject } from "react";
import { submitCandidate } from "@/app/actions";

type Props = {
  token: string;
  name: string;
  partADraft?: string;
  partBDraft?: string;
};

function insertAtCursor(textarea: HTMLTextAreaElement | null, snippet: string) {
  if (!textarea) return;
  const start = textarea.selectionStart;
  const end = textarea.selectionEnd;
  const value = textarea.value;
  textarea.value = `${value.slice(0, start)}${snippet}${value.slice(end)}`;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  textarea.focus();
  textarea.selectionStart = textarea.selectionEnd = start + snippet.length;
}

const speedMin = 0.25;
const speedMax = 2;
const speedStep = 0.25;

function speedLabel(speed: number) {
  const precision = speed % 1 === 0 || speed % 0.5 === 0 ? 1 : 2;
  return `${speed.toFixed(precision)}x`;
}

function AudioPlayer({
  id,
  partLabel,
  src,
  audioRef
}: {
  id: string;
  partLabel: string;
  src: string;
  audioRef: RefObject<HTMLAudioElement | null>;
}) {
  const [speed, setSpeed] = useState(1);

  function updateSpeed(nextValue: number) {
    const roundedValue = Math.round(nextValue * 100) / 100;
    setSpeed(roundedValue);
    if (audioRef.current) audioRef.current.playbackRate = roundedValue;
  }

  const progress = ((speed - speedMin) / (speedMax - speedMin)) * 100;

  return (
    <div className="audio-tools">
      <audio
        ref={audioRef}
        controls
        preload="metadata"
        src={src}
        onLoadedMetadata={() => {
          if (audioRef.current) audioRef.current.playbackRate = speed;
        }}
      />
      <div className="speed-control" aria-label={`${partLabel} playback speed`}>
        <div className="speed-heading">
          <span className="speed-label" id={id}>
            Playback speed
          </span>
          <output className="speed-value" htmlFor={`${id}-slider`}>
            {speedLabel(speed)}
          </output>
        </div>
        <input
          id={`${id}-slider`}
          className="speed-slider"
          type="range"
          min={speedMin}
          max={speedMax}
          step={speedStep}
          value={speed}
          aria-labelledby={id}
          aria-valuetext={speedLabel(speed)}
          style={{ "--speed-progress": `${progress}%` } as CSSProperties}
          onChange={(event) => updateSpeed(Number(event.target.value))}
        />
      </div>
    </div>
  );
}

export function TestForm({ token, name, partADraft, partBDraft }: Props) {
  const [partA, setPartA] = useState(partADraft || "");
  const [partB, setPartB] = useState(partBDraft || "");
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<string>();
  const [showSubmitConfirm, setShowSubmitConfirm] = useState(false);
  const [isPending, startTransition] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const partARef = useRef<HTMLTextAreaElement>(null);
  const partBRef = useRef<HTMLTextAreaElement>(null);
  const audioARef = useRef<HTMLAudioElement>(null);
  const audioBRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  useEffect(() => {
    if (!dirty) return;
    const timer = window.setTimeout(async () => {
      const response = await fetch(`/api/test/${token}/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ partA, partB })
      });
      if (response.ok) {
        setSavedAt(new Date().toLocaleTimeString("lv-LV"));
        setDirty(false);
      }
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [dirty, partA, partB, token]);

  function helper(snippet: string, part: "a" | "b") {
    insertAtCursor(part === "a" ? partARef.current : partBRef.current, snippet);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setShowSubmitConfirm(true);
  }

  function submitForm(formData: FormData) {
    setDirty(false);
    startTransition(() => submitCandidate(formData));
  }

  function confirmSubmit() {
    if (!formRef.current) return;
    setShowSubmitConfirm(false);
    submitForm(new FormData(formRef.current));
  }

  return (
    <form ref={formRef} onSubmit={handleSubmit} className="stack">
      <input type="hidden" name="token" value={token} />
      <section className="panel stack">
        <h1>Transkripcijas tests: {name}</h1>
        <details className="instructions stack" open>
          <summary>Instructions before starting</summary>
          <div className="grid">
            <div>
              <h2>General rules</h2>
              <ul>
                <li>The visible transcript is a draft transcript, not the correct answer.</li>
                <li>Listen to the audio and correct the draft as accurately as possible.</li>
                <li>Write what is actually said, not what the speaker probably meant. Do not paraphrase or shorten the text.</li>
                <li>Keep full Latvian diacritics: ā, č, ē, ģ, ī, ķ, ļ, ņ, š, ū, ž.</li>
                <li>Keep audible fillers and hesitations when they are part of the speech, such as “ē”, “ēē”, “ā”, “emm”, “mmm”, “nu”, “tātad”.</li>
                <li>Keep false starts and self-corrections, for example “Mēs ej- mēs iesim...”.</li>
                <li>Keep repetitions, for example “es es es domāju...”.</li>
                <li>If something cannot be understood, write [inaudible].</li>
                <li>If you have a likely guess but are not sure, write [unclear: word?].</li>
              </ul>
            </div>
            <div>
              <h2>Part A</h2>
              <ul>
                <li>Part A is normal transcription correction.</li>
                <li>If Part A has one speaker, speaker labels are not required.</li>
              </ul>

              <h2>Part B</h2>
              <ul>
                <li>Part B requires speaker labels.</li>
                <li>Use the format [S1]: Text..., [S2]: Text..., [S1]: Text...</li>
                <li>The same speaker must keep the same label throughout the file.</li>
                <li>Start a new line each time the speaker changes.</li>
                <li>For overlap, use [overlap] ... [/overlap] where possible.</li>
                <li>Do not merge two speakers into one line.</li>
              </ul>
            </div>
          </div>
        </details>
        <div className="grid">
          <div>
            <h2>Privacy</h2>
            <p>
              This test is used to evaluate transcription suitability. Your name, email, submissions, timestamps, and scores are stored.
              Audio/test materials are confidential and must not be shared. Do not include unnecessary personal data in answers. Contact:{" "}
              <a href="mailto:adrians@stepedigital.com">adrians@stepedigital.com</a>.
            </p>
          </div>
        </div>
      </section>

      <section className="panel stack">
        <h2>Part A</h2>
        <AudioPlayer id="part-a-speed" partLabel="Part A" src={`/audio/${token}/a`} audioRef={audioARef} />
        <div className="helperbar">
          <button type="button" className="button" onClick={() => helper("[inaudible] ", "a")}>
            [inaudible]
          </button>
          <button type="button" className="button" onClick={() => helper("[unclear: ?] ", "a")}>
            [unclear: ?]
          </button>
        </div>
        <textarea
          ref={partARef}
          name="partA"
          required
          value={partA}
          onChange={(event) => {
            setPartA(event.target.value);
            setDirty(true);
          }}
        />
      </section>

      <section className="panel stack">
        <h2>Part B</h2>
        <AudioPlayer id="part-b-speed" partLabel="Part B" src={`/audio/${token}/b`} audioRef={audioBRef} />
        <div className="helperbar">
          {["[S1]: ", "[S2]: ", "[inaudible] ", "[unclear: ?] ", "[overlap] ", "[/overlap] "].map((item) => (
            <button key={item} type="button" className="button" onClick={() => helper(item, "b")}>
              {item.trim()}
            </button>
          ))}
        </div>
        <textarea
          ref={partBRef}
          name="partB"
          required
          value={partB}
          onChange={(event) => {
            setPartB(event.target.value);
            setDirty(true);
          }}
        />
      </section>

      <div className="spread">
        <span className="muted small">{savedAt ? `Draft saved ${savedAt}` : "Draft saves automatically while you type."}</span>
        <button className="button primary" type="submit" disabled={isPending || !partA.trim() || !partB.trim()}>
          {isPending ? "Submitting..." : "Submit test"}
        </button>
      </div>

      {showSubmitConfirm ? (
        <div className="modal-backdrop" role="presentation">
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="submit-confirm-title">
            <h2 id="submit-confirm-title">Submit test?</h2>
            <p>
              Submission is final. After submitting, this test cannot be edited.
            </p>
            <div className="modal-actions">
              <button type="button" className="button" onClick={() => setShowSubmitConfirm(false)} disabled={isPending}>
                Cancel
              </button>
              <button type="button" className="button primary" onClick={confirmSubmit} disabled={isPending}>
                Submit
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </form>
  );
}
