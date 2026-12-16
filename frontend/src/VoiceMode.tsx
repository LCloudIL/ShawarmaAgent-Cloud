import { useEffect, useRef, useState } from "react";
import { Mic, MicOff, Settings2, Volume2, X } from "lucide-react";
import { Row, Section, Sheet, Toggle } from "./ui/components";
import VoiceOrb from "./native/VoiceOrb";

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
  const [cfg, setCfg] = useState<VoiceCfg | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [listening, setListening] = useState(false);
  const [status, setStatus] = useState("Tap the microphone and speak");
  const [error, setError] = useState("");
  const [asrKey, setAsrKey] = useState("");
  const [ttsKey, setTtsKey] = useState("");
  const [savedNote, setSavedNote] = useState("");

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const mediaRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number>(0);
  const chunksRef = useRef<Blob[]>([]);
  const lastSpokenRef = useRef<string>("");

  useEffect(() => {
    if (!open) return;
    fetch("/api/voice/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) setCfg(d);
      })
      .catch(() => {});
  }, [open]);

  // Auto-speak latest assistant reply while VoiceMode overlay is open.
  useEffect(() => {
    if (!open || !cfg?.auto_speak || !lastAssistantReply) return;
    if (lastAssistantReply === lastSpokenRef.current) return;
    lastSpokenRef.current = lastAssistantReply;
    void speakText(lastAssistantReply);
  }, [open, lastAssistantReply, cfg]);

  useEffect(() => {
    return () => stopAll();
  }, []);

  function stopAll() {
    cancelAnimationFrame(rafRef.current);
    try {
      mediaRef.current?.stop();
    } catch {
      /* ignore */
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    mediaRef.current = null;
    setListening(false);
  }

  async function speakText(text: string) {
    const clean = text.replace(/```[\s\S]*?```/g, "").slice(0, 1200).trim();
    if (!clean) return;
    if (!cfg || cfg.tts_provider === "browser") {
      if ("speechSynthesis" in window) {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(clean);
        u.lang = cfg?.asr_language === "en" ? "en-US" : "en-US";
        window.speechSynthesis.speak(u);
      }
      return;
    }
    try {
      setStatus("Reading the reply aloud…");
      const r = await fetch("/api/voice/speak", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: clean }),
      });
      if (!r.ok) return;
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.onended = () => {
        URL.revokeObjectURL(url);
        setStatus("Tap the microphone and speak");
      };
      await audio.play();
    } catch {
      setStatus("Tap the microphone and speak");
    }
  }

  async function startListening() {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("The browser does not grant microphone access (HTTPS is required).");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const audioCtx = new AudioContext();
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 128;
      source.connect(analyser);

      const rec = new MediaRecorder(stream);
      mediaRef.current = rec;
      chunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        audioCtx.close().catch(() => {});
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
        if (blob.size < 400) {
          setStatus("Recording too short");
          return;
        }
        setStatus("Recognizing speech…");
        const fd = new FormData();
        fd.append("file", blob, "voice.webm");
        try {
          const r = await fetch("/api/voice/transcribe", { method: "POST", body: fd });
          const d = await r.json();
          if (!r.ok) {
            setError(d.detail || "Speech recognition error");
            setStatus("Tap the microphone and speak");
            return;
          }
          if (d.text) {
            setStatus(`Sent: “${d.text.slice(0, 60)}”`);
            onTranscript(d.text);
          } else {
            setStatus("Speech was not recognized");
          }
        } catch {
          setError("Failed to send audio to the server.");
          setStatus("Tap the microphone and speak");
        }
      };

      rec.start();
      setListening(true);
      setStatus("Listening… (auto-stop on pause)");

      const dataArr = new Uint8Array(analyser.frequencyBinCount);
      let heardSpeech = false;
      let silenceStart = 0;
      const vadMs = cfg?.vad_silence_ms || 1400;

      const draw = () => {
        analyser.getByteFrequencyData(dataArr);
        let sum = 0;
        for (let i = 0; i < dataArr.length; i++) sum += dataArr[i];
        const avg = sum / dataArr.length;
        if (avg > 18) {
          heardSpeech = true;
          silenceStart = 0;
        } else if (heardSpeech) {
          if (!silenceStart) silenceStart = performance.now();
          else if (performance.now() - silenceStart > vadMs) {
            stopAll();
            return;
          }
        }
        const cv = canvasRef.current;
        if (cv) {
          const ctx = cv.getContext("2d");
          if (ctx) {
            ctx.clearRect(0, 0, cv.width, cv.height);
            const bars = 28;
            const bw = cv.width / bars;
            for (let i = 0; i < bars; i++) {
              const v = dataArr[i] || 4;
              const h = Math.max(6, (v / 255) * (cv.height - 12));
              ctx.fillStyle = "#007aff";
              ctx.fillRect(i * bw + 3, (cv.height - h) / 2, bw - 6, h);
            }
          }
        }
        rafRef.current = requestAnimationFrame(draw);
      };
      rafRef.current = requestAnimationFrame(draw);
    } catch {
      setError("Could not turn on the microphone.");
    }
  }

  async function saveConfig() {
    if (!cfg) return;
    setSavedNote("");
    const payload: Record<string, unknown> = {
      asr_provider: cfg.asr_provider,
      asr_base_url: cfg.asr_base_url,
      asr_model: cfg.asr_model,
      asr_language: cfg.asr_language,
      tts_provider: cfg.tts_provider,
      tts_base_url: cfg.tts_base_url,
      tts_model: cfg.tts_model,
      tts_voice: cfg.tts_voice,
      auto_speak: cfg.auto_speak,
      vad_silence_ms: cfg.vad_silence_ms,
    };
    if (asrKey.trim()) payload.asr_api_key = asrKey.trim();
    if (ttsKey.trim()) payload.tts_api_key = ttsKey.trim();
    const r = await fetch("/api/voice/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (r.ok) {
      setCfg(await r.json());
      setAsrKey("");
      setTtsKey("");
      setSavedNote("Voice settings saved.");
    }
  }

  return (
    <Sheet
      open={open}
      onClose={() => {
        stopAll();
        onClose();
      }}
      title="Voice mode"
      backLabel={backLabel}
      right={
        <button
          type="button"
          className="ios-btn plain compact"
          onClick={() => setShowSettings((v) => !v)}
        >
          {showSettings ? <X size={16} /> : <Settings2 size={16} />}
          {showSettings ? "Back" : "Configure"}
        </button>
      }
    >
      {showSettings && cfg ? (
        <div style={{ display: "grid", gap: 10 }}>
          <Section title="Speech recognition (ASR)">
            <div className="rc6-form-pad">
              <label className="rc6-field">
                <span>ASR provider</span>
                <select
                  value={cfg.asr_provider}
                  onChange={(e) =>
                    setCfg({ ...cfg, asr_provider: e.target.value as VoiceCfg["asr_provider"] })
                  }
                >
                  <option value="openai">OpenAI Whisper</option>
                  <option value="groq">Groq Whisper Turbo</option>
                  <option value="deepgram">Deepgram Nova-2</option>
                  <option value="custom">Custom URL (OpenAI-compatible)</option>
                </select>
              </label>
              <label className="rc6-field">
                <span>ASR model</span>
                <input
                  value={cfg.asr_model}
                  onChange={(e) => setCfg({ ...cfg, asr_model: e.target.value })}
                />
              </label>
              <label className="rc6-field">
                <span>ASR API key {cfg.asr_has_key ? `(${cfg.asr_key_masked})` : "(will use the OpenAI key)"}</span>
                <input
                  type="password"
                  placeholder="Leave empty to keep unchanged"
                  value={asrKey}
                  onChange={(e) => setAsrKey(e.target.value)}
                />
              </label>
              <label className="rc6-field">
                <span>VAD silence pause (ms)</span>
                <input
                  type="number"
                  min={500}
                  max={5000}
                  step={100}
                  value={cfg.vad_silence_ms}
                  onChange={(e) => setCfg({ ...cfg, vad_silence_ms: Number(e.target.value) || 1400 })}
                />
              </label>
            </div>
          </Section>

          <Section title="Reply speech (TTS)">
            <div className="rc6-form-pad">
              <label className="rc6-field">
                <span>TTS provider</span>
                <select
                  value={cfg.tts_provider}
                  onChange={(e) =>
                    setCfg({ ...cfg, tts_provider: e.target.value as VoiceCfg["tts_provider"] })
                  }
                >
                  <option value="browser">Built-in browser voice (free)</option>
                  <option value="openai">OpenAI TTS (gpt-4o-mini-tts)</option>
                  <option value="elevenlabs">ElevenLabs</option>
                  <option value="custom">Custom URL</option>
                </select>
              </label>
              {cfg.tts_provider !== "browser" && (
                <>
                  <label className="rc6-field">
                    <span>Voice / Voice ID</span>
                    <input
                      value={cfg.tts_voice}
                      onChange={(e) => setCfg({ ...cfg, tts_voice: e.target.value })}
                    />
                  </label>
                  <label className="rc6-field">
                    <span>TTS API key {cfg.tts_has_key ? `(${cfg.tts_key_masked})` : ""}</span>
                    <input
                      type="password"
                      placeholder="Leave empty to keep unchanged"
                      value={ttsKey}
                      onChange={(e) => setTtsKey(e.target.value)}
                    />
                  </label>
                </>
              )}
            </div>
            <Row
              icon={<Volume2 />}
              iconBg="#34c759"
              title="Automatically read replies aloud"
              trailing={
                <Toggle
                  checked={cfg.auto_speak}
                  onChange={(v) => setCfg({ ...cfg, auto_speak: v })}
                  label="Auto-speech"
                />
              }
            />
          </Section>

          {savedNote && <div className="vault-test-ok">{savedNote}</div>}
          <button type="button" className="ios-btn primary" onClick={() => void saveConfig()}>
            Save voice settings
          </button>
        </div>
      ) : (
        <div className="rc6-voice-stage" data-testid="voice-mode-stage">
          <VoiceOrb
            size={184}
            level={listening ? 0.78 : 0.22}
            palette="voice"
            active={open && !showSettings}
          />
          <canvas ref={canvasRef} width={320} height={64} className="rc6-waveform" />
          <p className="rc6-voice-status">{status}</p>
          {error && <p className="rc6-voice-err">{error}</p>}
          <button
            type="button"
            className={"rc6-mic-fab" + (listening ? " active" : "")}
            onClick={() => (listening ? stopAll() : void startListening())}
          >
            {listening ? <MicOff size={28} /> : <Mic size={28} />}
          </button>
          <p style={{ fontSize: 12, color: "var(--ios-label-secondary)", textAlign: "center" }}>
            VAD will automatically end the recording after a pause of {(cfg?.vad_silence_ms || 1400) / 1000} s
          </p>
        </div>
      )}
    </Sheet>
  );
}
