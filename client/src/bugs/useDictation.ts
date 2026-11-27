// Dictating into the bug report: the same ears as Jarvis (jarvis/voice.ts).
// With the server's voice the recording goes to /api/jarvis/transcribe;
// without it the browser's own recognizer listens; with neither there is no
// dictation (`mode` stays null and the form shows no microphone).

import { useCallback, useEffect, useRef, useState } from 'react';
import { jarvisApi } from '../jarvis/jarvisApi';
import { micError, recognitionError } from '../jarvis/useJarvisVoice';
import { canRecognizeInBrowser, canRecord, startBrowserRecognition, startRecording, unlockAudio } from '../jarvis/voice';
import type { BrowserListening, ListenOptions, Recording } from '../jarvis/voice';

export type DictationMode = 'server' | 'browser';
export type DictationState = 'idle' | 'starting' | 'recording' | 'transcribing';

// Dictation ends on the button, never on a pause: describing a bug takes thought.
const UNTIL_STOPPED: ListenOptions = { autoStop: false, silenceMs: 0 };

// Whether the server can transcribe does not change while the app is open; a
// failed check is asked again by the next dialog.
let serverVoice: boolean | null = null;
const serverCanTranscribe = async () => {
  if (serverVoice !== null) return serverVoice;
  try {
    serverVoice = (await jarvisApi.status()).voice === true;
    return serverVoice;
  } catch {
    return false;
  }
};

export function useDictation(onText: (text: string) => void) {
  const [mode, setMode] = useState<DictationMode | null>(null);
  const [state, setState] = useState<DictationState>('idle');
  const [elapsed, setElapsed] = useState(0);
  // What the browser's recognizer has heard so far (browser mode only).
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<string | null>(null);

  // The microphone's loudness 0–1, read by the indicator on its own timer.
  const levelRef = useRef(0);
  const stateRef = useRef<DictationState>('idle');
  const recordingRef = useRef<Recording | null>(null);
  const browserRef = useRef<BrowserListening | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const cancelledRef = useRef(false);
  const onTextRef = useRef(onText);

  useEffect(() => {
    onTextRef.current = onText;
  }, [onText]);

  useEffect(() => {
    let active = true;
    void serverCanTranscribe().then((server) => {
      if (active) setMode(server && canRecord() ? 'server' : canRecognizeInBrowser() ? 'browser' : null);
    });
    return () => {
      active = false;
    };
  }, []);

  const set = (next: DictationState) => {
    stateRef.current = next;
    setState(next);
  };

  const start = useCallback(async () => {
    if (stateRef.current !== 'idle' || !mode) return;
    // Inside the click, so Safari lets the recording's audio context run.
    unlockAudio();
    setError(null);
    setInterim('');
    cancelledRef.current = false;
    // Waiting for the browser's microphone prompt the first time.
    set('starting');

    if (mode === 'browser') {
      let failed = false;
      let listening: BrowserListening;
      try {
        listening = startBrowserRecognition(
          setInterim,
          (code) => {
            failed = true;
            setError(recognitionError(code));
          },
          UNTIL_STOPPED
        );
      } catch (err) {
        set('idle');
        setError(err instanceof Error ? err.message : 'Rozpoznávání řeči selhalo.');
        return;
      }
      browserRef.current = listening;
      set('recording');
      const text = await listening.result;
      browserRef.current = null;
      setInterim('');
      set('idle');
      if (cancelledRef.current) return;
      if (text) onTextRef.current(text);
      else if (!failed) setError('Nic jsem nezachytil. Zkuste to prosím znovu.');
      return;
    }

    let recording: Recording;
    try {
      recording = await startRecording((level) => {
        levelRef.current = level;
      }, UNTIL_STOPPED);
    } catch (err) {
      set('idle');
      if (!cancelledRef.current) setError(micError(err));
      return;
    }
    // The dialog closed while the browser was asking for the microphone.
    if (cancelledRef.current) recording.cancel();
    else {
      recordingRef.current = recording;
      set('recording');
    }
    const { blob } = await recording.result;
    recordingRef.current = null;
    levelRef.current = 0;
    if (!blob || cancelledRef.current) {
      set('idle');
      return;
    }

    set('transcribing');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const text = await jarvisApi.transcribe(blob, controller.signal);
      if (controller.signal.aborted) return;
      if (text) onTextRef.current(text);
      else setError('Nerozuměl jsem. Zkuste to prosím znovu.');
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Nahrávku se nepodařilo přepsat.');
    } finally {
      abortRef.current = null;
      set('idle');
    }
  }, [mode]);

  // Done talking: what was said becomes text.
  const stop = useCallback(() => {
    recordingRef.current?.stop();
    browserRef.current?.stop();
  }, []);

  // Throws away what was said, a transcription on its way included, and
  // releases the microphone.
  const cancel = useCallback(() => {
    cancelledRef.current = true;
    recordingRef.current?.cancel();
    browserRef.current?.cancel();
    abortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (state !== 'recording') return undefined;
    const startedAt = Date.now();
    setElapsed(0);
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 250);
    return () => window.clearInterval(timer);
  }, [state]);

  // The dialog closed: the microphone must not stay on.
  useEffect(() => cancel, [cancel]);

  return { mode, state, elapsed, interim, error, levelRef, start, stop, cancel, clearError: () => setError(null) };
}
