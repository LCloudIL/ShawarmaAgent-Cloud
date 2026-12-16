import { useEffect, useRef, useState } from "react";
import { Mic, Pause, Play, Settings2, Square, X } from "lucide-react";
import { Sheet } from "../ui/components";
import "./secondary.css";

type VoiceCfg = {
  asr_provider: "openai" | "groq" | "deepgram" | "custom";
  asr_base_url: string;
  asr_model: string;
  asr_has_key: boolean;
  asr_key_masked: string;
  asr_language: string;
  tts_provider: "openai" | "elevenlabs" | "browser" | "custom";
  tts_base_url: string;
  tts_model: string;
  tts_voice: string;
  tts_has_key: boolean;
  tts_key_masked: string;
  auto_speak: boolean;
  vad_silence_ms: number;
};

export default function VoiceMode({
  open,
  onClose,
  backLabel,
  onTranscript,
  lastAssistantReply,
}: {
  open: boolean;
  onClose: () => void;
  backLabel?: string;
  onTranscript: (text: string) => void;
  lastAssistantReply?: string;
}) {
  type Phase = "idle" | "request" | "record" | "pause" | "recognize" | "speak";
  const [phase, setPhase] = useState<Phase>("idle");
  const [cfg, setCfg] = useState<VoiceCfg | null>(null);
  const [settings, setSettings] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [retry, setRetry] = useState(0);
  const last = useRef("");
  const cancel = useRef<(() => void) | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const level = useRef<HTMLDivElement>(null);
  const paused = phase === "pause";
  const active = paused || phase === "record";
  const idle = phase === "idle";

  useEffect(() => {
    if (!open) return;
    const ac = new AbortController();
    setCfg(null);
    setError("");
    setNote("");
    setPhase("idle");
    fetch("/api/voice/config", { signal: ac.signal })
      .then(async (r) => {
        if (!r.ok) throw Error();
        const config = await r.json();
        if (!ac.signal.aborted) setCfg(config);
      })
      .catch(() => {
        if (!ac.signal.aborted)
          setError("Не удалось загрузить настройки голоса.");
      });
    return () => {
      ac.abort();
      cancel.current?.();
    };
  }, [open, retry]);

  useEffect(() => {
    if (
      !open ||
      settings ||
      !idle ||
      !cfg?.auto_speak ||
      !lastAssistantReply ||
      lastAssistantReply === last.current
    )
      return;
    last.current = lastAssistantReply;
    const text = lastAssistantReply
      .replace(/```[\s\S]*?```/g, "")
      .slice(0, 1200)
      .trim();
    if (!text) return;
    const ac = new AbortController();
    const { signal } = ac;
    let audio: HTMLAudioElement | undefined;
    let url = "";
    const browser = cfg.tts_provider === "browser";
    const finish = (failed = false) => {
      if (signal.aborted) return;
      ac.abort();
      if (browser) window.speechSynthesis?.cancel();
      audio?.pause();
      if (url) URL.revokeObjectURL(url);
      cancel.current = null;
      if (failed) setError("Не удалось озвучить ответ.");
      setPhase("idle");
    };
    cancel.current = () => finish();
    setPhase("speak");
    void (async () => {
      if (browser) {
        const u = new SpeechSynthesisUtterance(text);
        u.lang = cfg.asr_language === "en" ? "en-US" : "ru-RU";
        u.onend = () => finish();
        u.onerror = () => finish(true);
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(u);
      } else {
        const r = await fetch("/api/voice/speak", {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        });
        if (!r.ok) throw Error();
        const blob = await r.blob();
        if (signal.aborted) return;
        url = URL.createObjectURL(blob);
        audio = new Audio(url);
        audio.onended = () => finish();
        audio.onerror = () => finish(true);
        await audio.play();
      }
    })().catch(() => finish(true));
  }, [open, settings, idle, cfg, lastAssistantReply]);

  async function listen() {
    if (cancel.current) return;
    setError("");
    setNote("");
    if (
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setError("Запись недоступна. Проверьте поддержку микрофона и HTTPS.");
      return;
    }
    setPhase("request");
    const ac = new AbortController();
    const { signal } = ac;
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let frame = 0;
    const release = () => {
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((track) => track.stop());
      void context?.close().catch(() => {});
      context = undefined;
      recorder.current = null;
      level.current?.style.removeProperty("--d2s-level");
    };
    const finish = (message = "") => {
      if (signal.aborted) return;
      ac.abort();
      release();
      cancel.current = null;
      setPhase("idle");
      setError(message);
    };
    cancel.current = () => finish();
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (signal.aborted) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 128;
      context.createMediaStreamSource(stream).connect(analyser);
      const rec = new MediaRecorder(stream);
      recorder.current = rec;
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      rec.onerror = () => finish("Ошибка записи. Попробуйте ещё раз.");
      rec.onstop = async () => {
        if (signal.aborted) return;
        release();
        const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" });
        if (blob.size < 400) return finish("Слишком короткая запись.");
        setPhase("recognize");
        const body = new FormData();
        body.append("file", blob, "voice.webm");
        try {
          const r = await fetch("/api/voice/transcribe", {
            method: "POST",
            body,
            signal,
          });
          const data = await r.json();
          if (signal.aborted) return;
          if (!r.ok)
            return finish(
              typeof data.detail === "string"
                ? data.detail
                : "Ошибка распознавания речи.",
            );
          if (!data.text) return finish("Речь не распознана.");
          finish();
          setNote(`Распознано: «${data.text.slice(0, 60)}»`);
          onTranscript(data.text);
        } catch {
          finish("Сбой отправки аудио на сервер.");
        }
      };
      rec.start();
      setPhase("record");
      const data = new Uint8Array(analyser.frequencyBinCount);
      let heard = false,
        silence = 0;
      function tick(now: number) {
        if (signal.aborted || rec.state === "inactive") return;
        if (rec.state === "paused") {
          silence = 0;
        } else {
          analyser.getByteFrequencyData(data);
          const avg = data.reduce((a, b) => a + b, 0) / data.length;
          level.current?.style.setProperty(
            "--d2s-level",
            `${Math.min(18, avg / 5)}px`,
          );
          if (avg > 18) {
            heard = true;
            silence = 0;
          } else if (heard) {
            silence ||= now;
            if (now - silence > (cfg?.vad_silence_ms || 1400)) {
              rec.stop();
              return;
            }
          }
        }
        frame = requestAnimationFrame(tick);
      }
      frame = requestAnimationFrame(tick);
    } catch {
      finish("Не удалось включить микрофон. Проверьте разрешение на запись.");
    }
  }

  function togglePause() {
    const rec = recorder.current;
    if (!rec || rec.state === "inactive") return;
    if (paused) rec.resume();
    else rec.pause();
    rec.stream.getAudioTracks().forEach((track) => {
      track.enabled = paused;
    });
    setPhase(paused ? "record" : "pause");
  }
  const status = {
    idle: "Готов к записи",
    request: "Ожидаю доступ к микрофону…",
    record: "Слушаю…",
    pause: "Запись приостановлена",
    recognize: "Распознаю речь…",
    speak: "Озвучиваю ответ…",
  }[phase];
  const Icon = idle ? Mic : paused ? Pause : phase === "record" ? Mic : Square;
  function close() {
    setSettings(false);
    cancel.current?.();
    onClose();
  }
  return (
    <Sheet
      open={open}
      title={settings ? "Настройки голоса" : "Голосовой режим"}
      backLabel={backLabel}
      onClose={close}
      right={
        <button
          type="button"
          className="d2s-tool"
          aria-label={settings ? "Вернуться к записи" : "Настроить голос"}
          disabled={!idle || !cfg}
          onClick={() => setSettings((v) => !v)}
        >
          {settings ? (
            <X aria-hidden="true" />
          ) : (
            <Settings2 aria-hidden="true" />
          )}
        </button>
      }
    >
      {settings && cfg ? (
        <VoiceForm initial={cfg} onSave={setCfg} />
      ) : (
        <div className="d2s-voice" data-testid="voice-mode-stage">
          <div
            className="d2s-meter"
            ref={level}
            data-phase={phase}
            aria-hidden="true"
          >
            <Icon size={48} />
          </div>
          <h2 role="status">{status}</h2>
          <p>
            После паузы в{" "}
            {((cfg?.vad_silence_ms || 1400) / 1000).toLocaleString("ru-RU")} с
            запись завершится автоматически.
          </p>
          {note && <p>{note}</p>}
          {error && (
            <div className="d2s-error" role="alert">
              {error}
            </div>
          )}
          {idle && !cfg && error && (
            <button
              className="d2s-action"
              type="button"
              onClick={() => setRetry((r) => r + 1)}
            >
              Повторить загрузку
            </button>
          )}
          {active && (
            <button type="button" className="d2s-action" onClick={togglePause}>
              {paused ? <Play /> : <Pause />}
              {paused ? "Продолжить" : "Пауза"}
            </button>
          )}
          <button
            type="button"
            className="d2s-primary"
            onClick={() => {
              if (idle) void listen();
              else if (active) recorder.current?.stop();
              else cancel.current?.();
            }}
          >
            {idle
              ? "Начать запись"
              : active
                ? "Завершить запись"
                : phase === "speak"
                  ? "Остановить озвучку"
                  : "Отменить"}
          </button>
        </div>
      )}
    </Sheet>
  );
}

function VoiceForm({
  initial,
  onSave,
}: {
  initial: VoiceCfg;
  onSave: (cfg: VoiceCfg) => void;
}) {
  const [cfg, set] = useState(initial);
  const [asr, setAsr] = useState("");
  const [tts, setTts] = useState("");
  const [saving, busy] = useState(false);
  const [error, fail] = useState(false);
  const [saved, done] = useState(false);
  async function save() {
    busy(true);
    fail(false);
    done(false);
    const {
      asr_provider,
      asr_base_url,
      asr_model,
      asr_language,
      tts_provider,
      tts_base_url,
      tts_model,
      tts_voice,
      auto_speak,
      vad_silence_ms,
    } = cfg;
    try {
      const r = await fetch("/api/voice/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          asr_provider,
          asr_base_url,
          asr_model,
          asr_language,
          tts_provider,
          tts_base_url,
          tts_model,
          tts_voice,
          auto_speak,
          vad_silence_ms,
          asr_api_key: asr.trim() || undefined,
          tts_api_key: tts.trim() || undefined,
        }),
      });
      if (!r.ok) throw Error();
      const data = await r.json();
      set(data);
      onSave(data);
      setAsr("");
      setTts("");
      done(true);
    } catch {
      fail(true);
    } finally {
      busy(false);
    }
  }
  return (
    <form
      className="d2s-form d2s-config"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onChange={() => done(false)}
    >
      <fieldset disabled={saving}>
        <legend>Распознавание речи</legend>
        <label>
          Провайдер ASR
          <select
            value={cfg.asr_provider}
            onChange={(e) =>
              set({
                ...cfg,
                asr_provider: e.target.value as VoiceCfg["asr_provider"],
              })
            }
          >
            <option value="openai">OpenAI Whisper</option>
            <option value="groq">Groq Whisper Turbo</option>
            <option value="deepgram">Deepgram Nova-2</option>
            <option value="custom">Свой URL (OpenAI)</option>
          </select>
        </label>
        <label>
          Модель ASR
          <input
            value={cfg.asr_model}
            onChange={(e) => set({ ...cfg, asr_model: e.target.value })}
          />
        </label>
        <label>
          API-ключ ASR{" "}
          {cfg.asr_has_key ? cfg.asr_key_masked : "(по умолчанию OpenAI)"}
          <input
            type="password"
            autoComplete="off"
            placeholder="Пусто — не менять"
            value={asr}
            onChange={(e) => setAsr(e.target.value)}
          />
        </label>
        <label>
          Пауза для автостопа, мс
          <input
            type="number"
            min={500}
            max={5000}
            required
            value={cfg.vad_silence_ms || ""}
            onChange={(e) =>
              set({ ...cfg, vad_silence_ms: Number(e.target.value) })
            }
          />
        </label>
      </fieldset>
      <fieldset disabled={saving}>
        <legend>Озвучка ответов</legend>
        <label className="d2s-check">
          <input
            type="checkbox"
            checked={cfg.auto_speak}
            onChange={(e) => set({ ...cfg, auto_speak: e.target.checked })}
          />
          Автоматически озвучивать ответы
        </label>
        <label>
          Провайдер TTS
          <select
            value={cfg.tts_provider}
            onChange={(e) =>
              set({
                ...cfg,
                tts_provider: e.target.value as VoiceCfg["tts_provider"],
              })
            }
          >
            <option value="browser">Голос браузера</option>
            <option value="openai">OpenAI TTS</option>
            <option value="elevenlabs">ElevenLabs</option>
            <option value="custom">Свой URL</option>
          </select>
        </label>
        {cfg.tts_provider !== "browser" && (
          <>
            <label>
              Голос / Voice ID
              <input
                value={cfg.tts_voice}
                onChange={(e) => set({ ...cfg, tts_voice: e.target.value })}
              />
            </label>
            <label>
              API-ключ TTS {cfg.tts_has_key && cfg.tts_key_masked}
              <input
                type="password"
                autoComplete="off"
                placeholder="Пусто — не менять"
                value={tts}
                onChange={(e) => setTts(e.target.value)}
              />
            </label>
          </>
        )}
      </fieldset>
      {saved && <div role="status">Настройки голоса сохранены.</div>}
      {error && (
        <div role="alert" className="d2s-error">
          Не удалось сохранить настройки. Проверьте значения и повторите.
        </div>
      )}
      <button type="submit" className="d2s-primary" disabled={saving}>
        {saving ? "Сохранение…" : "Сохранить настройки голоса"}
      </button>
    </form>
  );
}
