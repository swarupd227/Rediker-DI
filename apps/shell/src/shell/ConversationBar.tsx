// The single input for text and push-to-talk voice, with the active context chips
// (spec 6.2, 6.7, 6.14). "@" adds a student to the question by name.
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useStore } from 'zustand';
import clsx from 'clsx';
import { ArrowUp, AtSign, AudioLines, GraduationCap, MessageSquare, Mic, MicOff, Sparkles, Square, Table2, WifiOff } from 'lucide-react';
import { Chip, IconButton, useAnnouncer } from '@rdi/ui';
import type { ContextRef, SearchResult } from '@rdi/block-schemas';
import { useSession } from '../session/SessionProvider.tsx';
import { useVoice, useVoiceState } from '../voice/VoiceProvider.tsx';
import { VoiceOverlay, type TranscriptReview } from '../voice/VoiceOverlay.tsx';
import type { FinalTranscript } from '../voice/voiceClient.ts';
import { useUi } from './uiStore.ts';
import { useBreakpoint } from './useBreakpoint.ts';
import styles from './ConversationBar.module.css';

const EMPTY: ContextRef[] = [];

const contextIcon: Partial<Record<ContextRef['type'], ReactNode>> = {
  student: <GraduationCap size={12} aria-hidden />,
  table: <Table2 size={12} aria-hidden />,
  block: <Sparkles size={12} aria-hidden />,
};

const resultToContext = (r: SearchResult): ContextRef | null => (r.kind === 'student' ? { type: 'student', ref: r.id, label: r.label } : null);

type Suggestion = { id: string; label: string; detail?: string; icon: ReactNode; apply: () => void };

/** Push-to-talk shows the understood text for 1.5 s before sending it (FE-VOICE-050). */
const AUTO_SEND_MS = 1500;
/** A press on the mic longer than this is hold-to-talk; a shorter one is a tap. */
const HOLD_MS = 450;
/** Below this, the transcript waits for the user to check it (FE-VOICE-080). */
const MIN_CONFIDENCE = 0.6;

export function ConversationBar({ threadId, collapsedByDefault, hero = false, draft }: { threadId?: string; collapsedByDefault: boolean; hero?: boolean; draft?: string }) {
  const { session, api, send, startThread, stream, connState } = useSession();
  const { announce } = useAnnouncer();
  const navigate = useNavigate();
  const bp = useBreakpoint();
  const key = threadId ?? 'new';
  const chips = useUi((s) => s.contexts[key] ?? EMPTY);
  const { removeContext, addContext, moveContext } = useUi.getState();
  const [text, setText] = useState(draft ?? '');
  const [expanded, setExpanded] = useState(!collapsedByDefault);
  const [active, setActive] = useState(0);
  // Results are kept with the text they answer, so a slow reply never shows under a newer query.
  const [mention, setMention] = useState<{ q: string; results: SearchResult[] }>({ q: '', results: [] });
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  /** Set when an action expands the bar and wants the input focused once it renders. */
  // A draft handed over by a page is there to finish, so the cursor goes to its end.
  const focusNext = useRef(Boolean(draft));
  const listId = useId();

  const running = useStore(stream.store, (s) => {
    const t = threadId ? s.threads[threadId] : undefined;
    return t?.turns.findLast((x) => x.kind === 'agent' && x.state === 'running') as { runId: string } | undefined;
  });
  const working = Boolean(running);

  // ---- voice (spec 7) ----
  const voice = useVoice();
  const phase = useVoiceState((s) => s.phase);
  const [review, setReview] = useState<TranscriptReview | null>(null);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const autoSend = useRef<{ timer: ReturnType<typeof setInterval> } | null>(null);
  const pttHeld = useRef(false);
  const listening = phase === 'listening';
  // Hands-free talk: DI listens, answers aloud, then listens again, until it's turned off.
  const [talkMode, setTalkMode] = useState(false);
  /** Talk mode's turn: 'sent' once DI has the question, 'answering' while it works. */
  const talkAwaiting = useRef<'no' | 'sent' | 'answering'>('no');
  const talkMisses = useRef(0);
  /** When the mic was pressed: a long press is hold-to-talk, a short one is a tap that ends on silence. */
  const pressedAt = useRef(0);

  const clearAutoSend = useCallback(() => {
    if (autoSend.current) clearInterval(autoSend.current.timer);
    autoSend.current = null;
  }, []);

  // Spoken answers follow the conversation on screen.
  useEffect(() => {
    if (threadId) voice.client?.subscribe(threadId, voice.speak || talkMode, voice.rate);
  }, [threadId, voice.client, voice.speak, voice.rate, talkMode]);

  const startListening = (autoStop = false, speak = voice.speak) => {
    // A tap ends on its own, so "already listening" is the client's state, not whether a key is held.
    if (!voice.client || voice.client.isCapturing) return;
    pttHeld.current = true;
    clearAutoSend();
    setReview(null);
    setVoiceNotice(null);
    void voice.client.startCapture({ threadId, speak, rate: voice.rate, autoStop });
  };
  const stopListening = () => {
    if (!pttHeld.current) return;
    pttHeld.current = false;
    voice.client?.stopCapture();
  };

  // Moving between a module page and a conversation resets the collapsed state.
  const [collapsedFor, setCollapsedFor] = useState(collapsedByDefault);
  if (collapsedFor !== collapsedByDefault) {
    setCollapsedFor(collapsedByDefault);
    setExpanded(!collapsedByDefault);
  }

  // A page can hand over a draft question, including one set just before this bar mounted
  // ("Ask about this" beside a view starts the question with its name).
  useEffect(() => {
    const take = (prefill: string | null) => {
      if (prefill === null) return;
      setText(prefill);
      setExpanded(true);
      useUi.getState().setPrefill(null);
      focusNext.current = true;
    };
    take(useUi.getState().prefill);
    return useUi.subscribe((s) => take(s.prefill));
  }, []);

  // "/" focuses the conversation bar when focus is not already in a field (spec 10.7).
  useEffect(() => {
    const on = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) && !t.isContentEditable && !t.closest('[role=dialog]')) {
        e.preventDefault();
        focusNext.current = true;
        setExpanded(true);
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (focusNext.current) {
      focusNext.current = false;
      el.focus();
      // A handed-over sentence is finished at its end.
      el.setSelectionRange(el.value.length, el.value.length);
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [text, expanded]);

  // "@word" at the caret looks up students by name. A bare "@" says what it is for; letters narrow it.
  // A first and last name can follow the @: "@Maya Chen".
  const mentionQuery = /(?:^|\s)@((?:[\w'-]{2,30} )?[\w'-]{0,30})$/.exec(text)?.[1];
  const bareMention = mentionQuery === '';

  useEffect(() => {
    if (mentionQuery === undefined) return;
    const ctrl = new AbortController();
    const t = setTimeout(
      () => {
        // Names that start with the text rank first, then names containing it, then detail matches.
        const q = mentionQuery.toLowerCase();
        const rank = (r: SearchResult) => (r.label.toLowerCase().startsWith(q) ? 0 : r.label.toLowerCase().includes(q) ? 1 : 2);
        if (mentionQuery.length < 2) return setMention({ q: mentionQuery, results: [] });
        api.search(mentionQuery, ctrl.signal).then(
          (r) => setMention({ q: mentionQuery, results: r.filter((x) => resultToContext(x)).sort((a, b) => rank(a) - rank(b)).slice(0, 8) }),
          () => setMention({ q: mentionQuery, results: [] }),
        );
      },
      mentionQuery ? 120 : 0,
    );
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [mentionQuery, api]);

  const suggestions = ((): Suggestion[] => {
    if (mentionQuery !== undefined && mention.q === mentionQuery) {
      const found: Suggestion[] = mention.results.map((r) => ({
        id: `${r.kind}:${r.id}`,
        label: r.label,
        detail: r.detail,
        icon: <GraduationCap size={14} aria-hidden />,
        apply: () => {
          const c = resultToContext(r);
          if (c) {
            addContext(key, c);
            announce(`Added context ${c.label}`);
          }
          setText((t) => t.replace(/@(?:[\w'-]{2,30} )?[\w'-]{0,30}$/, ''));
        },
      }));
      // Says what "@" is for before anything is typed, and when a name finds nothing.
      const hint: Suggestion = {
        id: 'mention:hint',
        label: bareMention ? 'Type a student’s name' : `Nothing matches “${mentionQuery}”`,
        detail: bareMention ? 'Adds the student to the question as context, so DI knows who you mean' : 'Try a last name, or a first and last name',
        icon: <AtSign size={14} aria-hidden />,
        // Choosing it changes nothing: the caret stays after the @, ready for a name.
        apply: () => undefined,
      };
      return bareMention || !found.length ? [...found, hint] : found;
    }
    return [];
  })();

  const open = suggestions.length > 0;
  const activeIndex = Math.min(active, Math.max(0, suggestions.length - 1));
  const canSend = connState === 'open' && text.trim().length > 0 && !sending;

  const submit = async (channel: 'text' | 'voice' = 'text', override?: string, extra: ContextRef[] = []) => {
    const value = (override ?? text).trim();
    if (connState !== 'open' || !value || sending) return;
    clearAutoSend();
    setReview(null);
    // A spoken request's answer is spoken on this device, so follow the thread before sending.
    const opts = { channel, beforeSend: channel === 'voice' ? (id: string) => voice.client?.subscribe(id, voice.speak, voice.rate) : undefined };
    const context = [...chips, ...extra.filter((x) => !chips.some((c) => c.type === x.type && c.ref === x.ref))];
    setSending(true);
    try {
      if (threadId) {
        await send(threadId, value, context, opts);
      } else {
        const id = await startThread(value, context, opts);
        moveContext('new', id);
        navigate(`/c/${id}`);
      }
      setText('');
    } catch {
      announce('Your message was not sent. Check the connection and try again.', 'assertive');
    } finally {
      setSending(false);
    }
  };

  const onFinal = (f: FinalTranscript) => {
    clearAutoSend();
    pttHeld.current = false;
    if (!f.text.trim()) {
      if (talkMode && ++talkMisses.current < 2) return listenAgain();
      if (talkMode) setTalkMode(false);
      setVoiceNotice(talkMode ? 'I didn’t hear anything, so talk mode is off. Tap the microphone to speak.' : 'I didn’t hear anything. Tap the microphone and speak.');
      return;
    }
    talkMisses.current = 0;
    setText(f.normalised);
    setExpanded(true);
    // A spoken student number is only a lookup: show who it could be and let the user pick on screen
    // ("Did you mean Maya Chen, student …4521?", spec 7.9). The number itself is never sent.
    const spoken = f.identifiers.find((i) => i.kind === 'student');
    if (spoken && session.apps.includes('students')) {
      setReview({ text: f.normalised, reason: 'identifier', matches: null });
      const said = f.text.toLowerCase();
      api
        .search(spoken.last4)
        .then((results) => {
          const students = results.filter((r) => r.kind === 'student');
          // People whose name was also spoken come first.
          const score = (r: SearchResult) => r.label.toLowerCase().split(/\s+/).filter((w) => said.includes(w)).length;
          setReview((r) => (r?.text === f.normalised ? { ...r, matches: students.sort((a, b) => score(b) - score(a)).slice(0, 4) } : r));
        })
        .catch(() => setReview((r) => (r?.text === f.normalised ? { ...r, matches: [] } : r)));
      return;
    }
    if (f.identifiers.length) return setReview({ text: f.normalised, reason: 'identifier' });
    if (f.confidence < MIN_CONFIDENCE) return setReview({ text: f.normalised, reason: 'confidence' });
    setReview({ text: f.normalised, reason: 'countdown', secondsLeft: Math.ceil(AUTO_SEND_MS / 1000) });
    let left = AUTO_SEND_MS;
    const timer = setInterval(() => {
      left -= 100;
      if (left > 0) return setReview((r) => (r ? { ...r, secondsLeft: Math.ceil(left / 1000) } : r));
      clearAutoSend();
      if (talkModeRef.current) talkAwaiting.current = 'sent';
      void submitRef.current('voice', f.normalised);
    }, 100);
    autoSend.current = { timer };
  };

  // Talk mode listens again once the answer has finished and finished being read aloud.
  const talkModeRef = useRef(talkMode);
  const listenAgain = () => {
    window.setTimeout(() => {
      if (talkModeRef.current && voice.client && !voice.client.isCapturing && !voice.client.isSpeaking) startListening(true, true);
    }, 600);
  };
  useEffect(() => {
    talkModeRef.current = talkMode;
  });
  useEffect(() => {
    if (!talkMode || talkAwaiting.current === 'no') return;
    if (working) {
      talkAwaiting.current = 'answering';
      return;
    }
    // Listen again only after the answer has run and finished being read aloud.
    if (talkAwaiting.current !== 'answering' || phase !== 'idle') return;
    talkAwaiting.current = 'no';
    listenAgain();
  });
  const toggleTalk = () => {
    if (talkMode) {
      setTalkMode(false);
      talkAwaiting.current = 'no';
      if (voice.client?.isCapturing) {
        pttHeld.current = false;
        voice.client.stopCapture(false);
      }
      voice.client?.cancelSpeech();
      announce('Talk mode off');
      return;
    }
    setTalkMode(true);
    talkMisses.current = 0;
    setExpanded(true);
    announce('Talk mode on. Speak when you’re ready; DI answers aloud and listens again.');
    startListening(true, true);
  };

  // Handlers change every render; the subscription calls the latest ones.
  const onFinalRef = useRef(onFinal);
  const submitRef = useRef(submit);
  useEffect(() => {
    onFinalRef.current = onFinal;
    submitRef.current = submit;
  });
  useEffect(() => voice.finals.subscribe((s) => s.final && onFinalRef.current(s.final)), [voice.finals]);
  useEffect(() => clearAutoSend, [clearAutoSend]);

  // Ctrl/Cmd+Shift+Space starts listening, and again stops (spec 7.1).
  useEffect(() => {
    if (!voice.client) return;
    const on = (e: globalThis.KeyboardEvent) => {
      if (e.code !== 'Space' || !e.shiftKey || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      if (voice.client!.isCapturing) {
        pttHeld.current = true;
        stopListening();
      } else {
        setExpanded(true);
        startListening();
      }
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  });

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Typing over a transcript that was about to send means the user is editing it.
    if (review?.reason === 'countdown' && e.key.length === 1) {
      clearAutoSend();
      setReview(null);
    }
    // Holding Space in an empty input talks (spec 7.1).
    if (voice.client && e.key === ' ' && !text && !e.repeat && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      startListening();
      return;
    }
    if (e.key === ' ' && listening) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && (voice.client?.isSpeaking || listening)) {
      // Esc stops speech first, then a running run (FE-VOICE-020).
      e.preventDefault();
      if (talkMode) setTalkMode(false);
      if (listening) {
        pttHeld.current = false;
        voice.client?.stopCapture(false);
      } else voice.client?.cancelSpeech();
      return;
    }
    if (open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActive((activeIndex + (e.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        suggestions[activeIndex]?.apply();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setText((t) => t.replace(/@[\w'-]*$/, ''));
        return;
      }
    }
    if (e.key === 'Escape' && running) {
      // Esc cancels the running run (FE-EXP-090).
      e.preventDefault();
      void api.cancelRun(running.runId);
      announce('Stopping the run');
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit();
    }
  };

  const onKeyUp = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === ' ' && pttHeld.current) {
      e.preventDefault();
      stopListening();
    }
  };

  // Tap to talk: a tap starts listening and DI stops when you pause, or tap again to stop. Holding the
  // button still works as push-to-talk, for people who prefer it.
  const micButton = voice.available ? (
    <>
      <button
        type="button"
        className={clsx(styles.mic, listening && !talkMode && styles.micLive)}
        aria-label={listening && !talkMode ? 'Listening. Tap to stop' : 'Tap to talk'}
        aria-pressed={listening && !talkMode}
        aria-keyshortcuts="Control+Shift+Space"
        title="Tap to talk: DI stops when you pause. You can also hold it, or hold Space in an empty box."
        onPointerDown={(e) => {
          e.preventDefault();
          if (talkMode) return;
          if (voice.client?.isCapturing) {
            pressedAt.current = 0;
            return stopListening();
          }
          (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
          pressedAt.current = Date.now();
          startListening(true);
        }}
        onPointerUp={() => {
          // Released after a long press: that was hold-to-talk, so the utterance ends now.
          if (pressedAt.current && Date.now() - pressedAt.current > HOLD_MS) stopListening();
          pressedAt.current = 0;
        }}
        onPointerCancel={() => {
          pressedAt.current = 0;
        }}
        onKeyDown={(e) => {
          if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
            e.preventDefault();
            if (voice.client?.isCapturing) stopListening();
            else startListening(true);
          }
        }}
      >
        <Mic size={18} aria-hidden />
      </button>
      <button
        type="button"
        className={clsx(styles.mic, talkMode && styles.micLive)}
        aria-label={talkMode ? 'Talk mode on. Tap to end' : 'Talk mode: a hands-free conversation'}
        aria-pressed={talkMode}
        title={talkMode ? 'End talk mode' : 'Talk mode: speak, DI answers aloud and listens again'}
        onClick={toggleTalk}
      >
        <AudioLines size={18} aria-hidden />
      </button>
    </>
  ) : (
    <IconButton label={voice.reason ?? 'Voice is not available'} icon={<MicOff size={18} aria-hidden />} disabled />
  );

  if (!expanded) {
    return (
      <div className={styles.wrap} data-region="bar" tabIndex={-1}>
        <button
          type="button"
          className={styles.collapsed}
          onClick={() => {
            focusNext.current = true;
            setExpanded(true);
          }}
        >
          <MessageSquare size={16} aria-hidden />
          Give DI a task or ask about this page…
          <kbd className={styles.kbd}>/</kbd>
        </button>
      </div>
    );
  }

  return (
    <div className={clsx(styles.wrap, hero && styles.hero)} data-region="bar" tabIndex={-1}>
      {voice.available && (
        <VoiceOverlay
          review={review}
          notice={voiceNotice}
          onSend={() => void submit('voice')}
          onChoose={(r) => {
            // The chosen person replaces the spoken number, and goes with the request as a chip.
            const chip = resultToContext(r);
            if (!chip || !review) return;
            addContext(key, chip);
            void submit('voice', review.text.replace(/\bstudent\s+…\d{4}\b/i, r.label), [chip]);
          }}
          onEdit={() => {
            clearAutoSend();
            setReview(null);
            ref.current?.focus();
          }}
          onStop={() => {
            if (listening) {
              pttHeld.current = false;
              voice.client?.stopCapture(false);
            } else voice.client?.cancelSpeech();
          }}
        />
      )}
      <div className={clsx(styles.bar, open && styles.barOpen)}>
        {open && (
          <div id={listId} role="listbox" className={styles.suggest} aria-label="Add a student">
            {suggestions.map((s, i) => (
              <div
                key={s.id}
                id={`${listId}-${i}`}
                role="option"
                // Options are reached through aria-activedescendant; focus stays in the input.
                tabIndex={-1}
                aria-selected={i === activeIndex}
                className={clsx(styles.option, i === activeIndex && styles.optionActive)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  s.apply();
                  ref.current?.focus();
                }}
                onMouseEnter={() => setActive(i)}
              >
                <span className={styles.optionIcon}>{s.icon}</span>
                <span className={styles.optionLabel}>{s.label}</span>
                {s.detail && <span className={styles.optionDetail}>{s.detail}</span>}
              </div>
            ))}
          </div>
        )}
        <div className={styles.inputRow}>
          <label htmlFor="conversation-input" className="dn-visually-hidden">
            Ask DI
          </label>
          <textarea
            id="conversation-input"
            ref={ref}
            rows={1}
            className={styles.input}
            placeholder={working ? 'Add an instruction…' : threadId ? 'Ask a follow-up…' : bp === 'phone' ? 'Give DI a task…' : 'Ask about your school’s data. @ for a student'}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
            onKeyUp={onKeyUp}
            role="combobox"
            aria-expanded={open}
            aria-controls={open ? listId : undefined}
            aria-activedescendant={open ? `${listId}-${active}` : undefined}
            aria-autocomplete="list"
          />
          {micButton}
          {working && running && !text ? (
            <button type="button" className={clsx(styles.send, styles.stop)} onClick={() => void api.cancelRun(running.runId)} aria-label="Stop the run" aria-keyshortcuts="Escape">
              <Square size={14} aria-hidden />
            </button>
          ) : (
            <button type="button" className={styles.send} onClick={() => void submit()} disabled={!canSend} aria-label="Send">
              <ArrowUp size={18} aria-hidden />
            </button>
          )}
        </div>
        {(chips.length > 0 || connState !== 'open') && (
          <div className={styles.chips}>
            {connState !== 'open' && (
              <span className={styles.offline} role="status">
                <WifiOff size={12} aria-hidden />
                {connState === 'connecting' ? 'Connecting…' : 'Reconnecting. Your message stays here until the connection is back.'}
              </span>
            )}
            {chips.length > 0 && (
              <ul className={styles.chipList} aria-label="Context for the next message">
                {chips.map((c) => (
                  <li key={`${c.type}:${c.ref}`}>
                    <Chip tone="accent" icon={contextIcon[c.type] ?? <AtSign size={12} aria-hidden />} onRemove={() => removeContext(key, c)} removeLabel={`Remove context ${c.label}`}>
                      {c.label}
                    </Chip>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
