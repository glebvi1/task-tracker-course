import { type JSX, useEffect, useRef, useState } from "react";

import * as api from "#src/api/client.ts";
import { sheetOpened } from "#src/listen/updates.ts";
import { Button } from "#src/ui/Button.tsx";

export function VoiceInput({
  onText,
  disabled = false,
  onBusyChange,
}: {
  onText: (text: string) => void;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
}): JSX.Element {
  const [recording, setRecording] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const [savedAudio, setSavedAudio] = useState<Blob | null>(null);
  useEffect(() => {
    if (savedAudio !== null) {
      return sheetOpened();
    }
  }, [savedAudio]);
  useEffect(() => {
    onBusyChange?.(recording || pending);
  }, [recording, pending, onBusyChange]);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const activeRef = useRef(false);
  const aliveRef = useRef(true);
  const receiveRef = useRef(onText);
  useEffect(() => {
    receiveRef.current = onText;
  }, [onText]);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      const current = recorderRef.current;
      if (current?.state === "recording") {
        current.stop();
      }
      current?.stream.getTracks().forEach((track) => {
        track.stop();
      });
    };
  }, []);

  function mounted(): boolean {
    return aliveRef.current;
  }

  async function recognize(audio: Blob): Promise<void> {
    if (activeRef.current) {
      return;
    }
    activeRef.current = true;
    setPending(true);
    setFailure("");
    const release = sheetOpened();
    try {
      const text = await api.transcribe(audio);
      if (!mounted()) {
        return;
      }
      if (text.trim().length === 0) {
        throw new Error("Речь не распознана. Попробуйте ещё раз");
      }
      receiveRef.current(text);
      setSavedAudio(null);
    } catch (error) {
      if (mounted()) {
        setFailure(
          error instanceof Error ? error.message : "Не удалось распознать речь",
        );
      }
    } finally {
      activeRef.current = false;
      release();
      if (mounted()) {
        setPending(false);
      }
    }
  }

  async function start(): Promise<void> {
    if (activeRef.current) {
      return;
    }
    activeRef.current = true;
    setFailure("");
    setPending(true);
    const release = sheetOpened();
    try {
      if (!("mediaDevices" in navigator) || !("MediaRecorder" in window)) {
        throw new Error("Этот браузер не поддерживает запись с микрофона");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted()) {
        stream.getTracks().forEach((track) => {
          track.stop();
        });
        release();
        activeRef.current = false;
        return;
      }
      const current = new MediaRecorder(stream);
      recorderRef.current = current;
      const chunks: Blob[] = [];
      current.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunks.push(event.data);
        }
      };
      current.onstop = () => {
        stream.getTracks().forEach((track) => {
          track.stop();
        });
        setRecording(false);
        activeRef.current = false;
        release();
        if (mounted()) {
          const audio = new Blob(chunks, { type: current.mimeType });
          setSavedAudio(audio);
          void recognize(audio);
        }
      };
      current.start();
      setRecording(true);
      setPending(false);
    } catch (error) {
      recorderRef.current?.stream.getTracks().forEach((track) => {
        track.stop();
      });
      release();
      activeRef.current = false;
      setPending(false);
      setFailure(
        error instanceof Error ? error.message : "Не удалось включить микрофон",
      );
    }
  }

  return (
    <div>
      <Button
        disabled={disabled || pending || savedAudio !== null}
        variant={recording ? "danger" : "secondary"}
        onClick={() => {
          if (recording) {
            recorderRef.current?.stop();
          } else {
            void start();
          }
        }}
      >
        {recording
          ? "Остановить запись"
          : pending
            ? "Распознаём речь…"
            : "Надиктовать"}
      </Button>
      {savedAudio !== null && !recording && !pending && (
        <>
          <Button
            disabled={disabled}
            variant="secondary"
            onClick={() => {
              void recognize(savedAudio);
            }}
          >
            Повторить распознавание
          </Button>
          <Button
            disabled={disabled}
            variant="secondary"
            onClick={() => {
              setSavedAudio(null);
              setFailure("");
            }}
          >
            Удалить запись
          </Button>
        </>
      )}
      {failure !== "" && <p role="alert">{failure}</p>}
    </div>
  );
}
